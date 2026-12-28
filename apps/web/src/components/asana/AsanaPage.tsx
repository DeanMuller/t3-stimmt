import { useAtomMount, useAtomValue } from "@effect/atom-react";
import {
  asanaTaskDisplayKey,
  asanaTaskDisplayTitle,
  createAsanaProjectMatcher,
  DEFAULT_ASANA_QUICK_RUN_OPTIONS,
  type AsanaProjectMatch,
  type AsanaThreadMatch,
} from "@t3tools/client-runtime/asana-quick-run";
import { asanaErrorMessage } from "@t3tools/client-runtime/state/asana";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { AsanaTaskSummary } from "@t3tools/contracts/asana";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useNavigate, useSearch } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  ActivityIcon,
  ArrowDownUpIcon,
  ListChecksIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  FolderIcon,
  LayersIcon,
  LayoutGridIcon,
  ListFilterIcon,
  SearchIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { Fragment, lazy, memo, Suspense, useEffect, useEffectEvent, useRef, useState } from "react";

import { isElectron } from "~/env";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  asanaEnvironment,
  asanaEnvironmentProjectsAtom,
  asanaThreadIndexAtom,
  useTodayIso,
  type AsanaOverviewThread,
} from "~/state/asana";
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
import { Popover, PopoverPopup } from "../ui/popover";
import { RefreshIcon } from "../ui/refresh-icon";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Separator } from "../ui/separator";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { AsanaStatusOptions } from "./AsanaStatusOptions";
import { AsanaQuickRunCard } from "./AsanaQuickRunCard";
import { AsanaTaskDetailPanel } from "./AsanaTaskDetailPanel";
import { AsanaTaskRow } from "./AsanaTaskRow";
import { useAsanaQuickRun } from "./useAsanaQuickRun";

const AsanaAutoRunDashboard = lazy(() => import("./AsanaAutoRunDashboard"));

const ASANA_PAT_HELP_URL = "https://app.asana.com/0/my-apps";
const LIVE_POLL_INTERVAL_MS = 60_000;
const ALL_PROJECTS_FILTER = "__all__";
const HiddenStatuses = Schema.Array(Schema.String);
const EMPTY_TASKS: ReadonlyArray<AsanaTaskSummary> = Object.freeze([]);
const EMPTY_MAPPINGS: Readonly<Record<string, ProjectId>> = Object.freeze({});
const EMPTY_PREFETCH_ATOM = Atom.make(null).pipe(Atom.withLabel("web-asana-prefetch:empty"));
const PREFETCH_HOVER_DELAY_MS = 100;

interface PrefetchTarget {
  readonly environmentId: EnvironmentId;
  readonly taskGid: string;
}

const asanaPrefetchTargetAtom = Atom.make<PrefetchTarget | null>(null).pipe(
  Atom.withLabel("web-asana-prefetch:target"),
);

const taskDisplayMetaCache = new WeakMap<
  AsanaTaskSummary,
  { readonly displayKey: string | null; readonly displayTitle: string }
>();
const taskSearchTextCache = new WeakMap<AsanaTaskSummary, string>();

function getTaskDisplayMeta(task: AsanaTaskSummary) {
  let cached = taskDisplayMetaCache.get(task);
  if (cached === undefined) {
    const displayKey = asanaTaskDisplayKey(task);
    cached = { displayKey, displayTitle: asanaTaskDisplayTitle(task, displayKey) };
    taskDisplayMetaCache.set(task, cached);
  }
  return cached;
}

function getTaskSearchText(task: AsanaTaskSummary): string {
  let cached = taskSearchTextCache.get(task);
  if (cached === undefined) {
    const parts: Array<string> = [task.name];
    if (task.customId) parts.push(task.customId);
    if (task.notes) parts.push(task.notes);
    if (task.assigneeSectionName) parts.push(task.assigneeSectionName);
    for (const project of task.projects) parts.push(project.name);
    for (const tag of task.tags) parts.push(tag.name);
    cached = parts.join(" ").toLowerCase();
    taskSearchTextCache.set(task, cached);
  }
  return cached;
}

