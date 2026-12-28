import {
  AsanaAutoRunState,
  AsanaServiceError,
  asanaNeedsBrief,
  asanaRunModel,
  isAsanaBranchName,
  isAsanaLocalRunnable,
  isDeploymentBranch,
  type AsanaAutoRunConfig,
  type AsanaAutoRunOverride,
  type AsanaAutoRunTask,
  type AsanaLocalStart,
  type AsanaScan,
} from "@t3tools/contracts/asana";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { nextScheduledRunAt } from "../scheduledTasks/Schedule.ts";
import { forkParked } from "../serverActivation.ts";
import { ASANA_ASSESSMENT_MODEL, AsanaChecks, type ExistingWork } from "./AsanaChecks.ts";
import * as AsanaService from "./AsanaService.ts";
import {
  asanaFailure,
  forkTask,
  makeJsonStore,
  matchesViewer,
  viewerStream,
} from "./asanaShared.ts";
import {
  applyAsanaDecision,
  asanaCandidates,
  classifyAsanaTask,
  withModelAssessment,
} from "./asanaTriage.ts";

const assessmentVersion = 2;

const empty: AsanaAutoRunState = {
  config: null,
  tasks: [],
  history: [],
  startedAt: null,
  nextScanAt: null,
};
const scanProjects = (c: AsanaAutoRunConfig) =>
  c.projects.map(({ gid, name, projectId }) => ({ gid, name, projectId }));
const taskSnapshot = (
  t: Pick<AsanaAutoRunTask, "projectGid" | "key" | "name" | "status" | "modifiedAt" | "branch">,
) => [t.projectGid, t.key, t.name, t.status, t.modifiedAt, t.branch] as const;

function nextScan(config: AsanaAutoRunConfig, now: number, due?: number) {
  if (!config.enabled || !config.projects.length) return null;
  const next = nextScheduledRunAt(
    { type: "interval", everyMs: config.intervalMinutes * 60_000 },
    DateTime.makeUnsafe(now),
    due === undefined ? undefined : DateTime.makeUnsafe(due),
  );
  return next === null ? null : DateTime.toEpochMillis(next);
}

export type PreparedTask = AsanaLocalStart["tasks"][number] & {
  readonly key: string;
  readonly projectGid: string;
  readonly stagingBranch?: string;
  readonly name: string;
  readonly notes: string;
};

export class AsanaAutoRun extends Context.Service<
  AsanaAutoRun,
  {
    readonly changes: Stream.Stream<AsanaAutoRunState, AsanaServiceError>;
    readonly config: Effect.Effect<AsanaAutoRunConfig | null>;
    readonly activity: Stream.Stream<boolean>;
    readonly save: (config: AsanaAutoRunConfig) => Effect.Effect<void, AsanaServiceError>;
    readonly override: (input: AsanaAutoRunOverride) => Effect.Effect<void, AsanaServiceError>;
    readonly prepare: (
      input: AsanaLocalStart,
    ) => Effect.Effect<ReadonlyArray<PreparedTask>, AsanaServiceError>;
    readonly scan: Effect.Effect<void, AsanaServiceError>;
  }
>()("t3/asana/AsanaAutoRun") {}

