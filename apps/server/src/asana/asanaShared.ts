import {
  AsanaServiceError,
  type AsanaConnectionStatus,
  type AsanaWorkspaceSelection,
} from "@t3tools/contracts/asana";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Cause from "effect/Cause";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { ServerConfig } from "../config.ts";
import type { ProcessRunner } from "../processRunner.ts";
import { withoutParentSpan } from "../serverActivation.ts";
import { AsanaService } from "./AsanaService.ts";

export const asanaFailure = (operation: string, detail: string, cause?: unknown) =>
  new AsanaServiceError({ operation, reason: "failed", detail, cause });

export const forkTask = <A, E>(scope: Scope.Scope, eff: Effect.Effect<A, E>) =>
  eff.pipe(withoutParentSpan, Effect.forkIn(scope, { uninterruptible: false }));

export const matchesViewer = (s: AsanaWorkspaceSelection, v: AsanaConnectionStatus) =>
  v.user?.gid === s.userGid && v.selectedWorkspaceGid === s.workspaceGid;

export const decodeJson = <A, E>(schema: Schema.Codec<A, E, never, never>) =>
  Schema.decodeUnknownOption(Schema.fromJsonString(schema));
export const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export function causeProblem<P extends string>(cause: Cause.Cause<unknown>, fallback: P) {
  const stopped = Cause.hasInterrupts(cause);
  const error = Cause.findErrorOption(cause);
  const val = Option.getOrUndefined(error);
  const problem = (stopped ? undefined : typeof val === "string" ? val : fallback) as P | undefined;
  return { stopped, problem };
}

export const viewerStream = <A, B>(
  asana: AsanaService["Service"],
  ref: SubscriptionRef.SubscriptionRef<A>,
  project: (value: A, viewer: AsanaConnectionStatus) => B,
) =>
  asana.connectionChanges.pipe(
    Stream.switchMap(() =>
      Stream.unwrap(
        asana.status.pipe(
          Effect.map((viewer) =>
            SubscriptionRef.changes(ref).pipe(
              Stream.map((value) => project(value, viewer)),
              Stream.changesWith((a, b) => Equal.equals(a, b)),
            ),
          ),
        ),
      ),
    ),
  );

export const makeJsonStore = Effect.fn("AsanaStore.make")(function* <A, E>(opts: {
  readonly fileName: string;
  readonly schema: Schema.Codec<A, E, never, never>;
  readonly fallback: A;
  readonly operation: string;
  readonly saveError: string;
  readonly failOnCorrupt?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const filePath = path.join((yield* ServerConfig).stateDir, opts.fileName);
  const json = Schema.fromJsonString(opts.schema);
  const encode = Schema.encodeEffect(json);
  const loaded = yield* fs.readFileString(filePath).pipe(
    Effect.map(Schema.decodeUnknownOption(json)),
    Effect.catch((e) =>
      Effect.succeed(
        !opts.failOnCorrupt || e.reason._tag === "NotFound"
          ? Option.some(opts.fallback)
          : Option.none<A>(),
      ),
    ),
  );
  const corruptError =
    opts.failOnCorrupt && Option.isNone(loaded)
      ? asanaFailure(opts.operation, opts.failOnCorrupt)
      : null;
  const ref = yield* SubscriptionRef.make<A>(Option.getOrElse(loaded, () => opts.fallback));
  const lock = yield* Semaphore.make(1);
  const save = Effect.fn("AsanaStore.save")(function* (next: A) {
    if (corruptError) return yield* corruptError;
    const err = (cause: unknown) => asanaFailure(opts.operation, opts.saveError, cause);
    const contents = yield* encode(next).pipe(Effect.mapError(err));
    yield* writeFileStringAtomically({ filePath, contents }).pipe(
      Effect.provideContext(services),
      Effect.mapError(err),
    );
    yield* SubscriptionRef.set(ref, next);
  }, Effect.uninterruptible);
  return { ref, lock, save, corruptError };
});

export function runGitCommand<E>(
  process: ProcessRunner["Service"],
  opts: {
    readonly cwd: string;
    readonly args: ReadonlyArray<string>;
    readonly env?: Record<string, string>;
    readonly stdin?: string | undefined;
    readonly timeout?: Duration.Input;
    readonly maxOutputBytes?: number;
    readonly allowFailure?: boolean;
    readonly allowedCodes?: ReadonlyArray<number> | undefined;
    readonly onError: () => E;
  },
) {
  return process
    .run({
      command: "git",
      cwd: opts.cwd,
      args: ["--no-optional-locks", ...opts.args],
      env: { GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", ...opts.env },
      stdin: opts.stdin,
      timeout: opts.timeout ?? "15 seconds",
      maxOutputBytes: opts.maxOutputBytes ?? 1024 * 1024,
    })
    .pipe(
      Effect.mapError(opts.onError),
      Effect.filterOrFail(
        (r) =>
          (opts.allowFailure ||
            r.code === 0 ||
            (r.code !== null && (opts.allowedCodes?.includes(r.code) ?? false))) &&
          !r.stdoutTruncated &&
          !r.stdoutInvalidUtf8,
        opts.onError,
      ),
    );
}
