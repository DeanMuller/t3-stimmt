import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_ASANA_QUICK_RUN_OPTIONS,
  hasAsanaFollowUpActions,
  matchAsanaTaskProject,
  type AsanaMergeTarget,
  type AsanaProjectMatch,
  type AsanaQuickRunOptions,
  type AsanaThreadMatch,
} from "@t3tools/client-runtime/asana-quick-run";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { type AsanaTaskSummary } from "@t3tools/contracts/asana";
import { type EnvironmentId, type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { type ServerProvider } from "@t3tools/contracts/server";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  BookmarkCheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CornerDownRightIcon,
  FolderGit2Icon,
  GitBranchIcon,
  Link2Icon,
  MonitorIcon,
  PlayIcon,
  SquarePenIcon,
  Undo2Icon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useMergedSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useManagedPolicy } from "../../state/managedPolicy";
import { usePaginatedBranches } from "../../state/queries";
import {
  EMPTY_SERVER_PROVIDERS,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../state/server";
import { resolveDefaultWorktreeBaseBranch } from "../BranchToolbar.logic";
import { WorktreeBaseBranchPicker } from "../WorktreeBaseBranchPicker";
import {
  ComposerEffortColumn,
  ComposerPickerFooter,
  describeComposerEffort,
} from "../chat/ComposerModelEffort";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import type { TraitsSelectionInput } from "../chat/TraitsPicker";
import { resolveCompatibleRuntimeMode, resolveRuntimeModeOptions } from "../chat/runtimeModeConfig";
import { AsanaIcon } from "../Icons";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button, InlineButton } from "../ui/button";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { AsanaThreadLink } from "./AsanaThreadLink";
import { useAsanaBasePreference } from "./asanaWorktreeBase";
import {
  resolveAsanaDefaultModelSelection,
  type AsanaQuickRunEnvMode,
  type AsanaQuickRunInput,
} from "./useAsanaQuickRun";

type LaunchTargetMode = "continue" | "new";

const EMPTY_MODEL_OPTIONS_BY_INSTANCE: ReturnType<typeof getCustomModelOptionsByInstance> =
  new Map();
const EMPTY_SERVER_SETTINGS_ATOM = Atom.make<ServerSettings | null>(null).pipe(
  Atom.withLabel("web-asana-quick-run:empty-server-settings"),
);
const EMPTY_PROVIDERS_ATOM = Atom.make<ReadonlyArray<ServerProvider>>(EMPTY_SERVER_PROVIDERS).pipe(
  Atom.withLabel("web-asana-quick-run:empty-providers"),
);

interface AsanaQuickRunCardProps {
  readonly environmentId: EnvironmentId | null;
  readonly task: AsanaTaskSummary;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectMappings: Readonly<Record<string, ProjectId>>;
  readonly matchedProject?: AsanaProjectMatch<EnvironmentProject> | null | undefined;
  readonly matchedThread?: AsanaThreadMatch | null | undefined;
  readonly launching: boolean;
  readonly savingMapping: boolean;
  readonly compact?: boolean | undefined;
  readonly onSaveMapping?: (asanaProjectGid: string, projectId: ProjectId) => Promise<void>;
  readonly onOpenThread?: (threadId: ThreadId) => Promise<void>;
  readonly onQuickRun: (input: Omit<AsanaQuickRunInput, "task">) => Promise<boolean>;
  readonly onOpenInDraft: (input: Omit<AsanaQuickRunInput, "task">) => Promise<void>;
}

