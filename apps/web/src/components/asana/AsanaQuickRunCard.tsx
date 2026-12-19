import {
  DEFAULT_ASANA_QUICK_RUN_OPTIONS,
  hasAsanaFollowUpActions,
  matchAsanaTaskProject,
  type AsanaMatchableThread,
  type AsanaMergeTarget,
  type AsanaQuickRunOptions,
  type AsanaThreadMatch,
} from "@t3tools/client-runtime/asana-quick-run";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type {
  AsanaTaskSummary,
  EnvironmentId,
  ModelSelection,
  ProjectId,
  RuntimeMode,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  BookmarkCheckIcon,
  CornerDownRightIcon,
  MessageSquareTextIcon,
  PlayIcon,
  SquarePenIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useManagedPolicy } from "../../state/managedPolicy";
import {
  ComposerEffortColumn,
  ComposerPickerFooter,
  describeComposerEffort,
} from "../chat/ComposerModelEffort";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import type { TraitsSelectionInput } from "../chat/TraitsPicker";
import { resolveCompatibleRuntimeMode, resolveRuntimeModeOptions } from "../chat/runtimeModeConfig";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import type { AsanaQuickRunEnvMode } from "./useAsanaQuickRun";

type LaunchTargetMode = "continue" | "new";

interface AsanaQuickRunCardProps {
  readonly environmentId: EnvironmentId | null;
  readonly task: AsanaTaskSummary;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectMappings: Readonly<Record<string, ProjectId>>;
  readonly matchedThread?: AsanaThreadMatch | null | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: UnifiedSettings;
  readonly resolveDefaultModelSelection: (
    project: EnvironmentProject | null,
  ) => ModelSelection | null;
  readonly launching: boolean;
  readonly savingMapping: boolean;
  readonly compact?: boolean | undefined;
  readonly onSaveMapping?: (asanaProjectGid: string, projectId: ProjectId) => Promise<void>;
  readonly onOpenThread?: (threadId: ThreadId) => Promise<void>;
  readonly onQuickRun: (input: {
    readonly project: EnvironmentProject | null;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
    readonly modelSelection: ModelSelection | null;
    readonly runtimeMode?: RuntimeMode | undefined;
    readonly continueThread: AsanaMatchableThread | null;
  }) => Promise<boolean>;
  readonly onOpenInDraft: (input: {
    readonly project: EnvironmentProject | null;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
    readonly modelSelection?: ModelSelection | null | undefined;
    readonly runtimeMode?: RuntimeMode | undefined;
    readonly continueThread: AsanaMatchableThread | null;
  }) => Promise<void>;
}

