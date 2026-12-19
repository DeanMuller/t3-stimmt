import { useAtomValue } from "@effect/atom-react";
import { asanaErrorMessage } from "@t3tools/client-runtime/state/asana";
import {
  asanaTaskDisplayKey,
  asanaTaskDisplayTitle,
  findMatchingAsanaThread,
  matchAsanaTaskProject,
  type AsanaProjectMatch,
  type AsanaThreadMatch,
} from "@t3tools/client-runtime/asana-quick-run";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isListedThreadLineage,
  type AsanaTaskSummary,
  type AsanaUser,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  CheckCircle2Icon,
  CircleIcon,
  ExternalLinkIcon,
  MessageSquareIcon,
  SendIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { asanaEnvironment, asanaHasOlderSettledAtom } from "../../state/asana";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon } from "../ui/input-group";
import { RefreshIcon } from "../ui/refresh-icon";
import { Separator } from "../ui/separator";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { AsanaAvatar, AsanaTaskFields } from "./AsanaTaskFields";
import { AsanaRichText } from "./AsanaRichText";
import { AsanaThreadLink } from "./AsanaThreadLink";
import { AsanaQuickRunCard } from "./AsanaQuickRunCard";
import {
  ASANA_OLDER_SETTLED_SEARCH_CUTOFF,
  toAsanaMatchableThreadFromWire,
  type AsanaQuickRunInput,
} from "./useAsanaQuickRun";

interface AsanaTaskDetailPanelProps {
  readonly environmentId: EnvironmentId;
  readonly task: AsanaTaskSummary;
  readonly viewer: AsanaUser | null;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectMappings: Readonly<Record<string, ProjectId>>;
  readonly matchedProject: AsanaProjectMatch<EnvironmentProject> | null;
  readonly matchedThread: AsanaThreadMatch | null;
  readonly launching: boolean;
  readonly savingMapping: boolean;
  readonly onClose: () => void;
  readonly onSaveMapping: (asanaProjectGid: string, projectId: ProjectId) => Promise<void>;
  readonly onOpenThread: (threadId: ThreadId) => Promise<void>;
  readonly onQuickRun: (input: AsanaQuickRunInput) => Promise<boolean>;
  readonly onOpenInDraft: (input: AsanaQuickRunInput) => Promise<void>;
}

