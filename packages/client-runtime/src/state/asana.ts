import {
  AsanaMyTasksResult,
  AsanaServiceError,
  type AsanaMyTasksInput,
  type AsanaTaskDetailInput,
} from "@t3tools/contracts/asana";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  request,
  type EnvironmentUnaryRpcTag,
  type EnvironmentSubscriptionRpcTag,
} from "../rpc/client.ts";
import { persistQuery } from "./queryPersistence.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as Persistence from "../platform/persistence.ts";

const STATUS_STALE_TIME_MS = 60_000;
const STATUS_IDLE_TTL_MS = 2 * 60_000;
const MY_TASKS_STALE_TIME_MS = 30_000;
const MY_TASKS_IDLE_TTL_MS = 2 * 60_000;
const TASK_DETAIL_STALE_TIME_MS = 45_000;
const TASK_DETAIL_IDLE_TTL_MS = 90_000;

const persistAsanaMyTasks = persistQuery(AsanaMyTasksResult);

function myTasksRefreshKey(input: AsanaMyTasksInput): string {
  return `${input.workspaceGid ?? ""}\0${input.includeCompleted === true ? "1" : "0"}`;
}

export function createAsanaEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | Persistence.EnvironmentCacheStore | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const forceRefreshMyTasksKeys = new Set<string>();
  const forceRefreshTaskDetailKeys = new Set<string>();

  const status = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:asana:status",
    tag: WS_METHODS.asanaStatus,
    staleTimeMs: STATUS_STALE_TIME_MS,
    idleTtlMs: STATUS_IDLE_TTL_MS,
  });
  const myTasks = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:asana:my-tasks",
    tag: WS_METHODS.asanaMyTasks,
    persistence: persistAsanaMyTasks,
    staleTimeMs: MY_TASKS_STALE_TIME_MS,
    idleTtlMs: MY_TASKS_IDLE_TTL_MS,
    execute: (input) => {
      const key = myTasksRefreshKey(input);
      const forceRefresh = forceRefreshMyTasksKeys.delete(key);
      return request(
        WS_METHODS.asanaMyTasks,
        forceRefresh ? { ...input, forceRefresh: true } : input,
      );
    },
  });
  const taskDetail = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:asana:task-detail",
    tag: WS_METHODS.asanaTaskDetail,
    staleTimeMs: TASK_DETAIL_STALE_TIME_MS,
    idleTtlMs: TASK_DETAIL_IDLE_TTL_MS,
    execute: (input) => {
      const forceRefresh = forceRefreshTaskDetailKeys.delete(input.taskGid);
      return request(
        WS_METHODS.asanaTaskDetail,
        forceRefresh ? { ...input, forceRefresh: true } : input,
      );
    },
  });

  const refreshMyTasks = (
    registry: AtomRegistry.AtomRegistry,
    target: { readonly environmentId: EnvironmentId; readonly input: AsanaMyTasksInput },
  ) => {
    forceRefreshMyTasksKeys.add(myTasksRefreshKey(target.input));
    registry.refresh(myTasks(target));
  };

  const refreshTaskDetail = (
    registry: AtomRegistry.AtomRegistry,
    target: { readonly environmentId: EnvironmentId; readonly input: AsanaTaskDetailInput },
  ) => {
    forceRefreshTaskDetailKeys.add(target.input.taskGid);
    registry.refresh(taskDetail(target));
  };

  const serialPerEnvironment = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: EnvironmentId }) => environmentId,
  };
  const cmd = <TTag extends EnvironmentUnaryRpcTag>(name: string, tag: TTag) =>
    createEnvironmentRpcCommand(runtime, {
      label: `environment-data:asana:${name}`,
      tag,
      scheduler: commandScheduler,
      concurrency: serialPerEnvironment,
    });
  const sub = <TTag extends EnvironmentSubscriptionRpcTag>(name: string, tag: TTag) =>
    createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: `environment-data:asana:${name}`,
      tag,
    });

  return {
    status,
    myTasks,
    taskDetail,
    refreshMyTasks,
    refreshTaskDetail,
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
    searchUsers: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:asana:search-users",
      tag: WS_METHODS.asanaSearchUsers,
      staleTimeMs: 30_000,
      idleTtlMs: 60_000,
    }),
    workspaceProjects: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:asana:workspace-projects",
      tag: WS_METHODS.asanaWorkspaceProjects,
      staleTimeMs: STATUS_STALE_TIME_MS,
      idleTtlMs: STATUS_IDLE_TTL_MS,
    }),
    localRuns: sub("local-runs", WS_METHODS.asanaLocalSubscribe),
    startLocal: cmd("local-start", WS_METHODS.asanaLocalStart),
    localAction: cmd("local-action", WS_METHODS.asanaLocalAction),
    batches: sub("batches", WS_METHODS.asanaBatchSubscribe),
    batchAction: cmd("batch-action", WS_METHODS.asanaBatchAction),
    autoRun: sub("auto-run", WS_METHODS.asanaAutoRunSubscribe),
    autoRunActivity: sub("auto-run-activity", WS_METHODS.asanaAutoRunActivity),
    saveAutoRun: cmd("auto-run-save", WS_METHODS.asanaAutoRunSave),
    overrideAutoRun: cmd("auto-run-override", WS_METHODS.asanaAutoRunOverride),
    scanAutoRun: cmd("auto-run-scan", WS_METHODS.asanaAutoRunScan),
    postComment: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:asana:post-comment",
      tag: WS_METHODS.asanaPostComment,
      scheduler: commandScheduler,
      onSettled: (target, registry) =>
        Effect.sync(() => {
          refreshTaskDetail(registry, {
            environmentId: target.environmentId,
            input: { taskGid: target.input.taskGid },
          });
        }),
    }),
  };
}

const isAsanaServiceError = Schema.is(AsanaServiceError);

export function asanaErrorMessage(error: unknown): string | null {
  if (isAsanaServiceError(error)) return error.detail;
  return error instanceof Error ? error.message : null;
}
