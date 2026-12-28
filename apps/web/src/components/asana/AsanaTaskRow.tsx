import type { AsanaThreadMatch } from "@t3tools/client-runtime/asana-quick-run";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { AsanaTaskSummary } from "@t3tools/contracts/asana";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  CalendarIcon,
  ChevronDownIcon,
  CircleDashedIcon,
  CornerDownRightIcon,
  FolderGit2Icon,
  ListChecksIcon,
  PlayIcon,
} from "lucide-react";
import { memo, useRef } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { WorkingDuration } from "../WorkingDuration";
import { Button } from "../ui/button";
import type { AsanaOverviewThread } from "./useAsanaQuickRun";

function dueDateTextClassName(dueOn: string, todayIso: string): string {
  if (dueOn < todayIso) return "text-destructive";
  if (dueOn === todayIso) return "text-warning";
  return "text-muted-foreground";
}

export interface AsanaTaskRowProps {
  readonly environmentId: EnvironmentId | null;
  readonly task: AsanaTaskSummary;
  readonly displayKey: string | null;
  readonly displayTitle: string;
  readonly resolvedProject: EnvironmentProject | null;
  readonly hasProjects: boolean;
  readonly todayIso: string;
  readonly selected: boolean;
  readonly quickRunOpen: boolean;
  readonly groupedByProject: boolean;
  readonly matchedThread: AsanaThreadMatch<AsanaOverviewThread> | null;
  readonly launching: boolean;
  readonly onSelect: (taskGid: string) => void;
  readonly onIntent: (taskGid: string | null) => void;
  readonly onPrefetchImmediate: (taskGid: string) => void;
  readonly onInstantRun: (
    task: AsanaTaskSummary,
    resolvedProject: EnvironmentProject | null,
    matchedThread: AsanaThreadMatch<AsanaOverviewThread> | null,
    optionsAnchor: HTMLElement | null,
  ) => void;
  readonly onOpenQuickRun: (taskGid: string, anchor: HTMLElement) => void;
}

function AsanaTaskRowImpl({
  environmentId,
  task,
  displayKey,
  displayTitle,
  resolvedProject,
  hasProjects,
  todayIso,
  selected,
  quickRunOpen,
  groupedByProject,
  matchedThread,
  launching,
  onSelect,
  onIntent,
  onPrefetchImmediate,
  onInstantRun,
  onOpenQuickRun,
}: AsanaTaskRowProps) {
  const gt = useGT();
  const optionsTriggerRef = useRef<HTMLButtonElement>(null);

  const working = matchedThread?.thread.working;
  const primaryProject = task.projects[0] ?? null;
  const primarySection = task.memberships[0]?.section?.name ?? null;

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
        onPointerDown={() => onPrefetchImmediate(task.gid)}
        onPointerEnter={() => onIntent(task.gid)}
        onPointerLeave={(event) => {
          if (event.currentTarget !== document.activeElement) onIntent(null);
        }}
        onFocus={() => onIntent(task.gid)}
        onBlur={(event) => {
          if (!event.currentTarget.matches(":hover")) onIntent(null);
        }}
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
          disabled={launching || (matchedThread === null && !hasProjects)}
          aria-label={
            matchedThread?.thread.running
              ? gt`Open running thread ${{ title: matchedThread.thread.title }}`
              : matchedThread
                ? gt`Continue thread ${{ title: matchedThread.thread.title }}`
                : gt`Quick run ${{ title: task.name }}`
          }
          onClick={() =>
            onInstantRun(task, resolvedProject, matchedThread, optionsTriggerRef.current)
          }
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

        <Button
          ref={optionsTriggerRef}
          size="icon-sm"
          variant="outline"
          disabled={matchedThread === null && !hasProjects}
          aria-haspopup="dialog"
          aria-expanded={quickRunOpen}
          aria-label={gt`Quick run options for ${{ title: task.name }}`}
          onClick={(event) => onOpenQuickRun(task.gid, event.currentTarget)}
        >
          <ChevronDownIcon className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

export const AsanaTaskRow = memo(AsanaTaskRowImpl);
