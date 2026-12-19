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
import {
  resolveThreadWorkingStartedAt,
  threadRuntimeIsActive,
} from "@t3tools/client-runtime/state/models";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { executeAtomQuery, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_SERVER_SETTINGS,
  IsoDateTime,
  isListedThreadLineage,
  type AsanaTaskSummary,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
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
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThreadShells } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { readInitialBranchRefs } from "../../state/queries";
import { environmentServerConfigsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { resolveDefaultWorktreeBaseBranch } from "../BranchToolbar.logic";
import { toastManager } from "../ui/toast";
import { resolveAsanaWorktreeBase, type AsanaWorktreeBase } from "./asanaWorktreeBase";

export type AsanaQuickRunEnvMode = "worktree" | "local";

export interface AsanaQuickRunInput {
  readonly task: AsanaTaskSummary;
  readonly project: EnvironmentProject | null;
  readonly options: AsanaQuickRunOptions;
  readonly envMode: AsanaQuickRunEnvMode;
  readonly worktreeBase?: AsanaWorktreeBase;
  readonly modelSelection?: ModelSelection | null | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  /** Explicit matched thread to continue; pass `null` to force a new thread; omit to auto-resolve. */
  readonly continueThread?: AsanaMatchableThread | null | undefined;
}

export const ASANA_OLDER_SETTLED_SEARCH_CUTOFF = IsoDateTime.make("9999-12-31T23:59:59.999Z");

export interface AsanaOverviewThread extends AsanaMatchableThread {
  readonly working: { readonly startedAt: string | null } | null;
}

export function toAsanaMatchableThread(shell: EnvironmentThreadShell): AsanaOverviewThread {
  const status = resolveThreadListStatus(shell);
  const working = status === "working" || status === "preparing";
  return {
    id: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    updatedAt: shell.updatedAt,
    archivedAt: shell.archivedAt,
    settled: shell.settledOverride === "settled",
    running: working || threadRuntimeIsActive(shell.runtime),
    working: working ? { startedAt: resolveThreadWorkingStartedAt(shell) } : null,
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

  const fallbackProvider = providers.find(
    (provider) => provider.enabled && provider.models.length > 0,
  );
  const fallbackModelSelection: ModelSelection | null = fallbackProvider?.models[0]
    ? createModelSelection(fallbackProvider.instanceId, fallbackProvider.models[0].slug)
    : null;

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
    return resolved.selection ?? configuredDefault ?? providerDefault ?? fallbackModelSelection;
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

  const prepareBase = async (project: EnvironmentProject, input: AsanaQuickRunInput) => {
    if (input.envMode === "local") return { branch: null, startFromOrigin: false };
    const base = await resolveAsanaWorktreeBase(project, input.worktreeBase);
    if ("missingBranch" in base) {
      toastManager.add({
        type: "error",
        title: gt`Saved base branch unavailable`,
        description: gt`Could not find ${{ branch: base.missingBranch }}. Check the base branch and try again.`,
      });
      return null;
    }
    return base;
  };

  const quickRun = async (input: AsanaQuickRunInput): Promise<boolean> => {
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

      const threadProjectSettings = resolveProjectSettings(
        serverSettings,
        existingThread.projectId,
        input.project?.id === existingThread.projectId ? input.project : undefined,
      );
      const prompt = buildAsanaQuickRunPrompt({
        task: input.task,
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

    const base = await prepareBase(input.project, input);
    if (!base) {
      setLaunchingTaskGid(null);
      return false;
    }
    const projectSettings = resolveProjectSettings(serverSettings, input.project.id, input.project);
    const runtimeMode = input.runtimeMode ?? projectSettings.settings.defaultRuntimeMode;
    const baseBranch =
      input.envMode === "worktree"
        ? (base.branch ??
          resolveDefaultWorktreeBaseBranch(
            await readInitialBranchRefs(environmentId, input.project.workspaceRoot),
          ))
        : null;
    const title = asanaThreadTitle(input.task);
    const prompt = buildAsanaQuickRunPrompt({
      task: input.task,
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
            branch: baseBranch,
            worktreePath: null,
            createdAt,
          },
          ...(input.envMode === "worktree"
            ? {
                prepareWorktree: {
                  projectCwd: input.project.workspaceRoot,
                  ...(baseBranch === null ? {} : { baseBranch }),
                  startFromOrigin:
                    base.startFromOrigin ?? projectSettings.settings.newWorktreesStartFromOrigin,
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
        actionProps:
          input.envMode === "worktree" && baseBranch === null
            ? {
                children: gt`Open draft`,
                onClick: () => {
                  void openInDraft({
                    ...input,
                    continueThread: null,
                    modelSelection: selection,
                    runtimeMode,
                  });
                },
              }
            : undefined,
      });
      return false;
    }

    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
    return true;
  };

  const openInDraft = async (input: AsanaQuickRunInput) => {
    const existingThread =
      input.continueThread !== undefined
        ? input.continueThread
        : ((await resolveMatchingThread(input.task, input.project?.id))?.thread ?? null);

    if (existingThread !== null && environmentId !== null) {
      const threadRef = scopeThreadRef(environmentId, existingThread.id);
      const prompt = buildAsanaQuickRunPrompt({
        task: input.task,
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
    const base = await prepareBase(input.project, input);
    if (!base) return;
    const prompt = buildAsanaQuickRunPrompt({
      task: input.task,
      options: input.options,
    });
    const created = await handleNewThread(
      scopeProjectRef(input.project.environmentId, input.project.id),
      {
        envMode: input.envMode,
        worktreePath: null,
        ...base,
        prompt,
      },
    );
    if (created !== null) {
      const draftStore = useComposerDraftStore.getState();
      if (input.modelSelection) {
        draftStore.setModelSelection(created.draftId, input.modelSelection, {
          explicit: true,
          replaceOptions: true,
        });
      }
      if (input.runtimeMode) {
        draftStore.setRuntimeMode(created.draftId, input.runtimeMode);
      }
    }
  };

  return {
    providers,
    settings: unifiedSettings,
    launchingTaskGid,
    resolveDefaultModelSelection,
    openExistingThread,
    quickRun,
    openInDraft,
  };
}
