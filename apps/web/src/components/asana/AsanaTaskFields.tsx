import type { AsanaTag, AsanaTaskDetail } from "@t3tools/contracts/asana";
import { T, useLocale } from "gt-react";
import {
  CalendarIcon,
  ChevronDownIcon,
  CircleChevronDownIcon,
  FingerprintPatternIcon,
} from "lucide-react";
import { useState } from "react";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { InlineButton } from "../ui/button";

const colors: Readonly<Record<string, string>> = {
  red: "#ff8c90",
  pink: "#ffc7be",
  magenta: "#e99bed",
  purple: "#c5a6ff",
  violet: "#b9a2ff",
  indigo: "#a9afff",
  blue: "#8fcaff",
  sky: "#8cdcf8",
  "sky-blue": "#8cdcf8",
  "blue-green": "#94edda",
  teal: "#94edda",
  aqua: "#94edda",
  green: "#a4e7a6",
  "yellow-green": "#c8eb86",
  lime: "#c8eb86",
  yellow: "#fce27a",
  "yellow-orange": "#fac24f",
  orange: "#ff9e48",
  "red-orange": "#ffac91",
  "light-red": "#ffc7be",
  "light-orange": "#ffd49b",
  "light-yellow": "#fce99a",
};

const dueDateFormatters = new Map<string, Intl.DateTimeFormat>();

function formatAsanaDueDate(locale: string | undefined, value: Date, withTime: boolean): string {
  const key = `${locale ?? ""}:${withTime ? "dt" : "d"}`;
  let formatter = dueDateFormatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(locale, {
      weekday: "long",
      day: "numeric",
      month: "short",
      year: "numeric",
      ...(withTime ? ({ hour: "numeric", minute: "2-digit" } as const) : {}),
    });
    if (dueDateFormatters.size >= 16) dueDateFormatters.clear();
    dueDateFormatters.set(key, formatter);
  }
  return formatter.format(value);
}

function asanaColor(value: string | null | undefined) {
  if (!value) return undefined;
  const name = value.replace(/^dark-/, "");
  return colors[name] ?? colors[name.replace(/^light-/, "")];
}

function FieldChoice({ choice }: { readonly choice: AsanaTag }) {
  const backgroundColor = asanaColor(choice.color);
  return (
    <span
      className={cn(
        "rounded-md px-1.5 py-0.5 text-sm leading-5 wrap-anywhere",
        backgroundColor ? "text-black" : "bg-accent text-accent-foreground",
      )}
      style={{ backgroundColor }}
    >
      {choice.name}
    </span>
  );
}

export function AsanaAvatar({
  name,
  photoUrl,
}: {
  readonly name: string;
  readonly photoUrl?: string | undefined;
}) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
  return (
    <span
      aria-hidden
      className="relative inline-flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-accent text-2xs font-medium text-accent-foreground"
    >
      {initials}
      {photoUrl?.startsWith("https://") ? (
        <img
          key={photoUrl}
          src={photoUrl}
          referrerPolicy="no-referrer"
          alt=""
          loading="lazy"
          className="absolute inset-0 size-full object-cover"
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      ) : null}
    </span>
  );
}

