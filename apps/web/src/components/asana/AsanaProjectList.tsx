import type { AsanaProjectRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, InboxIcon, SearchIcon, StarIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { AsanaProjectIcon } from "./AsanaLabels";

const StarredProjects = Schema.Array(Schema.String);

export interface ProjectEntry extends AsanaProjectRef {
  count: number;
  working: number;
}

export function AsanaProjectList({
  storageKey,
  projects,
  total,
  selected,
  onSelect,
}: {
  readonly storageKey: string;
  readonly projects: ReadonlyArray<ProjectEntry>;
  readonly total: number;
  readonly selected: string | null;
  readonly onSelect: (gid: string | null) => void;
}) {
  const gt = useGT();
  const [starred, setStarred] = useLocalStorage(storageKey, [], StarredProjects);
  const [search, setSearch] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState({ starred: false, other: false });
  const query = search?.trim().toLowerCase();
  const filtered = query ? projects.filter((p) => p.name.toLowerCase().includes(query)) : projects;
  const groups = [
    { key: "starred", label: gt`Starred`, items: filtered.filter((p) => starred.includes(p.gid)) },
    {
      key: "other",
      label: projects.some((p) => starred.includes(p.gid)) ? gt`Other projects` : gt`All projects`,
      items: filtered.filter((p) => !starred.includes(p.gid)),
    },
  ] as const;

  const row = (project: ProjectEntry | null) => {
    const gid = project?.gid ?? null;
    const active = selected === gid;
    const name = project?.name ?? gt`My tasks`;
    const pinned = project !== null && starred.includes(project.gid);
    return (
      <div
        key={gid}
        className={cn(
          "group/project relative flex items-center rounded-md hover:bg-foreground/5",
          active && "bg-foreground/10 hover:bg-foreground/10",
        )}
      >
        <SharedTooltipTrigger
          label={name}
          side="right"
          render={
            <button
              type="button"
              className={cn(
                "flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @min-[46rem]/asana:@max-[60rem]/asana:text-xs",
                active && "font-semibold",
              )}
              onClick={() => onSelect(gid)}
              aria-current={active ? "true" : undefined}
            />
          }
        >
          {project ? (
            <AsanaProjectIcon color={project.color} />
          ) : (
            <InboxIcon aria-hidden className="size-4.5" />
          )}
          <span
            className={cn(
              "min-w-0 flex-1",
              active
                ? "line-clamp-2 wrap-anywhere @min-[46rem]/asana:@max-[74rem]/asana:truncate"
                : "truncate",
            )}
          >
            {name}
          </span>
          {project && project.working > 0 ? (
            <span className="size-1.5 shrink-0 rounded-full bg-info">
              <span className="sr-only">{gt`${{ count: project.working }} working`}</span>
            </span>
          ) : null}
          <span
            className={cn(
              "min-w-4 text-right text-xs tabular-nums text-muted-foreground",
              project &&
                "group-focus-within/project:opacity-0 group-hover/project:opacity-0 pointer-coarse:mr-6",
            )}
          >
            {project?.count ?? total}
          </span>
        </SharedTooltipTrigger>
        {project ? (
          <div className="pointer-events-none absolute right-0.5 opacity-0 group-focus-within/project:pointer-events-auto group-focus-within/project:opacity-100 group-hover/project:pointer-events-auto group-hover/project:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={pinned ? gt`Unstar ${{ name }}` : gt`Star ${{ name }}`}
              aria-pressed={pinned}
              onClick={() => {
                setStarred((current) =>
                  current.includes(project.gid)
                    ? current.filter((id) => id !== project.gid)
                    : [...current, project.gid],
                );
                setCollapsed({ ...collapsed, [pinned ? "other" : "starred"]: false });
              }}
            >
              <StarIcon
                aria-hidden
                className={cn("size-3.5", pinned && "fill-current text-warning")}
              />
            </Button>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <nav
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-foreground/[0.035]"
      aria-label={gt`Asana projects`}
    >
      <div className="flex h-14 shrink-0 items-center justify-between pr-3 pl-4">
        <h2 className="text-base font-semibold">
          <T>Projects</T>
        </h2>
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={gt`Find a project`}
          aria-expanded={search !== null}
          onClick={() => setSearch(search === null ? "" : null)}
        >
          {search === null ? <SearchIcon className="size-4" /> : <XIcon className="size-4" />}
        </Button>
      </div>
      {search !== null ? (
        <div className="px-2 pb-2">
          <Input
            ref={(input) => {
              input?.focus();
            }}
            type="search"
            size="sm"
            aria-label={gt`Find a project`}
            placeholder={gt`Find a project`}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setSearch(null);
              }
            }}
          />
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-5">
        {row(null)}
        <div className="mx-1.5 mt-3 border-t" />
        {groups.map(({ key, label, items }) => {
          if (!items.length) return null;
          const open = Boolean(query) || !collapsed[key];
          return (
            <section key={key} className="mt-3">
              <button
                type="button"
                aria-expanded={open}
                className="mb-1 flex min-h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                disabled={Boolean(query)}
                onClick={() => setCollapsed({ ...collapsed, [key]: open })}
              >
                <ChevronDownIcon aria-hidden className={cn("size-3.5", !open && "-rotate-90")} />
                {label}
              </button>
              {open ? items.map(row) : null}
            </section>
          );
        })}
        {query && !filtered.length ? (
          <p className="px-2 py-4 text-xs text-muted-foreground">
            <T>No projects found</T>
          </p>
        ) : null}
      </div>
    </nav>
  );
}
