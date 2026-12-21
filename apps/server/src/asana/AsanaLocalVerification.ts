// oxlint-disable effecttsgo/node-builtin-import -- synchronous sha1 blob hashing avoids spawning git hash-object subprocesses
import * as NodeCrypto from "node:crypto";
import {
  AsanaLocalCheck,
  AsanaSiteFailure,
  isAsanaBranchName,
  isAsanaSitePath,
  type AsanaLocalRun,
  type AsanaServiceError,
  type AsanaSiteCheck,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { ServerConfig } from "../config.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProcessRunner } from "../processRunner.ts";
import { runGitCommand } from "./asanaShared.ts";
import {
  craftRouter,
  siteBootstrap,
  siteBrowserCheck,
  siteProxy,
  siteSandbox,
  type StagingBrowser,
} from "./AsanaSiteSandbox.ts";

const decodeCheck = Schema.decodeUnknownOption(AsanaLocalCheck);
const decodeFailure = Schema.decodeUnknownOption(Schema.fromJsonString(AsanaSiteFailure));
const encodeCheck = Schema.encodeSync(Schema.fromJsonString(AsanaLocalCheck));
const encodeSnapshot = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const siteParams = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      port: Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 })),
      page: Schema.String.check(Schema.makeFilter(isAsanaSitePath)),
      unavailable: Schema.String.check(Schema.makeFilter(isAsanaSitePath)),
      differentLock: Schema.Boolean,
    }),
  ),
);

type SiteProof = Omit<NonNullable<AsanaLocalRun["evidence"]>, "revision">;
const DIFF_BASE = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--binary"];
const SANDBOX_FILES = {
  "sandbox.sh": siteSandbox,
  "nginx.conf": siteProxy,
  "setup.php": siteBootstrap,
  "router.php": craftRouter,
} as const;

const hashBlob = (content: string) => {
  const buf = Buffer.from(content, "utf8");
  return NodeCrypto.createHash("sha1").update(`blob ${buf.byteLength}\0`).update(buf).digest("hex");
};

export function localCheck(input: unknown): AsanaLocalCheck | undefined {
  const decoded = decodeCheck(input);
  if (Option.isNone(decoded) || !URL.canParse(decoded.value.url)) return undefined;
  const u = new URL(decoded.value.url);
  if (
    !["http:", "https:"].includes(u.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) ||
    Number(u.port) < 1024 ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  )
    return undefined;
  return { url: u.href, expected: decoded.value.expected };
}

