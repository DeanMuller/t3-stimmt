import { asanaErrorMessage } from "@t3tools/client-runtime/state/asana";
import {
  asanaTaskDisplayKey,
  asanaTaskDisplayTitle,
  findMatchingAsanaThread,
  type AsanaMatchableThread,
  type AsanaQuickRunOptions,
  type AsanaThreadMatch,
} from "@t3tools/client-runtime/asana-quick-run";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isListedThreadLineage,
  type AsanaTaskSummary,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type RuntimeMode,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { T, useGT, Var } from "gt-react";
import {
  CalendarIcon,
  CheckCircle2Icon,
  CircleIcon,
  ExternalLinkIcon,
  FolderIcon,
  MessageSquareIcon,
  SendIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { asanaEnvironment } from "../../state/asana";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { Separator } from "../ui/separator";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { AsanaQuickRunCard } from "./AsanaQuickRunCard";
import {
  ASANA_OLDER_SETTLED_SEARCH_CUTOFF,
  toAsanaMatchableThreadFromWire,
  type AsanaQuickRunEnvMode,
} from "./useAsanaQuickRun";

interface AsanaTaskDetailPanelProps {
  readonly environmentId: EnvironmentId;
  readonly task: AsanaTaskSummary;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectMappings: Readonly<Record<string, ProjectId>>;
  readonly matchedThread: AsanaThreadMatch | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: UnifiedSettings;
  readonly resolveDefaultModelSelection: (
    project: EnvironmentProject | null,
  ) => ModelSelection | null;
  readonly launching: boolean;
  readonly savingMapping: boolean;
  readonly onClose: () => void;
  readonly onSaveMapping: (asanaProjectGid: string, projectId: ProjectId) => Promise<void>;
  readonly onOpenThread: (threadId: ThreadId) => Promise<void>;
  readonly onQuickRun: (input: {
    readonly task: AsanaTaskSummary;
    readonly project: EnvironmentProject | null;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
    readonly modelSelection: ModelSelection | null;
    readonly runtimeMode?: RuntimeMode | undefined;
    readonly continueThread: AsanaMatchableThread | null;
  }) => Promise<boolean>;
  readonly onOpenInDraft: (input: {
    readonly task: AsanaTaskSummary;
    readonly project: EnvironmentProject | null;
    readonly options: AsanaQuickRunOptions;
    readonly envMode: AsanaQuickRunEnvMode;
    readonly modelSelection?: ModelSelection | null | undefined;
    readonly runtimeMode?: RuntimeMode | undefined;
    readonly continueThread: AsanaMatchableThread | null;
  }) => Promise<void>;
}

export function AsanaTaskDetailPanel({
  environmentId,
  task,
  projects,
  projectMappings,
  matchedThread,
  providers,
  settings,
  resolveDefaultModelSelection,
  launching,
  savingMapping,
  onClose,
  onSaveMapping,
  onOpenThread,
  onQuickRun,
  onOpenInDraft,
}: AsanaTaskDetailPanelProps) {
  const gt = useGT();
  const detailQuery = useEnvironmentQuery(
    asanaEnvironment.taskDetail({
      environmentId,
      input: { taskGid: task.gid },
    }),
  );
  const detail = detailQuery.data;
  const activeTask = detail?.task ?? task;
  const displayKey = asanaTaskDisplayKey(activeTask);
  const displayTitle = asanaTaskDisplayTitle(activeTask);

  // Also check older settled threads on the server when no loaded shell matched this fingerprint ID.
  const olderSettledQuery = useEnvironmentQuery(
    matchedThread === null && displayKey !== null && displayKey.length >= 2
      ? orchestrationEnvironment.threadSearch({
          environmentId,
          input: {
            query: displayKey,
            titlesOnly: true,
            olderSettledBefore: ASANA_OLDER_SETTLED_SEARCH_CUTOFF,
            limit: 20,
          },
        })
      : null,
  );

  const olderMatchedThread =
    matchedThread !== null
      ? null
      : findMatchingAsanaThread({
          task: activeTask,
          threads: (olderSettledQuery.data?.threads ?? [])
            .filter((thread) => thread.archivedAt === null && isListedThreadLineage(thread.lineage))
            .map(toAsanaMatchableThreadFromWire),
        });
  const effectiveMatchedThread = matchedThread ?? olderMatchedThread;

  const postComment = useAtomCommand(asanaEnvironment.postComment, { reportFailure: false });
  const [commentDraft, setCommentDraft] = useState("");
  const [postingComment, setPostingComment] = useState(false);

  const submitComment = async () => {
    const text = commentDraft.trim();
    if (!text || postingComment) return;
    setPostingComment(true);
    const result = await postComment({
      environmentId,
      input: { taskGid: activeTask.gid, text },
    });
    setPostingComment(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not post comment to Asana`,
        description: asanaErrorMessage(error) ?? gt`The Asana request failed.`,
      });
      return;
    }
    setCommentDraft("");
    toastManager.add({
      type: "success",
      title: gt`Comment posted to Asana`,
    });
  };

  return (
    <aside className="flex h-full min-h-0 w-full shrink-0 flex-col border-l border-border bg-background lg:w-[30rem] xl:w-[34rem]">
      <div className="flex flex-col gap-2 border-b border-border px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <h2 className="min-w-0 flex-1 text-sm font-semibold leading-snug text-foreground">
            <span>{displayTitle}</span>
            {displayKey ? (
              <span className="ml-1.5 font-mono text-xs font-normal text-muted-foreground">
                {displayKey}
              </span>
            ) : null}
          </h2>

          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Refresh task details`}
              disabled={detailQuery.isPending}
              onClick={detailQuery.refresh}
            >
              <RefreshIcon size="sm" refreshing={detailQuery.isPending} />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Open task in Asana`}
              render={
                <a href={activeTask.permalinkUrl} target="_blank" rel="noreferrer noopener" />
              }
            >
              <ExternalLinkIcon className="size-3.5" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Close task detail`}
              onClick={onClose}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>
        </div>

        {activeTask.completed ||
        activeTask.dueOn ||
        activeTask.memberships.length > 0 ||
        activeTask.tags.length > 0 ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
            {activeTask.completed ? (
              <Badge variant="success" size="sm">
                <T>Completed</T>
              </Badge>
            ) : null}
            {activeTask.memberships.map((membership) => (
              <span key={membership.project.gid} className="inline-flex min-w-0 items-center gap-1">
                <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" />
                <span className="truncate">
                  {membership.section
                    ? `${membership.project.name} · ${membership.section.name}`
                    : membership.project.name}
                </span>
              </span>
            ))}
            {activeTask.dueOn ? (
              <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
                <CalendarIcon aria-hidden className="size-3.5 text-muted-foreground/70" />
                {activeTask.dueOn}
              </span>
            ) : null}
            {activeTask.tags.map((tag) => (
              <Badge key={tag.gid} variant="secondary" size="sm">
                {tag.name}
              </Badge>
            ))}
          </div>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="flex flex-col gap-4">
          <AsanaQuickRunCard
            key={activeTask.gid}
            environmentId={environmentId}
            task={activeTask}
            projects={projects}
            projectMappings={projectMappings}
            matchedThread={effectiveMatchedThread}
            providers={providers}
            settings={settings}
            resolveDefaultModelSelection={resolveDefaultModelSelection}
            launching={launching}
            savingMapping={savingMapping}
            onSaveMapping={onSaveMapping}
            onOpenThread={onOpenThread}
            onQuickRun={(runInput) => onQuickRun({ task: activeTask, ...runInput })}
            onOpenInDraft={(draftInput) => onOpenInDraft({ task: activeTask, ...draftInput })}
          />

          <Separator />

          <section className="flex flex-col gap-1.5">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <T>Description</T>
            </h3>
            {activeTask.notes.trim().length > 0 ? (
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/90">
                {activeTask.notes.trim()}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                <T>No description on this Asana task.</T>
              </p>
            )}
          </section>

          {detailQuery.isPending && detail === null ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : null}

          {detailQuery.error !== null && detail === null ? (
            <div className="flex items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
              <span>{detailQuery.error}</span>
              <Button size="xs" variant="outline" onClick={detailQuery.refresh}>
                <T>Retry</T>
              </Button>
            </div>
          ) : null}

          {detail && detail.subtasks.length > 0 ? (
            <>
              <Separator />
              <section className="flex flex-col gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <T>
                    Subtasks (<Var>{detail.subtasks.length}</Var>)
                  </T>
                </h3>
                <ul className="flex flex-col gap-1.5">
                  {detail.subtasks.map((subtask) => (
                    <li key={subtask.gid} className="flex items-start gap-2 text-sm">
                      {subtask.completed ? (
                        <CheckCircle2Icon
                          aria-hidden
                          className="mt-0.5 size-3.5 shrink-0 text-success"
                        />
                      ) : (
                        <CircleIcon
                          aria-hidden
                          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                        />
                      )}
                      <span
                        className={
                          subtask.completed
                            ? "line-through text-muted-foreground"
                            : "text-foreground"
                        }
                      >
                        {subtask.name}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          ) : null}

          <Separator />

          <section className="flex flex-col gap-2.5">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <MessageSquareIcon aria-hidden className="size-3.5" />
              <T>
                Comments (<Var>{detail?.comments.length ?? 0}</Var>)
              </T>
            </h3>

            {detail && detail.comments.length > 0 ? (
              <div className="flex flex-col gap-2">
                {detail.comments.map((comment) => (
                  <div
                    key={comment.gid}
                    className="flex flex-col gap-1 rounded-md border border-border/70 bg-muted/20 px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{comment.authorName}</span>
                      {comment.createdAt ? <RelativeTime timestamp={comment.createdAt} /> : null}
                    </div>
                    <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/90">
                      {comment.text}
                    </p>
                  </div>
                ))}
              </div>
            ) : detail !== null ? (
              <p className="text-xs text-muted-foreground">
                <T>No comments yet.</T>
              </p>
            ) : null}

            <div className="flex flex-col gap-2 pt-1">
              <Textarea
                size="sm"
                rows={2}
                value={commentDraft}
                disabled={postingComment}
                placeholder={gt`Write a comment to post directly to Asana...`}
                onChange={(event) => setCommentDraft(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                    event.preventDefault();
                    void submitComment();
                  }
                }}
              />
              <div className="flex justify-end">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={postingComment || commentDraft.trim().length === 0}
                  onClick={() => void submitComment()}
                >
                  <SendIcon className="size-3" />
                  {postingComment ? <T>Posting…</T> : <T>Post to Asana</T>}
                </Button>
              </div>
            </div>
          </section>
        </div>
      </div>
    </aside>
  );
}
