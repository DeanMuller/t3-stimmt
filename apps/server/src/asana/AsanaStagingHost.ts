import {
  isAsanaBranchName,
  isDeploymentBranch,
  type AsanaBatchTask,
  type AsanaDeployment,
  type AsanaServiceError,
  type AsanaStaging,
} from "@t3tools/contracts";
import { SecretResolver } from "@t3tools/secret-provider-core/server/SecretResolver";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpIncomingMessage } from "effect/http";

import { ProcessRunner } from "../processRunner.ts";
import type { StagingBrowser } from "./AsanaSiteSandbox.ts";

type Problem = NonNullable<AsanaDeployment["problem"]>;
const SHA_RE = /^[a-f0-9]{40}$/;
const PrSchema = Schema.Struct({
  number: Schema.Int.check(Schema.isGreaterThan(0)),
  state: Schema.String,
  head: Schema.Struct({
    sha: Schema.String,
    ref: Schema.String,
    repo: Schema.NullOr(Schema.Struct({ full_name: Schema.String })),
  }),
  base: Schema.Struct({ ref: Schema.String }),
});
const decodePr = Schema.decodeUnknownOption(Schema.fromJsonString(PrSchema));
const decodePrs = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(PrSchema)));
const encodePr = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      title: Schema.String,
      head: Schema.String,
      base: Schema.String,
      body: Schema.String,
    }),
  ),
);
const decodeRuns = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      workflow_runs: Schema.Array(
        Schema.Struct({
          head_sha: Schema.String,
          head_branch: Schema.NullOr(Schema.String),
          event: Schema.String,
          status: Schema.String,
          conclusion: Schema.NullOr(Schema.String),
        }),
      ),
    }),
  ),
);
const decodeWorkflow = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ state: Schema.String })),
);
const GIT_FLAGS = [
  "--no-replace-objects",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "push.followTags=false",
  "-c",
  "http.followRedirects=false",
];
const HOST_ENV = {
  GIT_NO_LAZY_FETCH: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_ALLOW_PROTOCOL: "https:ssh",
  GH_PROMPT_DISABLED: "1",
  GH_DEBUG: "",
};

export function githubRepository(url: string) {
  return /^(?:git@github\.com:|https:\/\/github\.com\/|ssh:\/\/git@github\.com\/)([a-z0-9-]+\/[a-z0-9_.-]+?)(?:\.git)?$/i
    .exec(url)?.[1]
    ?.toLowerCase();
}

