import type { AsanaMatchableThread } from "@t3tools/client-runtime/asana-quick-run";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, MessagesSquareIcon } from "lucide-react";
import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function AsanaThreadLink({
  thread,
  onOpenThread,
}: {
  readonly thread: AsanaMatchableThread;
  readonly onOpenThread: (threadId: ThreadId) => Promise<void>;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      label={thread.title}
      render={
        <button
          type="button"
          aria-label={gt`Open T3 thread ${{ title: thread.title }}`}
          onClick={() => void onOpenThread(thread.id)}
          className="group/thread -mx-1.5 flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
    >
      <span className="inline-flex shrink-0 items-center gap-1.5 text-muted-foreground">
        <MessagesSquareIcon className="size-3.5" aria-hidden />
        <T>T3 thread</T>
      </span>
      <span className="min-w-0 flex-1 truncate font-medium group-hover/thread:underline">
        {thread.title}
      </span>
      <Badge size="sm" variant={thread.running ? "info" : thread.settled ? "outline" : "secondary"}>
        {thread.running ? <T>Running</T> : thread.settled ? <T>Settled</T> : <T>Active</T>}
      </Badge>
      <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
    </SharedTooltipTrigger>
  );
}