export const makeVerification = Effect.gen(function* () {
  const threads = yield* ThreadManagementService;
  const projects = yield* ProjectStoreV2;
  const sites = yield* Semaphore.make(1);
  const process = yield* ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stateDir = (yield* ServerConfig).stateDir;
  const evidenceDir = path.join(stateDir, "asana-evidence");

  const discard = Effect.fn("AsanaLocalVerification.discard")(function* (desktop: string) {
    const dir = path.dirname(desktop);
    if (path.dirname(dir) !== evidenceDir || !/^[0-9a-f-]{36}$/i.test(path.basename(dir))) return;
    yield* fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore());
  });

  const snapshot = Effect.fn("AsanaLocalVerification.snapshot")(
    function* (run: AsanaLocalRun, includePatch = false) {
      const shell = yield* threads.getThreadShell(run.threadId);
      if (
        !shell?.worktreePath ||
        shell.projectId !== run.projectId ||
        shell.deletedAt ||
        !isAsanaBranchName(run.baseRef)
      )
        return null;
      const cwd = shell.worktreePath;
      const git = (args: string[], diffFile = false) =>
        runGitCommand(process, {
          cwd,
          args: ["--no-replace-objects", ...args],
          maxOutputBytes: 4_000_000,
          allowedCodes: diffFile ? [1] : undefined,
          onError: () => "workspace" as const,
        }).pipe(Effect.map((r) => r.stdout));

      const [symRef, gitDir, headSha] = (yield* git([
        "rev-parse",
        "--symbolic-full-name",
        "HEAD",
        "--git-dir",
        "HEAD",
      ]))
        .trim()
        .split("\n");
      if (symRef !== "refs/heads/" + run.branch || gitDir === ".git" || !headSha) return null;

      const base = run.baseRef.replace(/^origin\//, "");
      const tracking = "refs/remotes/origin/" + base;
      const { status, tracked } = yield* Effect.all(
        {
          ancestor: Effect.gen(function* () {
            const hasTracking = yield* Effect.isSuccess(
              git(["show-ref", "--verify", "--quiet", tracking]),
            );
            // The patch contains uncommitted changes only; a task commit would silently disappear.
            yield* git([
              "merge-base",
              "--is-ancestor",
              headSha,
              hasTracking ? tracking : "refs/heads/" + base,
            ]);
          }),
          status: git(["status", "--porcelain=v1", "--no-renames", "-z", "--untracked-files=all"]),
          tracked: git([...DIFF_BASE, "HEAD", "--"]),
        },
        { concurrency: 3 },
      );

      const rows = status.split("\0").filter(Boolean);
      if (
        rows.length > 200 ||
        rows.some(
          (r) => r.startsWith("U") || r[1] === "U" || r.startsWith("AA") || r.startsWith("DD"),
        )
      )
        return null;

      const hasStaged = rows.some((r) => r[0] !== " " && r[0] !== "?");
      const [staged, added] = yield* Effect.all(
        [
          hasStaged ? git([...DIFF_BASE, "--cached", "HEAD", "--"]) : Effect.succeed(""),
          Effect.forEach(
            rows.filter((r) => r.startsWith("?? ")),
            Effect.fnUntraced(function* (row) {
              const patch = yield* git(
                [...DIFF_BASE, "--no-index", "--", "/dev/null", row.slice(3)],
                true,
              );
              return { hash: hashBlob(patch), patch: includePatch ? patch : "", len: patch.length };
            }),
            { concurrency: 6 },
          ),
        ],
        { concurrency: 2 },
      );
      if (includePatch && tracked.length + added.reduce((n, f) => n + f.len, 0) > 12_000_000)
        return yield* Effect.fail("workspace" as const);

      const revision = hashBlob(
        encodeSnapshot([
          headSha + "\n",
          status,
          tracked,
          staged,
          ...added.map((f) => f.hash + "\n"),
        ]),
      );
      return {
        cwd,
        head: headSha,
        files: rows.slice(0, 30).map((r) => r.slice(3)),
        fileCount: rows.length,
        revision,
        patch: includePatch ? tracked + added.map((f) => f.patch).join("") : undefined,
      };
    },
    Effect.orElseSucceed(() => null),
  );

  const hasScreenshots = Effect.fn("AsanaLocalVerification.hasScreenshots")(
    function* (proof: SiteProof) {
      const files = [
        proof.desktop,
        proof.mobile,
        proof.flow?.desktop,
        proof.flow?.mobile,
        proof.flow?.unavailable,
      ].filter((f): f is string => Boolean(f));
      return (yield* Effect.forEach(files, (f) => fs.exists(f), {
        concurrency: "unbounded",
      })).every(Boolean);
    },
    Effect.orElseSucceed(() => false),
  );

  const pageCheck = (check: AsanaLocalCheck) => `async page => {
  const {url,expected}=${encodeCheck(check)},origin=new URL(url).origin,ctx=page.context();
  await ctx.route("**/*",async route=>{
    if(new URL(route.request().url()).origin!==origin||!["GET","HEAD"].includes(route.request().method()))return route.abort();
    const r=await route.fetch({maxRedirects:0,timeout:10000});
    return r.status()>=300&&r.status()<400?route.abort():route.fulfill({response:r});
  });
  await ctx.routeWebSocket("**/*",s=>s.close());
  const shot=async(tab,width,height,file)=>{
    await tab.setViewportSize({width,height});
    const res=await tab.goto(url,{waitUntil:"domcontentloaded",timeout:10000});
    if(!res?.ok()||new URL(tab.url()).origin!==origin)throw Error("Page unavailable");
    const m=tab.getByText(expected,{exact:false}).filter({visible:true}).first();
    await m.waitFor({state:"visible",timeout:5000});await m.scrollIntoViewIfNeeded({timeout:5000});
    await tab.screenshot({path:file,animations:"disabled",timeout:5000});
  };
  const mTab=await ctx.newPage();
  try{await Promise.all([shot(page,1440,900,"desktop.png"),shot(mTab,390,844,"mobile.png")]);}
  finally{await mTab.close();}
  return "asana-check-passed";
}`;

  const browser = Effect.fn("AsanaLocalVerification.browser")(function* (
    cwd: string,
    code: string,
    flow?: NonNullable<AsanaLocalRun["evidence"]>["flow"],
    onFailure?: (check: AsanaSiteFailure) => void,
    privateCode = false,
  ) {
    const session = "-s=asana-" + path.basename(cwd).slice(0, 12);
    const cli = (args: string[]) =>
      process.run({
        command: "playwright-cli",
        args: [session, "--raw", ...args],
        cwd,
        timeout: flow && args[0] === "run-code" ? "4 minutes" : "45 seconds",
        maxOutputBytes: 64_000,
      });
    const proof: SiteProof = {
      desktop: path.join(cwd, "desktop.png"),
      mobile: path.join(cwd, "mobile.png"),
      flow,
    };
    const passed = yield* Effect.gen(function* () {
      if ((yield* cli(["open", "about:blank"])).code !== 0) return null;
      const result = yield* privateCode
        ? Effect.scoped(
            Effect.gen(function* () {
              // Staging credentials must stay out of process arguments and screenshot folders.
              const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-stage-" });
              const file = path.join(dir, "check.js");
              yield* fs.writeFileString(file, code, { mode: 0o600 });
              return yield* cli(["run-code", "--filename=" + file]);
            }),
          )
        : cli(["run-code", code]);
      if (result.code !== 0) return null;
      const outcome = result.stdout.trim();
      const failed = decodeFailure(outcome);
      if (Option.isSome(failed)) {
        onFailure?.(failed.value);
        return null;
      }
      if (!(yield* hasScreenshots(proof))) return null;
      if (outcome === '"asana-check-passed"') return proof;
      if (flow && outcome === '"asana-check-passed-missing-images"')
        return { ...proof, flow: { ...flow, missingImages: true } };
      return null;
    }).pipe(
      Effect.ensuring(cli(["close"]).pipe(Effect.ignore())),
      Effect.orElseSucceed(() => null),
    );
    if (!passed) return flow ? ("functional" as const) : ("playwright" as const);
    yield* fs
      .remove(path.join(cwd, ".playwright-cli"), { recursive: true, force: true })
      .pipe(Effect.ignore());
    return passed;
  });

  const withEvidence = Effect.fn("AsanaLocalVerification.withEvidence")(function* (
    captureFn: (cwd: string) => Effect.Effect<SiteProof | "functional" | "playwright">,
  ) {
    const cwd = path.join(evidenceDir, yield* randomUuidV4);
    yield* fs.makeDirectory(cwd, { recursive: true });
    let keep = false;
    return yield* captureFn(cwd).pipe(
      Effect.tap((r) =>
        Effect.sync(() => {
          keep = typeof r !== "string";
        }),
      ),
      Effect.ensuring(
        Effect.suspend(() => (keep ? Effect.void : discard(path.join(cwd, "desktop.png")))),
      ),
    );
  });

  const runSiteFlow = Effect.fn("AsanaLocalVerification.runSiteFlow")(function* (opts: {
    check: AsanaSiteCheck;
    port: number;
    unavailable: string;
    differentLock?: boolean;
    remote?: StagingBrowser;
  }) {
    let failedCheck: AsanaSiteFailure | undefined;
    const proof = yield* withEvidence((cwd) =>
      browser(
        cwd,
        siteBrowserCheck(opts.check, opts.port, opts.unavailable, opts.remote),
        {
          path: "/" + opts.check.path,
          ...(opts.differentLock !== undefined ? { differentLock: opts.differentLock } : {}),
          desktop: path.join(cwd, "flow-desktop.png"),
          mobile: path.join(cwd, "flow-mobile.png"),
          ...(opts.unavailable
            ? {
                unavailable: path.join(cwd, "unavailable.png"),
                ...(opts.remote ? {} : { unavailablePath: opts.unavailable }),
              }
            : {}),
        },
        (f) => {
          failedCheck = f;
        },
        Boolean(opts.remote),
      ),
    );
    return { proof, failedCheck };
  });

  const runSandbox = (sandbox: string, id: string, args: string[]) =>
    process.run({
      command: "bash",
      args: ["sandbox.sh", "t3-site-" + id, ...args],
      cwd: sandbox,
      timeout: args[0] === "clean" ? "60 seconds" : "12 minutes",
      outputMode: "truncate",
      maxOutputBytes: 64000,
    });

  const cleanupSite = Effect.fn("AsanaLocalVerification.cleanupSite")(
    function* (id: string) {
      const sandbox = yield* fs.makeTempDirectoryScoped({ prefix: "t3-asana-clean-" });
      yield* fs.writeFileString(path.join(sandbox, "sandbox.sh"), siteSandbox);
      return (yield* runSandbox(sandbox, id, ["clean"])).code === 0;
    },
    Effect.scoped,
    Effect.orElseSucceed(() => false),
  );

  const site = Effect.fn("AsanaLocalVerification.site")(
    function* (
      id: string,
      projectId: AsanaLocalRun["projectId"],
      tree: string,
      checks: readonly AsanaSiteCheck[],
      progress?: (
        index: number,
        result?: SiteProof | "functional" | "playwright",
        failedCheck?: AsanaSiteFailure,
      ) => Effect.Effect<void, AsanaServiceError>,
    ) {
      const check = checks.find((item) => !item.path) ?? checks[0];
      if (!check || checks.some((item) => item.kind !== check.kind)) return "setup" as const;
      const project = yield* projects.get(projectId);
      if (Option.isNone(project) || project.value.archivedAt) return "workspace" as const;
      const sandbox = yield* fs.makeTempDirectoryScoped({ prefix: "t3-asana-site-" });
      yield* Effect.forEach(
        Object.entries(SANDBOX_FILES),
        ([file, text]) => fs.writeFileString(path.join(sandbox, file), text),
        { concurrency: 4 },
      );
      const cleanup = runSandbox(sandbox, id, ["clean"]).pipe(
        Effect.map((r) => r.code === 0),
        Effect.orElseSucceed(() => false),
      );
      if (!(yield* cleanup)) return "ddev" as const;
      let removed = false;
      const result = yield* Effect.gen(function* () {
        const setup = yield* runSandbox(sandbox, id, [
          project.value.workspaceRoot,
          tree,
          check.kind,
          check.path,
          path.join(stateDir, "asana-site-media"),
        ]);
        if (setup.code !== 0)
          return setup.code === 20 || setup.stdout.startsWith("copying")
            ? ("setup" as const)
            : ("ddev" as const);
        const decoded = siteParams(yield* fs.readFileString(path.join(sandbox, "params.json")));
        if (Option.isNone(decoded)) return "setup" as const;
        const { port, page, unavailable, differentLock } = decoded.value;
        if ((check.path && page !== check.path) || (check.kind === "magento" && !page))
          return "setup" as const;
        return yield* Effect.forEach(
          checks,
          Effect.fnUntraced(function* (task, index) {
            if (progress) yield* progress(index);
            const target = task.path || (task.kind === "magento" ? page : "");
            const { proof, failedCheck } = yield* runSiteFlow({
              check: { ...task, path: target },
              port,
              unavailable,
              differentLock,
            });
            if (progress) yield* progress(index, proof, failedCheck);
            return proof;
          }),
        );
      }).pipe(
        Effect.orElseSucceed(() => "setup" as const),
        Effect.ensuring(
          cleanup.pipe(
            Effect.map((ok) => {
              removed = ok;
            }),
          ),
        ),
      );
      if (!removed && typeof result !== "string" && !progress)
        for (const proof of result) if (typeof proof !== "string") yield* discard(proof.desktop);
      return removed ? result : ("cleanup" as const);
    },
    Effect.scoped,
    sites.withPermits(1),
  );

  const capture = Effect.fn("AsanaLocalVerification.capture")(
    function* (run: AsanaLocalRun, tree: string) {
      if (run.site) {
        const result = yield* site(run.threadId, run.projectId, tree, [run.site]);
        return typeof result === "string" ? result : (result[0] ?? ("setup" as const));
      }
      return run.check
        ? yield* withEvidence((cwd) => browser(cwd, pageCheck(run.check!)))
        : ("check" as const);
    },
    Effect.orElseSucceed(() => "workspace" as const),
  );

  const staging = Effect.fn("AsanaLocalVerification.staging")(
    function* (check: AsanaSiteCheck, access: StagingBrowser, unavailable: string) {
      return yield* runSiteFlow({ check, port: 0, unavailable, remote: access });
    },
    Effect.mapError(() => "functional" as const),
  );

  return { snapshot, capture, discard, hasScreenshots, site, cleanupSite, staging };
});
