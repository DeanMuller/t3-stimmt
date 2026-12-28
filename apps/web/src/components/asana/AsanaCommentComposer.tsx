import { useAtomValue } from "@effect/atom-react";
import { asanaErrorMessage } from "@t3tools/client-runtime/state/asana";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { AsanaMention, AsanaUser } from "@t3tools/contracts/asana";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, T, useGT, useMessages } from "gt-react";
import { AtSignIcon, SendIcon, XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { cn } from "~/lib/utils";
import { asanaEnvironment } from "~/state/asana";
import { useDebouncedValue } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon } from "../ui/input-group";
import { Popover, PopoverPopup } from "../ui/popover";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { AsanaAvatar } from "./AsanaTaskFields";

interface Draft {
  readonly text: string;
  readonly mentions: ReadonlyArray<AsanaMention>;
}

const EMPTY_DRAFT: Draft = { text: "", mentions: [] };

// A name alone cannot identify a user. Keep only links outside the edited range.
function editDraft(previous: Draft, text: string, caret: number): Draft {
  if (!previous.mentions.length) return { text, mentions: [] };
  const delta = text.length - previous.text.length;
  const oldEnd = caret - delta;
  let unchanged = 0;
  while (unchanged < Math.min(caret, oldEnd) && previous.text[unchanged] === text[unchanged]) {
    unchanged++;
  }
  const mentions: AsanaMention[] = [];
  for (const mention of previous.mentions) {
    if (mention.start + mention.name.length + 1 <= unchanged) {
      mentions.push(mention);
    } else if (
      mention.start >= oldEnd &&
      text.startsWith(`@${mention.name}`, mention.start + delta)
    ) {
      mentions.push({ ...mention, start: mention.start + delta });
    }
  }
  return { text, mentions };
}

