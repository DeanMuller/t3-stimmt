import {
  asanaTaskDisplayKey,
  asanaTaskDisplayTitle,
  DEFAULT_ASANA_QUICK_RUN_OPTIONS,
  matchAsanaTaskProject,
  type AsanaQuickRunOptions,
} from "@t3tools/client-runtime/asana-quick-run";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { AsanaTaskSummary, ModelSelection, ProjectId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  CalendarIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleIcon,
  FolderGit2Icon,
  ListChecksIcon,
  PlayIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { AsanaQuickRunCard } from "./AsanaQuickRunCard";
import type { AsanaModelOption, AsanaQuickRunEnvMode } from "./useAsanaQuickRun";

function dueBadgeVariant(dueOn: string, todayIso: string): "error" | "warning" | "secondary" {
  if (dueOn < todayIso) return "error";
  if (dueOn === todayIso) return "warning";
  return "secondary";
}

interface AsanaTaskRowProps {
  readonly task: AsanaTaskSummary;
  readonly todayIso: string;
  readonly selected: boolean;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectMappings: Readonly<Record<string, ProjectId>>;
  readonly availableModels: ReadonlyArray<AsanaModelOption>;
  readonly resolveDefaultModelSelection: (
    project: EnvironmentProject | null,
  ) => ModelSelection | null;
  readonly launching: boolean;
  readonly savingMapping: boolean;
  readonly onSelect: (taskGid: string) => void;
  readonly onSaveMapping: (asanaProjectGid: string, projectId: ProjectId) => Promise<void>;
  readonly onQuickRun: (input: {
    readonly task: AsanaTaskSummary;
    readonly project: EnvironmentProject;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
    readonly modelSelection: ModelSelection | null;
  }) => Promise<boolean>;
  readonly onOpenInDraft: (input: {
    readonly task: AsanaTaskSummary;
    readonly project: EnvironmentProject;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
  }) => Promise<void>;
}

export function AsanaTaskRow({
  task,
  todayIso,
  selected,
  projects,
  projectMappings,
  availableModels,
  resolveDefaultModelSelection,
  launching,
  savingMapping,
  onSelect,
  onSaveMapping,
  onQuickRun,
  onOpenInDraft,
}: AsanaTaskRowProps) {
  const gt = useGT();
  const [popoverOpen, setPopoverOpen] = useState(false);

  const displayKey = asanaTaskDisplayKey(task);
  const displayTitle = asanaTaskDisplayTitle(task);
  const matched = matchAsanaTaskProject(task, projects, projectMappings);
  const primaryProject = task.projects[0] ?? null;
  const primarySection = task.memberships[0]?.section?.name ?? null;

  const handleInstantRun = () => {
    if (!matched) {
      setPopoverOpen(true);
      return;
    }
    void onQuickRun({
      task,
      project: matched.project,
      options: DEFAULT_ASANA_QUICK_RUN_OPTIONS,
      envMode: "worktree",
      modelSelection: resolveDefaultModelSelection(matched.project),
    });
  };

  return (
    <div
      className={cn(
        "group flex items-center gap-2 rounded-md px-2.5 py-2 transition-colors",
        selected ? "bg-accent" : "hover:bg-accent/60",
      )}
    >
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(task.gid)}
        className="flex min-w-0 flex-1 items-start gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring rounded-sm"
      >
        <span className="mt-0.5 shrink-0">
          {task.completed ? (
            <CheckCircle2Icon aria-hidden className="size-4 text-success" />
          ) : (
            <CircleIcon aria-hidden className="size-4 text-muted-foreground/70" />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2">
            {displayKey ? (
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{displayKey}</span>
            ) : null}
            <span
              className={cn(
                "truncate text-sm font-medium text-foreground",
                task.completed && "line-through opacity-70",
              )}
            >
              {displayTitle}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {primaryProject ? (
              <span className="truncate max-w-56">
                {primaryProject.name}
                {primarySection ? ` · ${primarySection}` : ""}
              </span>
            ) : null}
            {task.dueOn ? (
              <Badge variant={dueBadgeVariant(task.dueOn, todayIso)} size="sm">
                <CalendarIcon aria-hidden className="size-3" />
                {task.dueOn}
              </Badge>
            ) : null}
            {matched ? (
              <Badge variant="outline" size="sm">
                <FolderGit2Icon aria-hidden className="size-3" />
                {matched.project.title}
              </Badge>
            ) : null}
            {task.numSubtasks > 0 ? (
              <span className="inline-flex items-center gap-0.5 tabular-nums">
                <ListChecksIcon aria-hidden className="size-3" />
                <T>
                  <Var>{task.numSubtasks}</Var>
                </T>
              </span>
            ) : null}
          </div>
        </div>
      </button>

      <div className="flex shrink-0 items-center gap-1">
        <Button
          size="xs"
          variant="outline"
          disabled={launching || projects.length === 0}
          aria-label={gt`Quick run ${{ title: task.name }}`}
          onClick={handleInstantRun}
        >
          <PlayIcon className="size-3" />
          <T>Run</T>
        </Button>

        <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
          <PopoverTrigger
            render={
              <Button
                size="icon-xs"
                variant="outline"
                disabled={projects.length === 0}
                aria-label={gt`Quick run options for ${{ title: task.name }}`}
              />
            }
          >
            <ChevronDownIcon className="size-3.5" />
          </PopoverTrigger>
          <PopoverPopup align="end" width="lg" padding="default">
            <AsanaQuickRunCard
              compact
              task={task}
              projects={projects}
              projectMappings={projectMappings}
              availableModels={availableModels}
              resolveDefaultModelSelection={resolveDefaultModelSelection}
              launching={launching}
              savingMapping={savingMapping}
              onSaveMapping={onSaveMapping}
              onQuickRun={async (runInput) => {
                const ok = await onQuickRun({ task, ...runInput });
                if (ok) setPopoverOpen(false);
                return ok;
              }}
              onOpenInDraft={async (draftInput) => {
                setPopoverOpen(false);
                await onOpenInDraft({ task, ...draftInput });
              }}
            />
          </PopoverPopup>
        </Popover>
      </div>
    </div>
  );
}
