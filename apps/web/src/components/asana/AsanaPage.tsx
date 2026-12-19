import {
  findMatchingAsanaThread,
  matchAsanaTaskProject,
} from "@t3tools/client-runtime/asana-quick-run";
import { asanaErrorMessage } from "@t3tools/client-runtime/state/asana";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  isListedThreadLineage,
  type AsanaTaskSummary,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ArrowDownUpIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  FolderIcon,
  LayersIcon,
  ListFilterIcon,
  SearchIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { Fragment, useEffect, useEffectEvent, useState } from "react";

import { isElectron } from "~/env";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { asanaEnvironment } from "~/state/asana";
import { useProjects, useQuietThreadShells } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { AsanaIcon } from "../Icons";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { SecretInput } from "../settings/SecretInput";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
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
import { RefreshIcon } from "../ui/refresh-icon";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Separator } from "../ui/separator";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { AsanaTaskDetailPanel } from "./AsanaTaskDetailPanel";
import { AsanaTaskRow } from "./AsanaTaskRow";
import { toAsanaMatchableThread, useAsanaQuickRun } from "./useAsanaQuickRun";

const ASANA_PAT_HELP_URL = "https://app.asana.com/0/my-apps";
const LIVE_POLL_INTERVAL_MS = 60_000;
const ALL_PROJECTS_FILTER = "__all__";

type GroupByMode = "section" | "project";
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
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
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

function groupTasks(
  tasks: ReadonlyArray<AsanaTaskSummary>,
  groupBy: GroupByMode,
  fallbackGroupLabel: string,
): ReadonlyArray<{
  readonly key: string;
  readonly label: string;
  readonly tasks: Array<AsanaTaskSummary>;
}> {
  const buckets = new Map<
    string,
    {
      readonly label: string;
      readonly isFallback: boolean;
      readonly tasks: Array<AsanaTaskSummary>;
    }
  >();
  for (const task of tasks) {
    const rawLabel =
      groupBy === "project" ? (task.projects[0]?.name ?? null) : task.assigneeSectionName;
    const isFallback = rawLabel === null;
    const label = rawLabel ?? fallbackGroupLabel;
    const key = isFallback ? "__fallback__" : label.toLowerCase();
    const existing = buckets.get(key);
    if (existing) {
      existing.tasks.push(task);
    } else {
      buckets.set(key, { label, isFallback, tasks: [task] });
    }
  }
  const entries = [...buckets.entries()].map(([key, bucket]) => ({
    key,
    label: bucket.label,
    isFallback: bucket.isFallback,
    tasks: bucket.tasks,
  }));
  if (groupBy === "project") {
    entries.sort((a, b) => {
      if (a.isFallback !== b.isFallback) return a.isFallback ? 1 : -1;
      return a.label.localeCompare(b.label);
    });
  }
  return entries.map(({ key, label, tasks: bucketTasks }) => ({
    key,
    label,
    tasks: bucketTasks,
  }));
}