const make = Effect.gen(function* () {
  const asana = yield* AsanaService.AsanaService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const checks = yield* AsanaChecks;
  const scope = yield* Effect.scope;
  const {
    ref: state,
    lock,
    save: persist,
  } = yield* makeJsonStore({
    fileName: "asana-auto-run.json",
    schema: AsanaAutoRunState,
    fallback: empty,
    operation: "autoRun.save",
    saveError: "Could not save the Asana scan.",
  });

  const save = Effect.fn("AsanaAutoRun.save")(function* (config: AsanaAutoRunConfig) {
    const current = yield* SubscriptionRef.get(state);
    if (current.startedAt !== null)
      return yield* asanaFailure("autoRun.save", "Wait for the current scan to finish.");
    yield* asana.verifyWorkspace(config);
    const example = config.prefix + "MI-315" + config.suffix;
    if (
      !isAsanaBranchName(example) ||
      config.projects.some(
        (p) =>
          p.staging &&
          (isDeploymentBranch(example) || !isDeploymentBranch(p.stagingBranch ?? "staging")),
      ) ||
      new Set(config.projects.map((p) => p.gid)).size !== config.projects.length ||
      (config.enabled && !config.projects.length)
    )
      return yield* asanaFailure("autoRun.save", "Check the selected projects and branch name.");
    const prev = current.config;
    const sameScope =
      prev &&
      config.userGid === prev.userGid &&
      config.workspaceGid === prev.workspaceGid &&
      config.prefix === prev.prefix &&
      config.suffix === prev.suffix &&
      Equal.equals(scanProjects(config), scanProjects(prev));
    yield* persist({
      ...(sameScope ? current : empty),
      config,
      nextScanAt: nextScan(config, yield* Clock.currentTimeMillis),
    });
  }, lock.withPermits(1));

  const override = Effect.fn("AsanaAutoRun.override")(function* (input: AsanaAutoRunOverride) {
    const current = yield* SubscriptionRef.get(state);
    const task = current.tasks.find((t) => t.gid === input.gid);
    const last = current.history.find((entry) => entry.failure === null);
    if (
      !current.config ||
      current.config.userGid !== input.userGid ||
      current.config.workspaceGid !== input.workspaceGid ||
      current.startedAt !== null ||
      !task?.assessment ||
      task.modifiedAt !== input.modifiedAt ||
      last?.finishedAt !== input.scanAt ||
      (task.override ?? null) !== input.previous
    )
      return yield* asanaFailure("autoRun.override", "The preview changed. Refresh and retry.");
    yield* asana.verifyWorkspace(current.config);
    const updated = applyAsanaDecision(task, task.work, input.complexity ?? undefined);
    yield* persist({ ...current, tasks: current.tasks.map((t) => (t === task ? updated : t)) });
  }, lock.withPermits(1));

  const fetchCandidates = Effect.fn("AsanaAutoRun.fetchCandidates")(function* (
    config: AsanaAutoRunConfig,
    selected?: ReadonlySet<string>,
  ) {
    yield* asana.verifyWorkspace(config);
    const { result, activeRows } = yield* Effect.all(
      {
        result: asana.myTasks({ forceRefresh: true, workspaceGid: config.workspaceGid }),
        activeRows: projects
          .list({ projectIds: config.projects.map((p) => p.projectId) })
          .pipe(
            Effect.mapError((cause) =>
              asanaFailure("autoRun.scan", "Could not check the mapped projects.", cause),
            ),
          ),
      },
      { concurrency: 2 },
    );
    if (!matchesViewer(config, result.connection))
      return yield* new AsanaServiceError({
        operation: "autoRun.scan",
        reason: "unconfigured",
        detail: "The Asana account or workspace changed.",
      });
    const activeProjects = activeRows.filter((item) => !item.archivedAt && !item.deletedAt);
    const active = new Set(activeProjects.map((item) => item.projectId));
    const assigned = result.tasks.filter((task) => !task.completed);
    const configByGid = new Map(config.projects.map((p) => [p.gid, p]));
    const excluded = new Set(config.excludedStatuses);
    let excludedByStatus = 0;
    const included = assigned.filter((task) => {
      if (!task.status || !excluded.has(task.status)) return true;
      if (task.projects.some(({ gid }) => configByGid.has(gid))) excludedByStatus++;
      return false;
    });
    const candidates = asanaCandidates(included, config, active).filter(
      ({ row }) => !selected || selected.has(row.gid),
    );
    const keysByProject = new Map<string, string[]>();
    for (const { row, held } of candidates) {
      const projectId = !held && row.key ? configByGid.get(row.projectGid)?.projectId : undefined;
      if (!projectId) continue;
      const list = keysByProject.get(projectId) ?? [];
      list.push(row.key!);
      keysByProject.set(projectId, list);
    }
    const loadWork = Effect.forEach(
      activeProjects,
      Effect.fnUntraced(function* (project) {
        const keys = keysByProject.get(project.projectId) ?? [];
        return [
          project.projectId,
          keys.length ? yield* checks.existing(project, keys) : new Map<string, ExistingWork>(),
        ] as const;
      }),
      { concurrency: 4 },
    ).pipe(Effect.map((entries) => new Map(entries)));
    return { assigned, excludedByStatus, candidates, configByGid, loadWork };
  });

  const prepare = Effect.fn("AsanaAutoRun.prepare")(function* (input: AsanaLocalStart) {
    const current = yield* SubscriptionRef.get(state);
    const config = current.config;
    const latest = current.history[0];
    const ids = new Set(input.tasks.map((t) => t.gid));
    const stale = asanaFailure(
      "local.start",
      "The selection changed or is no longer eligible. Scan again before starting.",
    );
    if (
      !config ||
      current.startedAt !== null ||
      latest?.failure !== null ||
      latest.finishedAt !== input.scanAt ||
      input.userGid !== config.userGid ||
      input.workspaceGid !== config.workspaceGid ||
      ids.size !== input.tasks.length
    )
      return yield* stale;
    const { candidates, configByGid, loadWork } = yield* fetchCandidates(config, ids);
    const work = yield* loadWork;
    const taskByGid = new Map(current.tasks.map((t) => [t.gid, t]));
    const candByGid = new Map(candidates.map((c) => [c.row.gid, c]));
    const prepared = yield* Effect.forEach(
      input.tasks,
      Effect.fnUntraced(function* (req) {
        const row = taskByGid.get(req.gid);
        const candidate = candByGid.get(req.gid);
        const mapping = row ? configByGid.get(row.projectGid) : undefined;
        const existing = row?.key ? work.get(req.projectId)?.get(row.key) : undefined;
        const commit = typeof existing === "object" ? existing : undefined;
        const expectedModel = row ? asanaRunModel(config, row.complexity) : undefined;
        if (
          !row?.key ||
          !candidate ||
          candidate.held ||
          !isAsanaLocalRunnable(row) ||
          !Equal.equals(taskSnapshot(row), taskSnapshot(candidate.row)) ||
          mapping?.projectId !== req.projectId ||
          row.modifiedAt !== req.modifiedAt ||
          row.branch !== req.branch ||
          row.complexity !== req.complexity ||
          (expectedModel && !Equal.equals(req.modelSelection, expectedModel)) ||
          !isAsanaBranchName(req.baseRef) ||
          (asanaNeedsBrief(row) && !req.brief.trim()) ||
          !work.has(req.projectId) ||
          typeof existing === "string" ||
          !Equal.equals(commit, row.commit) ||
          Boolean(commit) !== Boolean(row.feedback) ||
          (mapping.staging && (req.baseRef !== "master" || isDeploymentBranch(req.branch)))
        )
          return yield* stale;
        const detail = yield* asana.taskDetail({ taskGid: row.gid, forceRefresh: true });
        const fresh = classifyAsanaTask(candidate, detail, commit, Boolean(row.assessmentModel));
        if (
          detail.task.gid !== row.gid ||
          !Equal.equals(row.feedback, fresh.feedback) ||
          !isAsanaLocalRunnable(fresh) ||
          (fresh.complexity === "unclear" &&
            !req.brief.trim() &&
            row.assessment?.reason !== "model")
        )
          return yield* stale;
        return {
          ...req,
          projectGid: row.projectGid,
          key: row.key,
          name: row.name,
          notes: row.feedback ? row.feedback.excerpt : detail.task.notes,
          stagingBranch: mapping.stagingBranch ?? "staging",
        };
      }),
      { concurrency: 3 },
    );
    yield* asana.verifyWorkspace(config);
    return prepared;
  }, lock.withPermits(1));

  const discover = Effect.fn("AsanaAutoRun.discover")(function* (
    config: AsanaAutoRunConfig,
    previous: ReadonlyArray<AsanaAutoRunTask>,
  ) {
    const { assigned, excludedByStatus, candidates, configByGid, loadWork } =
      yield* fetchCandidates(config);
    const cache = new Map(previous.map((task) => [task.gid, task]));
    const assessmentModel = config.useModel === true ? ASANA_ASSESSMENT_MODEL : null;
    const work = yield* loadWork;
    const tasks = yield* Effect.forEach(
      candidates,
      Effect.fnUntraced(function* (candidate) {
        if (candidate.held) return candidate.held;
        const row = candidate.row;
        const projectId = configByGid.get(row.projectGid)!.projectId;
        const existing = row.key ? work.get(projectId)?.get(row.key) : undefined;
        const commit = typeof existing === "object" ? existing : undefined;
        const old = cache.get(row.gid);
        const unchanged =
          row.modifiedAt &&
          old &&
          Equal.equals(taskSnapshot(old), taskSnapshot(row)) &&
          Equal.equals(old.commit, commit);
        const decide = (task: AsanaAutoRunTask) =>
          applyAsanaDecision(
            task,
            typeof existing === "string"
              ? existing
              : commit && !task.feedback
                ? "commit"
                : undefined,
            unchanged ? old.override : undefined,
          );
        if (
          unchanged &&
          old.assessmentVersion === assessmentVersion &&
          old.assessment &&
          old.assessment.reason !== "modelFailed" &&
          old.assessmentModel === assessmentModel
        )
          return decide(old);
        const detail = yield* asana.taskDetail({ taskGid: row.gid, forceRefresh: true }).pipe(
          Effect.catchTags({
            AsanaServiceError: (e) =>
              e.reason === "not-found" ? Effect.succeed(null) : Effect.fail(e),
          }),
        );
        let assessed = classifyAsanaTask(candidate, detail, commit, Boolean(assessmentModel));
        if (
          assessmentModel &&
          detail &&
          assessed.assessment &&
          assessed.decision !== "manual" &&
          assessed.reason !== "dependency" &&
          (!commit || assessed.feedback)
        ) {
          assessed = withModelAssessment(
            assessed,
            yield* checks.estimate(projectId, detail, commit),
          );
        }
        return decide({ ...assessed, assessmentVersion, assessmentModel });
      }),
      { concurrency: 6 },
    );
    return { assigned: assigned.length, excludedByStatus, tasks };
  });

  const finish = Effect.fn("AsanaAutoRun.finish")(function* (
    config: AsanaAutoRunConfig,
    running: AsanaAutoRunState,
    startedAt: number,
    due?: number,
  ) {
    const connectionChanged = asana.connectionChanges.pipe(
      Stream.drop(1),
      Stream.runHead,
      Effect.andThen(
        Effect.fail(
          new AsanaServiceError({
            operation: "autoRun.scan",
            reason: "unconfigured",
            detail: "The Asana connection changed during the scan.",
          }),
        ),
      ),
    );
    const result = yield* discover(config, running.tasks).pipe(
      Effect.raceFirst(connectionChanged),
      Effect.catchDefect((cause) =>
        Effect.fail(asanaFailure("autoRun.scan", "Asana scan failed.", cause)),
      ),
      Effect.result,
    );
    const finishedAt = yield* Clock.currentTimeMillis;
    const scanned = result._tag === "Success" ? result.success : null;
    const scan: AsanaScan = {
      trigger: due === undefined ? "manual" : "scheduled",
      startedAt,
      finishedAt,
      assigned: scanned?.assigned ?? 0,
      included: scanned?.tasks.length ?? 0,
      excludedByStatus: scanned?.excludedByStatus,
      excludedStatuses: config.excludedStatuses,
      candidates: scanned?.tasks.filter((t) => t.decision === "candidate").length ?? 0,
      failure: result._tag === "Failure" ? result.failure.reason : null,
    };
    const nextConfig =
      scan.failure === "unconfigured" || scan.failure === "unauthorized"
        ? { ...config, enabled: false }
        : config;
    const next: AsanaAutoRunState = {
      config: nextConfig,
      startedAt: null,
      nextScanAt: nextScan(nextConfig, finishedAt, running.nextScanAt ?? undefined),
      history: [scan, ...running.history].slice(0, 20),
      tasks: scanned?.tasks ?? running.tasks,
    };
    yield* lock.withPermits(1)(
      Effect.gen(function* () {
        if ((yield* SubscriptionRef.get(state)) !== running) return;
        yield* persist(next).pipe(
          Effect.catchTags({
            AsanaServiceError: () =>
              SubscriptionRef.set(state, {
                ...next,
                tasks: running.tasks,
                history: [{ ...scan, failure: "failed" as const }, ...running.history].slice(0, 20),
              }),
          }),
        );
      }),
    );
  });

  const start = Effect.fn("AsanaAutoRun.start")(
    function* (due: number | undefined) {
      const current = yield* SubscriptionRef.get(state);
      if (current.startedAt !== null || (due !== undefined && current.nextScanAt !== due)) return;
      const config = current.config;
      if (!config?.projects.length)
        return yield* new AsanaServiceError({
          operation: "autoRun.scan",
          reason: "unconfigured",
          detail: "Choose projects before scanning.",
        });
      const startedAt = yield* Clock.currentTimeMillis;
      const running = { ...current, startedAt };
      yield* SubscriptionRef.set(state, running);
      yield* forkTask(scope, finish(config, running, startedAt, due));
    },
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  yield* forkParked(
    asana.connectionChanges.pipe(
      Stream.drop(1),
      Stream.runForEach(() =>
        lock
          .withPermits(1)(
            Effect.gen(function* () {
              const current = yield* SubscriptionRef.get(state);
              if (
                !current.config?.enabled ||
                current.startedAt !== null ||
                matchesViewer(current.config, yield* asana.status)
              )
                return;
              yield* persist({
                ...current,
                config: { ...current.config, enabled: false },
                nextScanAt: null,
              });
            }),
          )
          .pipe(Effect.ignore({ log: true })),
      ),
    ),
  );

  yield* forkParked(
    SubscriptionRef.changes(state).pipe(
      Stream.map((v) => (v.startedAt === null ? v.nextScanAt : null)),
      Stream.changes,
      Stream.switchMap((due) =>
        due === null
          ? Stream.empty
          : Stream.fromEffect(
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((now) => Effect.sleep(Math.max(0, due - now))),
                Effect.as(due),
              ),
            ),
      ),
      Stream.runForEach((due) => start(due).pipe(Effect.ignore({ log: true }))),
    ),
  );

  return AsanaAutoRun.of({
    changes: viewerStream(asana, state, (v, viewer) =>
      v.config && matchesViewer(v.config, viewer) ? v : empty,
    ),
    config: SubscriptionRef.get(state).pipe(Effect.map((s) => s.config)),
    activity: SubscriptionRef.changes(state).pipe(
      Stream.map((v) => v.startedAt !== null),
      Stream.changes,
    ),
    save,
    override,
    prepare,
    scan: start(undefined),
  });
});

export const layer = Layer.effect(AsanaAutoRun, make);