export function AsanaQuickRunCard({
  environmentId,
  task,
  projects,
  projectMappings,
  matchedProject,
  matchedThread = null,
  launching,
  savingMapping,
  compact = false,
  onSaveMapping,
  onOpenThread,
  onQuickRun,
  onOpenInDraft,
}: AsanaQuickRunCardProps) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const managedPolicy = useManagedPolicy(environmentId);
  const serverSettings =
    useAtomValue(
      environmentId === null
        ? EMPTY_SERVER_SETTINGS_ATOM
        : serverEnvironment.settingsValueAtom(environmentId),
    ) ?? DEFAULT_SERVER_SETTINGS;
  const settings = useMergedSettings(serverSettings);
  const providers = useAtomValue(
    environmentId === null ? EMPTY_PROVIDERS_ATOM : providersIgnoringCheckedAtAtom(environmentId),
  );
  const matched =
    matchedProject !== undefined
      ? matchedProject
      : matchAsanaTaskProject(task, projects, projectMappings);
  const matchedThreadProject = matchedThread
    ? (projects.find((candidate) => candidate.id === matchedThread.thread.projectId) ?? null)
    : null;
  const [targetModeOverride, setTargetModeOverride] = useState<LaunchTargetMode | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(null);
  const [envMode, setEnvMode] = useState<AsanaQuickRunEnvMode>("worktree");
  const [modelSelectionOverride, setModelSelectionOverride] = useState<ModelSelection | null>(null);
  const [runtimeModeOverride, setRuntimeModeOverride] = useState<RuntimeMode | null>(null);
  const [options, setOptions] = useState<AsanaQuickRunOptions>(DEFAULT_ASANA_QUICK_RUN_OPTIONS);
  const [collapsed, setCollapsed] = useState(false);

  const continuingExisting =
    matchedThread !== null && (targetModeOverride ?? "continue") === "continue";
  const continuingRunning = continuingExisting && matchedThread.thread.running;
  const hasFollowUpActions = hasAsanaFollowUpActions(options);

  const effectiveProject =
    (selectedProjectId !== null
      ? projects.find((candidate) => candidate.id === selectedProjectId)
      : undefined) ??
    matched?.project ??
    matchedThreadProject ??
    projects[0] ??
    null;

  const defaultSelection = continuingExisting
    ? null
    : resolveAsanaDefaultModelSelection({
        project: effectiveProject,
        providers,
        serverSettings,
      });
  const effectiveSelection = continuingExisting
    ? null
    : (modelSelectionOverride ?? defaultSelection);
  const instanceEntries = continuingExisting
    ? []
    : providerInstanceEntriesFor(providers, settings, effectiveProject?.id ?? null);
  const modelOptionsByInstance = continuingExisting
    ? EMPTY_MODEL_OPTIONS_BY_INSTANCE
    : getCustomModelOptionsByInstance(
        settings,
        providers,
        effectiveSelection?.instanceId,
        effectiveSelection?.model,
      );
  const activeEntry = effectiveSelection
    ? (instanceEntries.find((entry) => entry.instanceId === effectiveSelection.instanceId) ?? null)
    : null;

  const traitsInput: TraitsSelectionInput | null =
    effectiveSelection && activeEntry
      ? {
          provider: activeEntry.driverKind,
          instanceId: activeEntry.instanceId,
          models: activeEntry.models,
          model: effectiveSelection.model,
          modelOptions: effectiveSelection.options ?? [],
          allowPromptInjectedEffort: false,
          onModelOptionsChange: (nextOptions) => {
            setModelSelectionOverride(
              createModelSelection(
                effectiveSelection.instanceId,
                effectiveSelection.model,
                nextOptions,
              ),
            );
          },
        }
      : null;

  const effort = describeComposerEffort(traitsInput, settings.effortDisplay, "sm", messages);
  const projectSettings = resolveProjectSettings(
    settings,
    effectiveProject?.id ?? null,
    effectiveProject ?? undefined,
  ).settings;
  const worktreeProject = !continuingExisting && envMode === "worktree" ? effectiveProject : null;
  const projectKey = `${environmentId}:${effectiveProject?.id}`;
  const [override, setBaseOverride] = useAsanaBasePreference(worktreeProject);
  const baseRefs = usePaginatedBranches({
    environmentId,
    cwd: worktreeProject?.workspaceRoot ?? null,
  });
  const worktreeBase =
    worktreeProject && baseRefs.data?.isRepo !== false
      ? {
          branch: override?.branch ?? resolveDefaultWorktreeBaseBranch(baseRefs.refs),
          startFromOrigin: override?.startFromOrigin ?? projectSettings.newWorktreesStartFromOrigin,
        }
      : null;
  const { modes: compatibleRuntimeModes, mode: compatibleRuntimeMode } =
    resolveCompatibleRuntimeMode(
      runtimeModeOverride ?? projectSettings.defaultRuntimeMode,
      activeEntry?.snapshot.supportedRuntimeModes,
    );
  const compatibleRuntimeModeOptions = resolveRuntimeModeOptions(
    compatibleRuntimeModes,
    managedPolicy,
    messages,
  );

  const primaryAsanaProject = task.projects[0] ?? null;
  const savedMappingForProject = primaryAsanaProject
    ? projectMappings[primaryAsanaProject.gid]
    : undefined;
  const canSaveMapping =
    !continuingExisting &&
    onSaveMapping !== undefined &&
    primaryAsanaProject !== null &&
    effectiveProject !== null &&
    savedMappingForProject !== effectiveProject.id;

  const toggleWriteResponse = (checked: boolean) => {
    setOptions((current) => ({
      ...current,
      writeAsanaResponse: checked,
    }));
  };

  const setMergeTarget = (target: AsanaMergeTarget) => {
    setOptions((current) => ({ ...current, mergeTarget: target }));
  };

  const runLabel = (() => {
    const mergeLabel =
      options.mergeTarget === "staging"
        ? gt`staging`
        : options.mergeTarget === "master"
          ? gt`master`
          : null;
    if (continuingRunning) {
      if (!hasFollowUpActions) {
        return gt`Open running thread`;
      }
      if (options.writeAsanaResponse && mergeLabel) {
        return gt`Queue, draft response & merge to ${{ branch: mergeLabel }}`;
      }
      if (options.writeAsanaResponse) {
        return gt`Queue & draft Asana response`;
      }
      if (mergeLabel) {
        return gt`Queue & merge to ${{ branch: mergeLabel }}`;
      }
      return gt`Queue follow-up`;
    }
    if (continuingExisting) {
      if (options.writeAsanaResponse && mergeLabel) {
        return gt`Continue, draft response & merge to ${{ branch: mergeLabel }}`;
      }
      if (options.writeAsanaResponse) {
        return gt`Continue & draft Asana response`;
      }
      if (mergeLabel) {
        return gt`Continue & merge to ${{ branch: mergeLabel }}`;
      }
      return gt`Continue thread`;
    }
    if (options.writeAsanaResponse && mergeLabel) {
      return gt`Run, draft response & merge to ${{ branch: mergeLabel }}`;
    }
    if (options.writeAsanaResponse) {
      return gt`Run & draft Asana response`;
    }
    if (mergeLabel) {
      return gt`Run & merge to ${{ branch: mergeLabel }}`;
    }
    return gt`Run`;
  })();

  const writeResponseId = `asana-write-${compact ? "compact" : "detail"}-${task.gid}`;
  const baseBranchId = `asana-base-${compact ? "compact" : "detail"}-${task.gid}`;
  const canLaunch = continuingExisting || effectiveProject !== null;
  const launchInput = {
    project: effectiveProject,
    options,
    envMode,
    ...(worktreeBase ? { worktreeBase } : {}),
    modelSelection: continuingExisting ? null : effectiveSelection,
    runtimeMode: continuingExisting ? undefined : compatibleRuntimeMode,
    continueThread: targetModeOverride === "new" ? null : matchedThread?.thread,
  };

  const actionLabel = continuingRunning
    ? hasFollowUpActions
      ? gt`Queue follow-up`
      : gt`Open running thread`
    : continuingExisting
      ? gt`Continue thread`
      : options.mergeTarget === "none"
        ? gt`Run`
        : gt`Run & merge`;
  const runButton = (
    <SharedTooltipTrigger
      label={runLabel}
      disabled={runLabel === actionLabel ? true : undefined}
      render={
        <Button
          size={collapsed ? "sm" : "default"}
          className={collapsed ? "max-w-[55%]" : "w-full"}
          aria-description={runLabel === actionLabel ? undefined : runLabel}
          disabled={!canLaunch || launching || (baseRefs.data?.isRepo && !worktreeBase?.branch)}
          onClick={() => {
            if (!canLaunch) return;
            void onQuickRun(launchInput);
          }}
        />
      }
    >
      {continuingRunning && !hasFollowUpActions ? (
        <ArrowUpRightIcon className="size-3.5" />
      ) : continuingExisting ? (
        <CornerDownRightIcon className="size-3.5" />
      ) : (
        <PlayIcon className="size-3.5" />
      )}
      <span className="truncate">{launching ? gt`Starting…` : actionLabel}</span>
    </SharedTooltipTrigger>
  );
  const heading = continuingExisting ? <T>Continue thread</T> : <T>Quick run</T>;
  const model = activeEntry?.models.find(
    (candidate) => candidate.slug === effectiveSelection?.model,
  );
  const summary = continuingExisting
    ? matchedThreadProject?.title
    : [
        effectiveProject?.title,
        model?.shortName ?? model?.name ?? effectiveSelection?.model,
        envMode === "worktree" ? gt`Worktree` : gt`Local`,
        worktreeBase?.branch,
      ]
        .filter(Boolean)
        .join(" · ");

  const projectLinked = matched && effectiveProject?.id === matched.project.id;
  const header = (
    <div className="flex items-center justify-between gap-2">
      {compact ? (
        <h3 className="shrink-0 text-sm font-semibold">{heading}</h3>
      ) : (
        <button
          type="button"
          className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-left text-sm font-semibold focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? (
            <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          )}
          <span className="shrink-0">{heading}</span>
          {collapsed && summary ? (
            <span className="ml-1 truncate border-l pl-3 text-xs font-normal text-muted-foreground">
              {summary}
            </span>
          ) : null}
        </button>
      )}
      {collapsed ? (
        runButton
      ) : !continuingExisting && projects.length > 0 ? (
        <Select
          value={effectiveProject?.id ?? ""}
          onValueChange={(value) => {
            if (!value || value === effectiveProject?.id) return;
            setSelectedProjectId(value as ProjectId);
          }}
        >
          <SelectTrigger
            variant="ghost"
            size="sm"
            aria-label={gt`Target T3 project`}
            aria-description={
              projectLinked
                ? matched.source === "mapped"
                  ? gt`Mapped`
                  : gt`Auto-matched`
                : effectiveProject?.title
            }
            className="-mr-1.5 min-w-0 max-w-[60%]"
          >
            {projectLinked ? (
              <Link2Icon aria-hidden className="size-3.5 text-success-foreground" />
            ) : (
              <FolderGit2Icon aria-hidden className="size-3.5 text-muted-foreground" />
            )}
            <SelectValue>{effectiveProject?.title ?? gt`Choose project`}</SelectValue>
          </SelectTrigger>
          <SelectPopup
            align="end"
            alignItemWithTrigger={false}
            className="min-w-44 max-w-[min(22rem,calc(100vw-4rem))]"
          >
            {projects.map((project) => (
              <SelectItem key={project.id} value={project.id}>
                <span className="block truncate">{project.title}</span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
    </div>
  );
  const cardClass = cn(
    "@container/run flex min-w-0 flex-col gap-3",
    !compact && "rounded-xl border border-border/80 bg-card/40 p-3.5 sm:p-4",
  );
  if (collapsed) return <div className={cardClass}>{header}</div>;

  return (
    <div className={cardClass}>
      {header}
      {matchedThread !== null ? (
        <div className="flex flex-col gap-2.5">
          {compact && onOpenThread ? (
            <AsanaThreadLink thread={matchedThread.thread} onOpenThread={onOpenThread} />
          ) : null}
          <ToggleGroup
            value={[continuingExisting ? "continue" : "new"]}
            onValueChange={(next) => {
              const picked = next[0];
              if (picked === "continue" || picked === "new") setTargetModeOverride(picked);
            }}
          >
            <ToggleGroupItem value="continue">
              <T>Continue existing</T>
            </ToggleGroupItem>
            <ToggleGroupItem value="new">
              <T>Start new thread</T>
            </ToggleGroupItem>
          </ToggleGroup>
          {continuingRunning ? (
            <p className="text-2xs leading-snug text-muted-foreground">
              <T>
                This thread is already running. Pick follow-up actions below to queue them after the
                current turn, or open the thread without sending a new prompt.
              </T>
            </p>
          ) : null}
        </div>
      ) : null}
      {!continuingExisting && projects.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>Add a project in T3 Code first.</T>
        </p>
      ) : canSaveMapping ? (
        <div className="-mt-1.5 min-w-0 text-right text-xs">
          <InlineButton
            className="max-w-full"
            tone="muted"
            disabled={savingMapping}
            onClick={() => void onSaveMapping(primaryAsanaProject.gid, effectiveProject.id)}
          >
            <BookmarkCheckIcon aria-hidden className="size-3 shrink-0" />
            <span className="min-w-0 truncate">
              <T>
                Remember for <Var>{primaryAsanaProject.name}</Var>
              </T>
            </span>
          </InlineButton>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-input bg-background px-1 py-2 text-sm focus-within:border-ring dark:bg-input/32">
        <Textarea
          unstyled
          size="sm"
          rows={2}
          className="flex min-w-0 [&_textarea]:resize-none"
          aria-label={gt`Extra instructions`}
          value={options.extraInstructions ?? ""}
          placeholder={gt`Add instructions for this run…`}
          onChange={(event) => {
            const extraInstructions = event.currentTarget.value;
            setOptions((current) => ({ ...current, extraInstructions }));
          }}
        />
        {!continuingExisting ? (
          <div className="flex min-w-0 items-center justify-between gap-1 @max-[17rem]/run:flex-wrap">
            <div className="min-w-0">
              {effectiveSelection !== null && instanceEntries.length > 0 ? (
                <ProviderModelPicker
                  environmentId={environmentId}
                  workspaceCwd={effectiveProject?.workspaceRoot ?? null}
                  activeInstanceId={effectiveSelection.instanceId}
                  model={effectiveSelection.model}
                  lockedProvider={null}
                  instanceEntries={instanceEntries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  size="sm"
                  isComposerOwned={false}
                  popupAlign="end"
                  triggerAriaLabel={gt`Model for quick run`}
                  triggerClassName="group/model-trigger max-w-full sm:max-w-full gap-1 px-1 text-sm text-foreground"
                  triggerSuffix={
                    <>
                      {effort.suffix ? (
                        <span className="flex shrink-0 items-center border-l border-input pl-2 text-xs">
                          {effort.suffix}
                        </span>
                      ) : null}
                      <ChevronDownIcon
                        aria-hidden
                        className="size-3 shrink-0 text-muted-foreground"
                      />
                    </>
                  }
                  triggerDetail={effort.detail}
                  effortColumn={<ComposerEffortColumn traits={traitsInput} />}
                  footer={
                    <ComposerPickerFooter
                      traits={traitsInput}
                      runtimeMode={compatibleRuntimeMode}
                      runtimeModeOptions={compatibleRuntimeModeOptions}
                      onRuntimeModeChange={setRuntimeModeOverride}
                    />
                  }
                  onOpenProviderSetup={(instanceId) => {
                    void navigate({
                      to: "/settings/providers",
                      search: environmentId ? { environmentId, instanceId } : { instanceId },
                    });
                  }}
                  onAddProvider={() => {
                    void navigate({ to: "/settings/providers" });
                  }}
                  onInstanceModelChange={(instanceId, model) => {
                    setModelSelectionOverride(
                      pickModelSelection(effectiveSelection, instanceId, model),
                    );
                  }}
                />
              ) : (
                <p className="text-xs leading-snug text-muted-foreground">
                  <T>No providers available.</T>{" "}
                  <InlineButton onClick={() => void navigate({ to: "/settings/providers" })}>
                    <T>Configure in Settings</T>
                  </InlineButton>
                </p>
              )}
            </div>
            <Select
              value={envMode}
              onValueChange={(value) => {
                if (value === "worktree" || value === "local") setEnvMode(value);
              }}
            >
              <SelectTrigger
                variant="ghost"
                size="compact"
                aria-label={gt`Workspace`}
                className="ml-auto shrink-0"
              >
                {envMode === "worktree" ? (
                  <GitBranchIcon aria-hidden className="size-3.5" />
                ) : (
                  <MonitorIcon aria-hidden className="size-3.5" />
                )}
                <SelectValue>{envMode === "worktree" ? gt`Worktree` : gt`Local`}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="worktree">
                  <T>Worktree</T>
                </SelectItem>
                <SelectItem value="local">
                  <T>Local</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          </div>
        ) : null}
      </div>

      {worktreeProject && worktreeBase && environmentId ? (
        <div className="flex min-w-0 items-center gap-3">
          <Label htmlFor={baseBranchId}>{gt`Base branch`}</Label>
          <div className="min-w-0 flex-1">
            <WorktreeBaseBranchPicker
              key={projectKey}
              id={baseBranchId}
              environmentId={environmentId}
              cwd={worktreeProject.workspaceRoot}
              value={worktreeBase.branch ?? ""}
              onValueChange={(branch) => setBaseOverride((current) => ({ ...current, branch }))}
              startFromOrigin={worktreeBase.startFromOrigin}
              onStartFromOriginChange={(startFromOrigin) =>
                setBaseOverride((current) => ({ ...current, startFromOrigin }))
              }
              disabled={launching}
            />
          </div>
          {override ? (
            <SharedTooltipTrigger
              label={gt`Reset to default`}
              render={
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  aria-label={gt`Reset to default`}
                  disabled={launching}
                  onClick={() => setBaseOverride(null)}
                />
              }
            >
              <Undo2Icon aria-hidden className="size-3.5" />
            </SharedTooltipTrigger>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <Select
          value={options.mergeTarget}
          onValueChange={(value) => {
            if (value === "none" || value === "staging" || value === "master") {
              setMergeTarget(value);
            }
          }}
        >
          <SelectTrigger
            size="compact"
            variant="ghost"
            aria-label={gt`Merge after run`}
            className="-ml-1.5"
          >
            <PullRequestGlyph.merged aria-hidden className="size-3.5 text-muted-foreground" />
            <SelectValue>
              {options.mergeTarget === "none" ? gt`No merge` : options.mergeTarget}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false} matchTriggerWidth={false} className="min-w-36">
            <SelectItem value="none">
              <T>No merge</T>
            </SelectItem>
            <SelectItem value="staging">staging</SelectItem>
            <SelectItem value="master">master</SelectItem>
          </SelectPopup>
        </Select>
        <div className="ml-auto flex items-center gap-2">
          <SharedTooltipTrigger
            label={gt`Draft a reply in the T3 thread without posting it to Asana.`}
            render={<Label htmlFor={writeResponseId} className="cursor-pointer" />}
          >
            <AsanaIcon aria-hidden className="size-4 text-destructive-foreground" />
            <span className="text-sm">
              <T>Draft Asana reply</T>
            </span>
          </SharedTooltipTrigger>
          <Switch
            id={writeResponseId}
            checked={options.writeAsanaResponse}
            onCheckedChange={toggleWriteResponse}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Button
          className="w-full"
          variant="outline"
          disabled={!canLaunch || launching}
          onClick={() => {
            if (!canLaunch) return;
            void onOpenInDraft(launchInput);
          }}
        >
          <SquarePenIcon className="size-3.5" />
          <span className="truncate">
            <T>Open in draft</T>
          </span>
        </Button>
        {runButton}
      </div>
    </div>
  );
}
