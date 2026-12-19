import { useAtomValue } from "@effect/atom-react";
import {
  asanaTaskDisplayKey,
  asanaThreadTitle,
  buildAsanaQuickRunPrompt,
  findMatchingAsanaThread,
  hasAsanaFollowUpActions,
  type AsanaMatchableThread,
  type AsanaQuickRunOptions,
  type AsanaThreadMatch,
} from "@t3tools/client-runtime/asana-quick-run";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { executeAtomQuery, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  DEFAULT_SERVER_SETTINGS,
  IsoDateTime,
  isListedThreadLineage,
  type AsanaTaskDetail,
  type AsanaTaskSummary,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import { useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useMergedSettings } from "../../hooks/useSettings";
import { newMessageId, newThreadId } from "../../lib/utils";
import { providerModelKey } from "../../modelOrdering";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import {
  deriveProviderInstanceEntries,
  isProviderInstancePickerReady,
  resolveProjectDefaultProviderModelSelection,
} from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { asanaEnvironment } from "../../state/asana";
import { readThreadShells } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentServerConfigsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { toastManager } from "../ui/toast";

export type AsanaQuickRunEnvMode = "worktree" | "local";

export const ASANA_OLDER_SETTLED_SEARCH_CUTOFF = IsoDateTime.make("9999-12-31T23:59:59.999Z");

export interface AsanaModelOption {
  readonly key: string;
  readonly label: string;
  readonly selection: ModelSelection;
}

export function encodeModelSelectionKey(selection: Pick<ModelSelection, "instanceId" | "model">) {
  return `${selection.instanceId}::${selection.model}`;
}

export function resolveFavoriteAsanaModels(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: UnifiedSettings;
}): ReadonlyArray<AsanaModelOption> {
  const favorites = input.settings.favorites;
  if (favorites.length === 0) return [];
  const favoritesSet = new Set(
    favorites.map((favorite) => providerModelKey(favorite.provider, favorite.model)),
  );
  const instanceEntries = deriveProviderInstanceEntries(input.providers);
  const options: AsanaModelOption[] = [];
  const seenKeys = new Set<string>();

  for (const entry of instanceEntries) {
    if (!isProviderInstancePickerReady(entry)) continue;
    for (const model of getAppModelOptionsForInstance(input.settings, entry)) {
      if (entry.driverKind === "antigravity" && model.slug === ANTIGRAVITY_DEFAULT_MODEL) {
        continue;
      }
      if (model.isUnavailable) continue;
      if (!favoritesSet.has(providerModelKey(entry.instanceId, model.slug))) continue;
      const selection: ModelSelection = {
        instanceId: entry.instanceId,
        model: model.slug,
      };
      const key = encodeModelSelectionKey(selection);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      options.push({
        key,
        label: `${entry.displayName} / ${model.name}`,
        selection,
      });
    }
  }

  return options;
}

export function toAsanaMatchableThread(shell: EnvironmentThreadShell): AsanaMatchableThread {
  return {
    id: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    updatedAt: shell.updatedAt,
    archivedAt: shell.archivedAt,
    settled: shell.settledOverride === "settled",
    running: threadRuntimeIsActive(shell.runtime),
    branch: shell.branch,
  };
}

