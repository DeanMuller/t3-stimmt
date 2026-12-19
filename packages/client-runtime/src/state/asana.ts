import { AsanaServiceError, WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Atom } from "effect/reactivity";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as Persistence from "../platform/persistence.ts";

export function createAsanaEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | Persistence.EnvironmentCacheStore | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const status = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:asana:status",
    tag: WS_METHODS.asanaStatus,
  });
  const myTasks = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:asana:my-tasks",
    tag: WS_METHODS.asanaMyTasks,
  });
  const taskDetail = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:asana:task-detail",
    tag: WS_METHODS.asanaTaskDetail,
  });

  const serialPerEnvironment = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: EnvironmentId }) => environmentId,
  };

  return {
    status,
    myTasks,
    taskDetail,
    connect: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:asana:connect",
      tag: WS_METHODS.asanaConnect,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(status({ environmentId: target.environmentId, input: {} }));
        }),
    }),
    setConfig: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:asana:set-config",
      tag: WS_METHODS.asanaSetConfig,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(status({ environmentId: target.environmentId, input: {} }));
        }),
    }),
    postComment: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:asana:post-comment",
      tag: WS_METHODS.asanaPostComment,
      scheduler: commandScheduler,
      onSettled: (target, registry) =>
        Effect.sync(() => {
          registry.refresh(
            taskDetail({
              environmentId: target.environmentId,
              input: { taskGid: target.input.taskGid },
            }),
          );
        }),
    }),
  };
}

const isAsanaServiceError = Schema.is(AsanaServiceError);

export function asanaErrorMessage(error: unknown): string | null {
  if (isAsanaServiceError(error)) return error.detail;
  return error instanceof Error ? error.message : null;
}
