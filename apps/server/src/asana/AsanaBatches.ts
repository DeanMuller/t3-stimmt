import {
  ASANA_BATCH_HISTORY_LIMIT,
  AsanaBatch,
  asanaStagingTarget,
  isAsanaBatchActive,
  isAsanaBranchName,
  sameStagingTarget,
  type AsanaBatchAction,
  type AsanaBatchReport,
  type AsanaBatchTask,
  type AsanaDeployment,
  type AsanaLocalRun,
  type AsanaServiceError,
} from "@t3tools/contracts/asana";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProcessRunner } from "../processRunner.ts";
import { forkParked } from "../serverActivation.ts";
import { AsanaAutoRun } from "./AsanaAutoRun.ts";
import type { makeVerification } from "./AsanaLocalVerification.ts";
import { AsanaService } from "./AsanaService.ts";
import { makeStagingHost } from "./AsanaStagingHost.ts";
import {
  asanaFailure,
  causeProblem,
  forkTask,
  makeJsonStore,
  matchesViewer,
  runGitCommand,
  viewerStream,
} from "./asanaShared.ts";

type Problem = NonNullable<AsanaBatch["problem"]>;
type DeployProblem = NonNullable<AsanaDeployment["problem"]>;
type Selection = Extract<AsanaBatchAction, { tasks: unknown }>;
type DeliveryAction = Extract<AsanaBatchAction, { target: unknown }>;
type ArchiveAction = Extract<AsanaBatchAction, { action: "archive" | "restore" }>;
type Update = (
  id: string,
  patch: Partial<AsanaBatch>,
  index?: number,
  task?: Partial<AsanaBatchTask>,
) => Effect.Effect<void, AsanaServiceError>;

const failure = (detail: string) => asanaFailure("local.batch", detail);
const SAFE_ARGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "submodule.recurse=false",
  "-c",
  "rerere.enabled=false",
];
const SAFE_ENV = { GIT_ALLOW_PROTOCOL: "", GIT_LFS_SKIP_SMUDGE: "1" };

