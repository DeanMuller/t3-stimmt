import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  isAsanaSitePath,
  isAsanaStaging,
  asanaStagingTarget,
  isDeploymentBranch,
  type AsanaBatch,
  isAsanaLocalRunnable,
  asanaNeedsBrief,
  type AsanaLocalRun,
  type AsanaTaskSummary,
} from "@t3tools/contracts/asana";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SecretResolver } from "@t3tools/secret-provider-core/server/SecretResolver";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as Processes from "../processRunner.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { AsanaChecks, type ExistingWork } from "./AsanaChecks.ts";
import {
  applyAsanaDecision,
  asanaCandidates,
  classifyAsanaTask,
  withModelAssessment,
} from "./asanaTriage.ts";
import { localCheck } from "./AsanaLocalVerification.ts";
import {
  batchSelection,
  batchWindow,
  retainBatchReports,
  changeDeliveryArchive,
  makeBatchWorktree,
  makeDelivery,
  nextDeployment,
} from "./AsanaBatches.ts";
import { githubRepository, makeStagingHost } from "./AsanaStagingHost.ts";
import * as AsanaAutoRun from "./AsanaAutoRun.ts";
import * as AsanaService from "./AsanaService.ts";

function makeFakeHttpClient(
  handler: (input: {
    readonly method: string;
    readonly url: URL;
    readonly auth: string | undefined;
    readonly body: unknown;
  }) => { readonly status: number; readonly body: unknown },
) {
  return HttpClient.make((request) => {
    const url = new URL(request.url);
    for (const [key, value] of request.urlParams) {
      url.searchParams.append(key, Redacted.isRedacted(value) ? Redacted.value(value) : value);
    }
    const auth = request.headers["authorization"];
    let parsedBody: unknown;
    if (request.body._tag === "Uint8Array") {
      parsedBody = JSON.parse(new TextDecoder().decode(request.body.body));
    }
    const result = handler({ method: request.method, url, auth, body: parsedBody });
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(result.body), {
          status: result.status,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
  });
}

describe("AsanaService", () => {
  it("binds staging to a named GitHub project and a staging origin without login, paths or query parameters", () => {
    const target = {
      repository: "test/shop",
      origin: "https://shop.staging.example.org",
      workflow: "deploy.yml",
      revisionPath: "/revision.txt",
    };
    expect(isAsanaStaging(target)).toBe(true);
    for (const origin of [
      "https://shop.example.org",
      "https://staging.example.org/login",
      "https://dev:dev@staging.example.org",
      "https://staging.example.org?token=x",
      "http://staging.example.org",
      "https://127.0.0.1",
    ]) {
      expect(isAsanaStaging({ ...target, origin })).toBe(false);
    }
    expect(isAsanaStaging({ ...target, revisionPath: "//other.example.org" })).toBe(false);
    expect(isAsanaStaging({ ...target, workflow: "../deploy.yml" })).toBe(false);
    expect(githubRepository("git@github.com:Test/Shop.git")).toBe(target.repository);
    expect(githubRepository("https://github.com.evil.example/test/shop.git")).toBeUndefined();
    expect(
      githubRepository("https://github.com/test/shop.git\nhttps://github.com/other/shop"),
    ).toBeUndefined();
    expect(isDeploymentBranch("staging/eu")).toBe(true);
    for (const ref of ["master", "production", "main", "staging/../master", "refs/heads/staging"])
      expect(isDeploymentBranch(ref)).toBe(false);
  });
  it.effect("reuses the challenged login for revision polls only within one deployment", () =>
    Effect.gen(function* () {
      const target = {
        repository: "test/shop",
        origin: "https://staging.example.org",
        workflow: "",
        revisionPath: "/commit",
        login: { provider: SecretProviderId.make("vault"), reference: "op://test/staging" },
      };
      const requests: (string | undefined)[] = [];
      const credentials = "Basic " + btoa("fixture:password");
      const http = HttpClient.make((request) => {
        const header = request.headers.authorization;
        requests.push(header);
        const response =
          header === credentials
            ? new Response("a".repeat(40))
            : new Response("", {
                status: 401,
                headers: { "www-authenticate": "Basic realm=staging" },
              });
        return Effect.succeed(HttpClientResponse.fromWeb(request, response));
      });
      let reads = 0;
      const host = yield* makeStagingHost.pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(SecretResolver, {
          read: () =>
            Effect.sync(() => {
              reads++;
              return ["fixture", "password"];
            }),
          label: (id) => Effect.succeed(id),
          invalidate: () => Effect.void,
        }),
      );
      const session = host.bind(".", target);
      yield* session.revision();
      yield* session.revision();
      expect(requests).toEqual([undefined, "Basic " + btoa("dev:dev"), credentials, credentials]);
      expect(reads).toBe(1);
      yield* host.bind(".", target).revision();
      expect(requests[4]).toBeUndefined();
      expect(reads).toBe(2);
    }).pipe(Effect.provide(Processes.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  );
  it("prevents duplicate pushes and only opens a task PR after verified staging", () => {
    const target = {
      repository: "test/shop",
      origin: "https://staging.example.org",
      workflow: "",
      revisionPath: "/commit",
    };
    const threadId = ThreadId.make("one");
    const batch: AsanaBatch = {
      workspaceGid: "shop",
      userGid: "dev",
      projectId: ProjectId.make("shop"),
      id: "example",
      mode: "test",
      status: "passed",
      startedAt: 1,
      stagingBranch: "staging",
      tasks: [
        {
          threadId,
          branch: "feature/DE-12",
          key: "DE-12",
          name: "One",
          files: [],
          fileCount: 1,
          revision: "patch",
          status: "passed",
          conflicts: [],
        },
      ],
    };
    const request = {
      workspaceGid: batch.workspaceGid,
      userGid: batch.userGid,
      target,
      id: batch.id,
      version: 0,
    };
    const pr = { ...request, action: "pr" as const, threadId };
    expect(nextDeployment(batch, pr)).toBeUndefined();
    const pushed = {
      ...batch,
      deployment: { target, status: "blocked" as const, version: 1, commit: "a".repeat(40) },
    };
    expect(nextDeployment(pushed, { ...request, version: 1, action: "deploy" })).toBeUndefined();
    expect(nextDeployment(pushed, { ...pr, version: 1 })).toBeUndefined();
    expect(nextDeployment(pushed, { ...request, version: 1, action: "retry" })?.commit).toBe(
      pushed.deployment.commit,
    );
    const verified = {
      ...pushed,
      deployment: { ...pushed.deployment, status: "verified" as const, verifiedAt: 5 },
    };
    expect(nextDeployment(verified, pr)).toBeUndefined();
    expect(
      nextDeployment(verified, {
        ...pr,
        version: 1,
        target: { ...target, repository: "other/shop" },
      }),
    ).toBeUndefined();
    expect(nextDeployment(verified, { ...pr, version: 1 })?.task).toBe(threadId);

    const archive = {
      action: "archive" as const,
      threadId,
      id: batch.id,
      userGid: batch.userGid,
      workspaceGid: batch.workspaceGid,
      version: 1,
    };
    expect(changeDeliveryArchive(pushed, archive, 10)).toBeUndefined();
    expect(
      changeDeliveryArchive(verified, { ...archive, workspaceGid: "other" }, 10),
    ).toBeUndefined();
    expect(
      changeDeliveryArchive(
        { ...verified, deployment: { ...verified.deployment, status: "opening" } },
        archive,
        10,
      ),
    ).toBeUndefined();
    const other = { ...batch.tasks[0]!, threadId: ThreadId.make("two"), prNumber: 42 };
    const archived = changeDeliveryArchive(
      { ...verified, tasks: [...verified.tasks, other] },
      archive,
      10,
    )!;
    expect(archived.tasks[0]?.archivedAt).toBe(10);
    expect(archived.tasks[1]).toEqual(other);
    expect(nextDeployment(archived, { ...pr, version: 2 })).toBeUndefined();
    expect(changeDeliveryArchive(archived, { ...archive, action: "restore" }, 20)).toBeUndefined();
    const restored = changeDeliveryArchive(
      archived,
      { ...archive, version: 2, action: "restore" },
      20,
    )!;
    expect(restored.tasks).toEqual([...verified.tasks, other]);
    expect(nextDeployment(restored, { ...pr, version: 1 })).toBeUndefined();
    expect(nextDeployment(restored, { ...pr, version: 3 })?.task).toBe(threadId);

    const full = changeDeliveryArchive(verified, archive, 10)!;
    const history = Array.from({ length: 20 }, (_, i) => ({
      ...batch,
      startedAt: 50 - i,
      id: "working-" + i,
    }));
    const saved = retainBatchReports([...history, full], archive);
    expect(saved).toHaveLength(21);
    const revived = changeDeliveryArchive(full, { ...archive, version: 2, action: "restore" }, 60)!;
    const next = retainBatchReports(
      [{ ...batch, startedAt: 70, id: "new" }, ...history, revived],
      archive,
    );
    expect(next).toHaveLength(20);
    expect(next.at(-1)).toEqual(revived);
    const archives = history.map((b) => ({
      ...full,
      id: b.id,
      tasks: full.tasks.map((t) => ({
        ...t,
        archivedAt: b.startedAt,
        stagingEvidence: { desktop: b.id + "-desktop", mobile: b.id + "-mobile", revision: "abc" },
      })),
    }));
    const compact = retainBatchReports(
      [...archives, full, ...next.map((b) => ({ ...b, id: "test-" + b.id }))],
      archive,
    );
    expect(compact).toHaveLength(41);
    expect(batchWindow(compact)[0]?.olderArchivedTasks).toBe(1);
    const older = batchWindow(compact, 0);
    expect(older).toHaveLength(1);
    expect(older[0]?.evidenceExpired).toBe(true);
    const expired = changeDeliveryArchive(
      older[0]!,
      { ...archive, version: 2, action: "restore" },
      80,
    )!;
    expect(nextDeployment(expired, { ...pr, version: 3 })).toBeUndefined();
    const rearchived = changeDeliveryArchive(expired, { ...archive, version: 3 }, 90)!;
    const foreign = [
      { ...archives[0]!, id: "other-workspace", workspaceGid: "other" },
      { ...archives[0]!, id: "other-user", userGid: "other" },
    ];
    const scoped = retainBatchReports([...archives, full, ...foreign], archive);
    expect(scoped.slice(-2)).toEqual(foreign);
    expect(scoped[20]?.evidenceExpired).toBe(true);
    const kept = retainBatchReports([rearchived, ...archives], archive);
    expect(kept.filter((b) => b.tasks[0]?.stagingEvidence)).toHaveLength(20);
    expect(batchWindow(kept)[0]?.id).toBe(rearchived.id);
    expect(batchWindow(kept, 0)[0]?.tasks[0]?.stagingEvidence).toEqual(
      archives.at(-1)?.tasks[0]?.stagingEvidence,
    );
    const failed = { ...batch, id: "old-failure", status: "blocked" as const };
    const newerArchives = archives.map((a) => ({ ...a, projectId: ProjectId.make("other-shop") }));
    const visible = batchWindow([...newerArchives, full, failed]);
    expect(visible.some((b) => b.id === full.id)).toBe(false);
    expect(visible.find((b) => b.id === failed.id)?.superseded).toBe(true);
  });
  it("only sends a batch to a single staging site with one agreed login", () => {
    const projectId = ProjectId.make("shop");
    const viewer = { workspaceGid: "shop", userGid: "dev" };
    const login = { provider: SecretProviderId.make("vault"), reference: "op://test/store" };
    const target = {
      repository: "test/shop",
      origin: "https://staging.example.org",
      workflow: "",
      revisionPath: "/commit",
      login,
    };
    const config = {
      ...viewer,
      enabled: false,
      intervalMinutes: 15 as const,
      prefix: "feature/",
      suffix: "",
      projects: ["one", "two"].map((gid) => ({ gid, projectId, name: gid, staging: target })),
    };
    const batch: AsanaBatch = {
      ...viewer,
      projectId,
      id: "test",
      mode: "test",
      status: "passed",
      startedAt: 1,
      baseSha: "base",
      treeSha: "tree",
      stagingBranch: "staging",
      tasks: config.projects.map(({ gid }) => ({
        threadId: ThreadId.make(gid),
        projectGid: gid,
        key: gid,
        name: gid,
        branch: "feature/" + gid,
        files: [],
        fileCount: 1,
        status: "passed",
        approvedAt: 1,
        revision: "patch",
        conflicts: [],
        site: { kind: "craft", path: "news/", expected: "News" },
        evidence: {
          revision: "tree",
          desktop: "a",
          mobile: "b",
          flow: { desktop: "c", mobile: "d", path: "/news/" },
        },
      })),
    };
    expect(asanaStagingTarget(config, batch)).toEqual(target);
    config.projects[1]!.staging = { ...target, login: { ...login, reference: "op://test/other" } };
    expect(asanaStagingTarget(config, batch)).toBeUndefined();
    expect(
      isAsanaStaging({ ...target, login: { ...login, reference: "op://test/invalid?field" } }),
    ).toBe(false);
  });
  it("only combines current approvals for the same workspace, project, branch and site", () => {
    const viewer = { userGid: "me", workspaceGid: "ws" };
    const run: AsanaLocalRun = {
      ...viewer,
      projectId: ProjectId.make("shop"),
      threadId: ThreadId.make("first"),
      gid: "1",
      key: "A-1",
      name: "First",
      branch: "feature/a",
      baseRef: "master",
      complexity: "low",
      startedAt: 1,
      updatedAt: 2,
      status: "approved",
      files: ["template"],
      fileCount: 1,
      site: { kind: "craft", path: "news/", expected: "News" },
      evidence: {
        desktop: "a",
        mobile: "b",
        revision: "snapshot",
        flow: { desktop: "c", mobile: "d", path: "/news/" },
      },
    };
    const second = {
      ...run,
      threadId: ThreadId.make("second"),
      gid: "2",
      key: "A-2",
      branch: "feature/b",
    };
    const tasks = [run, second].map(({ threadId, updatedAt }) => ({ threadId, updatedAt }));
    const input = { ...viewer, action: "test", tasks } as const;
    expect(batchSelection(input, [run, second])).toEqual([run, second]);
    for (const patch of [
      { status: "review" },
      { workspaceGid: "other" },
      { userGid: "other" },
      { updatedAt: 3 },
      { stagingBranch: "another" },
      { projectId: ProjectId.make("other") },
      { evidence: undefined },
      { key: run.key },
      { site: undefined },
      { site: { kind: "magento", path: "", expected: "" } },
    ] satisfies Partial<AsanaLocalRun>[]) {
      expect(batchSelection(input, [run, { ...second, ...patch }])).toBeNull();
    }
    const review = { ...run, status: "review" } as const;
    expect(
      batchSelection({ ...input, action: "check", tasks: tasks.slice(0, 1) }, [review]),
    ).toEqual([review]);
    expect(batchSelection({ ...input, action: "check" }, [run, second])).toBeNull();
    expect(batchSelection({ ...input, tasks: [tasks[0]!, tasks[0]!] }, [run])).toBeNull();
  });

  it.live("reports overlapping changes and removes only the detached batch worktree", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-asana-batch-test-" });
      const root = path.join(dir, "project");
      yield* fs.makeDirectory(root);
      const process = yield* Processes.ProcessRunner;
      const git = Effect.fnUntraced(function* (args: string[]) {
        const result = yield* process.run({
          command: "git",
          cwd: root,
          args: ["-c", "core.hooksPath=/dev/null", ...args],
        });
        expect(result.code).toBe(0);
        return result.stdout;
      });
      yield* git(["init", "-b", "staging"]);
      const file = path.join(root, "shared file");
      yield* fs.writeFileString(file, "original\n");
      yield* git(["add", "shared file"]);
      yield* git([
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--no-gpg-sign",
        "-m",
        "fixture",
      ]);
      const worktrees = yield* makeBatchWorktree;
      const { baseSha } = yield* worktrees.resolve(root, "staging");
      const id = "00000000-0000-4000-8000-000000000001";
      const tree = yield* worktrees.create(root, id, baseSha);
      const change = Effect.fnUntraced(function* (content: string) {
        yield* fs.writeFileString(file, content);
        return yield* worktrees.apply(tree, yield* git(["diff", "--binary", "HEAD"]));
      });
      const { treeSha } = yield* change("first\n");
      expect(treeSha).toBeDefined();
      expect(yield* worktrees.intact(tree, treeSha!)).toBe(true);
      const extra = path.join(tree, "unexpected");
      yield* fs.writeFileString(extra, "untracked");
      expect(yield* worktrees.intact(tree, treeSha!)).toBe(false);
      yield* fs.remove(extra);
      expect((yield* change("second\n")).conflicts).toEqual(["shared file"]);
      expect(yield* worktrees.remove(root, id)).toBe(true);
      expect(yield* fs.exists(tree)).toBe(false);
      expect(yield* fs.readFileString(file)).toBe("second\n");
      expect((yield* git(["rev-parse", "refs/heads/staging"])).trim()).toBe(baseSha);
      expect(yield* git(["diff", "--cached"])).toBe("");
    }).pipe(
      Effect.scoped,
      Effect.provide(Processes.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    ),
  );

  it.live(
    "deploys one staging commit, tracks origin/staging, fetches moved master, and recovers from failed push and lost PR response",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const realProcess = yield* Processes.ProcessRunner;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-asana-delivery-test-" });
        const bare = path.join(dir, "remote.git");
        const root = path.join(dir, "project");
        const other = path.join(dir, "other");
        const wt1 = path.join(dir, "wt-10");
        const wt2 = path.join(dir, "wt-11");
        yield* fs.makeDirectory(bare);
        yield* fs.makeDirectory(root);

        const runGit = Effect.fnUntraced(function* (cwd: string, args: readonly string[]) {
          const result = yield* realProcess.run({
            command: "git",
            cwd,
            args: [
              "-c",
              "core.hooksPath=/dev/null",
              "-c",
              "user.name=Test",
              "-c",
              "user.email=test@example.invalid",
              "-c",
              "commit.gpgsign=false",
              ...args,
            ],
            env: { GIT_ALLOW_PROTOCOL: "file", GIT_TERMINAL_PROMPT: "0" },
          });
          expect(result.code, `git ${args.join(" ")}: ${result.stderr}`).toBe(0);
          return result.stdout.trim();
        });

        const remoteUrl = "https://github.com/test/shop.git";
        yield* runGit(bare, ["init", "--bare", "-b", "master"]);
        yield* runGit(root, ["init", "-b", "master"]);
        yield* runGit(root, ["remote", "add", "origin", remoteUrl]);
        yield* fs.writeFileString(path.join(root, "a.txt"), "base-a\n");
        yield* fs.writeFileString(path.join(root, "b.txt"), "base-b\n");
        yield* runGit(root, ["add", "a.txt", "b.txt"]);
        yield* runGit(root, ["commit", "-m", "initial"]);
        const masterSha = yield* runGit(root, ["rev-parse", "HEAD"]);
        yield* runGit(root, ["push", bare, "HEAD:refs/heads/master", "HEAD:refs/heads/staging"]);
        yield* runGit(root, ["update-ref", "refs/remotes/origin/master", masterSha]);
        yield* runGit(root, ["update-ref", "refs/remotes/origin/staging", masterSha]);
        yield* runGit(root, ["worktree", "add", "-b", "feature/MI-10", wt1, masterSha]);
        yield* runGit(root, ["worktree", "add", "-b", "feature/MI-11", wt2, masterSha]);
        yield* fs.writeFileString(path.join(wt1, "a.txt"), "change-a\n");
        yield* fs.writeFileString(path.join(wt2, "b.txt"), "change-b\n");
        const patch1 =
          (yield* runGit(wt1, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "HEAD"])) +
          "\n";
        const patch2 =
          (yield* runGit(wt2, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "HEAD"])) +
          "\n";

        const worktrees = yield* makeBatchWorktree;
        const batchId = "00000000-0000-4000-8000-000000000010";
        const probeTree = yield* worktrees.create(root, batchId, masterSha);
        yield* worktrees.apply(probeTree, patch1);
        const applied = yield* worktrees.apply(probeTree, patch2);
        const treeSha = applied.treeSha!;
        expect(yield* worktrees.remove(root, batchId)).toBe(true);

        const advanceRemoteMaster = Effect.fnUntraced(function* (label: string) {
          if (!(yield* fs.exists(other))) {
            yield* runGit(dir, ["clone", bare, other]);
          } else {
            yield* runGit(other, ["pull", "--ff-only", "origin", "master"]);
          }
          yield* fs.writeFileString(path.join(other, `${label}.txt`), `${label}\n`);
          yield* runGit(other, ["add", `${label}.txt`]);
          yield* runGit(other, ["commit", "-m", label]);
          yield* runGit(other, ["push", "origin", "HEAD:refs/heads/master"]);
          return yield* runGit(other, ["rev-parse", "HEAD"]);
        });

        let failNextPush = false;
        let loseNextPrResponse = false;
        let liveRevision = masterSha;
        let pushCount = 0;
        const prs: Array<{
          number: number;
          state: string;
          head: { sha: string; ref: string; repo: { full_name: string } };
          base: { ref: string };
        }> = [];

        const testProcess = Processes.ProcessRunner.of({
          run: Effect.fnUntraced(function* (input) {
            if (input.command === "gh") {
              const endpoint = input.args[3] ?? "";
              const isPost = input.args.includes("POST");
              const ok = (body: unknown) => ({
                stdout: JSON.stringify(body),
                stderr: "",
                code: ChildProcessSpawner.ExitCode(0),
                timedOut: false,
                stdoutTruncated: false,
                stderrTruncated: false,
                stdoutInvalidUtf8: false,
                stderrInvalidUtf8: false,
              });
              if (endpoint === "repos/test/shop/actions/workflows/deploy.yml") {
                return ok({ state: "active" });
              }
              if (endpoint.startsWith("repos/test/shop/actions/workflows/deploy.yml/runs?")) {
                const query = new URLSearchParams(endpoint.split("?")[1] ?? "");
                return ok({
                  workflow_runs: [
                    {
                      head_sha: query.get("head_sha") ?? "",
                      head_branch: query.get("branch") ?? "",
                      event: "push",
                      status: "completed",
                      conclusion: "success",
                    },
                  ],
                });
              }
              if (endpoint.startsWith("repos/test/shop/pulls?")) {
                const head = new URLSearchParams(endpoint.split("?")[1] ?? "").get("head") ?? "";
                const branch = head.replace(/^test:/, "");
                return ok(prs.filter((row) => row.head.ref === branch));
              }
              if (endpoint === "repos/test/shop/pulls" && isPost) {
                const payload = JSON.parse(input.stdin ?? "{}") as {
                  head: string;
                  base: string;
                };
                const sha = yield* runGit(bare, ["rev-parse", `refs/heads/${payload.head}`]);
                const created = {
                  number: 101 + prs.length,
                  state: "open",
                  head: { sha, ref: payload.head, repo: { full_name: "test/shop" } },
                  base: { ref: payload.base },
                };
                prs.push(created);
                if (loseNextPrResponse) {
                  loseNextPrResponse = false;
                  return {
                    stdout: "",
                    stderr: "simulated lost response",
                    code: ChildProcessSpawner.ExitCode(1),
                    timedOut: false,
                    stdoutTruncated: false,
                    stderrTruncated: false,
                    stdoutInvalidUtf8: false,
                    stderrInvalidUtf8: false,
                  };
                }
                return ok(created);
              }
              return {
                stdout: "",
                stderr: `unexpected gh call: ${input.args.join(" ")}`,
                code: ChildProcessSpawner.ExitCode(1),
                timedOut: false,
                stdoutTruncated: false,
                stderrTruncated: false,
                stdoutInvalidUtf8: false,
                stderrInvalidUtf8: false,
              };
            }
            if (input.command === "git") {
              const isRemoteOp =
                input.args.includes("ls-remote") ||
                input.args.includes("push") ||
                input.args.includes("fetch");
              const isPush = input.args.includes("push");
              if (isPush && failNextPush) {
                failNextPush = false;
                return {
                  stdout: "",
                  stderr: "simulated push error",
                  code: ChildProcessSpawner.ExitCode(1),
                  timedOut: false,
                  stdoutTruncated: false,
                  stderrTruncated: false,
                  stdoutInvalidUtf8: false,
                  stderrInvalidUtf8: false,
                };
              }
              const args = [
                ...(input.args.includes("commit-tree")
                  ? [
                      "-c",
                      "user.name=Test",
                      "-c",
                      "user.email=test@example.invalid",
                      "-c",
                      "commit.gpgsign=false",
                    ]
                  : []),
                ...(isRemoteOp
                  ? input.args.map((arg) => (arg === "origin" || arg === remoteUrl ? bare : arg))
                  : input.args),
              ];
              const result = yield* realProcess.run({
                ...input,
                args,
                env: isRemoteOp
                  ? { ...input.env, GIT_ALLOW_PROTOCOL: "file:https:ssh" }
                  : input.env,
              });
              if (isPush && result.code === 0) {
                pushCount++;
                const stagingArg = input.args.find((arg) => arg.endsWith(":refs/heads/staging"));
                if (stagingArg) liveRevision = stagingArg.split(":")[0]!;
              }
              return result;
            }
            return yield* realProcess.run(input);
          }),
        });

        const projectId = ProjectId.make("shop");
        const target = {
          repository: "test/shop",
          origin: "https://staging.example.org",
          workflow: "deploy.yml",
          revisionPath: "/commit",
        };
        const config = {
          userGid: "dev",
          workspaceGid: "ws",
          enabled: false,
          intervalMinutes: 15 as const,
          prefix: "feature/",
          suffix: "",
          projects: [{ gid: "p1", name: "Shop", projectId, staging: target }],
        };
        const t1 = ThreadId.make("t-10");
        const t2 = ThreadId.make("t-11");
        const site = { kind: "craft" as const, path: "news/", expected: "" };
        const evidence = (revision: string) => ({
          desktop: "/tmp/d.png",
          mobile: "/tmp/m.png",
          revision,
          flow: { path: "/news/", desktop: "/tmp/fd.png", mobile: "/tmp/fm.png" },
        });
        const runs: AsanaLocalRun[] = [
          {
            userGid: "dev",
            workspaceGid: "ws",
            projectId,
            threadId: t1,
            gid: "10",
            projectGid: "p1",
            key: "MI-10",
            name: "First change",
            branch: "feature/MI-10",
            baseRef: "master",
            complexity: "low",
            startedAt: 1,
            updatedAt: 2,
            status: "approved",
            files: ["a.txt"],
            fileCount: 1,
            site,
            evidence: evidence("rev-10"),
          },
          {
            userGid: "dev",
            workspaceGid: "ws",
            projectId,
            threadId: t2,
            gid: "11",
            projectGid: "p1",
            key: "MI-11",
            name: "Second change",
            branch: "feature/MI-11",
            baseRef: "master",
            complexity: "low",
            startedAt: 1,
            updatedAt: 2,
            status: "approved",
            files: ["b.txt"],
            fileCount: 1,
            site,
            evidence: evidence("rev-11"),
          },
        ];
        let batch: AsanaBatch = {
          userGid: "dev",
          workspaceGid: "ws",
          id: batchId,
          projectId,
          mode: "test",
          stagingBranch: "staging",
          baseRef: "origin/staging",
          baseSha: masterSha,
          treeSha,
          startedAt: 1,
          status: "passed",
          tasks: runs.map((run) => ({
            threadId: run.threadId,
            approvedAt: run.updatedAt,
            projectGid: run.projectGid,
            key: run.key,
            name: run.name,
            branch: run.branch,
            revision: run.evidence!.revision,
            files: run.files,
            fileCount: run.fileCount,
            status: "passed",
            conflicts: [],
            site,
            evidence: evidence(treeSha),
          })),
        };
        const snapshots = new Map([
          [
            t1,
            {
              cwd: wt1,
              head: masterSha,
              files: ["a.txt"],
              fileCount: 1,
              revision: "rev-10",
              patch: patch1,
            },
          ],
          [
            t2,
            {
              cwd: wt2,
              head: masterSha,
              files: ["b.txt"],
              fileCount: 1,
              revision: "rev-11",
              patch: patch2,
            },
          ],
        ]);
        const http = HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(liveRevision))),
        );
        const delivery = yield* makeDelivery(
          {
            snapshot: (run) => Effect.succeed(snapshots.get(run.threadId) ?? null),
            hasScreenshots: () => Effect.succeed(true),
            discard: () => Effect.void,
            staging: (s) =>
              Effect.succeed({
                proof: {
                  desktop: "/tmp/sd.png",
                  mobile: "/tmp/sm.png",
                  flow: { path: "/" + s.path, desktop: "/tmp/sfd.png", mobile: "/tmp/sfm.png" },
                },
                failedCheck: undefined,
              }),
            capture: () => Effect.succeed("setup" as const),
            site: () => Effect.succeed("setup" as const),
            cleanupSite: () => Effect.succeed(true),
          },
          worktrees,
          Effect.succeed(runs),
          (_, patch, index, task) =>
            Effect.sync(() => {
              batch = {
                ...batch,
                ...patch,
                tasks:
                  index === undefined
                    ? batch.tasks
                    : batch.tasks.map((item, i) => (i === index ? { ...item, ...task } : item)),
              };
            }),
        ).pipe(
          Effect.provideService(Processes.ProcessRunner, testProcess),
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.provideService(SecretResolver, {
            read: () => Effect.succeed([]),
            label: (id) => Effect.succeed(id),
            invalidate: () => Effect.void,
          }),
          Effect.provideService(
            AsanaAutoRun.AsanaAutoRun,
            AsanaAutoRun.AsanaAutoRun.of({
              config: Effect.succeed(config),
              changes: Stream.empty,
              activity: Stream.empty,
              save: () => Effect.void,
              override: () => Effect.void,
              prepare: () => Effect.succeed([]),
              scan: Effect.void,
            }),
          ),
        );

        const baseRequest = {
          userGid: "dev",
          workspaceGid: "ws",
          id: batchId,
          target,
        };
        const runAction = (action: "deploy" | "retry" | "pr", threadId?: ThreadId) =>
          Effect.gen(function* () {
            const version = batch.deployment?.version ?? 0;
            const initial = nextDeployment(
              batch,
              action === "pr"
                ? { ...baseRequest, version, action, threadId: threadId! }
                : { ...baseRequest, version, action },
            );
            expect(initial).toBeDefined();
            batch = { ...batch, deployment: initial };
            yield* delivery.execute(batch, initial!, () => Effect.succeed(root));
          });

        failNextPush = true;
        yield* runAction("deploy");
        expect(batch.deployment?.status).toBe("blocked");
        expect(batch.deployment?.problem).toBe("push");
        expect(batch.deployment?.commit).toBeDefined();
        yield* runAction("retry");
        expect(batch.deployment?.status).toBe("blocked");
        expect(batch.deployment?.problem).toBe("push");
        expect(batch.deployment?.commit).toBeUndefined();

        yield* runAction("deploy");
        expect(batch.deployment?.status).toBe("verified");
        const stagedSha = batch.deployment?.commit;
        expect(stagedSha).toBeDefined();
        expect(yield* runGit(bare, ["rev-parse", "refs/heads/staging"])).toBe(stagedSha);
        expect(yield* runGit(root, ["rev-parse", "refs/remotes/origin/staging"])).toBe(stagedSha);

        yield* runAction("pr", t1);
        expect(batch.deployment?.status).toBe("verified");
        expect(batch.tasks[0]?.prNumber).toBe(101);

        yield* advanceRemoteMaster("merged-pr-1");
        failNextPush = true;
        yield* runAction("pr", t2);
        expect(batch.deployment?.status).toBe("blocked");
        expect(batch.deployment?.problem).toBe("push");

        const latestMaster = yield* advanceRemoteMaster("merged-other");
        const hasLocally = yield* realProcess
          .run({ command: "git", cwd: root, args: ["cat-file", "-e", latestMaster + "^{commit}"] })
          .pipe(Effect.map((r) => r.code === 0));
        expect(hasLocally).toBe(false);

        loseNextPrResponse = true;
        yield* runAction("pr", t2);
        expect(batch.deployment?.status).toBe("blocked");
        expect(batch.deployment?.problem).toBe("pullRequest");
        const pushesAfterPr2 = pushCount;
        expect(yield* runGit(bare, ["rev-parse", "refs/heads/feature/MI-11^"])).toBe(latestMaster);

        yield* runAction("pr", t2);
        expect(batch.deployment?.status).toBe("verified");
        expect(batch.tasks[1]?.prNumber).toBe(102);
        expect(pushCount).toBe(pushesAfterPr2);
        expect(prs.map((row) => [row.number, row.head.ref, row.base.ref])).toEqual([
          [101, "feature/MI-10", "master"],
          [102, "feature/MI-11", "master"],
        ]);
        expect(yield* runGit(root, ["rev-parse", "refs/heads/master"])).toBe(masterSha);
      }).pipe(
        Effect.scoped,
        Effect.provide(Processes.layer.pipe(Layer.provideMerge(NodeServices.layer))),
      ),
  );

  it("checks release state and conflicting IDs before estimating work", () => {
    const projectId = ProjectId.make("shop");
    const project = { gid: "p", name: "Shop", projectId };
    const task: AsanaTaskSummary = {
      gid: "1",
      completed: false,
      customId: "MI-315",
      name: "MI-315: Fix label",
      notes: "Use the new spelling.",
      modifiedAt: "2026-03-24",
      dueOn: null,
      dueAt: null,
      assigneeSectionName: null,
      projects: [project],
      permalinkUrl: "",
      memberships: [],
      tags: [],
      numSubtasks: 0,
    };
    const candidate = (patch: Partial<AsanaTaskSummary>) =>
      asanaCandidates(
        [{ ...task, ...patch }],
        {
          userGid: "me",
          workspaceGid: "ws",
          enabled: false,
          intervalMinutes: 15,
          prefix: "feature/",
          suffix: "-cron",
          projects: [project],
        },
        new Set([projectId]),
      )[0]!;
    for (const status of [
      "Review on production",
      "Review on staging",
      "Ready for production",
      "Needs info",
      "In progress",
    ]) {
      expect(candidate({ status }).held).toMatchObject({
        decision: "skipped",
        branch: null,
        status,
      });
    }
    const conflict = { name: "MI-219: Fix label" };
    expect(candidate(conflict).held).toMatchObject({
      decision: "review",
      reason: "keyConflict",
      key: "MI-315",
      titleKey: "MI-219",
      branch: null,
    });
    expect(candidate({ ...conflict, status: "On hold" }).held).toMatchObject({
      decision: "skipped",
      titleKey: "MI-219",
    });
    const classify = (patch: Partial<AsanaTaskSummary>) => {
      const c = candidate(patch);
      return classifyAsanaTask(c, { task: c.task, comments: [], subtasks: [] });
    };
    const display = classify({ notes: "Toon de prijs naast de afbeelding." });
    expect(display.reason).toBe("presentation");
    expect(classify({ notes: "Toon de prijs en wijzig de prijsberekening." }).reason).toBe(
      "restricted",
    );
    expect(classify({ notes: "Delete customer accounts." }).assessment?.trigger).toEqual({
      source: "description",
      term: "Delete",
    });
    const previous = { hash: "c".repeat(40), at: Date.parse("2026-03-19T13:00:00Z") };
    const feedbackTask = candidate({ name: "Mobile product list" });
    const reply = (text: string) =>
      classifyAsanaTask(
        feedbackTask,
        {
          task: feedbackTask.task,
          subtasks: [],
          comments: [
            {
              gid: "reply",
              text,
              authorName: "Test",
              resourceSubtype: "comment_added",
              createdAt: "2026-03-23T12:00:00Z",
            },
          ],
        },
        previous,
      );
    for (const text of [
      "Thanks for the fix!",
      "Looks good",
      "Can you give me a status update?",
      "Bedankt voor de aanpassing.",
    ]) {
      expect(reply(text).feedback).toBeUndefined();
    }
    const reopen = reply("Looks good, but could you restore the original button?");
    expect(reopen.feedback?.gid).toBe("reply");
    const estimate = withModelAssessment(reopen, {
      followUp: true,
      complexity: "low",
      explanation: "Restore the existing control.",
    });
    expect(applyAsanaDecision(estimate, undefined, undefined)).toMatchObject({
      complexity: "low",
      decision: "review",
    });
    expect(asanaNeedsBrief(estimate)).toBe(true);
    const failedEstimate = withModelAssessment(reopen, null);
    expect(failedEstimate.feedback).toEqual(reopen.feedback);
    expect(isAsanaLocalRunnable(failedEstimate)).toBe(false);
    expect(
      withModelAssessment(reopen, {
        followUp: false,
        complexity: "unclear",
        explanation: "Already done.",
      }).feedback,
    ).toBeUndefined();
    expect(reply("Please change the price calculation.").reason).toBe("restricted");
    const low = classify({});
    expect(low.decision).toBe("candidate");
    const fields = classify({ name: "Producttabel", notes: "Toon de tekst uit metafields." });
    expect(fields.complexity).toBe("medium");
    expect(
      withModelAssessment(fields, { followUp: false, complexity: "low", explanation: "Just text." })
        .decision,
    ).toBe("review");
    expect(
      withModelAssessment(low, {
        followUp: false,
        complexity: "high",
        explanation: "Needs an integration.",
      }).decision,
    ).toBe("manual");
    expect(applyAsanaDecision(withModelAssessment(low, null), undefined, "low").decision).toBe(
      "review",
    );
    expect(
      applyAsanaDecision(classify({ notes: "Update payment text." }), undefined, "low").decision,
    ).toBe("manual");
    for (const work of ["thread", "commit", "branch", "pullRequest"] as const) {
      expect(applyAsanaDecision(low, work, "low")).toMatchObject({
        decision: "skipped",
        reason: "existing",
        work,
      });
    }
    expect(applyAsanaDecision(low, "unchecked", "low").decision).toBe("review");
    expect(isAsanaLocalRunnable(applyAsanaDecision(low, "unchecked", "low"))).toBe(false);
    expect(
      isAsanaLocalRunnable(
        applyAsanaDecision(classify({ notes: "Update payment text." }), undefined, "low"),
      ),
    ).toBe(false);
    expect(
      asanaNeedsBrief(
        applyAsanaDecision(classify({ name: "Update section", notes: "" }), undefined, "low"),
      ),
    ).toBe(true);
  });
  it("only accepts loopback verification pages without credentials, queries or fragments", () => {
    const check = (url: string) => localCheck({ url, expected: "Filter" });
    expect(check("http://127.0.0.1:3000")).toEqual({
      url: "http://127.0.0.1:3000/",
      expected: "Filter",
    });
    expect(check("http://[::1]:5173/products")?.expected).toBe("Filter");
    for (const url of [
      "https://staging.example:3000",
      "http://localhost.example:3000",
      "http://localhost:3000@external.invalid",
      "http://user:pass@localhost:3000",
      "http://localhost:3000/?secret",
      "http://localhost:3000/#secret",
      "http://localhost:80",
      "file:///tmp/page.html",
    ]) {
      expect(check(url)).toBeUndefined();
    }
    expect(localCheck({ url: "http://localhost:3000", expected: " " })).toBeUndefined();
    for (const path of ["", "nieuws/", "catalog/tool-2.html"])
      expect(isAsanaSitePath(path)).toBe(true);
    for (const path of [
      "//external.invalid",
      "https://external.invalid",
      "a/../admin",
      "foo%2F..%2Fbar",
      "foo?redirect=bar",
      "foo#bar",
      "foo\\bar",
      "$(hostname)",
    ])
      expect(isAsanaSitePath(path)).toBe(false);
  });

  it.effect(
    "scans every assigned page once, holds risky work, and honors pause without writing to Asana",
    () => {
      const projectId = ProjectId.make("mira");
      const at = "2026-03-24T00:00:00.000Z";
      const project = { gid: "p", name: "Mira" };
      const tasks = ["Fix label", "Change size", "Fix text", "Fix padding", "Fix spacing"].map(
        (name, i) => ({
          gid: String(i),
          name,
          custom_id: "MI-" + (315 + i),
          custom_fields:
            i < 2 ? [{ gid: "status", name: "Status", display_value: "Ready to start" }] : [],
          completed: false,
          notes: "Update the product page.",
          modified_at: at,
          projects: [i === 1 ? { gid: "other", name: "Other" } : project],
          num_subtasks: 0,
        }),
      );
      const methods: string[] = [];
      let pages = 0;
      let details = 0;
      let repeat = false;
      const matches = new Map<string, ExistingWork>();
      const estimates: string[] = [];
      let feedback = "";
      let checkedKeys: readonly string[] = [];
      const client = makeFakeHttpClient(({ url, method }) => {
        methods.push(method);
        if (url.pathname.endsWith("/users/me"))
          return {
            status: 200,
            body: {
              data: {
                gid: "me",
                name: "Dean",
                workspaces: [
                  { gid: "ws", name: "Stimmt" },
                  { gid: "different", name: "Other" },
                ],
              },
            },
          };
        if (url.pathname.endsWith("/workspaces/ws/projects")) {
          expect(url.searchParams.get("archived")).toBe("false");
          return {
            status: 200,
            body: url.searchParams.has("offset")
              ? { data: [project, { gid: "new", name: "No assignments" }] }
              : { data: [project], next_page: { offset: "more" } },
          };
        }
        if (url.pathname.endsWith("/tasks")) {
          pages++;
          const i = Number(url.searchParams.get("offset") ?? 0);
          return {
            status: 200,
            body: {
              data: [tasks[i], tasks[0]],
              next_page: i === 4 ? null : { offset: repeat ? "1" : String(i + 1) },
            },
          };
        }
        const gid = url.pathname.split("/")[4];
        if (url.pathname.endsWith("/stories")) {
          return {
            status: 200,
            body: {
              data:
                gid === "0" && feedback
                  ? [
                      { gid: "recent", type: "comment", text: feedback, created_at: at },
                      {
                        gid: "old",
                        type: "comment",
                        text: "Foto, prijs, naam. Het kruisje om een product te verwijderen.",
                        created_at: "2026-03-19T13:00:00Z",
                      },
                      {
                        gid: "reply",
                        type: "comment",
                        text: "De link op de PDP te verwijderen/verbergen. Wil je die daar wel tonen?",
                        created_at: "2026-03-22T13:00:00Z",
                      },
                    ]
                  : gid === "2"
                    ? [{ gid: "1", type: "comment", text: "Affects VAT rounding", created_at: at }]
                    : [],
            },
          };
        }
        details++;
        return {
          status: 200,
          body: {
            data: {
              ...tasks[Number(gid)],
              dependencies: gid === "3" ? [{ gid: "b", name: "Pending" }] : [],
            },
          },
        };
      });
      const dependencies = Layer.mergeAll(
        Layer.succeed(
          AsanaChecks,
          AsanaChecks.of({
            existing: (_, keys) => {
              checkedKeys = keys;
              return Effect.succeed(matches);
            },
            estimate: (_, detail) => {
              estimates.push(detail.task.gid);
              return Effect.succeed({
                complexity: "medium",
                followUp: Boolean(feedback),
                explanation: "Changes a shared theme component.",
              });
            },
          }),
        ),
        ProjectStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
        AsanaService.layer.pipe(Layer.provide(ServerSecretStore.layer)),
      ).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-asana-discovery-" }),
            Layer.succeed(HttpClient.HttpClient, client),
            Layer.succeed(HostProcess.Environment, { ASANA_PAT: "test-only" }),
          ),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );
      return Effect.gen(function* () {
        const projects = yield* ProjectStore.ProjectStoreV2;
        yield* projects.apply({
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: at,
          sequence: 1,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          eventId: EventId.make("mira-created"),
          type: "project.created",
          payload: {
            projectId,
            title: "Mira",
            workspaceRoot: "/tmp/mira",
            defaultModelSelection: null,
            scripts: [],
            createdAt: at,
            updatedAt: at,
          },
        });
        const config = {
          userGid: "me",
          workspaceGid: "ws",
          enabled: true,
          intervalMinutes: 15,
          prefix: "feature/",
          suffix: "-cron",
          projects: [{ ...project, projectId }],
        } as const;
        const run = yield* AsanaAutoRun.AsanaAutoRun;
        const after = (count: number) =>
          run.changes.pipe(
            Stream.filter((value) => value.history.length >= count),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
        const asana = yield* AsanaService.AsanaService;
        expect(yield* asana.workspaceProjects(config)).toEqual([
          project,
          { gid: "new", name: "No assignments" },
        ]);
        expect((yield* Effect.result(run.save({ ...config, prefix: "../" })))._tag).toBe("Failure");
        yield* run.save(config);
        yield* TestClock.adjust("15 minutes");
        const first = yield* after(1);
        expect(first.history[0]).toMatchObject({
          trigger: "scheduled",
          assigned: 5,
          included: 4,
          candidates: 2,
          failure: null,
        });
        expect(first.tasks.map((t) => t.decision)).toEqual([
          "candidate",
          "manual",
          "review",
          "candidate",
        ]);
        expect(first.tasks[0]?.branch).toBe("feature/MI-315-cron");
        expect(pages).toBe(5);
        expect(details).toBe(4);
        const site = { kind: "craft", path: "news/", expected: "News" } as const;
        yield* run.save({ ...config, projects: [{ ...project, projectId, site }] });
        const configured = yield* run.changes.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
        expect(configured.config?.projects[0]?.site).toEqual(site);
        expect(configured.tasks).toEqual(first.tasks);
        expect(configured.history).toEqual(first.history);
        yield* run.save({ ...config, enabled: false });
        yield* TestClock.adjust("1 hour");
        expect(pages).toBe(5);
        yield* run.scan;
        expect((yield* after(2)).tasks).toEqual(first.tasks);
        expect(details).toBe(4);
        repeat = true;
        yield* run.scan;
        const failed = yield* after(3);
        expect(failed.history[0]?.failure).toBe("failed");
        expect(failed.tasks).toEqual(first.tasks);
        expect(new Set(methods)).toEqual(new Set(["GET"]));
        repeat = false;
        yield* run.save(config);
        yield* TestClock.adjust("3 minutes");
        yield* run.scan;
        const manual = yield* after(4);
        expect(manual.nextScanAt).toBe((manual.history[0]?.finishedAt ?? 0) + 12 * 60_000);
        yield* run.save({ ...config, useModel: true });
        yield* run.scan;
        const assisted = yield* after(5);
        expect(estimates.sort()).toEqual(["0", "4"]);
        expect(assisted.tasks[0]).toMatchObject({
          assessmentModel: "claude-haiku-5-5",
          decision: "review",
          complexity: "medium",
          reason: "model",
        });
        const correction = {
          userGid: "me",
          workspaceGid: "ws",
          gid: "0",
          previous: null,
          scanAt: assisted.history[0]!.finishedAt,
          modifiedAt: at,
          complexity: "low",
        } as const;
        yield* run.override(correction);
        expect((yield* after(5)).tasks[0]).toMatchObject({
          decision: "candidate",
          complexity: "low",
          reason: "override",
        });
        expect((yield* Effect.result(run.override(correction)))._tag).toBe("Failure");
        const request = {
          gid: "0",
          projectId,
          modifiedAt: at,
          complexity: "low",
          branch: "feature/MI-315-cron",
          baseRef: "master",
          brief: "",
          modelSelection: { instanceId: ProviderInstanceId.make("devReplay"), model: "showcase" },
        } as const;
        const selection = {
          userGid: "me",
          workspaceGid: "ws",
          scanAt: correction.scanAt,
          tasks: [request],
        };
        expect((yield* run.prepare(selection)).map((item) => item.key)).toEqual(["MI-315"]);
        const low = {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-6.3-astra",
          options: [{ id: "reasoningEffort", value: "low" }],
        };
        yield* run.save({
          ...config,
          useModel: true,
          modelsByComplexity: { low, medium: request.modelSelection },
        });
        const reviewed = { ...selection, tasks: [{ ...request, modelSelection: low }] };
        expect((yield* run.prepare(reviewed))[0]?.modelSelection).toEqual(low);
        expect((yield* Effect.result(run.prepare(selection)))._tag).toBe("Failure");
        expect(
          (yield* Effect.result(
            run.prepare({
              ...selection,
              tasks: [{ ...request, modelSelection: { ...low, options: [] } }],
            }),
          ))._tag,
        ).toBe("Failure");
        yield* run.save({ ...config, useModel: true });
        for (const input of [
          { ...selection, scanAt: correction.scanAt - 1 },
          { ...selection, tasks: [request, request] },
          { ...selection, tasks: [{ ...request, branch: "master" }] },
          { ...selection, tasks: [{ ...request, baseRef: "--bad" }] },
          {
            ...selection,
            tasks: [
              request,
              { ...request, gid: "2", branch: "feature/MI-317-cron", complexity: "high" as const },
            ],
          },
        ])
          expect((yield* Effect.result(run.prepare(input)))._tag).toBe("Failure");
        tasks[0]!.completed = true;
        expect((yield* Effect.result(run.prepare(selection)))._tag).toBe("Failure");
        tasks[0]!.completed = false;
        matches.set("MI-315", "branch");
        expect((yield* Effect.result(run.prepare(selection)))._tag).toBe("Failure");
        yield* TestClock.adjust("1 minute");
        yield* run.scan;
        const rescan = yield* after(6);
        expect(estimates).toHaveLength(2);
        expect(rescan.tasks[0]).toMatchObject({
          decision: "skipped",
          work: "branch",
          override: "low",
        });
        const undo = { ...correction, previous: "low", complexity: null } as const;
        expect((yield* Effect.result(run.override(undo)))._tag).toBe("Failure");
        yield* run.override({ ...undo, scanAt: rescan.history[0]!.finishedAt });
        expect((yield* after(6)).tasks[0]).toMatchObject({
          decision: "skipped",
          complexity: "medium",
        });
        expect((yield* after(6)).tasks[0]?.override).toBeUndefined();
        yield* run.save({ ...config, excludedStatuses: ["Ready to start"] });
        const beforeExclusions = details;
        yield* TestClock.adjust("15 minutes");
        const filtered = yield* after(7);
        expect(filtered.history[0]).toMatchObject({
          trigger: "scheduled",
          assigned: 5,
          included: 3,
          excludedByStatus: 1,
          candidates: 1,
        });
        expect(checkedKeys).not.toContain("MI-315");
        expect(details - beforeExclusions).toBe(3);
        expect(filtered.tasks.some((task) => task.gid === "0")).toBe(false);
        yield* run.save({ ...config, useModel: true, excludedStatuses: ["Ready to start"] });
        yield* run.scan;
        const filteredManual = yield* after(8);
        expect(filteredManual.history[0]).toMatchObject({
          trigger: "manual",
          included: 3,
          excludedByStatus: 1,
        });
        expect(estimates).toEqual(["0", "4", "4"]);
        yield* run.save({ ...config, useModel: true, excludedStatuses: [] });
        yield* run.scan;
        const unfiltered = yield* after(9);
        expect(unfiltered.history[0]).toMatchObject({
          assigned: 5,
          included: 4,
          excludedByStatus: 0,
        });
        expect(unfiltered.tasks[0]).toMatchObject({
          key: "MI-315",
          decision: "skipped",
          work: "branch",
        });
        const commit = { hash: "b".repeat(40), at: Date.parse("2026-03-21T00:00:00Z") };
        matches.set("MI-315", commit);
        feedback =
          "Lijkt me wel handig zodat mensen op de productpagina verder kunnen vergelijken.";
        yield* run.scan;
        const follow = yield* after(10);
        expect(follow.tasks[0]).toMatchObject({
          decision: "review",
          feedback: { gid: "recent" },
          commit,
        });
        expect(isAsanaLocalRunnable(follow.tasks[0]!)).toBe(true);
        const followSelection = {
          ...selection,
          scanAt: follow.history[0]!.finishedAt,
          tasks: [
            { ...request, complexity: "medium" as const, brief: "Restore the existing control." },
          ],
        };
        expect((yield* run.prepare(followSelection))[0]?.notes).toContain(feedback);
        expect(
          (yield* Effect.result(
            run.prepare({
              ...followSelection,
              tasks: [{ ...followSelection.tasks[0]!, brief: "" }],
            }),
          ))._tag,
        ).toBe("Failure");
        feedback = "Please change the price calculation.";
        expect((yield* Effect.result(run.prepare(followSelection)))._tag).toBe("Failure");
        matches.set("MI-315", "branch");
        expect((yield* Effect.result(run.prepare(followSelection)))._tag).toBe("Failure");
        matches.set("MI-315", { ...commit, at: Date.parse(at) });
        yield* run.scan;
        const finished = yield* after(11);
        expect(finished.tasks[0]).toMatchObject({ decision: "skipped", work: "commit" });
        yield* asana.setConfig({ workspaceGid: "different" });
        const disconnected = yield* run.changes.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
        expect(disconnected.tasks).toEqual([]);
        const before = pages;
        yield* TestClock.adjust("30 minutes");
        yield* asana.setConfig({ workspaceGid: "ws" });
        const restored = yield* run.changes.pipe(
          Stream.filter((value) => value.config?.enabled === false),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        expect(restored.nextScanAt).toBeNull();
        expect(restored.config?.enabled).toBe(false);
        expect(restored.history).toEqual(finished.history);
        expect(pages).toBe(before);
        expect(new Set(methods)).toEqual(new Set(["GET"]));
      }).pipe(Effect.provide(AsanaAutoRun.layer.pipe(Layer.provideMerge(dependencies))));
    },
  );

  it.effect(
    "connects, fetches assigned tasks and detail, persists mappings, posts comments, and disconnects",
    () => {
      const writes: unknown[] = [];
      let rejectFollowers = false;
      const httpClient = makeFakeHttpClient(({ method, url, auth, body }) => {
        if (auth !== "Bearer good-pat") {
          return {
            status: 401,
            body: { errors: [{ message: "Not Authorized" }] },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/users/me") {
          return {
            status: 200,
            body: {
              data: {
                gid: "user-1",
                name: "Dean Muller",
                email: "dean@example.com",
                workspaces: [
                  { gid: "ws-1", name: "Stimmt" },
                  { gid: "ws-2", name: "Personal" },
                ],
              },
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks") {
          expect(url.searchParams.get("opt_fields")).toContain("custom_fields.id_prefix");
          expect(url.searchParams.get("opt_fields")).toContain("custom_fields.name");
          expect(url.searchParams.get("opt_fields")).not.toContain("html_notes");
          expect(url.searchParams.get("completed_since")).toBe("now");
          const offset = url.searchParams.get("offset");
          if (!offset) {
            return {
              status: 200,
              body: {
                data: [
                  {
                    gid: "task-1",
                    name: "GW-1274: Improve checkout",
                    custom_id: "GW-1274",
                    completed: false,
                    due_on: "2026-12-20",
                    due_at: null,
                    modified_at: "2026-12-19T12:00:00.000Z",
                    permalink_url: "https://app.asana.com/0/proj-1/task-1",
                    notes: "Task description",
                    assignee_section: { name: "Do today" },
                    projects: [{ gid: "proj-1", name: "Gartenwelt - In progress" }],
                    memberships: [
                      {
                        project: { gid: "proj-1", name: "Gartenwelt - In progress" },
                        section: { gid: "sec-1", name: "Sprint" },
                      },
                    ],
                    tags: [{ gid: "tag-1", name: "urgent", color: "red" }],
                    num_subtasks: 1,
                  },
                ],
                next_page: { offset: "page-2" },
              },
            };
          }
          return {
            status: 200,
            body: {
              data: [
                {
                  gid: "task-2",
                  name: "Security check",
                  custom_id: null,
                  custom_fields: [
                    { gid: "ref", name: "Reference", display_value: "GW-100" },
                    { gid: "id", name: "TS", id_prefix: null, display_value: "TS-2077" },
                    { gid: "project-status", name: "Projectstatus", display_value: "Development" },
                    { gid: "status", name: "Status", display_value: "Ready for production" },
                  ],
                  completed: false,
                  due_on: null,
                  due_at: null,
                  modified_at: "2026-12-18T12:00:00.000Z",
                  permalink_url: "https://app.asana.com/0/proj-2/task-2",
                  notes: "",
                  assignee_section: { name: "(no section)" },
                  projects: [{ gid: "proj-2", name: "Ter Steege - Backlog" }],
                  memberships: [],
                  tags: [],
                  num_subtasks: 0,
                },
              ],
              next_page: null,
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks/task-1") {
          expect(url.searchParams.get("opt_fields")).toContain("custom_fields.enum_value.color");
          return {
            status: 200,
            body: {
              data: {
                gid: "task-1",
                name: "GW-1274: Improve checkout",
                custom_id: "GW-1274",
                completed: false,
                due_on: "2026-12-20",
                due_at: null,
                modified_at: "2026-12-19T12:00:00.000Z",
                permalink_url: "https://app.asana.com/0/proj-1/task-1",
                notes: "Full notes",
                html_notes: "<body><strong>Full notes</strong></body>",
                assignee: { name: "Dean", photo: { image_60x60: "https://example.com/photo" } },
                dependencies: [{ gid: "task-2" }],
                custom_fields: [
                  {
                    gid: "id",
                    name: "GW",
                    representation_type: "custom_id",
                    display_value: "GW-1274",
                  },
                  {
                    gid: "priority",
                    name: "Priority",
                    enum_value: { gid: "mid", name: "Medium", color: "yellow-orange" },
                  },
                  {
                    gid: "areas",
                    name: "Areas",
                    multi_enum_values: [
                      { gid: "fe", name: "Frontend", color: "blue" },
                      { gid: "be", name: "Backend" },
                    ],
                  },
                  { gid: "empty", name: "Hours", display_value: null },
                  { gid: "disabled", name: "Old field", enabled: false },
                ],
                assignee_section: { name: "Do today" },
                projects: [{ gid: "proj-1", name: "Gartenwelt - In progress" }],
                memberships: [],
                tags: [],
                num_subtasks: 1,
              },
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks/task-1/dependencies") {
          return { status: 200, body: { data: [{ gid: "task-2", name: "Security check" }] } };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks/task-1/stories") {
          expect(url.searchParams.get("opt_fields")).toContain("html_text");
          if (url.searchParams.get("offset") === "next") {
            return {
              status: 200,
              body: { data: [{ gid: "reply", type: "comment", text: "Thanks!" }] },
            };
          }
          return {
            status: 200,
            body: {
              next_page: { offset: "next" },
              data: [
                {
                  gid: "story-system",
                  text: "Dean added this to Gartenwelt",
                  created_at: "2026-12-18T09:00:00.000Z",
                  created_by: { name: "Dean" },
                  type: "system",
                  resource_subtype: "added_to_project",
                },
                {
                  gid: "story-comment",
                  text: "Please check mobile layout too.",
                  html_text: "<body>Please check <strong>mobile</strong> layout too.</body>",
                  created_at: "2026-12-19T10:00:00.000Z",
                  created_by: {
                    name: "Colleague",
                    photo: { image_60x60: "https://example.com/author" },
                  },
                  type: "comment",
                  resource_subtype: "comment_added",
                },
              ],
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks/task-1/subtasks") {
          return {
            status: 200,
            body: {
              data: [
                {
                  gid: "sub-1",
                  name: "Verify checkout button",
                  completed: true,
                  due_on: "2026-12-19",
                  assignee: { name: "Dean Muller" },
                },
              ],
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/workspaces/ws-2/typeahead") {
          expect(url.searchParams.get("resource_type")).toBe("user");
          expect(url.searchParams.get("query")).toBe("Alex");
          return { status: 200, body: { data: [{ gid: "123", name: "Alex Smith" }] } };
        }
        if (method === "POST" && url.pathname === "/api/1.0/tasks/task-1/addFollowers") {
          writes.push(body);
          return rejectFollowers
            ? { status: 403, body: { errors: [{ message: "Sharing denied" }] } }
            : { status: 200, body: { data: {} } };
        }
        if (method === "POST" && url.pathname === "/api/1.0/tasks/task-1/stories") {
          const text = (body as { data?: { text?: string } })?.data?.text ?? "";
          writes.push(body);
          return {
            status: 201,
            body: {
              data: {
                gid: "story-new",
                text,
                created_at: "2026-12-19T16:00:00.000Z",
                created_by: { name: "Dean Muller" },
                type: "comment",
                resource_subtype: "comment_added",
              },
            },
          };
        }
        return { status: 404, body: { errors: [{ message: "Not found" }] } };
      });

      const configLayer = ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-asana-service-test-",
      });
      const layer = AsanaService.layer.pipe(
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provideMerge(
          Layer.mergeAll(
            configLayer,
            Layer.succeed(HttpClient.HttpClient, httpClient),
            Layer.succeed(HostProcess.Environment, {}),
          ),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      return Effect.gen(function* () {
        const asana = yield* AsanaService.AsanaService;

        const initial = yield* asana.status;
        expect(initial.connected).toBe(false);
        expect(initial.user).toBeNull();

        const badExit = yield* Effect.exit(asana.connect({ token: "bad-pat" }));
        expect(Exit.isFailure(badExit)).toBe(true);

        const stillDisconnected = yield* asana.status;
        expect(stillDisconnected.connected).toBe(false);

        const connected = yield* asana.connect({ token: "good-pat" });
        expect(connected.connected).toBe(true);
        expect(connected.source).toBe("secret");
        expect(connected.user?.name).toBe("Dean Muller");
        expect(connected.selectedWorkspaceGid).toBe("ws-1");

        const myTasks = yield* asana.myTasks({});
        expect(myTasks.tasks).toHaveLength(2);
        expect(myTasks.tasks[0]?.gid).toBe("task-1");
        expect(myTasks.tasks[0]?.assigneeSectionName).toBe("Do today");
        expect(myTasks.tasks[1]?.assigneeSectionName).toBeNull();
        expect(myTasks.tasks[1]?.customId).toBe("TS-2077");
        expect(myTasks.tasks[1]?.status).toBe("Ready for production");

        const detail = yield* asana.taskDetail({ taskGid: "task-1" });
        expect(detail.task.notes).toBe("Full notes");
        expect(detail.assignee).toEqual({ name: "Dean", photoUrl: "https://example.com/photo" });
        expect(detail.dependencies).toEqual([{ gid: "task-2", name: "Security check" }]);
        expect(detail.htmlNotes).toContain("<strong>Full notes</strong>");
        expect(detail.customFields).toMatchObject([
          { isId: true, displayValue: "GW-1274" },
          { selections: [{ name: "Medium", color: "yellow-orange" }] },
          {
            selections: [
              { name: "Frontend", color: "blue" },
              { name: "Backend", color: null },
            ],
          },
          { displayValue: null, selections: [] },
        ]);
        expect(detail.comments).toHaveLength(2);
        expect(detail.comments[0]?.authorPhotoUrl).toBe("https://example.com/author");
        expect(detail.comments[0]?.htmlText).toContain("<strong>mobile</strong>");
        expect(detail.comments[1]?.text).toBe("Thanks!");
        expect(detail.comments[0]?.text).toBe("Please check mobile layout too.");
        expect(detail.subtasks).toHaveLength(1);
        expect(detail.subtasks[0]?.completed).toBe(true);

        const mapped = yield* asana.setConfig({
          workspaceGid: "ws-2",
          projectMappings: { "proj-1": ProjectId.make("project-gw") },
        });
        expect(mapped.selectedWorkspaceGid).toBe("ws-2");
        expect(mapped.projectMappings["proj-1"]).toBe("project-gw");

        const posted = yield* asana.postComment({
          taskGid: "task-1",
          text: "Deployed to staging.",
        });
        expect(posted.comment.gid).toBe("story-new");
        const [alex] = yield* asana.searchUsers({ workspaceGid: "ws-2", query: "Alex" });
        expect(alex).toMatchObject({ gid: "123", name: "Alex Smith" });
        const taggedComment = {
          taskGid: "task-1",
          text: "  @Alex Smith & <team>\n@Sam, check @Alex Smith and @Sam",
          mentions: [
            { start: 2, userGid: "123", name: "Alex Smith" },
            { start: 23, userGid: "456", name: "Sam" },
            { start: 35, userGid: "123", name: "Alex Smith" },
          ],
        };
        const posting = yield* Effect.forkChild(asana.postComment(taggedComment));
        yield* TestClock.adjust("2 seconds");
        expect(writes).toEqual([
          { data: { text: "Deployed to staging." } },
          { data: { followers: ["123", "456"] } },
        ]);
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(posting);
        expect(writes[2]).toEqual({
          data: {
            html_text:
              '<body><a data-asana-gid="123"/> &amp; &lt;team&gt;\n<a data-asana-gid="456"/>, check <a data-asana-gid="123"/> and @Sam</body>',
          },
        });
        rejectFollowers = true;
        const rejected = yield* Effect.flip(asana.postComment(taggedComment));
        expect(rejected.operation).toBe("addFollowers");
        expect(writes).toHaveLength(4);
        expect(writes[3]).toEqual({ data: { followers: ["123", "456"] } });

        const disconnected = yield* asana.connect({ token: null });
        expect(disconnected.connected).toBe(false);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "deduplicates concurrent reads, caches viewer/tasks/detail, skips 0-subtask and inline dependency calls, and honors forceRefresh/invalidation",
    () => {
      const counts = new Map<string, number>();
      const bump = (key: string) => {
        counts.set(key, (counts.get(key) ?? 0) + 1);
      };
      let taskRevision = 1;
      let commentRevision = 1;

      const httpClient = makeFakeHttpClient(({ method, url }) => {
        bump(`${method} ${url.pathname}`);
        if (method === "GET" && url.pathname === "/api/1.0/users/me") {
          return {
            status: 200,
            body: {
              data: {
                gid: "user-1",
                name: "Dean Muller",
                email: "dean@example.com",
                workspaces: [{ gid: "ws-1", name: "Stimmt" }],
              },
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks") {
          return {
            status: 200,
            body: {
              data: [
                {
                  gid: "task-zero",
                  name: `GW-100: Rev ${taskRevision}`,
                  custom_id: "GW-100",
                  completed: false,
                  due_on: null,
                  modified_at: "2026-12-19T12:00:00.000Z",
                  permalink_url: "https://app.asana.com/0/proj-1/task-zero",
                  notes: "",
                  assignee_section: null,
                  projects: [{ gid: "proj-1", name: "Gartenwelt" }],
                  memberships: [
                    {
                      project: { gid: "proj-1" },
                      section: { gid: "sec-1", name: "Sprint" },
                    },
                  ],
                  tags: [],
                  num_subtasks: 0,
                },
              ],
              next_page: null,
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks/task-zero") {
          expect(url.searchParams.get("opt_fields")).toContain("dependencies.name");
          return {
            status: 200,
            body: {
              data: {
                gid: "task-zero",
                name: "GW-100: Rev 1",
                custom_id: "GW-100",
                completed: false,
                due_on: null,
                modified_at: "2026-12-19T12:00:00.000Z",
                permalink_url: "https://app.asana.com/0/proj-1/task-zero",
                notes: "Notes",
                dependencies: [{ gid: "dep-1", name: "Inline Dependency" }],
                projects: [{ gid: "proj-1", name: "Gartenwelt" }],
                memberships: [],
                tags: [],
                num_subtasks: 0,
              },
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks/task-zero/stories") {
          return {
            status: 200,
            body: {
              data: [
                {
                  gid: `story-${commentRevision}`,
                  text: `Comment rev ${commentRevision}`,
                  created_at: "2026-12-19T10:00:00.000Z",
                  created_by: { name: "Dean" },
                  type: "comment",
                  resource_subtype: "comment_added",
                },
              ],
              next_page: null,
            },
          };
        }
        if (method === "POST" && url.pathname === "/api/1.0/tasks/task-zero/stories") {
          commentRevision += 1;
          return {
            status: 201,
            body: {
              data: {
                gid: `story-${commentRevision}`,
                text: `Comment rev ${commentRevision}`,
                created_at: "2026-12-19T11:00:00.000Z",
                created_by: { name: "Dean" },
                type: "comment",
                resource_subtype: "comment_added",
              },
            },
          };
        }
        return { status: 404, body: { errors: [{ message: "Not found" }] } };
      });

      const configLayer = ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-asana-service-cache-test-",
      });
      const layer = AsanaService.layer.pipe(
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provideMerge(
          Layer.mergeAll(
            configLayer,
            Layer.succeed(HttpClient.HttpClient, httpClient),
            Layer.succeed(HostProcess.Environment, {}),
          ),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      return Effect.gen(function* () {
        const asana = yield* AsanaService.AsanaService;
        yield* asana.connect({ token: "good-pat" });
        expect(counts.get("GET /api/1.0/users/me")).toBe(1);

        // Concurrent myTasks reuse cached viewer and deduplicate upstream /tasks call
        const [first, second] = yield* Effect.all([asana.myTasks({}), asana.myTasks({})], {
          concurrency: 2,
        });
        expect(counts.get("GET /api/1.0/users/me")).toBe(1);
        expect(counts.get("GET /api/1.0/tasks")).toBe(1);
        expect(first.tasks[0]?.memberships[0]?.project.name).toBe("Gartenwelt");
        expect(second.tasks[0]?.name).toBe("GW-100: Rev 1");

        // Warm status reuses cached viewer
        yield* asana.status;
        expect(counts.get("GET /api/1.0/users/me")).toBe(1);

        // forceRefresh bypasses myTasks TTL cache
        taskRevision = 2;
        const refreshed = yield* asana.myTasks({ forceRefresh: true });
        expect(counts.get("GET /api/1.0/tasks")).toBe(2);
        expect(refreshed.tasks[0]?.name).toBe("GW-100: Rev 2");

        // taskDetail skips /subtasks (0 subtasks known) and /dependencies (inline names returned)
        const [detail1, detail2] = yield* Effect.all(
          [asana.taskDetail({ taskGid: "task-zero" }), asana.taskDetail({ taskGid: "task-zero" })],
          { concurrency: 2 },
        );
        expect(counts.get("GET /api/1.0/tasks/task-zero")).toBe(1);
        expect(counts.get("GET /api/1.0/tasks/task-zero/stories")).toBe(1);
        expect(counts.get("GET /api/1.0/tasks/task-zero/subtasks")).toBeUndefined();
        expect(counts.get("GET /api/1.0/tasks/task-zero/dependencies")).toBeUndefined();
        expect(detail1.dependencies).toEqual([{ gid: "dep-1", name: "Inline Dependency" }]);
        expect(detail2.comments[0]?.text).toBe("Comment rev 1");

        // postComment invalidates taskDetail cache for that task
        yield* asana.postComment({ taskGid: "task-zero", text: "New comment" });
        const detailAfterComment = yield* asana.taskDetail({ taskGid: "task-zero" });
        expect(counts.get("GET /api/1.0/tasks/task-zero")).toBe(2);
        expect(detailAfterComment.comments[0]?.text).toBe("Comment rev 2");
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("refuses HTTP redirects on outbound Asana requests", () => {
    const redirectModes: Array<string | undefined> = [];
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      redirectModes.push(init?.redirect);
      if (init?.redirect === "error") throw new TypeError("fetch failed");
      return Response.json({
        data: { gid: "user-1", name: "Dean", email: null, workspaces: [] },
      });
    };

    const configLayer = ServerConfig.layerTest(process.cwd(), {
      prefix: "t3-asana-service-redirect-test-",
    });
    const layer = AsanaService.layer.pipe(
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          configLayer,
          FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))),
          Layer.succeed(HostProcess.Environment, {}),
        ),
      ),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );

    return Effect.gen(function* () {
      const asana = yield* AsanaService.AsanaService;
      const error = yield* Effect.flip(asana.connect({ token: "good-pat" }));
      expect(error.reason).toBe("failed");
      expect(redirectModes).toEqual(["error"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("bounds story pagination by page limit, cycle detection, and comment cap", () => {
    const storyCalls = new Map<string, number>();

    const httpClient = makeFakeHttpClient(({ method, url }) => {
      if (method === "GET" && url.pathname === "/api/1.0/users/me") {
        return {
          status: 200,
          body: {
            data: { gid: "user-1", name: "Dean", workspaces: [{ gid: "ws-1", name: "Stimmt" }] },
          },
        };
      }
      const taskMatch = /^\/api\/1\.0\/tasks\/(task-[a-z]+)$/.exec(url.pathname);
      if (method === "GET" && taskMatch) {
        return {
          status: 200,
          body: { data: { gid: taskMatch[1], name: taskMatch[1], num_subtasks: 0 } },
        };
      }
      if (method === "GET" && /^\/api\/1\.0\/tasks\/task-[a-z]+\/subtasks$/.test(url.pathname)) {
        return { status: 200, body: { data: [] } };
      }
      const storiesMatch = /^\/api\/1\.0\/tasks\/(task-[a-z]+)\/stories$/.exec(url.pathname);
      if (method === "GET" && storiesMatch) {
        const taskGid = storiesMatch[1]!;
        const count = (storyCalls.get(taskGid) ?? 0) + 1;
        storyCalls.set(taskGid, count);

        if (taskGid === "task-cycle") {
          return {
            status: 200,
            body: {
              data: [{ gid: `c-${count}`, type: "comment", text: `Cycle ${count}` }],
              next_page: { offset: "same-offset" },
            },
          };
        }
        if (taskGid === "task-pages") {
          return {
            status: 200,
            body: {
              data: [{ gid: `p-${count}`, type: "comment", text: `Page ${count}` }],
              next_page: { offset: `offset-${count}` },
            },
          };
        }
        if (taskGid === "task-flood") {
          return {
            status: 200,
            body: {
              data: Array.from({ length: 600 }, (_, i) => ({
                gid: `f-${i}`,
                type: "comment",
                text: `Flood ${i}`,
              })),
              next_page: { offset: "more" },
            },
          };
        }
      }
      return { status: 404, body: { errors: [{ message: "Not found" }] } };
    });

    const configLayer = ServerConfig.layerTest(process.cwd(), {
      prefix: "t3-asana-service-pagination-test-",
    });
    const layer = AsanaService.layer.pipe(
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          configLayer,
          Layer.succeed(HttpClient.HttpClient, httpClient),
          Layer.succeed(HostProcess.Environment, {}),
        ),
      ),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );

    return Effect.gen(function* () {
      const asana = yield* AsanaService.AsanaService;
      yield* asana.connect({ token: "good-pat" });

      const cycle = yield* asana.taskDetail({ taskGid: "task-cycle" });
      expect(storyCalls.get("task-cycle")).toBe(2);
      expect(cycle.comments).toHaveLength(2);

      const paged = yield* asana.taskDetail({ taskGid: "task-pages" });
      expect(storyCalls.get("task-pages")).toBe(5);
      expect(paged.comments).toHaveLength(5);

      const flooded = yield* asana.taskDetail({ taskGid: "task-flood" });
      expect(storyCalls.get("task-flood")).toBe(1);
      expect(flooded.comments).toHaveLength(500);
    }).pipe(Effect.provide(layer));
  });
});