const VIRTUALIZE_THRESHOLD = 36;
const SCROLL_BUCKET_PX = 168;
const VIEWPORT_BUCKET_PX = 100;
const DEFAULT_VIEWPORT_HEIGHT_PX = 900;
const VIRTUAL_OVERSCAN_PX = 380;
const ESTIMATED_GROUP_HEADER_HEIGHT_PX = 28;
const ESTIMATED_GROUP_GAP_PX = 12;
const ESTIMATED_TASK_ROW_HEIGHT_PX = 57;

const nameCollator = new Intl.Collator(undefined, { sensitivity: "base" });

type GroupByMode = "section" | "project";
type SortMode = "project" | "due" | "modified" | "name";

interface PreparedAsanaTask {
  readonly task: AsanaTaskSummary;
  readonly displayKey: string | null;
  readonly displayTitle: string;
  readonly primaryProjectName: string;
  readonly matchedProject: AsanaProjectMatch<EnvironmentProject> | null;
  readonly resolvedProject: EnvironmentProject | null;
  readonly matchedThread: AsanaThreadMatch<AsanaOverviewThread> | null;
}

type AsanaListItem =
  | {
      readonly kind: "group";
      readonly key: string;
      readonly label: string;
      readonly count: number;
      readonly isFirst: boolean;
      readonly height: number;
    }
  | {
      readonly kind: "task";
      readonly key: string;
      readonly entry: PreparedAsanaTask;
      readonly showSeparator: boolean;
      readonly height: number;
    };

function compareDueDates(a: AsanaTaskSummary, b: AsanaTaskSummary): number {
  if (a.dueOn && b.dueOn) {
    if (a.dueOn < b.dueOn) return -1;
    if (a.dueOn > b.dueOn) return 1;
  } else if (a.dueOn) {
    return -1;
  } else if (b.dueOn) {
    return 1;
  }
  const aMod = a.modifiedAt ?? "";
  const bMod = b.modifiedAt ?? "";
  if (bMod < aMod) return -1;
  if (bMod > aMod) return 1;
  return 0;
}

function sortPreparedTasks(
  tasks: ReadonlyArray<PreparedAsanaTask>,
  sortBy: SortMode,
): Array<PreparedAsanaTask> {
  const copy = [...tasks];
  copy.sort((a, b) => {
    if (a.task.completed !== b.task.completed) return a.task.completed ? 1 : -1;
    if (sortBy === "project") {
      if (a.primaryProjectName && !b.primaryProjectName) return -1;
      if (!a.primaryProjectName && b.primaryProjectName) return 1;
      const projectCmp = nameCollator.compare(a.primaryProjectName, b.primaryProjectName);
      if (projectCmp !== 0) return projectCmp;
      return compareDueDates(a.task, b.task);
    }
    if (sortBy === "due") {
      return compareDueDates(a.task, b.task);
    }
    if (sortBy === "modified") {
      const aMod = a.task.modifiedAt ?? "";
      const bMod = b.task.modifiedAt ?? "";
      if (bMod < aMod) return -1;
      if (bMod > aMod) return 1;
      return 0;
    }
    return nameCollator.compare(a.task.name, b.task.name);
  });
  return copy;
}

function groupAndFlattenTasks(
  tasks: ReadonlyArray<PreparedAsanaTask>,
  groupBy: GroupByMode,
  fallbackGroupLabel: string,
): Array<AsanaListItem> {
  const buckets = new Map<
    string,
    {
      readonly label: string;
      readonly isFallback: boolean;
      readonly tasks: Array<PreparedAsanaTask>;
    }
  >();
  for (const item of tasks) {
    const rawLabel =
      groupBy === "project" ? item.primaryProjectName || null : item.task.assigneeSectionName;
    const isFallback = rawLabel === null;
    const label = rawLabel ?? fallbackGroupLabel;
    const key = isFallback ? "__fallback__" : label.toLowerCase();
    const existing = buckets.get(key);
    if (existing) {
      existing.tasks.push(item);
    } else {
      buckets.set(key, { label, isFallback, tasks: [item] });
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
      return nameCollator.compare(a.label, b.label);
    });
  }

  const items: Array<AsanaListItem> = [];
  for (let groupIndex = 0; groupIndex < entries.length; groupIndex += 1) {
    const group = entries[groupIndex]!;
    const isFirst = groupIndex === 0;
    items.push({
      kind: "group",
      key: `group:${group.key}`,
      label: group.label,
      count: group.tasks.length,
      isFirst,
      height: ESTIMATED_GROUP_HEADER_HEIGHT_PX + (isFirst ? 0 : ESTIMATED_GROUP_GAP_PX),
    });
    for (let taskIndex = 0; taskIndex < group.tasks.length; taskIndex += 1) {
      const entry = group.tasks[taskIndex]!;
      items.push({
        kind: "task",
        key: entry.task.gid,
        entry,
        showSeparator: taskIndex > 0,
        height: ESTIMATED_TASK_ROW_HEIGHT_PX,
      });
    }
  }
  return items;
}

