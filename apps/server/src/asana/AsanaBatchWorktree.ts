import { isAsanaBranchName } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { ProcessRunner } from "../processRunner.ts";
import { runGitCommand } from "./asanaShared.ts";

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

  const resolve = Effect.fn("AsanaBatchWorktree.resolve")(function* (root: string, branch: string) {
    if (!isAsanaBranchName(branch)) return yield* Effect.fail("target" as const);
    const remote = "refs/remotes/origin/" + branch;
    const local = "refs/heads/" + branch;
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

  const treeHash = (tree: string) =>
    git(tree, ["write-tree"]).pipe(Effect.map((r) => r.stdout.trim()));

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