export function AsanaPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const allProjects = useProjects();
  const allThreadShells = useQuietThreadShells();

  const [selectedEnvironmentOverride, setSelectedEnvironmentOverride] =
    useState<EnvironmentId | null>(null);
  const environmentId =
    (selectedEnvironmentOverride !== null &&
    environments.some((env) => env.environmentId === selectedEnvironmentOverride)
      ? selectedEnvironmentOverride
      : null) ??
    primaryEnvironmentId ??
    environments[0]?.environmentId ??
    null;

  const [workspaceOverride, setWorkspaceOverride] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [workingOnly, setWorkingOnly] = useState(false);
  const [asanaProjectFilter, setAsanaProjectFilter] = useState<string>(ALL_PROJECTS_FILTER);
  const [groupBy, setGroupBy] = useState<GroupByMode>("project");
  const [sortBy, setSortBy] = useState<SortMode>("project");
  const [selectedTaskGid, setSelectedTaskGid] = useState<string | null>(null);

  const [tokenDraft, setTokenDraft] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [savingMapping, setSavingMapping] = useState(false);

  const tasksQuery = useEnvironmentQuery(
    environmentId === null
      ? null
      : asanaEnvironment.myTasks({
          environmentId,
          input: workspaceOverride ? { workspaceGid: workspaceOverride } : {},
        }),
  );

  const connect = useAtomCommand(asanaEnvironment.connect, { reportFailure: false });
  const setConfig = useAtomCommand(asanaEnvironment.setConfig, { reportFailure: false });
  const quickRun = useAsanaQuickRun(environmentId);

  const refreshLive = useEffectEvent(() => {
    if (!tasksQuery.isPending) tasksQuery.refresh();
  });

  useLiveRefresh(
    () => {
      refreshLive();
    },
    { key: `${environmentId ?? "none"}:${workspaceOverride ?? ""}` },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls live Asana tasks every 60s while the window is visible
  useEffect(() => {
    if (environmentId === null) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        refreshLive();
      }
    }, LIVE_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [environmentId]);

  const data = tasksQuery.data;
  const connection = data?.connection ?? null;
  const allTasks = data?.tasks.filter((task) => !task.completed) ?? [];
  const environmentProjects = allProjects.filter(
    (project) => project.environmentId === environmentId && project.isScratch !== true,
  );
  const environmentThreads = allThreadShells
    .filter(
      (thread) =>
        thread.environmentId === environmentId &&
        thread.archivedAt === null &&
        isListedThreadLineage(thread.lineage),
    )
    .map(toAsanaMatchableThread);
  const projectMappings = connection?.projectMappings ?? {};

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

  const asanaProjectOptions = (() => {
    const map = new Map<string, string>();
    for (const task of allTasks) {
      for (const project of task.projects) {
        if (!map.has(project.gid)) map.set(project.gid, project.name);
      }
    }
    return [...map.entries()]
      .map(([gid, name]) => ({ gid, name }))
      .toSorted((a, b) => a.name.localeCompare(b.name));
  })();

  const queryNormalized = searchQuery.trim().toLowerCase();
  const matchingTasks = sortTasks(
    allTasks.filter((task) => {
      if (
        asanaProjectFilter !== ALL_PROJECTS_FILTER &&
        !task.projects.some((project) => project.gid === asanaProjectFilter)
      ) {
        return false;
      }
      if (!queryNormalized) return true;
      const haystack = [
        task.name,
        task.customId ?? "",
        task.notes,
        task.assigneeSectionName ?? "",
        ...task.projects.map((project) => project.name),
        ...task.tags.map((tag) => tag.name),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(queryNormalized);
    }),
    sortBy,
  );

  const workingTasks = matchingTasks.filter((task) => matches.get(task.gid)?.thread.working);
  const filteredTasks = workingOnly ? workingTasks : matchingTasks;
  const grouped = groupTasks(
    filteredTasks,
    groupBy,
    groupBy === "project" ? gt`No project` : gt`Recently assigned`,
  );

  const selectedTask =
    selectedTaskGid === null
      ? null
      : (allTasks.find((task) => task.gid === selectedTaskGid) ?? null);
  const todayIso = useNowMinute().slice(0, 10);

  const handleConnect = async () => {
    const token = tokenDraft.trim();
    if (environmentId === null || token.length === 0 || connecting) return;
    setConnecting(true);
    setConnectError(null);
    const result = await connect({
      environmentId,
      input: { token },
    });
    setConnecting(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setConnectError(asanaErrorMessage(error) ?? gt`Could not connect to Asana.`);
      return;
    }
    setTokenDraft("");
    tasksQuery.refresh();
  };

  const handleWorkspaceChange = async (workspaceGid: string | null) => {
    if (!workspaceGid || environmentId === null) return;
    setWorkspaceOverride(workspaceGid);
    setWorkingOnly(false);
    setAsanaProjectFilter(ALL_PROJECTS_FILTER);
    await setConfig({
      environmentId,
      input: { workspaceGid },
    });
    tasksQuery.refresh();
  };

  const handleSaveMapping = async (asanaProjectGid: string, projectId: ProjectId) => {
    if (environmentId === null || savingMapping) return;
    setSavingMapping(true);
    const result = await setConfig({
      environmentId,
      input: { projectMappings: { [asanaProjectGid]: projectId } },
    });
    setSavingMapping(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not save project mapping`,
        description: asanaErrorMessage(error) ?? gt`The server refused the update.`,
      });
      return;
    }
    tasksQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt`Saved Asana project mapping`,
    });
  };

  const isConnected = connection !== null && connection.connected && connection.user !== null;
  const activeFilterCount = asanaProjectFilter !== ALL_PROJECTS_FILTER ? 1 : 0;

  return (
    <SidebarInset
      {...workspaceAreaProps("asana", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="relative flex min-h-0 flex-1">
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background",
            selectedTask !== null && "max-lg:hidden",
          )}
        >
          <WorkspacePageHeader
            electron={isElectron}
            reserveNativeControls={selectedTask === null}
            className="relative bg-background"
          >
            <WorkspaceBreadcrumb ariaLabel={gt`Asana breadcrumb`}>
              <WorkspaceBreadcrumbItem current>
                <h1 className="truncate">
                  <T>Asana</T>
                </h1>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>

            <div className="min-w-0 flex-1" />

            <div
              className="flex items-center gap-1.5 [-webkit-app-region:no-drag]"
              data-workspace-titlebar-controls
            >
              {environments.length > 1 && environmentId !== null ? (
                <Select
                  value={environmentId}
                  onValueChange={(value) => {
                    if (value) {
                      setSelectedEnvironmentOverride(value as EnvironmentId);
                      setSelectedTaskGid(null);
                      setWorkingOnly(false);
                    }
                  }}
                >
                  <SelectTrigger aria-label={gt`Environment`} size="sm" className="w-36">
                    <SelectValue>
                      {environments.find((env) => env.environmentId === environmentId)?.label ??
                        environmentId}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {environments.map((env) => (
                      <SelectItem key={env.environmentId} value={env.environmentId}>
                        {env.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : null}

              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Asana settings`}
                onClick={() => void navigate({ to: "/settings/source-control", hash: "asana" })}
              >
                <SettingsIcon className="size-4" />
              </Button>
            </div>
          </WorkspacePageHeader>

          <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
            <WorkspacePageContainer width="expanded" className="min-h-full gap-4">
              {environmentId === null ? (
                <Empty className="flex-1">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <AsanaIcon className="size-5" />
                    </EmptyMedia>
                    <EmptyTitle>
                      <T>No connected environment</T>
                    </EmptyTitle>
                    <EmptyDescription>
                      <T>Connect a T3 Code environment to load your assigned Asana tasks.</T>
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : tasksQuery.isPending && data === null ? (
                <div className="flex flex-col gap-3 py-2">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-14 w-full" />
                  <Skeleton className="h-14 w-full" />
                  <Skeleton className="h-14 w-full" />
                </div>
              ) : tasksQuery.error !== null && data === null ? (
                <Empty className="flex-1">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <AsanaIcon className="size-5" />
                    </EmptyMedia>
                    <EmptyTitle>
                      <T>Could not reach Asana</T>
                    </EmptyTitle>
                    <EmptyDescription>{tasksQuery.error}</EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button size="sm" variant="outline" onClick={tasksQuery.refresh}>
                      <T>Retry</T>
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : !isConnected ? (
                <Empty className="flex-1">
                  <EmptyHeader className="max-w-md">
                    <EmptyMedia variant="icon">
                      <AsanaIcon className="size-5" />
                    </EmptyMedia>
                    <EmptyTitle>
                      <T>Connect Asana</T>
                    </EmptyTitle>
                    <EmptyDescription>
                      {connection?.detail ? (
                        connection.detail
                      ) : (
                        <T>
                          Paste an Asana Personal Access Token to load tasks assigned to you live
                          and quick-run T3 threads with response drafting or staging/master merges.
                        </T>
                      )}
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent className="w-full max-w-md">
                    <div className="flex w-full flex-col gap-3">
                      <div className="flex w-full items-center gap-2">
                        <SecretInput
                          size="sm"
                          value={tokenDraft}
                          disabled={connecting}
                          placeholder={gt`Paste Asana Personal Access Token`}
                          onChange={(event) => setTokenDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (
                              event.key === "Enter" &&
                              tokenDraft.trim().length > 0 &&
                              !connecting
                            ) {
                              void handleConnect();
                            }
                          }}
                        />
                        <Button
                          size="sm"
                          disabled={connecting || tokenDraft.trim().length === 0}
                          onClick={() => void handleConnect()}
                        >
                          {connecting ? <T>Connecting…</T> : <T>Connect</T>}
                        </Button>
                      </div>
                      {connectError ? (
                        <p className="text-xs text-destructive" role="alert">
                          {connectError}
                        </p>
                      ) : null}
                      <p className="text-xs text-muted-foreground">
                        <T>
                          You can also set ASANA_ACCESS_TOKEN on the server or create a token in
                        </T>{" "}
                        <InlineButton
                          render={
                            <a
                              href={ASANA_PAT_HELP_URL}
                              target="_blank"
                              rel="noreferrer noopener"
                            />
                          }
                        >
                          <T>Asana Developer Console</T>
                          <ExternalLinkIcon aria-hidden className="size-3" />
                        </InlineButton>
                      </p>
                    </div>
                  </EmptyContent>
                </Empty>
              ) : (
                <>
                  <div className="@container/tools flex flex-wrap items-center gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-2 @max-[31rem]/tools:basis-full">
                      <InputGroup className="min-w-0 flex-1 **:[input]:h-9 sm:**:[input]:h-8">
                        <InputGroupAddon>
                          <SearchIcon aria-hidden />
                        </InputGroupAddon>
                        <InputGroupInput
                          type="text"
                          role="searchbox"
                          value={searchQuery}
                          aria-label={gt`Search assigned Asana tasks`}
                          placeholder={gt`Search assigned tasks, IDs, projects...`}
                          onChange={(event) => setSearchQuery(event.currentTarget.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Escape" && searchQuery.length > 0) {
                              event.stopPropagation();
                              setSearchQuery("");
                            }
                          }}
                        />
                      </InputGroup>

                      {workingOnly || workingTasks.length > 0 ? (
                        <Button
                          variant={workingOnly ? "info-outline" : "outline"}
                          aria-pressed={workingOnly}
                          aria-description={gt`Show only tasks with working threads`}
                          onClick={() => setWorkingOnly(!workingOnly)}
                        >
                          <span
                            aria-hidden
                            className="mx-0.5 size-1.5 rounded-full bg-info ring-3 ring-info/10"
                          />
                          <span className="tabular-nums">{gt`${{ count: workingTasks.length }} working`}</span>
                          {workingOnly ? <XIcon aria-hidden className="size-3.5" /> : null}
                        </Button>
                      ) : null}
                    </div>

                    <Menu>
                      <MenuTrigger
                        aria-label={gt`Sort Asana tasks`}
                        render={<Button variant="outline" />}
                      >
                        <ArrowDownUpIcon aria-hidden className="size-4" />
                        <span className="@max-[42rem]/tools:sr-only">
                          <T>Sort</T>
                        </span>
                      </MenuTrigger>
                      <MenuPopup align="end" side="bottom">
                        <MenuRadioGroup
                          value={sortBy}
                          onValueChange={(value) => {
                            if (
                              value === "project" ||
                              value === "due" ||
                              value === "modified" ||
                              value === "name"
                            ) {
                              setSortBy(value);
                            }
                          }}
                        >
                          <MenuGroupLabel>
                            <T>Sort by</T>
                          </MenuGroupLabel>
                          <MenuRadioItem value="project">
                            <T>Project</T>
                          </MenuRadioItem>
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

                    <Menu>
                      <MenuTrigger
                        aria-label={gt`Filter Asana tasks`}
                        render={<Button variant="outline" />}
                      >
                        <ListFilterIcon aria-hidden className="size-4" />
                        <span className="@max-[42rem]/tools:sr-only">
                          <T>Filters</T>
                        </span>
                        {activeFilterCount > 0 ? (
                          <Badge variant="secondary" size="sm">
                            {activeFilterCount}
                          </Badge>
                        ) : null}
                      </MenuTrigger>
                      <MenuPopup align="end" side="bottom">
                        {connection.workspaces.length > 1 ? (
                          <>
                            <MenuRadioGroup
                              value={workspaceOverride ?? connection.selectedWorkspaceGid ?? ""}
                              onValueChange={(value) => void handleWorkspaceChange(value)}
                            >
                              <MenuGroupLabel>
                                <T>Workspace</T>
                              </MenuGroupLabel>
                              {connection.workspaces.map((workspace) => (
                                <MenuRadioItem key={workspace.gid} value={workspace.gid}>
                                  {workspace.name}
                                </MenuRadioItem>
                              ))}
                            </MenuRadioGroup>
                            <MenuSeparator />
                          </>
                        ) : null}

                        {asanaProjectOptions.length > 0 ? (
                          <>
                            <MenuRadioGroup
                              value={asanaProjectFilter}
                              onValueChange={(value) =>
                                setAsanaProjectFilter(value || ALL_PROJECTS_FILTER)
                              }
                            >
                              <MenuGroupLabel>
                                <T>Asana project</T>
                              </MenuGroupLabel>
                              <MenuRadioItem value={ALL_PROJECTS_FILTER}>
                                <T>All Asana projects</T>
                              </MenuRadioItem>
                              {asanaProjectOptions.map((project) => (
                                <MenuRadioItem key={project.gid} value={project.gid}>
                                  {project.name}
                                </MenuRadioItem>
                              ))}
                            </MenuRadioGroup>
                          </>
                        ) : null}
                      </MenuPopup>
                    </Menu>

                    <Menu>
                      <MenuTrigger
                        aria-label={gt`Group Asana tasks`}
                        render={<Button variant="outline" />}
                      >
                        <LayersIcon aria-hidden className="size-4" />
                        <span className="@max-[42rem]/tools:sr-only">
                          {groupBy === "project" ? <T>By project</T> : <T>By section</T>}
                        </span>
                        <ChevronDownIcon
                          aria-hidden
                          className="size-3.5 text-muted-foreground/70 @max-[42rem]/tools:hidden"
                        />
                      </MenuTrigger>
                      <MenuPopup align="end" side="bottom">
                        <MenuRadioGroup
                          value={groupBy}
                          onValueChange={(value) => {
                            if (value === "project" || value === "section") setGroupBy(value);
                          }}
                        >
                          <MenuGroupLabel>
                            <T>Group by</T>
                          </MenuGroupLabel>
                          <MenuRadioItem value="project">
                            <T>By project</T>
                          </MenuRadioItem>
                          <MenuRadioItem value="section">
                            <T>By section</T>
                          </MenuRadioItem>
                        </MenuRadioGroup>
                      </MenuPopup>
                    </Menu>

                    <Button
                      size="icon"
                      variant="outline"
                      aria-label={gt`Refresh Asana tasks`}
                      disabled={tasksQuery.isPending || environmentId === null}
                      onClick={tasksQuery.refresh}
                    >
                      <RefreshIcon size="md" refreshing={tasksQuery.isPending} />
                    </Button>
                  </div>

                  {filteredTasks.length === 0 ? (
                    <Empty className="flex-1">
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <SearchIcon className="size-5" />
                        </EmptyMedia>
                        <EmptyTitle>
                          {workingOnly ? (
                            <T>No matching threads are working</T>
                          ) : queryNormalized || asanaProjectFilter !== ALL_PROJECTS_FILTER ? (
                            <T>No matching Asana tasks</T>
                          ) : (
                            <T>No open tasks assigned to you</T>
                          )}
                        </EmptyTitle>
                        <EmptyDescription>
                          {workingOnly ? (
                            <InlineButton onClick={() => setWorkingOnly(false)}>
                              <T>Clear working filter</T>
                            </InlineButton>
                          ) : queryNormalized || asanaProjectFilter !== ALL_PROJECTS_FILTER ? (
                            <T>Try clearing your search or project filter.</T>
                          ) : (
                            <T>Tasks assigned to you in Asana will appear here live.</T>
                          )}
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    <div className="space-y-3 pb-6">
                      {grouped.map((group) => (
                        <section key={group.key}>
                          <div className="flex items-center gap-2 px-3 pb-1 text-xs font-medium text-muted-foreground/70">
                            {groupBy === "project" ? (
                              <FolderIcon aria-hidden className="size-3.5 shrink-0" />
                            ) : (
                              <LayersIcon aria-hidden className="size-3.5 shrink-0" />
                            )}
                            <h2 className="min-w-0 truncate">{group.label}</h2>
                            <span className="shrink-0 tabular-nums text-muted-foreground/50">
                              {group.tasks.length}
                            </span>
                            <Separator className="min-w-2 flex-1" />
                          </div>
                          <div>
                            {group.tasks.map((task, index) => (
                              <Fragment key={task.gid}>
                                {index > 0 ? <Separator /> : null}
                                <AsanaTaskRow
                                  environmentId={environmentId}
                                  task={task}
                                  todayIso={todayIso}
                                  selected={selectedTask?.gid === task.gid}
                                  groupedByProject={groupBy === "project"}
                                  projects={environmentProjects}
                                  projectMappings={projectMappings}
                                  matchedThread={matches.get(task.gid) ?? null}
                                  providers={quickRun.providers}
                                  settings={quickRun.settings}
                                  resolveDefaultModelSelection={
                                    quickRun.resolveDefaultModelSelection
                                  }
                                  launching={quickRun.launchingTaskGid === task.gid}
                                  savingMapping={savingMapping}
                                  onSelect={(gid) =>
                                    setSelectedTaskGid((current) => (current === gid ? null : gid))
                                  }
                                  onSaveMapping={handleSaveMapping}
                                  onOpenThread={quickRun.openExistingThread}
                                  onQuickRun={quickRun.quickRun}
                                  onOpenInDraft={quickRun.openInDraft}
                                />
                              </Fragment>
                            ))}
                          </div>
                        </section>
                      ))}
                    </div>
                  )}
                </>
              )}
            </WorkspacePageContainer>
          </div>
        </div>

        {selectedTask !== null && environmentId !== null ? (
          <AsanaTaskDetailPanel
            key={selectedTask.gid}
            environmentId={environmentId}
            task={selectedTask}
            viewer={connection?.user ?? null}
            projects={environmentProjects}
            projectMappings={projectMappings}
            matchedThread={matches.get(selectedTask.gid) ?? null}
            providers={quickRun.providers}
            settings={quickRun.settings}
            resolveDefaultModelSelection={quickRun.resolveDefaultModelSelection}
            launching={quickRun.launchingTaskGid === selectedTask.gid}
            savingMapping={savingMapping}
            onClose={() => setSelectedTaskGid(null)}
            onSaveMapping={handleSaveMapping}
            onOpenThread={quickRun.openExistingThread}
            onQuickRun={quickRun.quickRun}
            onOpenInDraft={quickRun.openInDraft}
          />
        ) : null}
      </div>
    </SidebarInset>
  );
}