export function AsanaTaskFields({ detail }: { readonly detail: AsanaTaskDetail }) {
  const { task, assignee, dependencies = [], customFields = [] } = detail;
  const [expanded, setExpanded] = useState(false);
  const locale = useLocale();
  const due = task.dueAt ?? (task.dueOn ? task.dueOn + "T00:00:00" : null);
  const projects = task.projects.length
    ? task.projects
    : task.memberships.map((item) => item.project);
  const membershipByProjectGid =
    task.memberships.length > 0
      ? new Map(task.memberships.map((item) => [item.project.gid, item]))
      : null;
  return (
    <section className="flex flex-col gap-4">
      <dl className="grid grid-cols-[minmax(6.5rem,26%)_minmax(0,1fr)] items-center gap-x-2 gap-y-1 text-xs [&>dd]:flex [&>dd]:min-h-8 [&>dd]:flex-wrap [&>dd]:items-center [&>dd]:gap-x-2.5 [&>dd]:gap-y-1 [&>dd]:text-sm [&>dd]:wrap-anywhere [&>dt]:text-foreground/90">
        {assignee !== undefined ? (
          <>
            <dt>
              <T>Assignee</T>
            </dt>
            <dd>
              {assignee ? (
                <>
                  <AsanaAvatar name={assignee.name} photoUrl={assignee.photoUrl} />
                  <span>{assignee.name}</span>
                  {task.assigneeSectionName ? (
                    <span className="text-xs text-muted-foreground">
                      {task.assigneeSectionName}
                    </span>
                  ) : null}
                </>
              ) : (
                <span className="text-muted-foreground">
                  <T>Unassigned</T>
                </span>
              )}
            </dd>
          </>
        ) : null}
        <dt>
          <T>Due date</T>
        </dt>
        <dd>
          {due && Number.isFinite(Date.parse(due)) ? (
            <>
              <span className="inline-flex size-6 items-center justify-center rounded-full border border-muted-foreground/70 text-muted-foreground">
                <CalendarIcon className="size-3.5" aria-hidden />
              </span>
              <time dateTime={task.dueAt ?? task.dueOn ?? undefined}>
                {formatAsanaDueDate(locale, new Date(due), Boolean(task.dueAt))}
              </time>
            </>
          ) : (
            <span className="text-muted-foreground">
              <T>None</T>
            </span>
          )}
        </dd>
        {detail.dependencies ? (
          <>
            <dt>
              <T>Dependencies</T>
            </dt>
            <dd>
              {dependencies.length ? (
                dependencies.map((item) => (
                  <a
                    key={item.gid}
                    href={`https://app.asana.com/0/0/${encodeURIComponent(item.gid)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-info hover:underline"
                  >
                    {item.name ?? item.gid}
                  </a>
                ))
              ) : (
                <span className="text-muted-foreground">
                  <T>None</T>
                </span>
              )}
            </dd>
          </>
        ) : null}
        {task.tags.length ? (
          <>
            <dt>
              <T>Tags</T>
            </dt>
            <dd>
              {task.tags.map((tag) => (
                <FieldChoice key={tag.gid} choice={tag} />
              ))}
            </dd>
          </>
        ) : null}
      </dl>
      {projects.length ? (
        <div className="space-y-2.5">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold">
            <T>Projects</T>{" "}
            <Badge size="sm" variant="secondary">
              {projects.length}
            </Badge>
          </h3>
          {projects.map((project) => {
            const membership = membershipByProjectGid?.get(project.gid);
            return (
              <div key={project.gid} className="flex items-start gap-2.5 text-sm">
                <span
                  aria-hidden
                  className="mt-1 size-3.5 shrink-0 rounded-sm bg-muted-foreground/60"
                  style={{
                    backgroundColor: asanaColor(project.color ?? membership?.project.color),
                  }}
                />
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 wrap-anywhere">
                  <span className="font-medium">{project.name}</span>
                  {membership?.section ? (
                    <span className="text-xs text-muted-foreground">{membership.section.name}</span>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
      {customFields.length ? (
        <div className="space-y-2 text-xs">
          {expanded ? (
            <dl className="divide-y divide-border border-y">
              {customFields.map((field) => {
                const Icon = field.isId ? FingerprintPatternIcon : CircleChevronDownIcon;
                return (
                  <div key={field.gid} className="grid min-h-9 grid-cols-[40%_minmax(0,1fr)]">
                    <dt className="flex items-center gap-2 border-r py-1.5 pr-2 pl-1 text-xs wrap-anywhere text-muted-foreground">
                      <Icon aria-hidden className="size-3.5 shrink-0" /> {field.name}
                    </dt>
                    <dd className="flex min-w-0 flex-wrap items-center gap-1 py-1.5 pl-3 text-sm whitespace-pre-wrap wrap-anywhere">
                      {field.selections.length
                        ? field.selections.map((choice) => (
                            <FieldChoice key={choice.gid} choice={choice} />
                          ))
                        : (field.displayValue ?? (
                            <span className="text-muted-foreground">
                              <T>None</T>
                            </span>
                          ))}
                    </dd>
                  </div>
                );
              })}
            </dl>
          ) : null}
          <InlineButton
            tone="muted"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <T>Hide custom fields</T> : <T>Show custom fields</T>}
            <ChevronDownIcon aria-hidden className={cn("size-3", expanded && "rotate-180")} />
          </InlineButton>
        </div>
      ) : null}
    </section>
  );
}
