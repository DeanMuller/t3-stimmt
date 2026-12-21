import {
  AsanaBatch,
  asanaStagingTarget,
  isAsanaBatchActive,
  type AsanaBatchAction,
  type AsanaBatchTask,
  type AsanaLocalRun,
  type AsanaServiceError,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { forkParked, withoutParentSpan } from "../serverActivation.ts";
import { makeBatchWorktree } from "./AsanaBatchWorktree.ts";
import { makeDelivery, nextDeployment, type DeliveryAction } from "./AsanaDelivery.ts";
import type { makeVerification } from "./AsanaLocalVerification.ts";
import { AsanaService } from "./AsanaService.ts";
import { asanaFailure, makeJsonStore, matchesViewer, viewerStream } from "./asanaShared.ts";

type Problem = NonNullable<AsanaBatch["problem"]>;
type Selection = Extract<AsanaBatchAction, { tasks: unknown }>;
const failure = (detail: string) => asanaFailure("local.batch", detail);

export function batchSelection(input: Selection, runs: readonly AsanaLocalRun[]) {
  if (input.action === "check" && input.tasks.length !== 1) return null;
  const byThread = new Map(runs.map((r) => [r.threadId, r]));
  const items: AsanaLocalRun[] = [];
  for (const task of input.tasks) {
    const run = byThread.get(task.threadId);
    if (
      !run?.evidence ||
      !run.fileCount ||
      run.updatedAt !== task.updatedAt ||
      run.userGid !== input.userGid ||
      run.workspaceGid !== input.workspaceGid ||
      (run.status !== "approved" && !(input.action === "check" && run.status === "review")) ||
      (input.action === "test" && (!run.site || !run.evidence.flow)) ||
      items.some(
        (o) =>
          o.gid === run.gid ||
          o.key === run.key ||
          o.branch === run.branch ||
          o.projectId !== run.projectId ||
          o.site?.kind !== run.site?.kind ||
          (o.stagingBranch ?? "staging") !== (run.stagingBranch ?? "staging"),
      )
    )
      return null;
    items.push(run);
  }
  return items.length ? items : null;
}

export const makeBatches = Effect.fn("AsanaLocalRuns.makeBatches")(function* (
  verify: Effect.Success<typeof makeVerification>,
  current: Effect.Effect<readonly AsanaLocalRun[]>,
  invalidate: (run: AsanaLocalRun) => Effect.Effect<unknown, AsanaServiceError>,
) {
  const asana = yield* AsanaService;
  const projects = yield* ProjectStoreV2;
  const git = yield* makeBatchWorktree;
  const scope = yield* Effect.scope;
  const {
    ref: state,
    lock,
    save,
    corruptError,
  } = yield* makeJsonStore({
    fileName: "asana-local-batches.json",
    schema: Schema.Array(AsanaBatch),
    fallback: [] as readonly AsanaBatch[],
    operation: "local.batch",
    saveError: "Could not save the local batch report.",
    failOnCorrupt: "Could not read the batch history. The saved file was left intact.",
  });
  const jobs = new Map<string, Fiber.Fiber<void>>();

  const update = Effect.fn("AsanaLocalRuns.updateBatch")(function* (
    id: string,
    patch: Partial<AsanaBatch>,
    index?: number,
    task?: Partial<AsanaBatchTask>,
  ) {
    const rows = yield* SubscriptionRef.get(state);
    const prev = rows.find((r) => r.id === id);
    if (!prev) return yield* failure("The batch is no longer available.");
    const updated: AsanaBatch = {
      ...prev,
      ...patch,
      tasks:
        index === undefined
          ? prev.tasks
          : prev.tasks.map((item, i) => (i === index ? { ...item, ...task } : item)),
    };
    const replace = (v: AsanaBatch) => rows.map((r) => (r === prev ? v : r));
    if (isAsanaBatchActive(updated)) return yield* save(replace(updated));
    yield* save(replace(updated)).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* Effect.logError(error);
          const blocked = { status: "blocked", problem: "interrupted" } as const;
          yield* SubscriptionRef.set(
            state,
            replace(
              updated.deployment
                ? { ...updated, deployment: { ...updated.deployment, ...blocked, task: undefined } }
                : { ...updated, ...blocked },
            ),
          );
        }),
      ),
    );
    // Retire this job while the same lock still excludes the next action on this batch.
    jobs.delete(id);
  }, lock.withPermits(1));

  const rootFor = Effect.fnUntraced(
    function* (batch: AsanaBatch) {
      const p = yield* projects.get(batch.projectId);
      return Option.isSome(p) && !p.value.archivedAt ? p.value.workspaceRoot : null;
    },
    Effect.orElseSucceed(() => null),
  );

  const delivery = yield* makeDelivery(verify, git, current, update);

  const deliver = Effect.fn("AsanaLocalRuns.deliver")(
    function* (input: DeliveryAction) {
      const rows = yield* SubscriptionRef.get(state);
      const batch = rows.find(
        (r) =>
          r.id === input.id && r.workspaceGid === input.workspaceGid && r.userGid === input.userGid,
      );
      const deployment = batch && nextDeployment(batch, input);
      if (
        !batch ||
        !deployment ||
        !Equal.equals(asanaStagingTarget(yield* delivery.config, batch), input.target) ||
        batch.mode !== "test" ||
        batch.status !== "passed" ||
        rows.some((r) => r.projectId === batch.projectId && isAsanaBatchActive(r))
      )
        return yield* failure("Check the current batch, deployment and approvals.");
      yield* save(rows.map((r) => (r === batch ? { ...r, deployment } : r)));
      jobs.set(
        batch.id,
        yield* delivery
          .execute(batch, deployment, rootFor)
          .pipe(withoutParentSpan, Effect.forkIn(scope, { uninterruptible: false })),
      );
    },
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  const finish = Effect.fn("AsanaLocalRuns.finishBatch")(function* (
    batch: AsanaBatch,
    root: string | null,
    problem?: Problem,
    stopped = false,
    cleanSite = false,
  ) {
    if (cleanSite && !(yield* verify.cleanupSite(batch.id))) problem = "cleanup";
    if (root && !(yield* git.remove(root, batch.id))) problem = "cleanup";
    yield* update(batch.id, {
      status: problem ? "blocked" : stopped ? "stopped" : "passed",
      problem,
      finishedAt: yield* Clock.currentTimeMillis,
    });
  });

  const execute = Effect.fn("AsanaLocalRuns.executeBatch")(function* (
    batch: AsanaBatch,
    runs: readonly AsanaLocalRun[],
  ) {
    const id = batch.id;
    let root: string | null = null;
    let usingSite = false;
    const run = Effect.gen(function* () {
      root = yield* rootFor(batch);
      if (!root) return yield* Effect.fail("workspace" as const);
      const base = yield* git.resolve(root, batch.stagingBranch);
      yield* update(id, base);
      const tree = yield* git.create(root, id, base.baseSha);
      const checkSource = Effect.fnUntraced(function* (
        item: AsanaLocalRun,
        index: number,
        withPatch: boolean,
      ) {
        const [snapshot, activeRuns, hasShots] = yield* Effect.all(
          [
            verify.snapshot(item, withPatch),
            current,
            item.evidence ? verify.hasScreenshots(item.evidence) : Effect.succeed(false),
          ],
          { concurrency: 3 },
        );
        const stillSelected = activeRuns.includes(item);
        if (
          !stillSelected ||
          !snapshot ||
          !item.evidence ||
          snapshot.revision !== item.evidence.revision ||
          !hasShots
        ) {
          yield* update(id, {}, index, { status: "changed" });
          if (stillSelected) yield* invalidate(item).pipe(Effect.ignore());
          return yield* Effect.fail("changed" as const);
        }
        return snapshot;
      });
      let treeSha = "";
      for (const [index, item] of runs.entries()) {
        const snapshot = yield* checkSource(item, index, true);
        if (!snapshot.patch || !(yield* git.related(root, snapshot.cwd)))
          return yield* Effect.fail("workspace" as const);
        const result = yield* git
          .apply(tree, snapshot.patch, treeSha || undefined)
          .pipe(Effect.tapError(() => update(id, {}, index, { status: "failed" })));
        if (!result.treeSha) {
          yield* update(id, {}, index, { status: "conflict", conflicts: result.conflicts });
          return yield* Effect.fail("conflict" as const);
        }
        treeSha = result.treeSha;
        yield* update(id, {}, index, { status: "applied" });
      }
      yield* update(id, { treeSha, status: batch.mode === "test" ? "building" : "preparing" });
      let failed = false;
      if (batch.mode === "test") {
        if (!(yield* git.intact(tree, treeSha))) return yield* Effect.fail("changed" as const);
        const checks = batch.tasks.flatMap((t) => (t.site ? [t.site] : []));
        if (checks.length !== runs.length) return yield* Effect.fail("setup" as const);
        usingSite = true;
        const results = yield* verify.site(
          id,
          batch.projectId,
          tree,
          checks,
          (index, proof, failedCheck) =>
            update(
              id,
              { status: "checking" },
              index,
              proof === undefined
                ? { status: "checking" }
                : typeof proof === "string"
                  ? { status: "failed", failedCheck }
                  : { status: "passed", evidence: { ...proof, revision: treeSha } },
            ),
        );
        usingSite = false;
        if (typeof results === "string") return yield* Effect.fail(results);
        failed = results.length !== runs.length || results.some((p) => typeof p === "string");
      }
      yield* Effect.forEach(runs, (item, index) => checkSource(item, index, false), {
        concurrency: 4,
      });
      const [latestBase, isIntact] = yield* Effect.all(
        [git.resolve(root, batch.stagingBranch), git.intact(tree, treeSha)],
        { concurrency: 2 },
      );
      if (latestBase.baseSha !== base.baseSha) return yield* Effect.fail("moved" as const);
      if (!isIntact) return yield* Effect.fail("changed" as const);
      if (failed) return yield* Effect.fail("functional" as const);
    });
    yield* run.pipe(
      Effect.onExit((exit) => {
        const stopped = Exit.hasInterrupts(exit);
        const error = Option.getOrUndefined(Exit.findErrorOption(exit));
        const problem =
          typeof error === "string"
            ? error
            : Exit.isFailure(exit) && !stopped
              ? "workspace"
              : undefined;
        return finish(batch, root, problem, stopped, usingSite).pipe(Effect.ignore({ log: true }));
      }),
      Effect.ignore(),
    );
  });

  const start = Effect.fn("AsanaLocalRuns.startBatch")(
    function* (input: Selection) {
      const runs = batchSelection(input, yield* current);
      const first = runs?.[0];
      if (!runs || !first)
        return yield* failure(
          "Check the selected tasks, approvals, site checks and target branch.",
        );
      const rows = yield* SubscriptionRef.get(state);
      if (rows.some((r) => r.projectId === first.projectId && isAsanaBatchActive(r)))
        return yield* failure("A batch is already running for this project.");
      const batch: AsanaBatch = {
        userGid: input.userGid,
        workspaceGid: input.workspaceGid,
        id: yield* randomUuidV4,
        projectId: first.projectId,
        mode: input.action,
        stagingBranch: first.stagingBranch ?? "staging",
        status: "preparing",
        startedAt: yield* Clock.currentTimeMillis,
        tasks: runs.map((item) => ({
          threadId: item.threadId,
          approvedAt: item.updatedAt,
          projectGid: item.projectGid,
          key: item.key,
          name: item.name,
          branch: item.branch,
          revision: item.evidence!.revision,
          files: item.files,
          fileCount: item.fileCount,
          site:
            item.site && item.evidence?.flow
              ? { ...item.site, path: item.evidence.flow.path.slice(1) }
              : item.site,
          status: "pending",
          conflicts: [],
        })),
      };
      const keep = rows.filter((r, i) => i < 19 || isAsanaBatchActive(r));
      yield* save([batch, ...keep]);
      jobs.set(
        batch.id,
        yield* execute(batch, runs).pipe(
          withoutParentSpan,
          Effect.forkIn(scope, { uninterruptible: false }),
        ),
      );
      const keepSet = new Set(keep);
      for (const row of rows)
        if (!keepSet.has(row))
          for (const task of row.tasks) {
            if (task.evidence) yield* verify.discard(task.evidence.desktop);
            if (task.stagingEvidence) yield* verify.discard(task.stagingEvidence.desktop);
          }
    },
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  const action = Effect.fn("AsanaLocalRuns.batchAction")(function* (input: AsanaBatchAction) {
    if (corruptError) return yield* corruptError;
    yield* asana.verifyWorkspace(input);
    if ("target" in input) return yield* deliver(input);
    if (input.action !== "stop") return yield* start(input);
    const row = (yield* SubscriptionRef.get(state)).find(
      (item) =>
        item.id === input.id &&
        item.userGid === input.userGid &&
        item.workspaceGid === input.workspaceGid,
    );
    const job = jobs.get(input.id);
    if (!row || !isAsanaBatchActive(row) || !job)
      return yield* failure("This batch is no longer running.");
    yield* Fiber.interrupt(job);
  });

  for (const batch of yield* SubscriptionRef.get(state)) {
    if (isAsanaBatchActive(batch))
      yield* forkParked(
        Effect.gen(function* () {
          const root = yield* rootFor(batch);
          if (batch.deployment) {
            const ok = root && (yield* git.remove(root, batch.id));
            return yield* update(batch.id, {
              deployment: {
                ...batch.deployment,
                status: "blocked",
                task: undefined,
                problem: ok ? "interrupted" : "cleanup",
              },
            });
          }
          yield* finish(
            batch,
            root,
            root ? "interrupted" : "cleanup",
            false,
            batch.status === "checking" || batch.status === "building",
          );
        }).pipe(Effect.ignore({ log: true })),
      );
  }

  return {
    action,
    changes: corruptError
      ? Stream.fail(corruptError)
      : viewerStream(asana, state, (rows, viewer) => rows.filter((r) => matchesViewer(r, viewer))),
    activity: SubscriptionRef.changes(state).pipe(
      Stream.map((rows) => rows.filter(isAsanaBatchActive).length),
      Stream.changes,
    ),
  };
});
