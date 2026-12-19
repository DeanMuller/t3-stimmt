import {
  asanaTaskDisplayKey,
  asanaTaskDisplayTitle,
  DEFAULT_ASANA_QUICK_RUN_OPTIONS,
  matchAsanaTaskProject,
  type AsanaThreadMatch,
} from "@t3tools/client-runtime/asana-quick-run";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type {
  AsanaTaskSummary,
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { T, useGT, useLocale, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  CalendarIcon,
  ChevronDownIcon,
  CornerDownRightIcon,
  MessageSquareIcon,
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
import type { AsanaOverviewThread, AsanaQuickRunInput } from "./useAsanaQuickRun";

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
  readonly showProject: boolean;
  readonly commentCount: number | undefined;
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
  readonly onQuickRun: (input: AsanaQuickRunInput) => Promise<boolean>;
  readonly onOpenInDraft: (input: AsanaQuickRunInput) => Promise<void>;
}

export function AsanaTaskRow({
  environmentId,
  task,
  todayIso,
  selected,
  showProject,
  commentCount,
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
  const locale = useLocale();
  const [popoverOpen, setPopoverOpen] = useState(false);

  const working = matchedThread?.thread.working;
  const displayKey = asanaTaskDisplayKey(task);
  const displayTitle = asanaTaskDisplayTitle(task);
  const matchedProject = matchAsanaTaskProject(task, projects, projectMappings);
  const matchedThreadProject = matchedThread
    ? (projects.find((candidate) => candidate.id === matchedThread.thread.projectId) ?? null)
    : null;
  const resolvedProject = matchedProject?.project ?? matchedThreadProject;
  const primaryProject = task.projects[0] ?? task.memberships[0]?.project;
  const dueDate = task.dueOn ? new Date(task.dueOn + "T00:00:00") : null;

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
        "@container/task flex min-h-16 items-center gap-1 border-b pr-4 @max-sm/list:pr-2.5",
        selected
          ? "relative bg-info/12 before:absolute before:inset-y-0 before:left-0 before:w-0.75 before:bg-info"
          : "hover:bg-foreground/[0.035]",
      )}
    >
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(task.gid)}
        className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 px-4 py-2.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring @max-sm/task:pr-1 @max-sm/task:pl-3"
      >
        <span
          className={cn(
            "line-clamp-2 text-sm leading-snug wrap-anywhere",
            selected && "font-semibold",
          )}
        >
          {displayTitle}
        </span>
        <span className="flex w-full min-w-0 items-center gap-2.5 overflow-hidden text-xs whitespace-nowrap text-muted-foreground empty:hidden">
          {displayKey ? (
            <span
              className={cn(
                "max-w-[50%] truncate font-mono text-2xs tabular-nums",
                selected && "text-info-foreground",
              )}
            >
              {displayKey}
            </span>
          ) : null}
          {task.dueOn && dueDate && Number.isFinite(dueDate.getTime()) ? (
            <time
              className={cn(
                "inline-flex shrink-0 items-center gap-1 text-2xs tabular-nums",
                dueDateTextClassName(task.dueOn, todayIso),
              )}
              dateTime={task.dueOn}
            >
              <CalendarIcon aria-hidden className="size-3" />
              {dueDate.toLocaleDateString(locale, { month: "short", day: "numeric" })}
            </time>
          ) : null}
          {commentCount ? (
            <span className="inline-flex items-center gap-1 text-2xs tabular-nums">
              <MessageSquareIcon aria-hidden className="size-3" />
              {commentCount}
            </span>
          ) : null}
          {task.numSubtasks > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-2xs tabular-nums">
              <ListChecksIcon aria-hidden className="size-3" />
              <T>
                <Var>{task.numSubtasks}</Var>
              </T>
            </span>
          ) : null}
          {showProject && primaryProject ? (
            <span className="truncate text-2xs">{primaryProject.name}</span>
          ) : null}
        </span>
      </button>

      <div className="flex shrink-0 items-center justify-end gap-1">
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
              <span className="@max-[26rem]/task:sr-only">{gt({
                context: "thread status",
              })`Working`}</span>
              {environmentId && working.startedAt ? (
                <span aria-hidden className="font-normal opacity-90">
                  <WorkingDuration environmentId={environmentId} startedAt={working.startedAt} />
                </span>
              ) : null}
            </>
          ) : matchedThread?.thread.running ? (
            <>
              <ArrowUpRightIcon className="size-3" />
              <span className="@max-xs/task:sr-only">
                <T>Open</T>
              </span>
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
              <span className="@max-xs/task:sr-only">
                <T>Run</T>
              </span>
            </>
          )}
        </Button>

        <div className="@max-[23rem]/task:hidden">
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
    </div>
  );
}