export function AsanaCommentComposer({
  environmentId,
  workspaceGid,
  taskGid,
}: {
  readonly environmentId: EnvironmentId;
  readonly workspaceGid: string | null;
  readonly taskGid: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const canPost = useAtomValue(asanaEnvironment.postComment.permissionAtom(environmentId));
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const { text, mentions } = draft;
  const [element, setElement] = useState<HTMLTextAreaElement | null>(null);
  const tags = useRef<HTMLDivElement>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [highlight, setHighlight] = useState({ query: "", index: 0 });
  const listId = useId();
  const postComment = useAtomCommand(asanaEnvironment.postComment, { reportFailure: false });
  const [postingComment, setPostingComment] = useState(false);

  const submitComment = async () => {
    if (!canPost || !text.trim() || postingComment) return;
    setPostingComment(true);
    const result = await postComment({
      environmentId,
      input: { taskGid, text, mentions },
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
    setDraft(EMPTY_DRAFT);
    toastManager.add({
      type: "success",
      title: gt`Comment posted to Asana`,
    });
  };

  const trigger =
    caret !== null && !dismissed && workspaceGid && canPost && !postingComment
      ? /(?:^|[\s(])@([\p{L}\p{M}\p{N}_.-]{0,100})$/u.exec(text.slice(0, caret))
      : null;
  const typed = trigger?.[1] ?? null;
  const start = caret !== null && typed !== null ? caret - typed.length - 1 : -1;
  const query = mentions.some((mention) => mention.start === start) ? null : typed;
  const settled = useDebouncedValue(query, 180);
  const users = useEnvironmentQuery(
    workspaceGid && query !== null && query === settled
      ? asanaEnvironment.searchUsers({ environmentId, input: { workspaceGid, query } })
      : null,
  );
  const results = users.data ?? [];
  const activeIndex =
    highlight.query === query && highlight.index < results.length ? highlight.index : 0;
  const active = results[activeIndex];
  const open = query !== null;
  const syncCaret = (target: HTMLTextAreaElement) => {
    setCaret(target.selectionStart === target.selectionEnd ? target.selectionStart : null);
  };

  const insert = (from: number, to: number, token: string, person?: AsanaUser) => {
    if (!element) return;
    const next = text.slice(0, from) + token + text.slice(to);
    const cursor = from + token.length;
    const edited = editDraft(draft, next, cursor);
    const links = person
      ? [...edited.mentions, { start: from, name: person.name, userGid: person.gid }].toSorted(
          (a, b) => a.start - b.start,
        )
      : edited.mentions;
    flushSync(() => setDraft({ text: next, mentions: links }));
    element.focus();
    element.setSelectionRange(cursor, cursor);
    if (person) tags.current?.scrollIntoView({ block: "nearest" });
    setCaret(cursor);
    setDismissed(false);
  };

  const choose = (user: AsanaUser) => {
    if (!open || caret === null) return;
    const space = caret === text.length || !/[\s.,!?;:)]/.test(text[caret]!) ? " " : "";
    insert(start, caret, `@${user.name}${space}`, user);
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <InputGroup>
        <Textarea
          ref={setElement}
          unstyled
          className="min-w-0"
          rows={1}
          value={text}
          disabled={postingComment || !canPost}
          aria-label={gt`Add a comment`}
          placeholder={gt`Add a comment…`}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open && results.length ? listId : undefined}
          aria-activedescendant={active ? `${listId}-${active.gid}` : undefined}
          onChange={(event) => {
            const target = event.currentTarget;
            setDraft(editDraft(draft, target.value, target.selectionStart));
            syncCaret(target);
            setDismissed(false);
          }}
          onSelect={(event) => syncCaret(event.currentTarget)}
          onFocus={(event) => syncCaret(event.currentTarget)}
          onBlur={() => setCaret(null)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              void submitComment();
              return;
            }
            if (query === null || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey)
              return;
            if (event.key === "Escape") setDismissed(true);
            else if (active && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              const step = event.key === "ArrowDown" ? 1 : -1;
              setHighlight({
                query,
                index: (activeIndex + step + results.length) % results.length,
              });
            } else if (active && (event.key === "Enter" || event.key === "Tab")) choose(active);
            else return;
            event.preventDefault();
            event.stopPropagation();
          }}
        />
        <InputGroupAddon align="inline-end" inset="pill">
          {workspaceGid ? (
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={m(msg("Mention a user"))}
              disabled={postingComment || !canPost}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (!element) return;
                const { selectionStart, selectionEnd } = element;
                const prefix = selectionStart && !/\s/.test(text[selectionStart - 1]!) ? " " : "";
                insert(selectionStart, selectionEnd, prefix + "@");
              }}
            >
              <AtSignIcon className="size-4" />
            </Button>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={postingComment ? gt`Posting…` : gt`Post to Asana`}
            disabled={!canPost || postingComment || !text.trim()}
            onClick={() => void submitComment()}
          >
            <SendIcon className="size-4" />
          </Button>
        </InputGroupAddon>
        <Popover
          open={open}
          modal={false}
          onOpenChange={(next, details) => {
            if (!next && details.event?.target !== element) setDismissed(true);
          }}
        >
          <PopoverPopup
            anchor={element}
            side="top"
            align="start"
            width="md"
            padding="compact"
            initialFocus={false}
            finalFocus={false}
          >
            {results.length ? (
              <div
                role="listbox"
                id={listId}
                aria-label={m(msg("Mention a user"))}
                className="-mx-1.5"
              >
                {results.map((user, index) => (
                  <div
                    key={user.gid}
                    role="option"
                    id={`${listId}-${user.gid}`}
                    aria-selected={index === activeIndex}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                      index === activeIndex && "bg-accent text-accent-foreground",
                    )}
                    onMouseMove={() => {
                      if (index !== activeIndex) setHighlight({ query: query ?? "", index });
                    }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(user)}
                  >
                    <AsanaAvatar name={user.name} photoUrl={user.photoUrl} />
                    <div className="min-w-0">
                      <div className="truncate font-medium">{user.name}</div>
                      {user.email ? (
                        <div className="truncate text-xs text-muted-foreground">{user.email}</div>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p role="status" className="px-1 text-xs text-muted-foreground">
                {query !== settled || users.isPending
                  ? m(msg("Searching users..."))
                  : (users.error ?? m(msg("No matching users")))}
              </p>
            )}
          </PopoverPopup>
        </Popover>
      </InputGroup>
      {mentions.length > 0 ? (
        <div ref={tags} className="flex scroll-mb-4 flex-wrap gap-1">
          {mentions.map(({ userGid, name, start: offset }) => (
            <Badge
              key={`${userGid}-${offset}`}
              variant="info"
              size="control"
              render={<button type="button" disabled={postingComment} />}
              aria-label={gt`Remove ${{ name }}`}
              onClick={() => {
                setDraft({
                  text,
                  mentions: mentions.filter((mention) => mention.start !== offset),
                });
                setDismissed(true);
                element?.focus();
              }}
            >
              <span className="max-w-40 truncate">@{name}</span>
              <XIcon aria-hidden />
            </Badge>
          ))}
          <p className="w-full text-xs text-muted-foreground">
            <T>Posting adds tagged people as task collaborators.</T>
          </p>
        </div>
      ) : null}
    </div>
  );
}