export function AsanaTaskDetailPanel({
  environmentId,
  task,
  viewer,
  projects,
  projectMappings,
  matchedProject,
  matchedThread,
  launching,
  savingMapping,
  onClose,
  onSaveMapping,
  onOpenThread,
  onQuickRun,
  onOpenInDraft,
}: AsanaTaskDetailPanelProps) {
  const gt = useGT();
  const commentsRef = useRef<HTMLElement>(null);
  const detailQuery = useEnvironmentQuery(
    asanaEnvironment.taskDetail({
      environmentId,
      input: { taskGid: task.gid },
    }),
  );
  const hasOlderSettled = useAtomValue(asanaHasOlderSettledAtom(environmentId));
  const detail = detailQuery.data;
  const activeTask = detail?.task ?? task;
  const displayKey = asanaTaskDisplayKey(activeTask);
  const displayTitle = asanaTaskDisplayTitle(activeTask, displayKey);

  // Only search older settled threads when the environment actually leaves older threads out of the shell.
  const olderSettledQuery = useEnvironmentQuery(
    hasOlderSettled && matchedThread === null && displayKey !== null && displayKey.length >= 2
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
    matchedThread !== null || !hasOlderSettled
      ? null
      : findMatchingAsanaThread({
          task: activeTask,
          preferredProjectId: (
            matchedProject ?? matchAsanaTaskProject(activeTask, projects, projectMappings)
          )?.project.id,
          threads: (olderSettledQuery.data?.threads ?? [])
            .filter((thread) => thread.archivedAt === null && isListedThreadLineage(thread.lineage))
            .map(toAsanaMatchableThreadFromWire),
        });
  const effectiveMatchedThread = matchedThread ?? olderMatchedThread;

  const refreshDetail = () => {
    asanaEnvironment.refreshTaskDetail(appAtomRegistry, {
      environmentId,
      input: { taskGid: task.gid },
    });
  };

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
    <aside className="flex h-full min-h-0 w-full shrink-0 flex-col border-border bg-background lg:w-[30rem] lg:border-l xl:w-[34rem]">
      <div className="flex flex-col gap-2 border-b border-border px-4 py-3">
        <div className="flex items-start justify-between gap-2 max-lg:flex-col-reverse max-lg:items-stretch">
          <h2 className="min-w-0 flex-1 pt-0.5 text-base font-semibold leading-snug wrap-anywhere text-foreground">
            <span>{displayTitle}</span>{" "}
            {displayKey ? (
              <span className="ml-0.5 font-mono text-xs font-normal text-muted-foreground">
                {displayKey}
              </span>
            ) : null}
          </h2>

          <div className="flex shrink-0 items-center justify-end gap-0.5 wco:pr-(--workspace-native-controls-inset)">
            <Button
              size="sm"
              variant="ghost-muted"
              aria-label={gt`Jump to comments`}
              onClick={() => {
                commentsRef.current?.scrollIntoView({ block: "start" });
                commentsRef.current?.focus({ preventScroll: true });
              }}
            >
              <MessageSquareIcon className="size-3.5" />
              {detail ? <span className="tabular-nums">{detail.comments.length}</span> : null}
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Refresh task details`}
              disabled={detailQuery.isPending}
              onClick={refreshDetail}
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

        {effectiveMatchedThread ? (
          <AsanaThreadLink thread={effectiveMatchedThread.thread} onOpenThread={onOpenThread} />
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-5">
          {activeTask.completed ? (
            <div>
              <Badge variant="success">
                <T>Completed</T>
              </Badge>
            </div>
          ) : (
            <AsanaQuickRunCard
              key={activeTask.gid}
              environmentId={environmentId}
              task={activeTask}
              projects={projects}
              projectMappings={projectMappings}
              matchedProject={matchedProject}
              matchedThread={effectiveMatchedThread}
              launching={launching}
              savingMapping={savingMapping}
              onSaveMapping={onSaveMapping}
              onOpenThread={onOpenThread}
              onQuickRun={(runInput) => onQuickRun({ task: activeTask, ...runInput })}
              onOpenInDraft={(draftInput) => onOpenInDraft({ task: activeTask, ...draftInput })}
            />
          )}
          {detail ? <AsanaTaskFields detail={detail} /> : null}
          {detailQuery.isPending && detail === null ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : null}

          {detailQuery.error !== null && detail === null ? (
            <div className="flex items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
              <span>{detailQuery.error}</span>
              <Button size="xs" variant="outline" onClick={refreshDetail}>
                <T>Retry</T>
              </Button>
            </div>
          ) : null}

          <section className="flex flex-col gap-1.5">
            <h3 className="text-sm font-semibold">
              <T>Description</T>
            </h3>
            {activeTask.notes.trim() || detail?.htmlNotes ? (
              <AsanaRichText html={detail?.htmlNotes} text={activeTask.notes} />
            ) : (
              <p className="text-sm text-muted-foreground">
                <T>No description on this Asana task.</T>
              </p>
            )}
          </section>

          {detail && detail.subtasks.length > 0 ? (
            <>
              <Separator />
              <section className="flex flex-col gap-2">
                <h3 className="text-sm font-semibold">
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

          <section
            ref={commentsRef}
            tabIndex={-1}
            className="flex scroll-mt-4 flex-col gap-4 outline-none"
          >
            <h3 className="flex items-center gap-1.5 text-sm font-semibold">
              <T>Comments</T>
              {detail ? (
                <Badge variant="secondary" size="sm">
                  {detail.comments.length}
                </Badge>
              ) : null}
            </h3>
            {detail?.comments.map((comment) => (
              <article key={comment.gid} className="flex items-start gap-2.5">
                <AsanaAvatar name={comment.authorName} photoUrl={comment.authorPhotoUrl} />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <header className="flex min-h-6 flex-wrap items-baseline gap-x-1.5 text-sm">
                    <span className="font-semibold wrap-anywhere">{comment.authorName}</span>
                    {comment.createdAt ? (
                      <span className="text-xs text-muted-foreground">
                        · <RelativeTime timestamp={comment.createdAt} />
                      </span>
                    ) : null}
                  </header>
                  <AsanaRichText html={comment.htmlText} text={comment.text} />
                </div>
              </article>
            ))}
            {detail?.comments.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                <T>No comments yet.</T>
              </p>
            ) : null}
            <div className="flex items-start gap-2.5 pt-1">
              {viewer ? (
                <span className="mt-1.5 flex">
                  <AsanaAvatar name={viewer.name} photoUrl={viewer.photoUrl} />
                </span>
              ) : null}
              <InputGroup className="min-w-0 flex-1">
                <Textarea
                  unstyled
                  className="min-w-0"
                  rows={1}
                  value={commentDraft}
                  disabled={postingComment}
                  aria-label={gt`Add a comment`}
                  placeholder={gt`Add a comment…`}
                  onChange={(event) => setCommentDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      (event.metaKey || event.ctrlKey) &&
                      event.key === "Enter" &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      void submitComment();
                    }
                  }}
                />
                <InputGroupAddon align="inline-end" inset="pill">
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={postingComment ? gt`Posting…` : gt`Post to Asana`}
                    disabled={postingComment || commentDraft.trim().length === 0}
                    onClick={() => void submitComment()}
                  >
                    <SendIcon className="size-4" />
                  </Button>
                </InputGroupAddon>
              </InputGroup>
            </div>
          </section>
        </div>
      </div>
    </aside>
  );
}