export const makeBatchWorktree = Effect.gen(function* () {
  const process = yield* ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = (cwd: string, args: string[], stdin?: string, allowFailure = false) =>
    runGitCommand(process, {
      cwd,
      args: [...SAFE_ARGS, ...args],
      env: SAFE_ENV,
      timeout: "2 minutes",
      maxOutputBytes: 512_000,
      stdin,
      allowFailure,
      onError: () => "integrate" as const,
    });
  const treeHash = (tree: string) =>
    git(tree, ["write-tree"]).pipe(Effect.map((r) => r.stdout.trim()));

  const resolve = Effect.fn("AsanaBatchWorktree.resolve")(function* (root: string, branch: string) {
    if (!isAsanaBranchName(branch)) return yield* Effect.fail("target" as const);
    const [remote, local] = ["refs/remotes/origin/" + branch, "refs/heads/" + branch];
    const out = (yield* git(root, [
      "for-each-ref",
      "--format=%(refname)\t%(objecttype)\t%(objectname)",
      remote,
      local,
    ]).pipe(Effect.mapError(() => "target" as const))).stdout;
    let localSha: string | undefined;
    for (const line of out.split("\n")) {
      const [ref, type, sha] = line.split("\t");
      if (type !== "commit" || !sha) continue;
      if (ref === remote) return { baseRef: "origin/" + branch, baseSha: sha };
      if (ref === local) localSha = sha;
    }
    return localSha
      ? { baseRef: branch, baseSha: localSha }
      : yield* Effect.fail("target" as const);
  });

  const related = Effect.fn("AsanaBatchWorktree.related")(
    function* (root: string, cwd: string) {
      const [common, realRoot] = yield* Effect.all(
        [
          git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).pipe(
            Effect.map((r) => r.stdout.trim()),
          ),
          fs.realPath(root),
        ],
        { concurrency: 2 },
      );
      return common === path.join(realRoot, ".git");
    },
    Effect.orElseSucceed(() => false),
  );

  const location = Effect.fnUntraced(function* (root: string, id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) return yield* Effect.fail("integrate" as const);
    const dir = path.join(path.dirname(yield* fs.realPath(root)), ".t3-asana-batch-" + id);
    return { dir, tree: path.join(dir, "worktree"), marker: path.join(dir, "owner") };
  });

  const create = Effect.fn("AsanaBatchWorktree.create")(
    function* (root: string, id: string, sha: string) {
      const { dir, tree, marker } = yield* location(root, id);
      yield* fs.makeDirectory(dir, { mode: 0o700 });
      yield* fs.writeFileString(marker, id);
      yield* git(root, ["worktree", "add", "--quiet", "--detach", tree, sha]);
      return tree;
    },
    Effect.mapError(() => "integrate" as const),
    Effect.uninterruptible,
  );

  const remove = Effect.fn("AsanaBatchWorktree.remove")(
    function* (root: string, id: string) {
      const { dir, tree, marker } = yield* location(root, id);
      if (!(yield* fs.exists(dir))) return true;
      if ((yield* fs.readFileString(marker)) !== id) return false;
      if (yield* fs.exists(tree)) {
        const [isRelated, headSym] = yield* Effect.all(
          [related(root, tree), git(tree, ["symbolic-ref", "-q", "HEAD"], undefined, true)],
          { concurrency: 2 },
        );
        if (!isRelated || headSym.code !== 1) return false;
        yield* git(root, ["worktree", "remove", "--force", tree]);
      }
      yield* fs.remove(dir, { recursive: true });
      return true;
    },
    Effect.orElseSucceed(() => false),
  );

  // The site is copied from disk, while write-tree only covers the index.
  const intact = Effect.fn("AsanaBatchWorktree.intact")(function* (tree: string, expected: string) {
    const [hash, diffFiles, untracked] = yield* Effect.all(
      [
        treeHash(tree),
        git(tree, ["diff-files", "--quiet", "--"], undefined, true),
        git(tree, ["ls-files", "--others", "-z"]),
      ],
      { concurrency: 3 },
    );
    return hash === expected && diffFiles.code === 0 && !untracked.stdout;
  });

  const apply = Effect.fn("AsanaBatchWorktree.apply")(function* (
    tree: string,
    patch: string,
    previousTreeSha?: string,
  ) {
    const previous = previousTreeSha ?? (yield* treeHash(tree));
    const result = yield* git(
      tree,
      ["apply", "--index", "--3way", "--whitespace=nowarn", "-"],
      patch,
      true,
    );
    if (result.code !== 0) {
      const conflicts = (yield* git(tree, ["diff", "--name-only", "--diff-filter=U", "-z"])).stdout
        .split("\0")
        .filter(Boolean);
      return conflicts.length ? { conflicts } : yield* Effect.fail("integrate" as const);
    }
    const hash = yield* treeHash(tree);
    return hash === previous
      ? yield* Effect.fail("integrate" as const)
      : { conflicts: [], treeSha: hash };
  });

  return { resolve, related, create, remove, apply, intact };
});

export function approvalKey(
  batch: Pick<AsanaBatch, "userGid" | "workspaceGid">,
  threadId: string,
  approvedAt: number,
) {
  return [batch.userGid, batch.workspaceGid, threadId, approvedAt].join("\0");
}
const fullyArchived = (b: AsanaBatch) => b.tasks.every((t) => t.archivedAt !== undefined);
const archivedAt = (b: AsanaBatch) => Math.max(...b.tasks.map((t) => t.archivedAt ?? 0));
const recentArchive = (rows: readonly AsanaBatch[]) =>
  rows.filter(fullyArchived).sort((a, b) => archivedAt(b) - archivedAt(a));

// Promotion changes retention, never the chronological order used to supersede older checks.
export function retainBatchReports(
  rows: readonly AsanaBatch[],
  viewer: Pick<AsanaBatch, "userGid" | "workspaceGid">,
) {
  const owned = (b: AsanaBatch) =>
    b.userGid === viewer.userGid && b.workspaceGid === viewer.workspaceGid;
  const reports = rows.filter(owned);
  const working = new Set(
    reports
      .filter((b) => !fullyArchived(b))
      .sort((a, b) => (b.restoredAt ?? b.startedAt) - (a.restoredAt ?? a.startedAt))
      .slice(0, ASANA_BATCH_HISTORY_LIMIT),
  );
  const archive = new Set(
    recentArchive(reports.filter((b) => !b.evidenceExpired)).slice(0, ASANA_BATCH_HISTORY_LIMIT),
  );
  const retained: AsanaBatch[] = [];
  for (const b of rows) {
    if (!owned(b) || working.has(b) || archive.has(b) || isAsanaBatchActive(b)) {
      retained.push(b);
      continue;
    }
    const archived = b.tasks.filter((t) => t.archivedAt !== undefined);
    if (!archived.length) continue;
    if (b.evidenceExpired && archived.length === b.tasks.length) {
      retained.push(b);
      continue;
    }
    retained.push({
      ...b,
      evidenceExpired: true,
      tasks: archived.map((t) => ({
        ...t,
        files: [],
        evidence: undefined,
        stagingEvidence: undefined,
        conflicts: [],
      })),
    });
  }
  return retained;
}

