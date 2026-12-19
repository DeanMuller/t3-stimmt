import {
  findMatchingAsanaThread,
  matchAsanaTaskProject,
} from "@t3tools/client-runtime/asana-quick-run";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isListedThreadLineage,
  type AsanaConnectionStatus,
  type AsanaTaskSummary,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { T, useGT, useLocale } from "gt-react";
import {
  ArrowDownUpIcon,
  ChevronDownIcon,
  InboxIcon,
  PanelLeftOpenIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useEffect } from "react";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { asanaEnvironment } from "~/state/asana";
import { useDebouncedValue } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";
import { useQuietThreadShells } from "~/state/entities";
import { Button, InlineButton } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import {
  Menu,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { AsanaProjectIcon, AsanaStatus } from "./AsanaLabels";
import { AsanaPane, useAsanaPaneWidths } from "./AsanaPane";
import { AsanaProjectList, type ProjectEntry } from "./AsanaProjectList";
import { AsanaTaskDetailPanel } from "./AsanaTaskDetailPanel";
import { AsanaTaskRow } from "./AsanaTaskRow";
import {
  useAsanaLayout,
  useAsanaScroll,
  useAsanaSession,
  useAsanaTaskList,
} from "./asanaViewState";
import { toAsanaMatchableThread, useAsanaQuickRun } from "./useAsanaQuickRun";

type GroupByMode = "status" | "section" | "project" | "due";
type SortMode = "project" | "due" | "modified" | "name";

function compareDueDates(a: AsanaTaskSummary, b: AsanaTaskSummary): number {
  if (a.dueOn && b.dueOn) {
    const cmp = a.dueOn.localeCompare(b.dueOn);
    if (cmp !== 0) return cmp;
  } else if (a.dueOn) {
    return -1;
  } else if (b.dueOn) {
    return 1;
  }
  return (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? "");
}

function sortTasks(
  tasks: ReadonlyArray<AsanaTaskSummary>,
  sortBy: SortMode,
): Array<AsanaTaskSummary> {
  const copy = [...tasks];
  copy.sort((a, b) => {
    if (sortBy === "project") {
      const aProject = a.projects[0]?.name ?? "";
      const bProject = b.projects[0]?.name ?? "";
      if (aProject && !bProject) return -1;
      if (!aProject && bProject) return 1;
      const projectCmp = aProject.localeCompare(bProject);
      if (projectCmp !== 0) return projectCmp;
      return compareDueDates(a, b);
    }
    if (sortBy === "due") {
      return compareDueDates(a, b);
    }
    if (sortBy === "modified") {
      return (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? "");
    }
    return a.name.localeCompare(b.name);
  });
  return copy;
}

function projectsFor(task: AsanaTaskSummary) {
  return task.projects.length ? task.projects : task.memberships.map(({ project }) => project);
}

function listProjects(tasks: ReadonlyArray<AsanaTaskSummary>, working: ReadonlySet<string>) {
  const entries = new Map<string, ProjectEntry>();
  for (const task of tasks) {
    for (const project of task.projects) {
      const entry = entries.get(project.gid) ?? { ...project, count: 0, working: 0 };
      entry.count++;
      if (working.has(task.gid)) entry.working++;
      entries.set(project.gid, entry);
    }
  }
  return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function groupTasks(
  tasks: ReadonlyArray<AsanaTaskSummary>,
  groupBy: GroupByMode,
  projectId: string | null,
) {
  const groupValue = (task: AsanaTaskSummary) => {
    switch (groupBy) {
      case "status":
        return task.status?.name ?? null;
      case "due":
        return task.dueOn;
      case "project":
        return projectId ?? task.projects[0]?.gid ?? null;
      case "section":
        return projectId
          ? (task.memberships.find((member) => member.project.gid === projectId)?.section?.name ??
              null)
          : task.assigneeSectionName;
    }
  };
  const groups = new Map<string | null, AsanaTaskSummary[]>();
  for (const task of tasks) {
    const key = groupValue(task);
    const group = groups.get(key);
    if (group) group.push(task);
    else groups.set(key, [task]);
  }
  const result = Array.from(groups, ([value, items]) => ({
    key: JSON.stringify([groupBy, value]),
    value,
    items,
    color: items.find((task) => task.status?.color)?.status?.color ?? null,
  }));
  if (groupBy === "status") {
    result.sort((a, b) => Number(a.value !== null) - Number(b.value !== null));
  } else if (groupBy === "due") {
    result.sort((a, b) => (a.value ?? "z").localeCompare(b.value ?? "z"));
  }
  return result;
}

export function AsanaOverview({
  allTasks: tasks,
  environmentId,
  connection,
  environmentProjects,
  savingMapping,
  onSaveMapping,
}: {
  readonly allTasks: ReadonlyArray<AsanaTaskSummary>;
  readonly environmentId: EnvironmentId;
  readonly connection: AsanaConnectionStatus;
  readonly environmentProjects: ReadonlyArray<EnvironmentProject>;
  readonly savingMapping: boolean;
  readonly onSaveMapping: (asanaProjectGid: string, projectId: ProjectId) => Promise<void>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const todayIso = useNowMinute().slice(0, 10);
  const quickRun = useAsanaQuickRun(environmentId);
  const allThreadShells = useQuietThreadShells();
  const environmentThreads = allThreadShells
    .filter(
      (thread) =>
        thread.environmentId === environmentId &&
        thread.archivedAt === null &&
        isListedThreadLineage(thread.lineage),
    )
    .map(toAsanaMatchableThread);
  const projectMappings = connection.projectMappings;
  const scope = `${environmentId}:${connection.user?.gid}:${connection.selectedWorkspaceGid}`;
  const { layout, updateLayout } = useAsanaLayout(scope);
  const { projectGid, projectsHidden, pane } = layout;
  const { session, updateSession } = useAsanaSession(scope);
  const { search, workingOnly, drafts } = session;
  // Quick Run maps the first project. A task in multiple projects should prefer the open one.
  const allTasks = tasks.map((task) => {
    const projects = projectsFor(task);
    const preferred = projectGid ? projects.find((item) => item.gid === projectGid) : null;
    if (preferred && preferred !== projects[0]) {
      return { ...task, projects: [preferred, ...projects.filter((item) => item !== preferred)] };
    }
    return task.projects.length ? task : { ...task, projects };
  });

  const matches = new Map(
    allTasks.map((task) => {
      const matchedProject = matchAsanaTaskProject(task, environmentProjects, projectMappings);
      const match = findMatchingAsanaThread({
        task,
        threads: environmentThreads,
        preferredProjectId: matchedProject?.project.id,
      });
      return [task.gid, match] as const;
    }),
  );

  const working = new Set(
    allTasks.filter((task) => matches.get(task.gid)?.thread.working).map((task) => task.gid),
  );
  const projects = listProjects(allTasks, working);
  const project = projects.find((item) => item.gid === projectGid);
  const selectedProjectId = project?.gid ?? null;
  const { list, updateList, key: listKey } = useAsanaTaskList(scope, selectedProjectId);
  const { taskGid, groupBy, sortBy } = list;
  const debouncedSearch = useDebouncedValue(search, 180);
  const query = search ? debouncedSearch.trim().toLowerCase() : "";
  const filtering = workingOnly || query.length > 0;
  const collapsed = filtering ? session.filteredCollapsed : list.collapsed;
  const matching = allTasks.filter((task) => {
    if (project && !task.projects.some((item) => item.gid === project.gid)) return false;
    return (
      !query ||
      [
        task.name,
        task.customId,
        task.notes,
        task.assigneeSectionName,
        task.status?.name,
        ...task.projects.map((p) => p.name),
        ...task.memberships.map((m) => m.section?.name),
        ...task.tags.map((tag) => tag.name),
      ]
        .join(" ")
        .toLowerCase()
        .includes(query)
    );
  });
  const workingTasks = matching.filter((task) => working.has(task.gid));
  const filtered = sortTasks(workingOnly ? workingTasks : matching, sortBy);
  const groups = groupTasks(filtered, groupBy, selectedProjectId);
  const ordered = groups.flatMap((group) => group.items);
  const index = Math.max(
    0,
    ordered.findIndex((task) => task.gid === taskGid),
  );
  const selected = layout.detail === "closed" ? null : (ordered[index] ?? null);
  const focused = layout.detail === "expanded" && selected !== null;
  const {
    rowRef,
    projects: projectsSize,
    detail: detailSize,
  } = useAsanaPaneWidths(scope, !projectsHidden, selected !== null);
  const listRef = useAsanaScroll(
    filtering ? listKey + ":filtered" : listKey,
    true,
    selected?.gid ?? null,
  );
  const activePane = pane === "details" && !selected ? "tasks" : pane;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- capture the initial task in local storage so a live reorder cannot replace the open task
  useEffect(() => {
    if (!filtering && selected && taskGid === null) {
      updateList({ taskGid: selected.gid });
    }
  }, [filtering, selected, taskGid, updateList]);

  const detailQuery = useEnvironmentQuery(
    selected
      ? asanaEnvironment.taskDetail({
          environmentId,
          input: { taskGid: selected.gid },
        })
      : null,
  );

  const common = {
    environmentId,
    projects: environmentProjects,
    projectMappings,
    providers: quickRun.providers,
    settings: quickRun.settings,
    resolveDefaultModelSelection: quickRun.resolveDefaultModelSelection,
    savingMapping,
    onSaveMapping,
    onOpenThread: quickRun.openExistingThread,
    onQuickRun: quickRun.quickRun,
    onOpenInDraft: quickRun.openInDraft,
  };

  const setFilters = (patch: { search?: string; workingOnly?: boolean }) =>
    updateSession({ ...patch, filteredCollapsed: [] });
  const clearFilters = () => setFilters({ search: "", workingOnly: false });
  const setCollapsed = (keys: readonly string[]) => {
    if (filtering) updateSession({ filteredCollapsed: keys });
    else updateList({ collapsed: keys });
  };

  const selectProject = (gid: string | null) => {
    if (gid !== selectedProjectId) clearFilters();
    updateLayout({
      projectGid: gid,
      pane: "tasks",
      detail: layout.detail === "closed" ? "closed" : "open",
    });
  };
  const selectTask = (gid: string) => {
    const group = groups.find((bucket) => bucket.items.some((task) => task.gid === gid));
    if (group && collapsed.includes(group.key)) {
      setCollapsed(collapsed.filter((key) => key !== group.key));
    }
    updateList({ taskGid: gid });
    updateLayout({ pane: "details", detail: focused ? "expanded" : "open" });
  };

  const dateFormat = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    weekday: "short",
  });
  const groupLabel = (value: string | null) => {
    switch (groupBy) {
      case "due":
        return value && Number.isFinite(Date.parse(value))
          ? dateFormat.format(new Date(value + "T00:00:00"))
          : gt`No due date`;
      case "status":
        return value ?? gt`No status`;
      case "section":
        return value ?? (project ? gt`No section` : gt`Recently assigned`);
      case "project":
        return projects.find((item) => item.gid === value)?.name ?? gt`No project`;
    }
  };
  const title = project?.name ?? gt`My tasks`;
  const previous = ordered[index - 1];
  const next = ordered[index + 1];

  return (
    <div className="@container/asana flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex justify-center border-b px-2 py-2 @min-[46rem]/asana:hidden">
        <ToggleGroup
          value={[activePane]}
          onValueChange={(values) => {
            const value = values[0];
            if (value === "projects" || value === "tasks" || value === "details") {
              updateLayout({ pane: value, detail: selected ? "open" : layout.detail });
            }
          }}
        >
          <ToggleGroupItem value="projects">
            <T>Projects</T>
          </ToggleGroupItem>
          <ToggleGroupItem value="tasks">
            <T>Tasks</T>
          </ToggleGroupItem>
          <ToggleGroupItem value="details" disabled={!selected}>
            <T>Details</T>
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div ref={rowRef} className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <AsanaPane
          side="left"
          size={projectsSize}
          label={gt`Resize projects panel`}
          visible={!projectsHidden && !focused}
          mobileVisible={activePane === "projects"}
        >
          <AsanaProjectList
            scope={scope}
            projects={projects}
            total={allTasks.length}
            selected={selectedProjectId}
            onSelect={selectProject}
            onCollapse={() => updateLayout({ projectsHidden: true })}
          />
        </AsanaPane>
        <section
          className={cn(
            "@container/list flex min-w-0 flex-1 flex-col bg-background @min-[46rem]/asana:min-w-64",
            activePane !== "tasks" && "@max-[46rem]/asana:hidden",
            focused && "@min-[46rem]/asana:hidden",
          )}
          aria-label={gt`Open tasks`}
        >
          <div className="flex h-14 shrink-0 items-center gap-2.5 px-4 @max-sm/list:px-3">
            {projectsHidden ? (
              <div className="-ml-1 @max-[46rem]/asana:hidden">
                <SharedTooltipTrigger
                  label={gt`Show projects`}
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      aria-label={gt`Show projects`}
                      aria-expanded={false}
                      onClick={() => updateLayout({ projectsHidden: false })}
                    />
                  }
                >
                  <PanelLeftOpenIcon aria-hidden className="size-4" />
                </SharedTooltipTrigger>
              </div>
            ) : null}
            {project ? (
              <AsanaProjectIcon color={project.color} />
            ) : (
              <InboxIcon className="size-5 text-muted-foreground" aria-hidden />
            )}
            <SharedTooltipTrigger
              label={title}
              render={
                <h2 className="line-clamp-2 min-w-0 text-lg font-semibold leading-tight tracking-tight wrap-anywhere @max-md/list:text-base" />
              }
            >
              {title}
            </SharedTooltipTrigger>
            <span className="text-xs tabular-nums text-muted-foreground">{ordered.length}</span>
          </div>
          <div className="flex items-center gap-2 border-b px-4 pb-3.5 @max-sm/list:gap-1.5 @max-sm/list:px-3">
            <InputGroup className="min-w-0 flex-1">
              <InputGroupAddon>
                <SearchIcon aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                value={search}
                aria-label={gt`Search assigned Asana tasks`}
                placeholder={gt`Search tasks`}
                onChange={(event) => setFilters({ search: event.currentTarget.value })}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && search) {
                    event.stopPropagation();
                    setFilters({ search: "" });
                  }
                }}
              />
              {search ? (
                <InputGroupAddon align="inline-end">
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={gt`Clear search`}
                    onClick={() => setFilters({ search: "" })}
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                </InputGroupAddon>
              ) : null}
            </InputGroup>
            {workingOnly || workingTasks.length > 0 ? (
              <Button
                variant={workingOnly ? "info-outline" : "outline"}
                aria-pressed={workingOnly}
                aria-description={gt`Show only tasks with working threads`}
                onClick={() => setFilters({ workingOnly: !workingOnly })}
              >
                <span
                  aria-hidden
                  className="mx-0.5 size-1.5 rounded-full bg-info ring-3 ring-info/10"
                />
                <span className="tabular-nums @max-[22rem]/list:sr-only">{gt`${{ count: workingTasks.length }} working`}</span>
                <span aria-hidden className="hidden tabular-nums @max-[22rem]/list:inline">
                  {workingTasks.length}
                </span>
                {workingOnly ? <XIcon aria-hidden className="size-3.5" /> : null}
              </Button>
            ) : null}
            <Menu>
              <MenuTrigger
                aria-label={gt`Sort Asana tasks`}
                render={<Button size="icon" variant="outline" />}
              >
                <ArrowDownUpIcon aria-hidden className="size-4" />
              </MenuTrigger>
              <MenuPopup align="end" side="bottom">
                <MenuRadioGroup
                  value={groupBy}
                  onValueChange={(value) => {
                    if (
                      value === "status" ||
                      value === "project" ||
                      value === "section" ||
                      value === "due"
                    ) {
                      updateList({ groupBy: value });
                    }
                  }}
                >
                  <MenuGroupLabel>
                    <T>Group by</T>
                  </MenuGroupLabel>
                  <MenuRadioItem value="status">
                    <T>Status</T>
                  </MenuRadioItem>
                  <MenuRadioItem value="due">
                    <T>Due date</T>
                  </MenuRadioItem>
                  {project ? null : (
                    <MenuRadioItem value="project">
                      <T>By project</T>
                    </MenuRadioItem>
                  )}
                  <MenuRadioItem value="section">
                    <T>By section</T>
                  </MenuRadioItem>
                </MenuRadioGroup>
                <MenuSeparator />
                <MenuRadioGroup
                  value={sortBy}
                  onValueChange={(value) => {
                    if (
                      value === "project" ||
                      value === "due" ||
                      value === "modified" ||
                      value === "name"
                    )
                      updateList({ sortBy: value });
                  }}
                >
                  <MenuGroupLabel>
                    <T>Sort by</T>
                  </MenuGroupLabel>
                  {project ? null : (
                    <MenuRadioItem value="project">
                      <T>Project</T>
                    </MenuRadioItem>
                  )}
                  <MenuRadioItem value="due">
                    <T>Due date</T>
                  </MenuRadioItem>
                  <MenuRadioItem value="modified">
                    <T>Recently updated</T>
                  </MenuRadioItem>
                  <MenuRadioItem value="name">
                    <T>Title</T>
                  </MenuRadioItem>
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>
          </div>
          <div
            ref={listRef}
            key={selectedProjectId}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6"
          >
            {groups.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    {workingOnly ? (
                      <T>No matching threads are working</T>
                    ) : query ? (
                      <T>No matching Asana tasks</T>
                    ) : (
                      <T>No open tasks assigned to you</T>
                    )}
                  </EmptyTitle>
                  <EmptyDescription>
                    {workingOnly || query ? (
                      <InlineButton onClick={clearFilters}>
                        <T>Clear filters</T>
                      </InlineButton>
                    ) : (
                      <T>Tasks assigned to you in Asana will appear here live.</T>
                    )}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              groups.map((group) => {
                const open = !collapsed.includes(group.key);
                const label = groupLabel(group.value);
                return (
                  <section key={group.key} className="pb-1.5">
                    <button
                      className="flex h-11 w-full cursor-pointer items-center gap-2 px-4 text-left text-xs font-medium text-muted-foreground hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @max-sm/list:px-3"
                      type="button"
                      aria-expanded={open}
                      onClick={() => {
                        setCollapsed(
                          open
                            ? [...collapsed, group.key]
                            : collapsed.filter((key) => key !== group.key),
                        );
                      }}
                    >
                      <ChevronDownIcon
                        aria-hidden
                        className={cn("size-3.5 shrink-0", !open && "-rotate-90")}
                      />
                      {groupBy === "status" ? (
                        <AsanaStatus name={label} color={group.color} />
                      ) : (
                        <span className="truncate">{label}</span>
                      )}
                      <span className="tabular-nums">{group.items.length}</span>
                    </button>
                    {open ? (
                      <div className="border-t">
                        {group.items.map((task) => (
                          <AsanaTaskRow
                            key={task.gid}
                            {...common}
                            task={task}
                            todayIso={todayIso}
                            selected={selected?.gid === task.gid}
                            showProject={!project && groupBy !== "project"}
                            commentCount={
                              selected?.gid === task.gid
                                ? detailQuery.data?.comments.length
                                : undefined
                            }
                            matchedThread={matches.get(task.gid) ?? null}
                            launching={quickRun.launchingTaskGid === task.gid}
                            onSelect={selectTask}
                          />
                        ))}
                      </div>
                    ) : null}
                  </section>
                );
              })
            )}
          </div>
        </section>
        {selected ? (
          <AsanaPane
            side="right"
            size={detailSize}
            label={gt`Resize task details`}
            visible
            expanded={focused}
            mobileVisible={activePane === "details"}
          >
            <AsanaTaskDetailPanel
              key={JSON.stringify([selectedProjectId, selected.gid])}
              {...common}
              scope={scope}
              task={selected}
              detailQuery={detailQuery}
              draft={drafts[selected.gid]}
              onDraftChange={(patch) =>
                updateSession((current) => ({
                  drafts: {
                    ...current.drafts,
                    [selected.gid]: { ...current.drafts[selected.gid], ...patch },
                  },
                }))
              }
              viewer={connection.user}
              matchedThread={matches.get(selected.gid) ?? null}
              launching={quickRun.launchingTaskGid === selected.gid}
              expanded={focused}
              onToggleExpanded={() => updateLayout({ detail: focused ? "open" : "expanded" })}
              onPrevious={previous ? () => selectTask(previous.gid) : undefined}
              onNext={next ? () => selectTask(next.gid) : undefined}
              onClose={() => updateLayout({ detail: "closed", pane: "tasks" })}
            />
          </AsanaPane>
        ) : null}
      </div>
    </div>
  );
}
