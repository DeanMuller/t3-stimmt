import { useAtomValue } from "@effect/atom-react";
import {
  asanaThreadTitle,
  buildAsanaQuickRunPrompt,
  type AsanaQuickRunOptions,
} from "@t3tools/client-runtime/asana-quick-run";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_SERVER_SETTINGS,
  type AsanaTaskDetail,
  type AsanaTaskSummary,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { newMessageId, newThreadId } from "../../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { environmentServerConfigsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { toastManager } from "../ui/toast";

export type AsanaQuickRunEnvMode = "worktree" | "local";

export interface AsanaModelOption {
  readonly key: string;
  readonly label: string;
  readonly selection: ModelSelection;
}

export function encodeModelSelectionKey(selection: Pick<ModelSelection, "instanceId" | "model">) {
  return `${selection.instanceId}::${selection.model}`;
}

export function useAsanaQuickRun(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const navigate = useNavigate();
  const handleNewThread = useNewThreadHandler();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const [launchingTaskGid, setLaunchingTaskGid] = useState<string | null>(null);

  const serverConfig = environmentId === null ? undefined : serverConfigs.get(environmentId);
  const serverSettings = serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS;
  const providers = serverConfig?.providers ?? [];

  const availableModels: ReadonlyArray<AsanaModelOption> = providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) =>
      provider.models.map((model) => {
        const selection: ModelSelection = {
          instanceId: provider.instanceId as ProviderInstanceId,
          model: model.slug,
        };
        return {
          key: encodeModelSelectionKey(selection),
          label: `${provider.displayName ?? provider.driver} / ${model.name}`,
          selection,
        };
      }),
    );

  const resolveDefaultModelSelection = (
    project: EnvironmentProject | null,
  ): ModelSelection | null => {
    const projectId: ProjectId | null = project?.id ?? null;
    const projectSettings = resolveProjectSettings(serverSettings, projectId, project ?? undefined);
    const configuredDefault = projectSettings.settings.defaultModelSelection ?? null;
    const providerDefault = resolveProjectDefaultProviderModelSelection(
      providers,
      serverSettings,
      projectId,
    );
    const resolved = resolveNewThreadModelSelection({
      defaultSelection: configuredDefault ?? providerDefault,
      fallbackSelection: serverSettings.fallbackModelSelection ?? null,
      providers,
      settings: serverSettings,
      projectId,
      now: Date.now(),
    });
    return (
      resolved.selection ??
      configuredDefault ??
      providerDefault ??
      availableModels[0]?.selection ??
      null
    );
  };

  const quickRun = async (input: {
    readonly task: AsanaTaskSummary;
    readonly detail?: AsanaTaskDetail | null | undefined;
    readonly project: EnvironmentProject;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
    readonly modelSelection?: ModelSelection | null | undefined;
  }): Promise<boolean> => {
    if (environmentId === null) {
      toastManager.add({
        type: "error",
        title: gt`No connected environment`,
        description: gt`Connect an environment before running an Asana task.`,
      });
      return false;
    }

    const selection = input.modelSelection ?? resolveDefaultModelSelection(input.project);
    if (selection === null) {
      toastManager.add({
        type: "error",
        title: gt`No model available`,
        description: gt`Enable a provider and model in Settings before launching a thread.`,
      });
      return false;
    }

    const projectSettings = resolveProjectSettings(serverSettings, input.project.id, input.project);
    const runtimeMode = projectSettings.settings.defaultRuntimeMode;
    const title = asanaThreadTitle(input.task);
    const prompt = buildAsanaQuickRunPrompt({
      task: input.task,
      detail: input.detail,
      options: input.options,
    });
    const threadId = newThreadId();
    const createdAt = new Date().toISOString();

    setLaunchingTaskGid(input.task.gid);
    const result = await startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: prompt,
          attachments: [],
        },
        modelSelection: selection,
        runtimeMode,
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId: input.project.id,
            title,
            modelSelection: selection,
            runtimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt,
          },
          ...(input.envMode === "worktree"
            ? {
                prepareWorktree: {
                  projectCwd: input.project.workspaceRoot,
                  startFromOrigin: projectSettings.settings.newWorktreesStartFromOrigin,
                },
                runSetupScript: true,
              }
            : {}),
        },
        createdAt,
      },
    });
    setLaunchingTaskGid(null);

    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not launch thread`,
        description:
          error instanceof Error ? error.message : gt`The server refused to start this thread.`,
      });
      return false;
    }

    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
    return true;
  };

  const openInDraft = async (input: {
    readonly task: AsanaTaskSummary;
    readonly detail?: AsanaTaskDetail | null | undefined;
    readonly project: EnvironmentProject;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
  }) => {
    const prompt = buildAsanaQuickRunPrompt({
      task: input.task,
      detail: input.detail,
      options: input.options,
    });
    await handleNewThread(scopeProjectRef(input.project.environmentId, input.project.id), {
      envMode: input.envMode,
      prompt,
    });
  };

  return {
    availableModels,
    launchingTaskGid,
    resolveDefaultModelSelection,
    quickRun,
    openInDraft,
  };
}