export function batchWindow(
  rows: readonly AsanaBatch[],
  archiveOffset?: number,
): AsanaBatchReport[] {
  const archive = recentArchive(rows);
  if (archiveOffset !== undefined) {
    const start = ASANA_BATCH_HISTORY_LIMIT + archiveOffset;
    return archive.slice(start, start + ASANA_BATCH_HISTORY_LIMIT + 1);
  }
  const hidden = new Set(archive.slice(ASANA_BATCH_HISTORY_LIMIT));
  const seen = new Set<string>();
  const result: AsanaBatchReport[] = [];
  let olderArchivedTasks = 0;
  for (const b of rows) {
    const target = b.projectId + "\0" + b.stagingBranch;
    const superseded = b.mode === "test" && seen.has(target);
    if (b.mode === "test") seen.add(target);
    if (hidden.has(b)) olderArchivedTasks += b.tasks.length;
    else result.push(superseded ? { ...b, superseded } : b);
  }
  if (olderArchivedTasks && result[0]) result[0] = { ...result[0], olderArchivedTasks };
  return result;
}

export function changeDeliveryArchive(
  batch: AsanaBatch,
  input: ArchiveAction,
  now: number,
): AsanaBatch | undefined {
  const stage = batch.deployment;
  const task = batch.tasks.find((t) => t.threadId === input.threadId);
  if (
    batch.id !== input.id ||
    batch.workspaceGid !== input.workspaceGid ||
    batch.userGid !== input.userGid ||
    !stage?.verifiedAt ||
    isAsanaBatchActive(batch) ||
    stage.version !== input.version ||
    !task ||
    (task.archivedAt !== undefined) === (input.action === "archive")
  )
    return;
  return {
    ...batch,
    ...(input.action === "restore" ? { restoredAt: now } : {}),
    deployment: { ...stage, version: stage.version + 1 },
    tasks: batch.tasks.map((t) =>
      t === task ? { ...t, archivedAt: input.action === "archive" ? now : undefined } : t,
    ),
  };
}

export function nextDeployment(
  batch: AsanaBatch,
  input: DeliveryAction,
): AsanaDeployment | undefined {
  const last = batch.deployment;
  if (
    batch.evidenceExpired ||
    input.version !== (last?.version ?? 0) ||
    (last?.commit && !sameStagingTarget(last.target, input.target)) ||
    (input.action === "deploy" && last?.commit) ||
    (input.action === "retry" && (!last?.commit || last.verifiedAt)) ||
    (input.action === "pr" &&
      (!last?.verifiedAt ||
        !last.commit ||
        !batch.tasks.some(
          (t) => t.threadId === input.threadId && !t.prNumber && t.archivedAt === undefined,
        )))
  )
    return;
  return {
    target: input.target,
    version: input.version + 1,
    commit: last?.commit,
    status: input.action === "pr" ? "opening" : "preparing",
    task: input.action === "pr" ? input.threadId : undefined,
    verifiedAt: last?.verifiedAt,
  };
}