export function AsanaQuickRunCard({
  environmentId,
  task,
  projects,
  projectMappings,
  matchedThread = null,
  providers,
  settings,
  resolveDefaultModelSelection,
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
  const matched = matchAsanaTaskProject(task, projects, projectMappings);
  const matchedThreadProject = matchedThread
    ? (projects.find((candidate) => candidate.id === matchedThread.thread.projectId) ?? null)
    : null;
  const [targetModeOverride, setTargetModeOverride] = useState<LaunchTargetMode | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(null);
  const [envMode, setEnvMode] = useState<AsanaQuickRunEnvMode>("worktree");
  const [modelSelectionOverride, setModelSelectionOverride] = useState<ModelSelection | null>(null);
  const [runtimeModeOverride, setRuntimeModeOverride] = useState<RuntimeMode | null>(null);
  const [options, setOptions] = useState<AsanaQuickRunOptions>(DEFAULT_ASANA_QUICK_RUN_OPTIONS);
  const [showExtraInstructions, setShowExtraInstructions] = useState(false);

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

  const defaultSelection = resolveDefaultModelSelection(effectiveProject);
  const effectiveSelection = modelSelectionOverride ?? defaultSelection;
  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    effectiveProject?.id ?? null,
  );
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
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
  const defaultRuntimeMode = resolveProjectSettings(
    settings,
    effectiveProject?.id ?? null,
    effectiveProject ?? undefined,
  ).settings.defaultRuntimeMode;
  const { modes: compatibleRuntimeModes, mode: compatibleRuntimeMode } =
    resolveCompatibleRuntimeMode(
      runtimeModeOverride ?? defaultRuntimeMode,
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

  const writeCheckboxId = `asana-write-${compact ? "compact" : "detail"}-${task.gid}`;
  const extraInputId = `asana-extra-${compact ? "compact" : "detail"}-${task.gid}`;
  const canLaunch = continuingExisting || effectiveProject !== null;

  return (
    <div
      className={
        compact
          ? "flex flex-col gap-3"
          : "flex flex-col gap-3.5 rounded-lg border border-border bg-card/50 p-3.5"
      }
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {continuingExisting ? (
            <CornerDownRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
          ) : (
            <PlayIcon aria-hidden className="size-3.5 text-muted-foreground" />
          )}
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {continuingExisting ? <T>Continue T3 thread</T> : <T>Quick-run T3 thread</T>}
          </h3>
        </div>
        {!continuingExisting && matched && effectiveProject?.id === matched.project.id ? (
          <Badge variant="secondary" size="sm">
            {matched.source === "mapped" ? <T>Mapped project</T> : <T>Auto-matched</T>}
          </Badge>
        ) : null}
      </div>

      {matchedThread !== null ? (
        <div className="flex flex-col gap-2 rounded-md border border-border bg-muted/30 p-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge
                  variant={
                    matchedThread.thread.running
                      ? "info"
                      : matchedThread.thread.settled
                        ? "outline"
                        : "secondary"
                  }
                  size="sm"
                >
                  {matchedThread.thread.running ? (
                    <T>Running</T>
                  ) : matchedThread.thread.settled ? (
                    <T>Settled</T>
                  ) : (
                    <T>Active</T>
                  )}
                </Badge>
                {matchedThreadProject ? (
                  <span className="truncate text-xs text-muted-foreground">
                    {matchedThreadProject.title}
                  </span>
                ) : null}
              </div>
              <p className="mt-1 truncate text-xs font-medium text-foreground">
                {matchedThread.thread.title}
              </p>
            </div>
            {onOpenThread ? (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => void onOpenThread(matchedThread.thread.id)}
              >
                <T>Open</T>
                <ArrowUpRightIcon className="size-3" />
              </Button>
            ) : null}
          </div>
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

      {!continuingExisting ? (
        <div className="grid gap-2.5">
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Project</T>
              </span>
              {canSaveMapping ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={savingMapping}
                  onClick={() => void onSaveMapping(primaryAsanaProject.gid, effectiveProject.id)}
                >
                  <BookmarkCheckIcon className="size-3" />
                  <T>
                    Remember for <Var>{primaryAsanaProject.name}</Var>
                  </T>
                </Button>
              ) : null}
            </div>
            {projects.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>Add a project in T3 Code first to launch threads from Asana tasks.</T>
              </p>
            ) : (
              <Select
                value={effectiveProject?.id ?? ""}
                onValueChange={(value) => {
                  if (value) setSelectedProjectId(value as ProjectId);
                }}
              >
                <SelectTrigger aria-label={gt`Target T3 project`} size="sm" className="w-full">
                  <SelectValue>{effectiveProject?.title ?? gt`Choose project`}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {projects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            )}
          </div>

          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Workspace</T>
              </span>
              <ToggleGroup
                value={[envMode]}
                onValueChange={(next) => {
                  const picked = next[0];
                  if (picked === "worktree" || picked === "local") setEnvMode(picked);
                }}
              >
                <ToggleGroupItem value="worktree">
                  <T>Worktree</T>
                </ToggleGroupItem>
                <ToggleGroupItem value="local">
                  <T>Local</T>
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Model</T>
              </span>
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
                  triggerClassName={cn(
                    "group/model-trigger w-full",
                    SETTINGS_PICKER_TRIGGER_CLASSNAME,
                  )}
                  triggerSuffix={effort.suffix}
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
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-2.5 rounded-md border border-border/70 bg-background/60 p-2.5">
        <div className="flex flex-col gap-2">
          <div className="flex items-start gap-2">
            <span className="mt-0.5 flex shrink-0">
              <Checkbox
                id={writeCheckboxId}
                checked={options.writeAsanaResponse}
                onCheckedChange={(checked) => toggleWriteResponse(checked === true)}
              />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <Label htmlFor={writeCheckboxId}>
                <MessageSquareTextIcon aria-hidden className="size-3.5 text-muted-foreground" />
                <T>Write response for Asana</T>
              </Label>
              <p className="text-2xs leading-snug text-muted-foreground">
                <T>Draft a status update summarizing the changes for this task.</T>
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
            <PullRequestGlyph.merged aria-hidden className="size-3.5 text-muted-foreground" />
            <T>Merge after run</T>
          </span>
          <ToggleGroup
            value={[options.mergeTarget]}
            onValueChange={(next) => {
              const picked = next[0];
              if (picked === "none" || picked === "staging" || picked === "master") {
                setMergeTarget(picked);
              }
            }}
          >
            <ToggleGroupItem value="none">
              <T>Off</T>
            </ToggleGroupItem>
            <ToggleGroupItem value="staging">{"staging"}</ToggleGroupItem>
            <ToggleGroupItem value="master">{"master"}</ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {!compact ? (
        showExtraInstructions ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor={extraInputId}>
              <T>Extra instructions</T>
            </Label>
            <Textarea
              id={extraInputId}
              size="sm"
              rows={2}
              value={options.extraInstructions ?? ""}
              placeholder={gt`Optional extra guidance for this run...`}
              onChange={(event) =>
                setOptions((current) => ({ ...current, extraInstructions: event.target.value }))
              }
            />
          </div>
        ) : (
          <div>
            <Button size="xs" variant="ghost-muted" onClick={() => setShowExtraInstructions(true)}>
              <T>+ Add extra instructions</T>
            </Button>
          </div>
        )
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={!canLaunch || launching}
          onClick={() => {
            if (!canLaunch) return;
            void onQuickRun({
              project: effectiveProject,
              options,
              envMode,
              modelSelection: continuingExisting ? null : effectiveSelection,
              runtimeMode: continuingExisting ? undefined : compatibleRuntimeMode,
              continueThread: continuingExisting && matchedThread ? matchedThread.thread : null,
            });
          }}
        >
          {continuingRunning && !hasFollowUpActions ? (
            <ArrowUpRightIcon className="size-3.5" />
          ) : continuingExisting ? (
            <CornerDownRightIcon className="size-3.5" />
          ) : (
            <PlayIcon className="size-3.5" />
          )}
          <span>{launching ? gt`Starting…` : runLabel}</span>
        </Button>

        <Button
          size="sm"
          variant="outline"
          disabled={!canLaunch || launching}
          onClick={() => {
            if (!canLaunch) return;
            void onOpenInDraft({
              project: effectiveProject,
              options,
              envMode,
              modelSelection: continuingExisting ? null : effectiveSelection,
              runtimeMode: continuingExisting ? undefined : compatibleRuntimeMode,
              continueThread: continuingExisting && matchedThread ? matchedThread.thread : null,
            });
          }}
        >
          <SquarePenIcon className="size-3.5" />
          <T>Open in draft</T>
        </Button>
      </div>
    </div>
  );
}
