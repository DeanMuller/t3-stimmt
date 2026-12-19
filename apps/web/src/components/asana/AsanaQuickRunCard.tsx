import {
  DEFAULT_ASANA_QUICK_RUN_OPTIONS,
  matchAsanaTaskProject,
  type AsanaMergeTarget,
  type AsanaQuickRunOptions,
} from "@t3tools/client-runtime/asana-quick-run";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { AsanaTaskSummary, ModelSelection, ProjectId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { BookmarkCheckIcon, MessageSquareTextIcon, PlayIcon, SquarePenIcon } from "lucide-react";
import { useState } from "react";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import {
  encodeModelSelectionKey,
  type AsanaModelOption,
  type AsanaQuickRunEnvMode,
} from "./useAsanaQuickRun";

interface AsanaQuickRunCardProps {
  readonly task: AsanaTaskSummary;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectMappings: Readonly<Record<string, ProjectId>>;
  readonly availableModels: ReadonlyArray<AsanaModelOption>;
  readonly resolveDefaultModelSelection: (
    project: EnvironmentProject | null,
  ) => ModelSelection | null;
  readonly launching: boolean;
  readonly savingMapping: boolean;
  readonly compact?: boolean | undefined;
  readonly onSaveMapping?: (asanaProjectGid: string, projectId: ProjectId) => Promise<void>;
  readonly onQuickRun: (input: {
    readonly project: EnvironmentProject;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
    readonly modelSelection: ModelSelection | null;
  }) => Promise<boolean>;
  readonly onOpenInDraft: (input: {
    readonly project: EnvironmentProject;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
  }) => Promise<void>;
}

export function AsanaQuickRunCard({
  task,
  projects,
  projectMappings,
  availableModels,
  resolveDefaultModelSelection,
  launching,
  savingMapping,
  compact = false,
  onSaveMapping,
  onQuickRun,
  onOpenInDraft,
}: AsanaQuickRunCardProps) {
  const gt = useGT();
  const matched = matchAsanaTaskProject(task, projects, projectMappings);
  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(null);
  const [envMode, setEnvMode] = useState<AsanaQuickRunEnvMode>("worktree");
  const [modelKeyOverride, setModelKeyOverride] = useState<string | null>(null);
  const [options, setOptions] = useState<AsanaQuickRunOptions>(DEFAULT_ASANA_QUICK_RUN_OPTIONS);
  const [showExtraInstructions, setShowExtraInstructions] = useState(false);

  const effectiveProject =
    (selectedProjectId !== null
      ? projects.find((candidate) => candidate.id === selectedProjectId)
      : undefined) ??
    matched?.project ??
    projects[0] ??
    null;

  const defaultSelection = resolveDefaultModelSelection(effectiveProject);
  const selectedModelOption =
    (modelKeyOverride !== null
      ? availableModels.find((option) => option.key === modelKeyOverride)
      : undefined) ??
    (defaultSelection !== null
      ? availableModels.find((option) => option.key === encodeModelSelectionKey(defaultSelection))
      : undefined) ??
    availableModels[0] ??
    null;

  const primaryAsanaProject = task.projects[0] ?? null;
  const savedMappingForProject = primaryAsanaProject
    ? projectMappings[primaryAsanaProject.gid]
    : undefined;
  const canSaveMapping =
    onSaveMapping !== undefined &&
    primaryAsanaProject !== null &&
    effectiveProject !== null &&
    savedMappingForProject !== effectiveProject.id;

  const toggleWriteResponse = (checked: boolean) => {
    setOptions((current) => ({
      ...current,
      writeAsanaResponse: checked,
      postAsanaResponse: checked ? current.postAsanaResponse : false,
    }));
  };

  const togglePostResponse = (checked: boolean) => {
    setOptions((current) => ({
      ...current,
      writeAsanaResponse: checked ? true : current.writeAsanaResponse,
      postAsanaResponse: checked,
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
    if (options.postAsanaResponse && mergeLabel) {
      return gt`Run, post to Asana & merge to ${{ branch: mergeLabel }}`;
    }
    if (options.writeAsanaResponse && mergeLabel) {
      return gt`Run, draft response & merge to ${{ branch: mergeLabel }}`;
    }
    if (options.postAsanaResponse) {
      return gt`Run & post response to Asana`;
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
  const postCheckboxId = `asana-post-${compact ? "compact" : "detail"}-${task.gid}`;
  const extraInputId = `asana-extra-${compact ? "compact" : "detail"}-${task.gid}`;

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
          <PlayIcon aria-hidden className="size-3.5 text-muted-foreground" />
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <T>Quick-run T3 thread</T>
          </h3>
        </div>
        {matched && effectiveProject?.id === matched.project.id ? (
          <Badge variant="secondary" size="sm">
            {matched.source === "mapped" ? <T>Mapped project</T> : <T>Auto-matched</T>}
          </Badge>
        ) : null}
      </div>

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

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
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

          {availableModels.length > 0 ? (
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Model</T>
              </span>
              <Select
                value={selectedModelOption?.key ?? ""}
                onValueChange={(value) => {
                  if (value) setModelKeyOverride(value);
                }}
              >
                <SelectTrigger aria-label={gt`Model for quick run`} size="sm" className="w-full">
                  <SelectValue>{selectedModelOption?.label ?? gt`Default model`}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {availableModels.map((option) => (
                    <SelectItem key={option.key} value={option.key}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}
        </div>
      </div>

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

          <div className="ml-6 flex items-start gap-2">
            <span className="mt-0.5 flex shrink-0">
              <Checkbox
                id={postCheckboxId}
                checked={options.postAsanaResponse}
                onCheckedChange={(checked) => togglePostResponse(checked === true)}
              />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <Label htmlFor={postCheckboxId}>
                <T>Post response directly to Asana</T>
              </Label>
              <p className="text-2xs leading-snug text-muted-foreground">
                {options.postAsanaResponse ? (
                  <T>Agent posts the update directly as an Asana comment when done.</T>
                ) : (
                  <T>Leave unchecked to review the drafted reply in T3 before posting.</T>
                )}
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
          disabled={effectiveProject === null || launching}
          onClick={() => {
            if (!effectiveProject) return;
            void onQuickRun({
              project: effectiveProject,
              options,
              envMode,
              modelSelection: selectedModelOption?.selection ?? defaultSelection,
            });
          }}
        >
          <PlayIcon className="size-3.5" />
          <span>{launching ? gt`Starting…` : runLabel}</span>
        </Button>

        <Button
          size="sm"
          variant="outline"
          disabled={effectiveProject === null || launching}
          onClick={() => {
            if (!effectiveProject) return;
            void onOpenInDraft({
              project: effectiveProject,
              options,
              envMode,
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
