import {
  asanaStagingTarget,
  sameStagingTarget,
  type AsanaBatch,
  type AsanaBatchAction,
  type AsanaBatchTask,
  type AsanaDeployment,
  type AsanaLocalRun,
  type AsanaServiceError,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import { AsanaAutoRun } from "./AsanaAutoRun.ts";
import type { makeBatchWorktree } from "./AsanaBatchWorktree.ts";
import type { makeVerification } from "./AsanaLocalVerification.ts";
import { makeStagingHost } from "./AsanaStagingHost.ts";

export type DeliveryAction = Extract<AsanaBatchAction, { target: unknown }>;
type Problem = NonNullable<AsanaDeployment["problem"]>;
type Update = (
  id: string,
  patch: Partial<AsanaBatch>,
  index?: number,
  task?: Partial<AsanaBatchTask>,
) => Effect.Effect<void, AsanaServiceError>;

export function nextDeployment(
  batch: AsanaBatch,
  input: DeliveryAction,
): AsanaDeployment | undefined {
  const last = batch.deployment;
  if (
    input.version !== (last?.version ?? 0) ||
    (last?.commit && !sameStagingTarget(last.target, input.target)) ||
    (input.action === "deploy" && last?.commit) ||
    (input.action === "retry" && (!last?.commit || last.verifiedAt)) ||
    (input.action === "pr" &&
      (!last?.verifiedAt ||
        !last.commit ||
        !batch.tasks.some((t) => t.threadId === input.threadId && !t.prNumber)))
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

      const sources = yield* approved();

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
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          if (Exit.isSuccess(exit)) return;
          const error = Option.getOrUndefined(Exit.findErrorOption(exit));
          const stopped = Exit.hasInterrupts(exit);
          const problem: Problem | undefined = stopped
            ? undefined
            : typeof error === "string"
              ? error
              : "interrupted";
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