function findOffsetIndex(offsets: ReadonlyArray<number>, targetPx: number): number {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid]! < targetPx) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Mounts the hovered/pressed task detail atom in a leaf component without subscribing `AsanaPage`
 * to either the prefetch target or query state, causing zero parent re-renders.
 */
const AsanaTaskPrefetcher = memo(function AsanaTaskPrefetcher() {
  const target = useAtomValue(asanaPrefetchTargetAtom);
  useAtomMount(
    target !== null
      ? asanaEnvironment.taskDetail({
          environmentId: target.environmentId,
          input: { taskGid: target.taskGid },
        })
      : EMPTY_PREFETCH_ATOM,
  );
  return null;
});

interface AsanaProjectOption {
  readonly gid: string;
  readonly name: string;
  readonly count: number;
}

function AsanaProjectSidebar({
  projects,
  total,
  selected,
  onSelect,
}: {
  readonly projects: ReadonlyArray<AsanaProjectOption>;
  readonly total: number;
  readonly selected: string;
  readonly onSelect: (gid: string) => void;
}) {
  const gt = useGT();
  const renderProject = ({ gid, name, count }: AsanaProjectOption) => {
    const Icon = gid === ALL_PROJECTS_FILTER ? LayoutGridIcon : FolderIcon;
    return (
      <SharedTooltipTrigger
        key={gid}
        label={name}
        disabled={gid === ALL_PROJECTS_FILTER}
        side="right"
        render={
          <button
            type="button"
            aria-pressed={selected === gid}
            onClick={() => onSelect(gid)}
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-foreground/10 aria-pressed:font-medium"
          />
        }
      >
        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">
          {name.replace(/ - In Progress \(\d+\)$/i, "")}
        </span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{count}</span>
      </SharedTooltipTrigger>
    );
  };

  return (
    <nav aria-label={gt`Projects`} className="hidden w-56 shrink-0 border-r @3xl/asana:block">
      <div className="sticky top-3 flex max-h-[calc(100dvh-9rem)] flex-col pe-3">
        <h2 className="px-2 pb-2 text-xs font-medium text-muted-foreground">
          <T>Projects</T>
        </h2>
        {renderProject({ gid: ALL_PROJECTS_FILTER, name: gt`All projects`, count: total })}
        <div className="overflow-y-auto">{projects.map(renderProject)}</div>
      </div>
    </nav>
  );
}

export function AsanaPage() {
  const { environmentId } = useSearch({ from: "/_chat/asana" });
  return <EnvironmentAsanaPage key={environmentId} />;
}

function EnvironmentAsanaPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();

  const { autoRun, environmentId: selectedId } = useSearch({ from: "/_chat/asana" });
  const environmentId = selectedId
    ? (environments.find((env) => env.environmentId === selectedId)?.environmentId ?? null)
    : (primaryEnvironmentId ?? environments[0]?.environmentId ?? null);

  const environmentProjects = useAtomValue(asanaEnvironmentProjectsAtom(environmentId));
  const threadIndex = useAtomValue(asanaThreadIndexAtom(environmentId));
  const todayIso = useTodayIso();

  const [workspaceOverride, setWorkspaceOverride] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [workingOnly, setWorkingOnly] = useState(false);
  const [selectedProjectGid, setSelectedProjectGid] = useState<string>(ALL_PROJECTS_FILTER);
  const [groupBy, setGroupBy] = useState<GroupByMode>("project");
  const [sortBy, setSortBy] = useState<SortMode>("project");
  const [selectedTaskGid, setSelectedTaskGid] = useState<string | null>(null);
  const [quickRunPopover, setQuickRunPopover] = useState<{
    readonly taskGid: string;
    readonly anchor: HTMLElement;
  } | null>(null);

  const [tokenDraft, setTokenDraft] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [savingMapping, setSavingMapping] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const prefetchTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [scrollBucket, setScrollBucket] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(DEFAULT_VIEWPORT_HEIGHT_PX);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending hover prefetch timer and target atom when leaving /asana
  useEffect(() => {
    return () => {
      clearTimeout(prefetchTimerRef.current);
      appAtomRegistry.set(asanaPrefetchTargetAtom, null);
    };
  }, []);

  const tasksQueryInput = workspaceOverride ? { workspaceGid: workspaceOverride } : {};
  const statusQuery = useEnvironmentQuery(
    autoRun && environmentId !== null
      ? asanaEnvironment.status({ environmentId, input: {} })
      : null,
  );
  const tasksQuery = useEnvironmentQuery(
    autoRun || environmentId === null
      ? null
      : asanaEnvironment.myTasks({
          environmentId,
          input: tasksQueryInput,
        }),
  );

  const connect = useAtomCommand(asanaEnvironment.connect, { reportFailure: false });
  const setConfig = useAtomCommand(asanaEnvironment.setConfig, { reportFailure: false });
  const quickRun = useAsanaQuickRun(environmentId);

  const forceRefreshTasks = useStableCallback(() => {
    if (environmentId === null) return;
    asanaEnvironment.refreshMyTasks(appAtomRegistry, {
      environmentId,
      input: workspaceOverride ? { workspaceGid: workspaceOverride } : {},
    });
  });

  const refreshLive = useEffectEvent(() => {
    if (!tasksQuery.isPending) forceRefreshTasks();
  });

  useLiveRefresh(
    () => {
      refreshLive();
    },
    {
      enabled: environmentId !== null && !autoRun,
      key: `${environmentId ?? "none"}:${workspaceOverride ?? ""}`,
      intervalMs: LIVE_POLL_INTERVAL_MS,
    },
  );

  const pageQuery = autoRun ? statusQuery : tasksQuery;
  const connection = autoRun ? statusQuery.data : (tasksQuery.data?.connection ?? null);
  const rawTasks = tasksQuery.data?.tasks ?? EMPTY_TASKS;
  const projectMappings = connection?.projectMappings ?? EMPTY_MAPPINGS;
  const [hiddenStatuses, setHiddenStatuses] = useLocalStorage(
    `t3code:asana:hidden-statuses:${environmentId}:${connection?.user?.gid}:${connection?.selectedWorkspaceGid}`,
    [],
    HiddenStatuses,
  );

  const projectById = new Map<ProjectId, EnvironmentProject>();
  for (const project of environmentProjects) {
    projectById.set(project.id, project);
  }
  const projectMatcher = createAsanaProjectMatcher(environmentProjects, projectMappings);

  const preparedTasks: Array<PreparedAsanaTask> = [];
  const preparedByGid = new Map<string, PreparedAsanaTask>();
  const statuses = new Set(hiddenStatuses);
  for (const task of rawTasks) {
    if (task.completed) continue;
    if (task.status) {
      statuses.add(task.status);
      if (hiddenStatuses.includes(task.status)) continue;
    }
    const { displayKey, displayTitle } = getTaskDisplayMeta(task);
    const matchedProject = projectMatcher.match(task);
    const matchedThread = threadIndex.findMatch({
      task,
      fingerprintId: displayKey,
      preferredProjectId: matchedProject?.project.id,
    });
    const resolvedProject =
      matchedProject?.project ??
      (matchedThread ? (projectById.get(matchedThread.thread.projectId) ?? null) : null);
    const prepared: PreparedAsanaTask = {
      task,
      displayKey,
      displayTitle,
      primaryProjectName: task.projects[0]?.name ?? "",
      matchedProject,
      resolvedProject,
      matchedThread,
    };
    preparedTasks.push(prepared);
    preparedByGid.set(task.gid, prepared);
  }

  const queryNormalized = searchQuery.trim().toLowerCase();
  const asanaProjectMap = new Map<string, AsanaProjectOption>();
  const searchResults: Array<PreparedAsanaTask> = [];
  let allProjectsCount = 0;
  for (const entry of preparedTasks) {
    const matches = !queryNormalized || getTaskSearchText(entry.task).includes(queryNormalized);
    if (matches) searchResults.push(entry);
    const counted = matches && (!workingOnly || entry.matchedThread?.thread.working);
    if (counted) allProjectsCount++;
    for (const { gid, name } of entry.task.projects) {
      const count = (asanaProjectMap.get(gid)?.count ?? 0) + (counted ? 1 : 0);
      asanaProjectMap.set(gid, { gid, name, count });
    }
  }
  const asanaProjectOptions = [...asanaProjectMap.values()].toSorted((a, b) =>
    nameCollator.compare(a.name, b.name),
  );
  const asanaProjectFilter = asanaProjectMap.has(selectedProjectGid)
    ? selectedProjectGid
    : ALL_PROJECTS_FILTER;
  const matchingTasks = sortPreparedTasks(
    asanaProjectFilter === ALL_PROJECTS_FILTER
      ? searchResults
      : searchResults.filter((entry) =>
          entry.task.projects.some((project) => project.gid === asanaProjectFilter),
        ),
    sortBy,
  );

  const workingTasks = matchingTasks.filter((entry) => entry.matchedThread?.thread.working);
  const filteredTasks = workingOnly ? workingTasks : matchingTasks;
  const listItems = groupAndFlattenTasks(
    filteredTasks,
    groupBy,
    groupBy === "project" ? gt`No project` : gt`Recently assigned`,
  );

  const resetScrollTop = () => {
    const element = scrollRef.current;
    if (element !== null && element.scrollTop !== 0) {
      element.scrollTop = 0;
    }
    setScrollBucket(0);
  };

  const handleProjectChange = useStableCallback((gid: string) => {
    setSelectedProjectGid(gid || ALL_PROJECTS_FILTER);
    resetScrollTop();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks quantized viewport scroll and resize for flow-layout virtualization
  useEffect(() => {
    const element = scrollRef.current;
    if (element === null) return;
    let rafId = 0;
    const syncScroll = () => {
      rafId = 0;
      const nextBucket = Math.floor(element.scrollTop / SCROLL_BUCKET_PX);
      setScrollBucket((current) => (current === nextBucket ? current : nextBucket));
    };
    const onScroll = () => {
      if (rafId === 0) rafId = window.requestAnimationFrame(syncScroll);
    };
    const stopObservingResize = observeResize(element, (entries) => {
      const height = entries[0]?.contentRect.height ?? element.clientHeight;
      if (height <= 0) return;
      const nextHeight = Math.max(400, Math.ceil(height / VIEWPORT_BUCKET_PX) * VIEWPORT_BUCKET_PX);
      setViewportHeight((current) => (current === nextHeight ? current : nextHeight));
    });
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      element.removeEventListener("scroll", onScroll);
      stopObservingResize();
    };
  }, []);

  const shouldVirtualize = listItems.length > VIRTUALIZE_THRESHOLD;
  let visibleItems: ReadonlyArray<AsanaListItem> = listItems;
  let topSpacerPx = 0;
  let bottomSpacerPx = 0;
  if (shouldVirtualize) {
    const offsets = new Array<number>(listItems.length + 1);
    offsets[0] = 0;
    for (let i = 0; i < listItems.length; i += 1) {
      offsets[i + 1] = offsets[i]! + listItems[i]!.height;
    }
    const totalHeight = offsets[listItems.length]!;
    const rawScrollTop = scrollBucket * SCROLL_BUCKET_PX;
    const clampedScrollTop = Math.min(rawScrollTop, Math.max(0, totalHeight - viewportHeight));
    const windowStartPx = Math.max(0, clampedScrollTop - VIRTUAL_OVERSCAN_PX);
    const windowEndPx = clampedScrollTop + viewportHeight + VIRTUAL_OVERSCAN_PX;
    const startIndex = Math.max(0, findOffsetIndex(offsets, windowStartPx) - 1);
    const endIndex = Math.min(listItems.length, findOffsetIndex(offsets, windowEndPx) + 1);
    topSpacerPx = offsets[startIndex]!;
    bottomSpacerPx = totalHeight - offsets[endIndex]!;
    visibleItems = listItems.slice(startIndex, endIndex);
  }

  const selectedEntry =
    autoRun || selectedTaskGid === null ? null : (preparedByGid.get(selectedTaskGid) ?? null);
  const quickRunEntry =
    quickRunPopover === null ? null : (preparedByGid.get(quickRunPopover.taskGid) ?? null);

  const handleSelectTask = useStableCallback((gid: string) => {
    setSelectedTaskGid((current) => (current === gid ? null : gid));
  });

  const handleHoverIntent = useStableCallback((gid: string | null) => {
    clearTimeout(prefetchTimerRef.current);
    if (gid === null || environmentId === null) return;
    const targetEnvironmentId = environmentId;
    prefetchTimerRef.current = setTimeout(() => {
      appAtomRegistry.set(asanaPrefetchTargetAtom, {
        environmentId: targetEnvironmentId,
        taskGid: gid,
      });
    }, PREFETCH_HOVER_DELAY_MS);
  });

  const handlePrefetchImmediate = useStableCallback((gid: string) => {
    clearTimeout(prefetchTimerRef.current);
    if (environmentId === null) return;
    appAtomRegistry.set(asanaPrefetchTargetAtom, {
      environmentId,
      taskGid: gid,
    });
  });

  const handleOpenQuickRun = useStableCallback((taskGid: string, anchor: HTMLElement) => {
    setQuickRunPopover((current) => (current?.taskGid === taskGid ? null : { taskGid, anchor }));
  });

  const handleInstantRun = useStableCallback(
    (
      task: AsanaTaskSummary,
      resolvedProject: EnvironmentProject | null,
      matchedThread: AsanaThreadMatch<AsanaOverviewThread> | null,
      optionsAnchor: HTMLElement | null,
    ) => {
      if (matchedThread !== null) {
        if (matchedThread.thread.running) {
          void quickRun.openExistingThread(matchedThread.thread.id);
          return;
        }
        void quickRun.quickRun({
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
        if (optionsAnchor !== null) {
          setQuickRunPopover({ taskGid: task.gid, anchor: optionsAnchor });
        }
        return;
      }
      // Leave continueThread undefined so quickRun also checks older settled threads on the server.
      void quickRun.quickRun({
        task,
        project: resolvedProject,
        options: DEFAULT_ASANA_QUICK_RUN_OPTIONS,
        envMode: "worktree",
      });
    },
  );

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
    forceRefreshTasks();
  };

  const handleWorkspaceChange = async (workspaceGid: string | null) => {
    if (!workspaceGid || environmentId === null) return;
    setWorkspaceOverride(workspaceGid);
    setWorkingOnly(false);
    setSelectedProjectGid(ALL_PROJECTS_FILTER);
    resetScrollTop();
    await setConfig({
      environmentId,
      input: { workspaceGid },
    });
    asanaEnvironment.refreshMyTasks(appAtomRegistry, {
      environmentId,
      input: { workspaceGid },
    });
  };

  const handleSaveMapping = useStableCallback(
    async (asanaProjectGid: string, projectId: ProjectId) => {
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
      forceRefreshTasks();
      toastManager.add({
        type: "success",
        title: gt`Saved Asana project mapping`,
      });
    },
  );

  const isConnected = connection !== null && connection.connected && connection.user !== null;
  const activeFilterCount =
    hiddenStatuses.length + (asanaProjectFilter !== ALL_PROJECTS_FILTER ? 1 : 0);
  const hasProjects = environmentProjects.length > 0;

  return (
    <SidebarInset
      {...workspaceAreaProps("asana", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <AsanaTaskPrefetcher />
      <div className="relative flex min-h-0 flex-1">
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background",
            selectedEntry !== null && "max-lg:hidden",
          )}
        >
          <WorkspacePageHeader
            electron={isElectron}
            reserveNativeControls={selectedEntry === null}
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
                      void navigate({
                        to: "/asana",
                        search: {
                          ...(autoRun ? { autoRun: true } : {}),
                          environmentId: value as EnvironmentId,
                        },
                      });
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
                size="sm"
                variant="outline"
                onClick={() => {
                  setQuickRunPopover(null);
                  setSelectedTaskGid(null);
                  resetScrollTop();
                  void navigate({
                    to: "/asana",
                    search: {
                      ...(!autoRun ? { autoRun: true } : {}),
                      ...(environmentId ? { environmentId } : {}),
                    },
                  });
                }}
              >
                {autoRun ? <ListChecksIcon /> : <ActivityIcon />}
                {autoRun ? <T>My tasks</T> : <T>Auto-run</T>}
              </Button>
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

          <div
            ref={scrollRef}
            className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto"
          >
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
              ) : pageQuery.isPending && pageQuery.data === null ? (
                <div className="flex flex-col gap-3 py-2">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-14 w-full" />
                  <Skeleton className="h-14 w-full" />
                  <Skeleton className="h-14 w-full" />
                </div>
              ) : pageQuery.error !== null && pageQuery.data === null ? (
                <Empty className="flex-1">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <AsanaIcon className="size-5" />
                    </EmptyMedia>
                    <EmptyTitle>
                      <T>Could not reach Asana</T>
                    </EmptyTitle>
                    <EmptyDescription>{pageQuery.error}</EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={autoRun ? statusQuery.refresh : forceRefreshTasks}
                    >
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
                          Paste an Asana Personal Access Token to view your assignments and choose
                          which tasks to run in T3.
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
              ) : autoRun && connection?.user && connection.selectedWorkspaceGid ? (
                <Suspense fallback={<Skeleton className="h-28 w-full" />}>
                  <AsanaAutoRunDashboard
                    key={`${environmentId}\0${connection.user.gid}\0${connection.selectedWorkspaceGid}`}
                    environmentId={environmentId}
                    userGid={connection.user.gid}
                    workspaceGid={connection.selectedWorkspaceGid}
                    workspace={
                      connection.workspaces.find((w) => w.gid === connection.selectedWorkspaceGid)
                        ?.name ?? ""
                    }
                    resetScrollTop={resetScrollTop}
                    projects={environmentProjects}
                    mappings={projectMappings}
                    hiddenStatuses={hiddenStatuses}
                  />
                </Suspense>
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
                          onChange={(event) => {
                            setSearchQuery(event.currentTarget.value);
                            resetScrollTop();
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Escape" && searchQuery.length > 0) {
                              event.stopPropagation();
                              setSearchQuery("");
                              resetScrollTop();
                            }
                          }}
                        />
                      </InputGroup>

                      {workingOnly || workingTasks.length > 0 ? (
                        <Button
                          variant={workingOnly ? "info-outline" : "outline"}
                          aria-pressed={workingOnly}
                          aria-description={gt`Show only tasks with working threads`}
                          onClick={() => {
                            setWorkingOnly(!workingOnly);
                            resetScrollTop();
                          }}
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
                              resetScrollTop();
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

                        {statuses.size > 0 ? (
                          <AsanaStatusOptions
                            label={<T>Hide tasks by status</T>}
                            statuses={statuses}
                            selected={hiddenStatuses}
                            onChange={(values, status) => {
                              setHiddenStatuses(values);
                              if (selectedEntry?.task.status === status) setSelectedTaskGid(null);
                              resetScrollTop();
                            }}
                          />
                        ) : null}
                        {statuses.size > 0 && asanaProjectOptions.length > 0 ? (
                          <MenuSeparator />
                        ) : null}
                        {asanaProjectOptions.length > 0 ? (
                          <MenuRadioGroup
                            value={asanaProjectFilter}
                            onValueChange={handleProjectChange}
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
                            if (value === "project" || value === "section") {
                              setGroupBy(value);
                              resetScrollTop();
                            }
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
                      onClick={forceRefreshTasks}
                    >
                      <RefreshIcon size="md" refreshing={tasksQuery.isPending} />
                    </Button>
                  </div>

                  <div className="@container/asana flex flex-1 gap-3">
                    {asanaProjectOptions.length > 0 ? (
                      <AsanaProjectSidebar
                        projects={asanaProjectOptions}
                        total={allProjectsCount}
                        selected={asanaProjectFilter}
                        onSelect={handleProjectChange}
                      />
                    ) : null}
                    {filteredTasks.length === 0 ? (
                      <Empty className="flex-1">
                        <EmptyHeader>
                          <EmptyMedia variant="icon">
                            <SearchIcon className="size-5" />
                          </EmptyMedia>
                          <EmptyTitle>
                            {workingOnly ? (
                              <T>No matching threads are working</T>
                            ) : queryNormalized || activeFilterCount > 0 ? (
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
                            ) : hiddenStatuses.length > 0 ? (
                              <InlineButton onClick={() => setHiddenStatuses([])}>
                                <T>Show all statuses</T>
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
                      <div className="min-w-0 flex-1 pb-6">
                        {topSpacerPx > 0 ? (
                          <div aria-hidden style={{ height: topSpacerPx }} />
                        ) : null}
                        {visibleItems.map((item) =>
                          item.kind === "group" ? (
                            <div
                              key={item.key}
                              className={cn(
                                "flex items-center gap-2 px-3 pb-1 text-xs font-medium text-muted-foreground/70",
                                !item.isFirst && "pt-3",
                              )}
                            >
                              {groupBy === "project" ? (
                                <FolderIcon aria-hidden className="size-3.5 shrink-0" />
                              ) : (
                                <LayersIcon aria-hidden className="size-3.5 shrink-0" />
                              )}
                              <h2 className="min-w-0 truncate">{item.label}</h2>
                              <span className="shrink-0 tabular-nums text-muted-foreground/50">
                                {item.count}
                              </span>
                            </div>
                          ) : (
                            <Fragment key={item.key}>
                              {item.showSeparator ? <Separator /> : null}
                              <AsanaTaskRow
                                environmentId={environmentId}
                                task={item.entry.task}
                                displayKey={item.entry.displayKey}
                                displayTitle={item.entry.displayTitle}
                                resolvedProject={item.entry.resolvedProject}
                                hasProjects={hasProjects}
                                todayIso={todayIso}
                                selected={selectedEntry?.task.gid === item.entry.task.gid}
                                quickRunOpen={quickRunPopover?.taskGid === item.entry.task.gid}
                                groupedByProject={groupBy === "project"}
                                matchedThread={item.entry.matchedThread}
                                launching={quickRun.launchingTaskGid === item.entry.task.gid}
                                onSelect={handleSelectTask}
                                onIntent={handleHoverIntent}
                                onPrefetchImmediate={handlePrefetchImmediate}
                                onInstantRun={handleInstantRun}
                                onOpenQuickRun={handleOpenQuickRun}
                              />
                            </Fragment>
                          ),
                        )}
                        {bottomSpacerPx > 0 ? (
                          <div aria-hidden style={{ height: bottomSpacerPx }} />
                        ) : null}
                      </div>
                    )}
                  </div>
                </>
              )}
            </WorkspacePageContainer>
          </div>
        </div>

        {selectedEntry !== null && environmentId !== null ? (
          <AsanaTaskDetailPanel
            key={selectedEntry.task.gid}
            environmentId={environmentId}
            task={selectedEntry.task}
            viewer={connection?.user ?? null}
            workspaceGid={connection?.selectedWorkspaceGid ?? null}
            projects={environmentProjects}
            projectMappings={projectMappings}
            matchedProject={selectedEntry.matchedProject}
            matchedThread={selectedEntry.matchedThread}
            launching={quickRun.launchingTaskGid === selectedEntry.task.gid}
            savingMapping={savingMapping}
            onClose={() => setSelectedTaskGid(null)}
            onSaveMapping={handleSaveMapping}
            onOpenThread={quickRun.openExistingThread}
            onQuickRun={quickRun.quickRun}
            onOpenInDraft={quickRun.openInDraft}
          />
        ) : null}
      </div>

      {!autoRun && quickRunPopover !== null && quickRunEntry !== null && environmentId !== null ? (
        <Popover
          open
          onOpenChange={(open) => {
            if (!open) setQuickRunPopover(null);
          }}
        >
          <PopoverPopup anchor={quickRunPopover.anchor} align="end" width="lg" padding="default">
            <AsanaQuickRunCard
              key={quickRunEntry.task.gid}
              compact
              environmentId={environmentId}
              task={quickRunEntry.task}
              projects={environmentProjects}
              projectMappings={projectMappings}
              matchedProject={quickRunEntry.matchedProject}
              matchedThread={quickRunEntry.matchedThread}
              launching={quickRun.launchingTaskGid === quickRunEntry.task.gid}
              savingMapping={savingMapping}
              onSaveMapping={handleSaveMapping}
              onOpenThread={async (threadId) => {
                setQuickRunPopover(null);
                await quickRun.openExistingThread(threadId);
              }}
              onQuickRun={async (runInput) => {
                const ok = await quickRun.quickRun({ task: quickRunEntry.task, ...runInput });
                if (ok) setQuickRunPopover(null);
                return ok;
              }}
              onOpenInDraft={async (draftInput) => {
                setQuickRunPopover(null);
                await quickRun.openInDraft({ task: quickRunEntry.task, ...draftInput });
              }}
            />
          </PopoverPopup>
        </Popover>
      ) : null}
    </SidebarInset>
  );
}