export const makeDelivery = Effect.fn("AsanaDelivery.make")(function* (
  verify: Effect.Success<typeof makeVerification>,
  git: Effect.Success<typeof makeBatchWorktree>,
  current: Effect.Effect<readonly AsanaLocalRun[]>,
  update: Update,
) {
  const scans = yield* AsanaAutoRun;
  const host = yield* makeStagingHost;

  const execute = Effect.fn("AsanaDelivery.execute")(function* (
    batch: AsanaBatch,
    initial: AsanaDeployment,
    rootFor: (b: AsanaBatch) => Effect.Effect<string | null>,
  ) {
    let deployment = initial;
    const { target } = initial;
    const save = Effect.fnUntraced(function* (
      patch: Partial<AsanaDeployment>,
      index?: number,
      task?: Partial<AsanaBatchTask>,
    ) {
      deployment = { ...deployment, ...patch };
      yield* update(batch.id, { deployment }, index, task);
    }, Effect.uninterruptible);

    const configuration = Effect.fnUntraced(function* () {
      if (!Equal.equals(asanaStagingTarget(yield* scans.config, batch), target))
        return yield* Effect.fail("configuration" as const);
    });

    const perform = Effect.gen(function* () {
      yield* configuration();
      const root = yield* rootFor(batch);
      if (!root || !batch.treeSha || !batch.baseSha)
        return yield* Effect.fail("repository" as const);
      const repo = host.bind(root, target);
      const branch = batch.stagingBranch;

      const approved = Effect.fnUntraced(function* () {
        yield* configuration();
        if ((yield* rootFor(batch)) !== root) return yield* Effect.fail("repository" as const);
        const runs = yield* current;
        const byThread = new Map(runs.map((r) => [r.threadId, r]));
        const snapshots = yield* Effect.forEach(
          batch.tasks,
          Effect.fnUntraced(function* (task) {
            const run = byThread.get(task.threadId);
            if (
              !run?.evidence ||
              !task.evidence ||
              run.userGid !== batch.userGid ||
              run.workspaceGid !== batch.workspaceGid ||
              run.status !== "approved" ||
              run.updatedAt !== task.approvedAt ||
              run.projectId !== batch.projectId ||
              run.branch !== task.branch ||
              (run.stagingBranch ?? "staging") !== branch ||
              run.evidence.revision !== task.revision
            )
              return yield* Effect.fail("changed" as const);
            const [source, runShots, taskShots] = yield* Effect.all(
              [
                verify.snapshot(run, true),
                verify.hasScreenshots(run.evidence),
                verify.hasScreenshots(task.evidence),
              ],
              { concurrency: 3 },
            );
            if (
              !source?.patch ||
              source.revision !== task.revision ||
              !runShots ||
              !taskShots ||
              !(yield* git.related(root, source.cwd))
            )
              return yield* Effect.fail("changed" as const);
            return { task, run, patch: source.patch, head: source.head };
          }),
          { concurrency: 4 },
        );
        const latest = yield* current;
        if (latest !== runs) {
          const latestSet = new Set(latest);
          if (snapshots.some(({ run }) => !latestSet.has(run)))
            return yield* Effect.fail("changed" as const);
        }
        return snapshots;
      });

      const assemble = Effect.fnUntraced(function* (base: string, patches: readonly string[]) {
        let removed = false;
        const result = yield* Effect.gen(function* () {
          const tree = yield* git.create(root, batch.id, base);
          let hash = "";
          for (const patch of patches) {
            const applied = yield* git.apply(tree, patch, hash || undefined);
            if (!applied.treeSha) return yield* Effect.fail("changed" as const);
            hash = applied.treeSha;
          }
          return hash && (yield* git.intact(tree, hash))
            ? hash
            : yield* Effect.fail("changed" as const);
        }).pipe(
          Effect.mapError(() => "changed" as const),
          Effect.ensuring(
            git.remove(root, batch.id).pipe(
              Effect.map((ok) => {
                removed = ok;
              }),
            ),
          ),
        );
        return removed ? result : yield* Effect.fail("cleanup" as const);
      });

      const confirm = Effect.fnUntraced(function* (id: string) {
        if ((yield* repo.tip(branch)) !== id) return yield* Effect.fail("moved" as const);
        const { current: live, access } = yield* repo.revision();
        return live === id ? access : yield* Effect.fail("revision" as const);
      });

      const sources = yield* approved();
      if (initial.task) {
        const index = sources.findIndex((s) => s.task.threadId === initial.task);
        const source = sources[index];
        const staged = initial.commit;
        if (
          !source ||
          !staged ||
          !initial.verifiedAt ||
          !source.task.branch.includes(source.task.key)
        )
          return yield* Effect.fail("branch" as const);
        const shotsOk = yield* Effect.forEach(
          batch.tasks,
          (t) =>
            t.stagingEvidence?.revision === staged
              ? verify.hasScreenshots(t.stagingEvidence)
              : Effect.succeed(false),
          { concurrency: "unbounded" },
        );
        if (!shotsOk.every(Boolean)) return yield* Effect.fail("changed" as const);
        yield* confirm(staged);
        if (!(yield* repo.workflow(branch, staged))) return yield* Effect.fail("workflow" as const);
        const { task } = source;
        const [base, remote] = yield* Effect.all(
          [repo.master([source.head]), repo.tip(task.branch)],
          { concurrency: 2 },
        );
        if (remote && remote !== task.prCommit) return yield* Effect.fail("branch" as const);
        let head = remote;
        if (!head) {
          const tree = yield* assemble(base, [source.patch]);
          head = yield* repo.commit(
            tree,
            base,
            `${task.key} · ${task.name.replace(/\s+/g, " ").slice(0, 160)}`,
          );
          yield* repo.push(
            task.branch,
            head,
            approved().pipe(Effect.andThen(save({}, index, { prCommit: head }))),
          );
        }
        yield* confirm(staged);
        yield* approved();
        return yield* save({ status: "verified", task: undefined }, index, {
          prNumber: yield* repo.pullRequest(task, head, staged),
        });
      }

      let commit = initial.commit;
      if (!commit) {
        yield* repo.master(sources.map((s) => s.head));
        yield* confirm(batch.baseSha);
        yield* repo.workflow(branch);
        if (
          (yield* assemble(
            batch.baseSha,
            sources.map((s) => s.patch),
          )) !== batch.treeSha
        )
          return yield* Effect.fail("changed" as const);
        commit = yield* repo.commit(
          batch.treeSha,
          batch.baseSha,
          "Stage " + batch.tasks.map((t) => t.key).join(", "),
        );
        yield* repo.push(
          branch,
          commit,
          approved().pipe(Effect.andThen(save({ status: "pushing", commit }))),
          batch.baseSha,
        );
      }

      yield* save({ status: "waiting" });
      const deadline = (yield* Clock.currentTimeMillis) + 15 * 60 * 1000;
      let tracked = false;
      for (;;) {
        yield* configuration();
        const tip = yield* repo.tip(branch);
        if (tip === batch.baseSha && !tracked) {
          // A stopped or failed push may never have reached the remote. Require a new confirmation.
          yield* save({ commit: undefined });
          return yield* Effect.fail("push" as const);
        }
        if (tip !== commit) return yield* Effect.fail("moved" as const);
        if (!tracked) {
          yield* repo.track(branch, commit, batch.baseSha);
          tracked = true;
        }
        if (yield* repo.workflow(branch, commit)) {
          const res = yield* repo.revision().pipe(
            Effect.catchIf(
              (e) => e === "revision",
              () => Effect.succeed(null),
            ),
          );
          if (res?.current === commit) break;
        }
        if ((yield* Clock.currentTimeMillis) >= deadline)
          return yield* Effect.fail("timeout" as const);
        yield* Effect.sleep("10 seconds");
      }

      const access = yield* confirm(commit);
      let failed = false;
      for (const [index, task] of batch.tasks.entries()) {
        yield* configuration();
        if (!task.site) return yield* Effect.fail("configuration" as const);
        yield* save({ status: "checking", task: task.threadId }, index, {
          stagingFailure: undefined,
          stagingEvidence: undefined,
        });
        if (task.stagingEvidence) yield* verify.discard(task.stagingEvidence.desktop);
        const { proof, failedCheck } = yield* verify.staging(
          task.site,
          access,
          task.evidence?.flow?.unavailablePath ?? "",
        );
        if (typeof proof === "string") failed = true;
        yield* save(
          {},
          index,
          typeof proof === "string"
            ? { stagingFailure: failedCheck ?? { device: "desktop", step: "page" } }
            : { stagingEvidence: { ...proof, revision: commit } },
        );
      }
      if (failed) return yield* Effect.fail("functional" as const);
      yield* confirm(commit);
      yield* approved();
      yield* save({
        status: "verified",
        verifiedAt: yield* Clock.currentTimeMillis,
        task: undefined,
      });
    });

    yield* perform.pipe(
      Effect.onError((cause) =>
        Effect.gen(function* () {
          const { stopped, problem } = causeProblem<DeployProblem>(cause, "interrupted");
          const root = yield* rootFor(batch);
          const cleaned = !root || (yield* git.remove(root, batch.id));
          yield* save({
            status: stopped ? "stopped" : "blocked",
            problem: cleaned ? problem : "cleanup",
            task: undefined,
          });
        }).pipe(Effect.ignore({ log: true })),
      ),
      Effect.ignore(),
    );
  });

  return { execute, config: scans.config };
});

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
  // Older reports relied on the local run for the Asana link. Preserve it before that run expires.
  const history = yield* SubscriptionRef.get(state);
  const runsByThread = new Map((yield* current).map((r) => [r.threadId, r]));
  let migrated = false;
  const linked = history.map((batch) => ({
    ...batch,
    tasks: batch.tasks.map((task) => {
      const run = runsByThread.get(task.threadId);
      if (
        task.gid ||
        !run ||
        run.userGid !== batch.userGid ||
        run.workspaceGid !== batch.workspaceGid
      )
        return task;
      migrated = true;
      return { ...task, gid: run.gid };
    }),
  }));
  if (migrated) yield* save(linked).pipe(Effect.ignore({ log: true }));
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
      jobs.set(batch.id, yield* forkTask(scope, delivery.execute(batch, deployment, rootFor)));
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
      const loadSource = (item: AsanaLocalRun, withPatch: boolean) =>
        Effect.all(
          [
            verify.snapshot(item, withPatch),
            item.evidence ? verify.hasScreenshots(item.evidence) : Effect.succeed(false),
          ],
          { concurrency: 2 },
        );
      const assertSource = Effect.fnUntraced(function* (
        item: AsanaLocalRun,
        index: number,
        snapshot: Effect.Success<ReturnType<typeof verify.snapshot>>,
        hasShots: boolean,
      ) {
        const stillSelected = (yield* current).includes(item);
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
      // Pre-snapshot task worktrees concurrently while applying patches sequentially in order.
      const preloaded = yield* Effect.forEach(runs, (item) => loadSource(item, true), {
        concurrency: 4,
      });
      let treeSha = "";
      for (const [index, item] of runs.entries()) {
        const [rawSnapshot, hasShots] = preloaded[index]!;
        const snapshot = yield* assertSource(item, index, rawSnapshot, hasShots);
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
      yield* Effect.forEach(
        runs,
        Effect.fnUntraced(function* (item, index) {
          const [snap, shots] = yield* loadSource(item, false);
          yield* assertSource(item, index, snap, shots);
        }),
        { concurrency: 4 },
      );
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
        const { stopped, problem } = Exit.isFailure(exit)
          ? causeProblem<Problem>(exit.cause, "workspace")
          : { stopped: false, problem: undefined };
        return finish(batch, root, problem, stopped, usingSite).pipe(Effect.ignore({ log: true }));
      }),
      Effect.ignore(),
    );
  });

  const saveHistory = Effect.fn("AsanaLocalRuns.saveHistory")(function* (
    rows: readonly AsanaBatch[],
    viewer: Selection | ArchiveAction,
  ) {
    const next = retainBatchReports(rows, viewer);
    const kept = new Set(next);
    yield* save(next);
    for (const row of rows) {
      if (kept.has(row) || row.evidenceExpired) continue;
      for (const task of row.tasks) {
        if (task.evidence) yield* verify.discard(task.evidence.desktop);
        if (task.stagingEvidence) yield* verify.discard(task.stagingEvidence.desktop);
      }
    }
  }, Effect.uninterruptible);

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
          gid: item.gid,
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
      yield* saveHistory([batch, ...rows], input);
      jobs.set(batch.id, yield* forkTask(scope, execute(batch, runs)));
    },
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  const setArchived = Effect.fn("AsanaLocalRuns.setArchived")(function* (input: ArchiveAction) {
    const rows = yield* SubscriptionRef.get(state);
    const batch = rows.find((b) => b.id === input.id);
    const next = batch && changeDeliveryArchive(batch, input, yield* Clock.currentTimeMillis);
    if (!next) return yield* failure("Check the current delivery and task, then try again.");
    yield* saveHistory(
      rows.map((row) => (row === batch ? next : row)),
      input,
    );
  }, lock.withPermits(1));

  const action = Effect.fn("AsanaLocalRuns.batchAction")(function* (input: AsanaBatchAction) {
    if (corruptError) return yield* corruptError;
    yield* asana.verifyWorkspace(input);
    if ("target" in input) return yield* deliver(input);
    if ("tasks" in input) return yield* start(input);
    if (input.action !== "stop") return yield* setArchived(input);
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
    changes: (archiveOffset?: number) =>
      corruptError
        ? Stream.fail(corruptError)
        : viewerStream(asana, state, (rows, viewer) =>
            batchWindow(
              rows.filter((r) => matchesViewer(r, viewer)),
              archiveOffset,
            ),
          ),
    verifiedApprovals: SubscriptionRef.changes(state).pipe(
      Stream.map((rows) => {
        const approvals = new Set<string>();
        for (const b of rows)
          if (b.deployment?.verifiedAt)
            for (const t of b.tasks)
              if (t.approvedAt !== undefined)
                approvals.add(approvalKey(b, t.threadId, t.approvedAt));
        return approvals;
      }),
    ),
    activity: SubscriptionRef.changes(state).pipe(
      Stream.map((rows) => rows.filter(isAsanaBatchActive).length),
      Stream.changes,
    ),
  };
});