export function toAsanaMatchableThreadFromWire(
  shell: OrchestrationV2ThreadShell,
): AsanaMatchableThread {
  const status = shell.status;
  return {
    id: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    updatedAt: DateTime.formatIso(shell.updatedAt),
    archivedAt: shell.archivedAt === null ? null : DateTime.formatIso(shell.archivedAt),
    settled: shell.settledOverride === "settled",
    running:
      status === "preparing" ||
      status === "queued" ||
      status === "starting" ||
      status === "running",
    branch: shell.branch,
  };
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
  const unifiedSettings = useMergedSettings(serverSettings);
  const providers = serverConfig?.providers ?? [];

  const availableModels = resolveFavoriteAsanaModels({
    providers,
    settings: unifiedSettings,
  });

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

  const resolveMatchingThread = async (
    task: AsanaTaskSummary,
    preferredProjectId?: ProjectId | null,
  ): Promise<AsanaThreadMatch | null> => {
    if (environmentId === null) return null;
    const loaded = readThreadShells()
      .filter(
        (thread) =>
          thread.environmentId === environmentId &&
          thread.archivedAt === null &&
          isListedThreadLineage(thread.lineage),
      )
      .map(toAsanaMatchableThread);
    const loadedMatch = findMatchingAsanaThread({
      task,
      threads: loaded,
      preferredProjectId,
    });
    if (loadedMatch !== null) return loadedMatch;

    const fingerprintId = asanaTaskDisplayKey(task);
    if (!fingerprintId || fingerprintId.length < 2) return null;

    const searchResult = await executeAtomQuery(
      appAtomRegistry,
      orchestrationEnvironment.threadSearch({
        environmentId,
        input: {
          query: fingerprintId,
          titlesOnly: true,
          olderSettledBefore: ASANA_OLDER_SETTLED_SEARCH_CUTOFF,
          limit: 20,
        },
      }),
      { reportFailure: false },
    );
    if (searchResult._tag !== "Success") return null;
    const olderThreads = (searchResult.value.threads ?? [])
      .filter((thread) => thread.archivedAt === null && isListedThreadLineage(thread.lineage))
      .map(toAsanaMatchableThreadFromWire);
    return findMatchingAsanaThread({
      task,
      threads: olderThreads,
      preferredProjectId,
    });
  };

  const openExistingThread = async (threadId: ThreadId) => {
    if (environmentId === null) return;
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };

  const quickRun = async (input: {
    readonly task: AsanaTaskSummary;
    readonly detail?: AsanaTaskDetail | null | undefined;
    readonly project: EnvironmentProject | null;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
    readonly modelSelection?: ModelSelection | null | undefined;
    /** Explicit matched thread to continue; pass `null` to force a new thread; omit to auto-resolve. */
    readonly continueThread?: AsanaMatchableThread | null | undefined;
  }): Promise<boolean> => {
    if (environmentId === null) {
      toastManager.add({
        type: "error",
        title: gt`No connected environment`,
        description: gt`Connect an environment before running an Asana task.`,
      });
      return false;
    }

    setLaunchingTaskGid(input.task.gid);

    const existingThread =
      input.continueThread !== undefined
        ? input.continueThread
        : ((await resolveMatchingThread(input.task, input.project?.id))?.thread ?? null);

    if (existingThread !== null) {
      if (existingThread.running && !hasAsanaFollowUpActions(input.options)) {
        setLaunchingTaskGid(null);
        await navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(environmentId, existingThread.id)),
        });
        return true;
      }

      let resolvedDetail = input.detail ?? null;
      const wantsFreshDetail = !existingThread.running || input.options.syncAsanaComments === true;
      if (resolvedDetail === null && wantsFreshDetail) {
        const fetched = await executeAtomQuery(
          appAtomRegistry,
          asanaEnvironment.taskDetail({
            environmentId,
            input: { taskGid: input.task.gid },
          }),
          { reportFailure: false },
        );
        if (fetched._tag === "Success") {
          resolvedDetail = fetched.value;
        }
      }

      const threadProjectSettings = resolveProjectSettings(
        serverSettings,
        existingThread.projectId,
        input.project?.id === existingThread.projectId ? input.project : undefined,
      );
      const prompt = buildAsanaQuickRunPrompt({
        task: input.task,
        detail: resolvedDetail,
        options: input.options,
        mode: existingThread.running ? "running_followup" : "continue",
      });
      const createdAt = new Date().toISOString();
      const result = await startTurn({
        environmentId,
        input: {
          threadId: existingThread.id,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: prompt,
            attachments: [],
          },
          ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
          runtimeMode: threadProjectSettings.settings.defaultRuntimeMode,
          interactionMode: "default",
          dispatchMode: existingThread.running ? "queue" : "auto",
          createdAt,
        },
      });
      setLaunchingTaskGid(null);

      if (result._tag === "Failure") {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: existingThread.running
            ? gt`Could not queue follow-up`
            : gt`Could not continue thread`,
          description:
            error instanceof Error
              ? error.message
              : gt`The server refused to send the follow-up message.`,
        });
        return false;
      }

      if (existingThread.running) {
        toastManager.add({
          type: "info",
          title: gt`Queued follow-up in running thread`,
        });
      }

      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, existingThread.id)),
      });
      return true;
    }

    if (input.project === null) {
      setLaunchingTaskGid(null);
      toastManager.add({
        type: "error",
        title: gt`No target project selected`,
        description: gt`Choose a T3 Code project to start a new thread.`,
      });
      return false;
    }

    const selection = input.modelSelection ?? resolveDefaultModelSelection(input.project);
    if (selection === null) {
      setLaunchingTaskGid(null);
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
    readonly project: EnvironmentProject | null;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
    readonly continueThread?: AsanaMatchableThread | null | undefined;
  }) => {
    const existingThread =
      input.continueThread !== undefined
        ? input.continueThread
        : ((await resolveMatchingThread(input.task, input.project?.id))?.thread ?? null);

    if (existingThread !== null && environmentId !== null) {
      const threadRef = scopeThreadRef(environmentId, existingThread.id);
      const prompt = buildAsanaQuickRunPrompt({
        task: input.task,
        detail: input.detail,
        options: input.options,
        mode: existingThread.running ? "running_followup" : "continue",
      });
      useComposerDraftStore.getState().setPrompt(threadRef, prompt);
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      });
      return;
    }

    if (input.project === null) return;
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
    openExistingThread,
    quickRun,
    openInDraft,
  };
}