export const makeStagingHost = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const process = yield* ProcessRunner;
  const secrets = yield* SecretResolver;

  const readRevision = Effect.fn("AsanaStaging.readRevision")(
    function* (target: AsanaStaging, creds?: StagingBrowser["credentials"]) {
      const req = HttpClientRequest.get(target.origin + target.revisionPath, {
        headers: { "cache-control": "no-cache" },
      });
      const res = yield* http.execute(
        creds ? req.pipe(HttpClientRequest.basicAuth(creds.username, creds.password)) : req,
      );
      if (res.status === 401 && /^Basic\b/i.test(res.headers["www-authenticate"] ?? ""))
        return "challenge";
      if (res.status !== 200) return yield* Effect.fail("revision" as const);
      const id = (yield* res.text).trim();
      return SHA_RE.test(id) ? id : yield* Effect.fail("revision" as const);
    },
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error", cache: "no-store" }),
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(128)),
    Effect.timeout("10 seconds"),
    Effect.mapError(() => "revision" as const),
  );

  const bind = (root: string, target: AsanaStaging) => {
    // Limit a successful Basic Auth challenge to one delivery, including all its revision polls.
    let credentials: StagingBrowser["credentials"];

    const revision = Effect.fn("AsanaStaging.revision")(function* () {
      let current = yield* readRevision(target, credentials);
      if (current === "challenge") {
        if (credentials) return yield* Effect.fail("auth" as const);
        credentials = { username: "dev", password: "dev" };
        current = yield* readRevision(target, credentials);
        if (current === "challenge" && target.login) {
          const { provider, reference } = target.login;
          const [username, password] = yield* secrets.read(
            ["username", "password"].map((f) => ({ provider, reference: `${reference}/${f}` })),
            { fresh: true },
          );
          if (!username || !password || username.includes(":"))
            return yield* Effect.fail("auth" as const);
          credentials = { username, password };
          current = yield* readRevision(target, credentials);
        }
        if (current === "challenge") return yield* Effect.fail("auth" as const);
      }
      return { current, access: { origin: target.origin, credentials } };
    });

    const run = (command: "git" | "gh", args: string[], problem: Problem, stdin?: string) =>
      process
        .run({
          command,
          cwd: root,
          args,
          stdin,
          timeout: "60 seconds",
          env: HOST_ENV,
          maxOutputBytes: 1024 * 1024,
        })
        .pipe(
          Effect.mapError(() => problem),
          Effect.flatMap((r) =>
            r.code === 0 && !r.stdoutTruncated && !r.stdoutInvalidUtf8
              ? Effect.succeed(r.stdout.trim())
              : Effect.fail(problem),
          ),
        );
    const git = (args: string[], problem: Problem = "repository", stdin?: string) =>
      run("git", [...GIT_FLAGS, ...args], problem, stdin);
    const request = (endpoint: string, reason: Problem, body?: string) =>
      run(
        "gh",
        [
          "api",
          "--hostname",
          "github.com",
          `repos/${target.repository}/${endpoint}`,
          ...(body === undefined ? [] : ["--method", "POST", "--input", "-"]),
        ],
        reason,
        body,
      );

    const repository = Effect.fn("AsanaStaging.repository")(function* () {
      const [url, fetchUrl] = yield* Effect.all(
        [
          git(["remote", "get-url", "--push", "--all", "origin"]),
          git(["remote", "get-url", "--all", "origin"]),
        ],
        { concurrency: 2 },
      );
      const expected = target.repository.toLowerCase();
      return githubRepository(url) === expected && githubRepository(fetchUrl) === expected
        ? url
        : yield* Effect.fail("repository" as const);
    });

    const tip = Effect.fn("AsanaStaging.tip")(function* (branch: string) {
      if (!isAsanaBranchName(branch)) return yield* Effect.fail("branch" as const);
      const ref = "refs/heads/" + branch;
      const [, data] = yield* Effect.all(
        [repository(), git(["ls-remote", "--symref", "origin", "HEAD", ref])],
        {
          concurrency: 2,
        },
      );
      if (
        !data.includes("ref: refs/heads/") ||
        (branch !== "master" && data.includes(`ref: ${ref}\tHEAD`))
      )
        return yield* Effect.fail("branch" as const);
      const value = data
        .split("\n")
        .find((l) => l.endsWith("\t" + ref))
        ?.split("\t")[0];
      if (value && !SHA_RE.test(value)) return yield* Effect.fail("repository" as const);
      return value;
    });

    const commit = Effect.fn("AsanaStaging.commit")(function* (
      tree: string,
      parent: string,
      message: string,
    ) {
      if (!SHA_RE.test(tree) || !SHA_RE.test(parent)) return yield* Effect.fail("commit" as const);
      const id = yield* git(["commit-tree", tree, "-p", parent], "commit", message + "\n");
      return SHA_RE.test(id) ? id : yield* Effect.fail("commit" as const);
    });

    const push = Effect.fn("AsanaStaging.push")(function* (
      branch: string,
      commitId: string,
      beforePush: Effect.Effect<unknown, Problem | AsanaServiceError>,
      base?: string,
    ) {
      if (
        !SHA_RE.test(commitId) ||
        !isAsanaBranchName(branch) ||
        /^(master|main|prod|production|release)$/i.test(branch) ||
        (base !== undefined
          ? !isDeploymentBranch(branch) || !SHA_RE.test(base)
          : isDeploymentBranch(branch))
      )
        return yield* Effect.fail("branch" as const);
      if (base && (yield* git(["rev-parse", commitId + "^"])) !== base)
        return yield* Effect.fail("commit" as const);
      const [currentTip, url] = yield* Effect.all([tip(branch), repository()], { concurrency: 2 });
      if (currentTip !== base) return yield* Effect.fail("moved" as const);
      const ref = "refs/heads/" + branch;
      yield* beforePush;
      // An explicit lease prevents recreating a deleted staging branch or replacing a new task branch.
      yield* git(
        [
          "push",
          "--porcelain",
          "--no-follow-tags",
          "--recurse-submodules=no",
          `--force-with-lease=${ref}:${base ?? ""}`,
          url,
          `${commitId}:${ref}`,
        ],
        "push",
      );
    });

    const track = Effect.fn("AsanaStaging.track")(function* (
      branch: string,
      commitId: string,
      base: string,
    ) {
      const ref = "refs/remotes/origin/" + branch;
      const previous = yield* git(["rev-parse", "--verify", "--quiet", ref]).pipe(
        Effect.orElseSucceed(() => ""),
      );
      if (!previous || previous === base)
        yield* git(["update-ref", "--no-deref", ref, commitId, previous]).pipe(Effect.ignore());
    });

    const workflow = Effect.fn("AsanaStaging.workflow")(function* (branch: string, id?: string) {
      if (!target.workflow) return true;
      const endpoint = "actions/workflows/" + target.workflow;
      if (!id) {
        const cfg = decodeWorkflow(yield* request(endpoint, "workflow"));
        return Option.isSome(cfg) && cfg.value.state === "active"
          ? true
          : yield* Effect.fail("workflow" as const);
      }
      const res = decodeRuns(
        yield* request(
          `${endpoint}/runs?event=push&head_sha=${id}&branch=${encodeURIComponent(branch)}&per_page=5`,
          "workflow",
        ).pipe(Effect.retry({ times: 2, schedule: Schedule.spaced("2 seconds") })),
      );
      if (Option.isNone(res)) return yield* Effect.fail("workflow" as const);
      const item = res.value.workflow_runs.find(
        (r) => r.head_sha === id && r.event === "push" && r.head_branch === branch,
      );
      if (!item || item.status !== "completed") return false;
      return item.conclusion === "success" ? true : yield* Effect.fail("workflow" as const);
    });

    const pullRequest = Effect.fn("AsanaStaging.pullRequest")(function* (
      task: AsanaBatchTask,
      id: string,
      staged: string,
    ) {
      const owner = target.repository.split("/")[0]!;
      const match = (r: typeof PrSchema.Type) =>
        r.head.repo?.full_name.toLowerCase() === target.repository.toLowerCase() &&
        r.head.ref === task.branch &&
        r.head.sha === id &&
        r.base.ref === "master";
      const response = decodePrs(
        yield* request(
          "pulls?base=master&state=all&head=" + encodeURIComponent(`${owner}:${task.branch}`),
          "pullRequest",
        ),
      );
      if (Option.isNone(response)) return yield* Effect.fail("pullRequest" as const);
      const previous = response.value.find(match);
      if (previous)
        return previous.state === "open"
          ? previous.number
          : yield* Effect.fail("pullRequest" as const);
      if (response.value.length || (yield* tip(task.branch)) !== id)
        return yield* Effect.fail("branch" as const);
      const title = task.name.trim().replace(/\s+/g, " ");
      const check =
        task.site?.kind === "magento"
          ? "Quantity controls and guest cart"
          : "Page navigation and back";
      const result = decodePr(
        yield* request(
          "pulls",
          "pullRequest",
          encodePr({
            head: task.branch,
            base: "master",
            title: (title.startsWith(task.key) ? title : `${task.key} · ${title}`).slice(0, 200),
            body: [
              `Changes for ${task.key}.`,
              "## Verification",
              `- ${check} passed on desktop and mobile, locally and on staging.`,
              `- ${target.origin}/${task.site?.path ?? ""}`,
              `- Verified staging batch commit \`${staged}\`.`,
              task.stagingEvidence?.flow?.missingImages || task.evidence?.flow?.missingImages
                ? "- Some images did not load during verification. Review the screenshots."
                : "",
            ]
              .filter(Boolean)
              .join("\n"),
          }),
        ),
      );
      return Option.isSome(result) && match(result.value) && result.value.state === "open"
        ? result.value.number
        : yield* Effect.fail("pullRequest" as const);
    });

    const master = Effect.fn("AsanaStaging.master")(function* (sources: readonly string[]) {
      const head = yield* tip("master");
      if (!head || !sources.length || sources.some((id) => !SHA_RE.test(id)))
        return yield* Effect.fail("branch" as const);
      if (!(yield* Effect.isSuccess(git(["cat-file", "-e", head + "^{commit}"])))) {
        yield* git(
          [
            "fetch",
            "--no-write-fetch-head",
            "--no-tags",
            "--no-recurse-submodules",
            yield* repository(),
            head,
          ],
          "branch",
        );
      }
      yield* Effect.forEach(
        [...new Set(sources)],
        (id) => git(["merge-base", "--is-ancestor", id, head], "branch"),
        {
          concurrency: 4,
        },
      );
      return head;
    });

    return { tip, commit, push, track, workflow, pullRequest, master, revision };
  };
  return { bind };
});
