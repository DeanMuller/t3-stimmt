import {
  asanaTaskDisplayKey,
  asanaTaskDisplayTitle,
  DEFAULT_ASANA_QUICK_RUN_OPTIONS,
  matchAsanaTaskProject,
  type AsanaMatchableThread,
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
import { T, useGT, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  CalendarIcon,
  ChevronDownIcon,
  CornerDownRightIcon,
  FolderGit2Icon,
  ListChecksIcon,
  CircleDashedIcon,
  PlayIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { WorkingDuration } from "../WorkingDuration";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { AsanaQuickRunCard } from "./AsanaQuickRunCard";
import type { AsanaOverviewThread, AsanaQuickRunEnvMode } from "./useAsanaQuickRun";

function dueDateTextClassName(dueOn: string, todayIso: string): string {
  if (dueOn < todayIso) return "text-destructive";
  if (dueOn === todayIso) return "text-warning";
  return "text-muted-foreground";
}

interface AsanaTaskRowProps {
  readonly environmentId: EnvironmentId | null;
  readonly task: AsanaTaskSummary;
  readonly todayIso: string;
  readonly selected: boolean;
  readonly groupedByProject: boolean;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectMappings: Readonly<Record<string, ProjectId>>;
  readonly matchedThread: AsanaThreadMatch<AsanaOverviewThread> | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: UnifiedSettings;
  readonly resolveDefaultModelSelection: (
    project: EnvironmentProject | null,
  ) => ModelSelection | null;
  readonly launching: boolean;
  readonly savingMapping: boolean;
  readonly onSelect: (taskGid: string) => void;
  readonly onSaveMapping: (asanaProjectGid: string, projectId: ProjectId) => Promise<void>;
  readonly onOpenThread: (threadId: ThreadId) => Promise<void>;
  readonly onQuickRun: (input: {
    readonly task: AsanaTaskSummary;
    readonly project: EnvironmentProject | null;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
    readonly modelSelection: ModelSelection | null;
    readonly runtimeMode?: RuntimeMode | undefined;
    readonly continueThread?: AsanaMatchableThread | null | undefined;
  }) => Promise<boolean>;
  readonly onOpenInDraft: (input: {
    readonly task: AsanaTaskSummary;
    readonly project: EnvironmentProject | null;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
    readonly modelSelection?: ModelSelection | null | undefined;
    readonly runtimeMode?: RuntimeMode | undefined;
    readonly continueThread?: AsanaMatchableThread | null | undefined;
  }) => Promise<void>;
}

export function AsanaTaskRow({
  environmentId,
  task,
  todayIso,
  selected,
  groupedByProject,
  projects,
  projectMappings,
  matchedThread,
  providers,
  settings,
  resolveDefaultModelSelection,
  launching,
  savingMapping,
  onSelect,
  onSaveMapping,
  onOpenThread,
  onQuickRun,
  onOpenInDraft,
}: AsanaTaskRowProps) {
  const gt = useGT();
  const [popoverOpen, setPopoverOpen] = useState(false);

  const working = matchedThread?.thread.working;
  const displayKey = asanaTaskDisplayKey(task);
  const displayTitle = asanaTaskDisplayTitle(task);
  const matchedProject = matchAsanaTaskProject(task, projects, projectMappings);
  const matchedThreadProject = matchedThread
    ? (projects.find((candidate) => candidate.id === matchedThread.thread.projectId) ?? null)
    : null;
  const resolvedProject = matchedProject?.project ?? matchedThreadProject;
  const primaryProject = task.projects[0] ?? null;
  const primarySection = task.memberships[0]?.section?.name ?? null;

  const handleInstantRun = () => {
    if (matchedThread !== null) {
      if (matchedThread.thread.running) {
        void onOpenThread(matchedThread.thread.id);
        return;
      }
      void onQuickRun({
        task,
        project: resolvedProject,
        options: DEFAULT_ASANA_QUICK_RUN_OPTIONS,
        envMode: "worktree",
        modelSelection: null,
        continueThread: matchedThread.thread,
      });
      return;
    }
    if (!resolvedProject) {
      setPopoverOpen(true);
      return;
    }
    // Leave continueThread undefined so quickRun also checks older settled threads on the server.
    void onQuickRun({
      task,
      project: resolvedProject,
      options: DEFAULT_ASANA_QUICK_RUN_OPTIONS,
      envMode: "worktree",
      modelSelection: resolveDefaultModelSelection(resolvedProject),
    });
  };

  return (
    <div
      className={cn(
        "group @container/task flex items-center gap-2 rounded-md pr-2 transition-colors",
        selected ? "bg-accent" : "hover:bg-accent/50",
      )}
    >
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(task.gid)}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 px-3 py-2.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-sm text-foreground @max-md/task:line-clamp-2 @max-md/task:whitespace-normal @max-md/task:wrap-anywhere">
              {displayTitle}
            </span>
            {displayKey ? (
              <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground @max-md/task:hidden">
                {displayKey}
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-2 overflow-hidden text-2xs text-muted-foreground">
            {displayKey ? (
              <span className="hidden shrink-0 font-mono tabular-nums @max-md/task:inline">
                {displayKey}
              </span>
            ) : null}
            {primaryProject && (!groupedByProject || primarySection) ? (
              <span className="min-w-0 truncate @max-md/task:hidden">
                {groupedByProject
                  ? primarySection
                  : [primaryProject.name, primarySection].filter(Boolean).join(" · ")}
              </span>
            ) : null}
            {resolvedProject ? (
              <span
                className={cn(
                  "inline-flex min-w-0 items-center gap-1 text-muted-foreground/80 @max-xs/task:hidden",
                  task.dueOn && "@max-sm/task:hidden",
                )}
              >
                <FolderGit2Icon aria-hidden className="size-3" />
                <span className="min-w-0 max-w-36 truncate">{resolvedProject.title}</span>
              </span>
            ) : null}
            {task.numSubtasks > 0 ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 tabular-nums">
                <ListChecksIcon aria-hidden className="size-3" />
                <T>
                  <Var>{task.numSubtasks}</Var>
                </T>
              </span>
            ) : null}
            {task.dueOn ? (
              <span
                className={cn(
                  "ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums",
                  dueDateTextClassName(task.dueOn, todayIso),
                )}
              >
                <CalendarIcon aria-hidden className="size-3" />
                {task.dueOn}
              </span>
            ) : null}
          </span>
        </span>
      </button>

      <div className="flex shrink-0 items-center justify-end gap-1 @md/task:min-w-41">
        <Button
          size="compact"
          variant={working ? "info-outline" : "outline"}
          disabled={launching || (matchedThread === null && projects.length === 0)}
          aria-label={
            matchedThread?.thread.running
              ? gt`Open running thread ${{ title: matchedThread.thread.title }}`
              : matchedThread
                ? gt`Continue thread ${{ title: matchedThread.thread.title }}`
                : gt`Quick run ${{ title: task.name }}`
          }
          onClick={handleInstantRun}
        >
          {working ? (
            <>
              <CircleDashedIcon
                aria-hidden
                ref={observeVisibleAnimation}
                className="size-3.5 stroke-2 motion-safe:visible-animate-spin"
              />
              {gt({ context: "thread status" })`Working`}
              {environmentId && working.startedAt ? (
                <span aria-hidden className="font-normal opacity-90">
                  <WorkingDuration environmentId={environmentId} startedAt={working.startedAt} />
                </span>
              ) : null}
              <ArrowUpRightIcon aria-hidden className="size-3.5 @max-xs/task:hidden" />
            </>
          ) : matchedThread?.thread.running ? (
            <>
              <ArrowUpRightIcon className="size-3" />
              <T>Open</T>
            </>
          ) : matchedThread ? (
            <>
              <CornerDownRightIcon className="size-3" />
              <span className="@max-xs/task:sr-only">
                <T>Continue</T>
              </span>
            </>
          ) : (
            <>
              <PlayIcon className="size-3" />
              <T>Run</T>
            </>
          )}
        </Button>

        <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
          <PopoverTrigger
            render={
              <Button
                size="icon-sm"
                variant="outline"
                disabled={matchedThread === null && projects.length === 0}
                aria-label={gt`Quick run options for ${{ title: task.name }}`}
              />
            }
          >
            <ChevronDownIcon className="size-3.5" />
          </PopoverTrigger>
          <PopoverPopup align="end" width="lg" padding="default">
            <AsanaQuickRunCard
              compact
              environmentId={environmentId}
              task={task}
              projects={projects}
              projectMappings={projectMappings}
              matchedThread={matchedThread}
              providers={providers}
              settings={settings}
              resolveDefaultModelSelection={resolveDefaultModelSelection}
              launching={launching}
              savingMapping={savingMapping}
              onSaveMapping={onSaveMapping}
              onOpenThread={async (threadId) => {
                setPopoverOpen(false);
                await onOpenThread(threadId);
              }}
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
