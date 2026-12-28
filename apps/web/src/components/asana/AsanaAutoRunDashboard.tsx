import { useAtom, useAtomValue } from "@effect/atom-react";
import { asanaTaskDisplayTitle } from "@t3tools/client-runtime/asana-quick-run";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  ASANA_LOCAL_LIMIT,
  asanaNeedsBrief,
  isAsanaBatchActive,
  isAsanaBranchName,
  isAsanaLocalActive,
  isAsanaLocalRunnable,
  isAsanaSitePath,
  isAsanaStaging,
  isDeploymentBranch,
  type AsanaAutoRunConfig,
  type AsanaAutoRunOverride,
  type AsanaAutoRunState,
  type AsanaAutoRunTask,
  type AsanaBatch,
  type AsanaBatchReport,
  type AsanaComplexity,
  type AsanaLocalRun,
} from "@t3tools/contracts/asana";
import { type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import {
  ActivityIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  CloudUploadIcon,
  EllipsisIcon,
  SearchIcon,
  XIcon,
  FolderGit2Icon,
  GitBranchIcon,
  LayersIcon,
  LayoutDashboardIcon,
  ListChecksIcon,
  ListFilterIcon,
  LockKeyholeIcon,
  MonitorCheckIcon,
  PauseIcon,
  PlayIcon,
  ScanSearchIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { lazy, Suspense, useRef, useState, type ReactNode } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { asanaEnvironment, asanaPreviewStageAtom } from "~/state/asana";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDateTimeTimestamp, formatShortTimestamp } from "~/timestampFormat";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { AsanaBatchProgress } from "./AsanaBatchProgress";
import { AsanaLocalActivity } from "./AsanaBatches";
import { LocalRunSelection } from "./AsanaLocalRuns";
import { AsanaStatusOptions } from "./AsanaStatusOptions";
import {
  AsanaRunModels,
  AsanaSiteOptions,
  AsanaStagingOptions,
  AsanaTaskLink,
  AutoRunCtx,
  AutoRunError,
  AutoRunGroup,
  BriefField,
  COMPLEXITY_BADGE,
  OptionSelect,
  RetryAlert,
  taskTitle,
  useAsanaCommandError,
  useAutoRun,
  useAutoRunLabels,
  type AsanaView,
  type DraftEdits,
  type NavigateAutoRun,
} from "./asanaAutoRunUi";

const AsanaBatchPreview = lazy(() => import("./AsanaBatchPreview"));

interface DashboardProps {
  readonly workspace: string;
  readonly resetScrollTop: () => void;
  readonly environmentId: EnvironmentId;
  readonly userGid: string;
  readonly workspaceGid: string;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly hiddenStatuses: readonly string[];
  readonly mappings: Readonly<Record<string, ProjectId>>;
}

const reportView = (batch: AsanaBatch): AsanaView => ({
  tab: batch.deployment?.verifiedAt ? "delivery" : batch.deployment ? "staging" : "batches",
  id: batch.id,
});

function scanTasks(state: AsanaAutoRunState, runs: readonly AsanaLocalRun[]) {
  const lastAt = state.history.find((s) => s.failure === null)?.finishedAt ?? 0;
  const launched = new Set<string>();
  for (const r of runs)
    if (isAsanaLocalActive(r) || (r.runId && r.startedAt >= lastAt)) launched.add(r.gid);
  return launched.size === 0
    ? state.tasks
    : state.tasks.map((task) =>
        launched.has(task.gid)
          ? {
              ...task,
              decision: "skipped" as const,
              reason: "existing" as const,
              work: "thread" as const,
            }
          : task,
      );
}

export default function AsanaAutoRunDashboard(props: DashboardProps) {
  const gt = useGT();
  const { environmentId } = props;
  const [preview, setPreview] = useAtom(asanaPreviewStageAtom(environmentId));
  const query = useEnvironmentQuery(asanaEnvironment.autoRun({ environmentId, input: {} }));
  const local = useEnvironmentQuery(asanaEnvironment.localRuns({ environmentId, input: {} }));
  const reports = useEnvironmentQuery(asanaEnvironment.batches({ environmentId, input: {} }));
  const [briefs, setBriefs] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<string[]>([]);
  const [batchSelection, setBatchSelection] = useState<Record<string, readonly string[]>>({});
  const [drafts, setDrafts] = useState<Record<string, DraftEdits>>({});
  const [view, setView] = useState<AsanaView>({ tab: "overview" });
  const [editing, setEditing] = useState(false);
  const canStart = useAtomValue(asanaEnvironment.startLocal.permissionAtom(environmentId));
  const canEdit = useAtomValue(
    asanaEnvironment.saveAutoRun.permissionAtom(environmentId, query.data?.config ?? undefined),
  );
  const canScan = useAtomValue(asanaEnvironment.scanAutoRun.permissionAtom(environmentId));
  const canOverride = useAtomValue(asanaEnvironment.overrideAutoRun.permissionAtom(environmentId));
  const override = useAtomCommand(asanaEnvironment.overrideAutoRun, { reportFailure: false });
  const save = useAtomCommand(asanaEnvironment.saveAutoRun, { reportFailure: false });
  const scan = useAtomCommand(asanaEnvironment.scanAutoRun, { reportFailure: false });
  const { busy, error, setError, run: runAction } = useAsanaCommandError(view);
  const format = useClientSettings((s) => s.timestampFormat);

  const navigate: NavigateAutoRun = (next) => {
    setError(null);
    setView(next);
    setEditing(false);
    props.resetScrollTop();
  };

  const state = query.data;
  if (query.error) return <RetryAlert error={query.error} onRetry={query.refresh} />;
  if (
    !state ||
    (!state.config?.projects.length &&
      ((!local.data && !local.error) || (!reports.data && !reports.error)))
  )
    return <Skeleton className="h-28 w-full" />;

  const { config, startedAt, nextScanAt } = state;
  const configured = Boolean(config?.projects.length);
  if (preview)
    return (
      <Suspense fallback={<Skeleton className="h-28 w-full" />}>
        <AsanaBatchPreview
          stage={preview}
          onChange={setPreview}
          prefix={config?.prefix ?? "feature/"}
          suffix={config?.suffix ?? "-cron"}
        />
      </Suspense>
    );

  const running = startedAt !== null;
  const disabled = busy || running;
  const configuring =
    editing || (!configured && canEdit && !local.data?.length && !reports.data?.length);
  const projectNames = new Map(props.projects.map((p) => [p.id, p.title]));
  const project = (id: string) => projectNames.get(id as ProjectId) ?? gt`Project unavailable`;
  const env = {
    environmentId,
    userGid: props.userGid,
    workspaceGid: props.workspaceGid,
    navigate,
    project,
  };

  const runCommand = async (next?: AsanaAutoRunConfig, correction?: AsanaAutoRunOverride) => {
    const ok = await runAction(() =>
      correction
        ? override({ environmentId, input: correction })
        : next
          ? save({ environmentId, input: next })
          : scan({ environmentId, input: {} }),
    );
    if (!ok) return;
    if (editing || !configured) {
      setPicked([]);
      props.resetScrollTop();
    }
    setEditing(false);
  };

  const configure = () => {
    setError(null);
    setEditing(true);
    props.resetScrollTop();
  };

  const actions = (
    <Menu>
      <MenuTrigger aria-label={gt`More actions`} render={<Button size="icon-sm" variant="ghost" />}>
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        {config && configured && canEdit && (
          <MenuItem
            disabled={disabled}
            onClick={() => void runCommand({ ...config, enabled: !config.enabled })}
          >
            {config.enabled ? <PauseIcon /> : <PlayIcon />}
            {config.enabled ? <T>Pause</T> : <T>Resume</T>}
          </MenuItem>
        )}
        {!configuring && canEdit && (
          <MenuItem disabled={disabled} onClick={configure}>
            <SlidersHorizontalIcon />
            <T>Configure</T>
          </MenuItem>
        )}
        <MenuItem
          onClick={() => {
            setPreview("code");
            props.resetScrollTop();
          }}
        >
          <LayersIcon />
          <T>Example batch</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
  const controls = (
    <div className="flex items-center gap-1">
      {canScan && configured && (
        <Button
          size="sm"
          variant={state.history.length ? "outline" : "default"}
          disabled={disabled}
          onClick={() => void runCommand()}
        >
          <ScanSearchIcon />
          {running ? gt`Scanning Asana` : gt`Scan now`}
        </Button>
      )}
    </div>
  );

  const schedule = (
    <span aria-live="polite" className="flex flex-wrap items-center gap-1.5">
      {running ? (
        <>
          <ActivityIcon className="size-4 text-info" />
          <T>Scanning Asana</T>
        </>
      ) : config && nextScanAt !== null ? (
        <>
          {gt`Every ${{ minutes: config.intervalMinutes }} min`}
          <span aria-hidden>·</span>
          {gt`Next scan ${{ time: formatShortTimestamp(new Date(nextScanAt).toISOString(), format) }}`}
        </>
      ) : configured ? (
        <T>Scans paused</T>
      ) : null}
    </span>
  );

  const navTabs = [
    ["overview", gt`Overview`, LayoutDashboardIcon],
    ["triage", gt`Triage`, ListChecksIcon],
    ["local", gt`Local runs`, GitBranchIcon],
    ["batches", gt`Batches`, LayersIcon],
    ["staging", gt`Staging`, CloudUploadIcon],
    ["delivery", gt`Delivery`, PullRequestGlyph.pullRequest],
  ] as const;

  const brand = (
    <div className="flex min-w-0 items-center justify-between gap-1">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <h2 className="text-xl font-semibold tracking-tight">
          {configuring ? gt`Configure auto-run` : gt`Auto-run`}
        </h2>
        <span className="truncate text-sm text-muted-foreground">{props.workspace}</span>
      </div>
      {!configuring
        ? actions
        : !configured &&
          !editing && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setPreview("code");
                props.resetScrollTop();
              }}
            >
              <LayersIcon />
              <T>Example batch</T>
            </Button>
          )}
    </div>
  );
  return (
    <AutoRunCtx.Provider value={env}>
      <section className="@container mx-auto flex w-full max-w-6xl flex-col gap-5">
        {configuring && brand}
        {error && <AutoRunError message={error} onDismiss={() => setError(null)} />}
        {configuring ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              <T>Scans are read-only. Select tasks to run locally in separate worktrees.</T>
            </p>
            <AutoRunSettings
              {...props}
              config={config}
              busy={disabled}
              canScan={canScan}
              onSave={runCommand}
              onCancel={
                configured || local.data?.length || reports.data?.length
                  ? () => {
                      setEditing(false);
                      props.resetScrollTop();
                      setError(null);
                    }
                  : undefined
              }
            />
          </div>
        ) : (
          <>
            {local.error && <RetryAlert error={local.error} onRetry={local.refresh} />}
            {reports.error && <RetryAlert error={reports.error} onRetry={reports.refresh} />}
            <div className="grid gap-5 @5xl:grid-cols-[12rem_minmax(0,1fr)] @5xl:gap-8">
              <div className="min-w-0 space-y-4 @5xl:sticky @5xl:top-2 @5xl:self-start">
                {brand}
                <nav
                  aria-label={gt`Auto-run`}
                  className="grid min-w-0 grid-cols-3 gap-1 rounded-lg bg-muted p-1 @2xl:grid-cols-6 @5xl:flex @5xl:flex-col @5xl:bg-transparent @5xl:p-0"
                >
                  {navTabs.map(([tab, title, Icon]) => (
                    <button
                      key={tab}
                      type="button"
                      aria-current={tab === view.tab ? "page" : undefined}
                      onClick={() => navigate({ tab })}
                      className="flex min-h-8 min-w-0 items-center justify-center gap-2 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-ring aria-[current=page]:bg-background aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:shadow-xs pointer-coarse:min-h-11 @5xl:justify-start @5xl:text-sm @5xl:aria-[current=page]:bg-accent"
                    >
                      <Icon className="hidden size-4 shrink-0 @5xl:block" />
                      <span className="wrap-anywhere">{title}</span>
                    </button>
                  ))}
                </nav>
              </div>
              <div className="min-w-0 space-y-5">
                {view.tab === "overview" &&
                (configured || local.data?.length || reports.data?.length) ? (
                  <AsanaOverview
                    state={state}
                    runsLoaded={local.isSuccess}
                    runs={local.data ?? []}
                    batches={reports.data ?? []}
                    controls={controls}
                    schedule={schedule}
                    workspace={props.workspace}
                  />
                ) : null}
                {view.tab === "triage" && configured && config && (
                  <ScanResults
                    initialSearch={view.taskId ?? ""}
                    controls={controls}
                    key={`${environmentId}\0${config.userGid}\0${config.workspaceGid}`}
                    briefs={briefs}
                    setBriefs={setBriefs}
                    picked={picked}
                    setPicked={setPicked}
                    runs={local.data ?? []}
                    canStart={canStart && local.isSuccess}
                    state={state}
                    config={config}
                    projects={props.projects}
                    busy={disabled}
                    onOverride={canOverride ? (input) => runCommand(undefined, input) : undefined}
                  />
                )}
                {!configured && (view.tab === "overview" || view.tab === "triage") && (
                  <p className="text-sm text-muted-foreground">
                    <T>No projects selected</T>
                  </p>
                )}
                {view.tab !== "overview" && view.tab !== "triage" ? (
                  local.data && reports.data ? (
                    <AsanaLocalActivity
                      key={view.tab}
                      onEmptyDelivery={() =>
                        setView((current) => (current === view ? { tab: "delivery" } : current))
                      }
                      olderArchivedTasks={reports.data[0]?.olderArchivedTasks ?? 0}
                      picked={batchSelection}
                      setPicked={setBatchSelection}
                      drafts={drafts}
                      onEdit={(key, value) => setDrafts((c) => ({ ...c, [key]: value }))}
                      config={config}
                      runs={local.data}
                      view={view}
                      batches={reports.data}
                      unavailable={Boolean(reports.error || local.error)}
                      onConfigure={canEdit && !disabled ? configure : undefined}
                    />
                  ) : !local.error && !reports.error ? (
                    <Skeleton className="h-28 w-full" />
                  ) : null
                ) : null}
              </div>
            </div>
          </>
        )}
      </section>
    </AutoRunCtx.Provider>
  );
}

function AutoRunSettings(
  p: DashboardProps & {
    config: AsanaAutoRunConfig | null;
    busy: boolean;
    canScan: boolean;
    onSave: (next: AsanaAutoRunConfig) => Promise<void>;
    onCancel: (() => void) | undefined;
  },
) {
  const gt = useGT();
  const { site: siteLabels } = useAutoRunLabels();
  const [draft, setDraft] = useState<AsanaAutoRunConfig>(
    () =>
      p.config ?? {
        enabled: false,
        intervalMinutes: 15,
        prefix: "feature/",
        suffix: "-cron",
        userGid: p.userGid,
        workspaceGid: p.workspaceGid,
        projects: [],
      },
  );
  const [query, setQuery] = useState("");
  const canConfigureStaging = useAtomValue(
    asanaEnvironment.saveAutoRun.permissionAtom(p.environmentId, { projects: [{ staging: {} }] }),
  );
  const [includeWorkspace, setIncludeWorkspace] = useState(false);
  const [limit, setLimit] = useState(25);
  const assignments = useEnvironmentQuery(
    asanaEnvironment.myTasks({
      environmentId: p.environmentId,
      input: { workspaceGid: p.workspaceGid },
    }),
  );
  const workspace = useEnvironmentQuery(
    includeWorkspace
      ? asanaEnvironment.workspaceProjects({
          environmentId: p.environmentId,
          input: { userGid: p.userGid, workspaceGid: p.workspaceGid },
        })
      : null,
  );
  const choicesQuery = includeWorkspace ? workspace : assignments;

  const names = new Map<string, string>(draft.projects.map((c) => [c.gid, c.name]));
  const excluded = draft.excludedStatuses ?? [];
  const statuses = new Set([...excluded, ...p.hiddenStatuses]);
  for (const task of assignments.data?.tasks ?? []) {
    if (task.completed) continue;
    if (task.status) statuses.add(task.status);
    if (!includeWorkspace) for (const proj of task.projects) names.set(proj.gid, proj.name);
  }
  for (const proj of workspace.data ?? []) names.set(proj.gid, proj.name);

  const active = p.projects.filter((c) => !c.archivedAt);
  const byId = new Map(active.map((c) => [c.id, c]));
  const selected = new Map(draft.projects.map((c) => [c.gid, c]));
  const needle = query.trim().toLowerCase();
  const filtered = [...names]
    .filter(([, name]) => !needle || name.toLowerCase().includes(needle))
    .toSorted((a, b) => a[1].localeCompare(b[1]));

  const patchProject = (gid: string, patch: Partial<AsanaAutoRunConfig["projects"][number]>) =>
    setDraft({
      ...draft,
      projects: draft.projects.map((c) => (c.gid === gid ? { ...c, ...patch } : c)),
    });
  const validProject = (c: AsanaAutoRunConfig["projects"][number]) =>
    byId.has(c.projectId) &&
    isAsanaBranchName(c.stagingBranch ?? "staging") &&
    (!c.staging ||
      (canConfigureStaging &&
        isAsanaStaging(c.staging) &&
        isDeploymentBranch(c.stagingBranch ?? "staging"))) &&
    (!c.site || isAsanaSitePath(c.site.path));

  const valid = draft.projects.every(validProject);
  const preview = draft.prefix + "MI-315" + draft.suffix;
  const branchOk =
    isAsanaBranchName(preview) &&
    !(draft.projects.some((c) => c.staging) && isDeploymentBranch(preview));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-y py-4">
        <label className="flex items-center gap-3 text-sm font-medium">
          <Switch
            checked={draft.enabled}
            onCheckedChange={(enabled) => setDraft({ ...draft, enabled })}
          />
          <T>Scheduled scans</T>
        </label>
        <OptionSelect
          value={draft.intervalMinutes}
          display={gt`Every ${{ minutes: draft.intervalMinutes }} min`}
          label={gt`Scan interval`}
          wrap="min-w-40"
          options={([15, 30, 60] as const).map(
            (minutes) => [minutes, gt`Every ${{ minutes }} min`] as const,
          )}
          onChange={(intervalMinutes) => setDraft({ ...draft, intervalMinutes })}
        />
      </div>
      <div className="space-y-1.5">
        <label className="flex items-center gap-3 text-sm font-medium">
          <Switch
            checked={draft.useModel ?? false}
            disabled={!p.canScan}
            onCheckedChange={(useModel) => setDraft({ ...draft, useModel })}
          />
          <T>Estimate complexity with Claude Haiku 5.5</T>
        </label>
        <p className="text-xs text-muted-foreground">
          <T>
            Send task titles and excerpts from descriptions, recent comments and subtasks to Claude
            for a second estimate. Usage charges may apply.
          </T>
        </p>
      </div>
      <AsanaRunModels
        models={draft.modelsByComplexity}
        onChange={(modelsByComplexity) => setDraft({ ...draft, modelsByComplexity })}
      />
      {statuses.size > 0 && (
        <section className="flex flex-wrap items-center justify-between gap-3 border-y py-4">
          <div className="min-w-44 flex-1 space-y-1.5">
            <h3 className="text-sm font-medium">
              <T>Excluded statuses</T>
            </h3>
            <p className="text-xs text-muted-foreground">
              <T>Skip these tasks before checking for existing work or estimating complexity.</T>
            </p>
            {excluded.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {excluded.map((v) => (
                  <Badge key={v} variant="secondary">
                    {v}
                  </Badge>
                ))}
              </div>
            )}
          </div>
          <Menu>
            <MenuTrigger
              aria-label={gt`Exclude tasks by status`}
              render={<Button size="sm" variant="outline" />}
            >
              <ListFilterIcon />
              <T>Filters</T>
              {excluded.length > 0 && (
                <Badge variant="secondary" size="sm">
                  {excluded.length}
                </Badge>
              )}
            </MenuTrigger>
            <MenuPopup align="end">
              <AsanaStatusOptions
                label={<T>Exclude tasks by status</T>}
                statuses={statuses}
                selected={excluded}
                onChange={(excludedStatuses) => setDraft({ ...draft, excludedStatuses })}
              />
              {(p.hiddenStatuses.length > 0 || excluded.length > 0) && <MenuSeparator />}
              {p.hiddenStatuses.length > 0 && (
                <MenuItem
                  onClick={() => setDraft({ ...draft, excludedStatuses: p.hiddenStatuses })}
                >
                  <T>Use filters from My tasks</T>
                </MenuItem>
              )}
              {excluded.length > 0 && (
                <MenuItem onClick={() => setDraft({ ...draft, excludedStatuses: [] })}>
                  <T>Show all statuses</T>
                </MenuItem>
              )}
            </MenuPopup>
          </Menu>
        </section>
      )}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <FolderGit2Icon className="size-4 text-muted-foreground" />
            <T>Included projects</T>
            <Badge variant="secondary">{draft.projects.length}</Badge>
          </h3>
          {(names.size > 7 || Boolean(query)) && (
            <div className="w-full sm:w-56">
              <Input
                type="search"
                size="sm"
                value={query}
                placeholder={gt`Search projects`}
                aria-label={gt`Search projects`}
                onChange={(e) => {
                  setLimit(25);
                  setQuery(e.currentTarget.value);
                }}
              />
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <p>
            <T>Choose a T3 project for each Asana project to include.</T>
          </p>
          <label className="flex items-center gap-2">
            <Switch
              checked={includeWorkspace}
              onCheckedChange={(enabled) => {
                setIncludeWorkspace(enabled);
                setQuery("");
                setLimit(25);
              }}
            />
            <T>Show all workspace projects</T>
          </label>
        </div>
        {choicesQuery.error && (
          <RetryAlert compact error={choicesQuery.error} onRetry={choicesQuery.refresh} />
        )}
        {choicesQuery.isPending && <Skeleton className="h-2 w-full" />}
        <div className="max-h-[min(65vh,42rem)] divide-y overflow-y-auto rounded-lg border">
          {filtered.slice(0, limit).map(([gid, name]) => {
            const sel = selected.get(gid);
            const mapped = sel?.projectId;
            const preferred = p.mappings[gid];
            const choices =
              preferred && byId.has(preferred)
                ? [byId.get(preferred)!, ...active.filter((c) => c.id !== preferred)]
                : active;
            return (
              <div
                key={gid}
                className="grid grid-cols-1 items-center gap-2 px-3 py-2 sm:grid-cols-2 sm:gap-4"
              >
                <span className="wrap-anywhere text-sm">{name}</span>
                <OptionSelect
                  value={mapped ?? ""}
                  display={
                    mapped ? (byId.get(mapped)?.title ?? gt`Project unavailable`) : gt`Excluded`
                  }
                  label={name}
                  wrap="w-full"
                  options={[["", gt`Excluded`], ...choices.map((c) => [c.id, c.title] as const)]}
                  onChange={(value) => {
                    if (value === mapped) return;
                    const next = draft.projects.filter((c) => c.gid !== gid);
                    const proj = byId.get(value as ProjectId);
                    if (proj) next.push({ gid, name, projectId: proj.id });
                    setDraft({ ...draft, projects: next });
                  }}
                />
                {sel && (
                  <details className="group space-y-3 sm:col-span-2">
                    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <ChevronRightIcon className="size-3.5 group-open:rotate-90" />
                      {siteLabels.kind(sel.site)} · <code>{sel.stagingBranch ?? "staging"}</code> ·{" "}
                      {sel.staging ? gt`Staging enabled` : gt`Local only`}
                      {!validProject(sel) && (
                        <Badge variant="warning">
                          <T>Check required</T>
                        </Badge>
                      )}
                    </summary>
                    <label className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <T>Staging branch</T>
                      <div className="w-full sm:w-56">
                        <Input
                          size="sm"
                          maxLength={150}
                          value={sel.stagingBranch ?? "staging"}
                          aria-invalid={!isAsanaBranchName(sel.stagingBranch ?? "staging")}
                          onChange={(e) =>
                            patchProject(gid, { stagingBranch: e.currentTarget.value })
                          }
                        />
                      </div>
                    </label>
                    <AsanaSiteOptions
                      site={sel.site}
                      onChange={(site) => patchProject(gid, { site })}
                    />
                    {canConfigureStaging && (
                      <AsanaStagingOptions
                        branch={sel.stagingBranch ?? "staging"}
                        value={sel.staging}
                        onChange={(staging) => patchProject(gid, { staging })}
                      />
                    )}
                  </details>
                )}
              </div>
            );
          })}
          {filtered.length > limit && (
            <div className="flex justify-center p-2">
              <Button size="xs" variant="ghost" onClick={() => setLimit(limit + 25)}>
                <T>Show more</T>
              </Button>
            </div>
          )}
          {!filtered.length && !choicesQuery.isPending && (
            <p className="p-4 text-sm text-muted-foreground">
              <T>No matching projects</T>
            </p>
          )}
        </div>
        {(!valid || !active.length) && (
          <p className="text-sm text-warning-foreground">
            {!active.length || draft.projects.some((c) => !byId.has(c.projectId))
              ? gt`Choose an available T3 project.`
              : gt`Check the branch, site path and staging settings for the selected projects.`}
          </p>
        )}
      </section>
      <section className="space-y-3">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <GitBranchIcon className="size-4 text-muted-foreground" />
          <T>Worktree branch</T>
        </h3>
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-3 text-xs text-muted-foreground">
          <label className="grid gap-1.5">
            <T>Prefix</T>
            <Input
              font="mono"
              maxLength={48}
              value={draft.prefix}
              onChange={(e) => setDraft({ ...draft, prefix: e.currentTarget.value })}
            />
          </label>
          <code className="pb-2">MI-315</code>
          <label className="grid gap-1.5">
            <T>Suffix</T>
            <Input
              font="mono"
              maxLength={48}
              value={draft.suffix}
              onChange={(e) => setDraft({ ...draft, suffix: e.currentTarget.value })}
            />
          </label>
        </div>
        <div className="flex items-center gap-2 text-xs" aria-live="polite">
          {branchOk ? (
            <>
              <CircleCheckIcon className="size-3.5 shrink-0 text-success" />
              <code className="break-all">{preview}</code>
            </>
          ) : (
            <span className="text-destructive">
              <T>Invalid branch name</T>
            </span>
          )}
        </div>
      </section>
      <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 border-t bg-background py-4">
        {p.onCancel && (
          <Button variant="outline" disabled={p.busy} onClick={p.onCancel}>
            <T>Cancel</T>
          </Button>
        )}
        <Button
          disabled={
            p.busy ||
            (draft.useModel && !p.canScan) ||
            !branchOk ||
            !valid ||
            (!draft.projects.length && (draft.enabled || !p.config?.projects.length))
          }
          onClick={() => void p.onSave(draft)}
        >
          <T>Save settings</T>
        </Button>
      </div>
    </div>
  );
}

function ScanResults(p: {
  initialSearch: string;
  controls: ReactNode;
  briefs: Record<string, string>;
  setBriefs: (v: Record<string, string>) => void;
  picked: string[];
  setPicked: React.Dispatch<React.SetStateAction<string[]>>;
  runs: ReadonlyArray<AsanaLocalRun>;
  canStart: boolean;
  busy: boolean;
  onOverride: ((input: AsanaAutoRunOverride) => Promise<void>) | undefined;
  state: AsanaAutoRunState;
  config: AsanaAutoRunConfig;
  projects: DashboardProps["projects"];
}) {
  const gt = useGT();
  const { navigate, project } = useAutoRun();
  const { complexity: levels } = useAutoRunLabels();
  const format = useClientSettings((s) => s.timestampFormat);
  const [projectFilter, setFilter] = useState("");
  const searchButton = useRef<HTMLButtonElement>(null);
  const [detailFilter, setDetailFilter] = useState("");
  const [search, setSearch] = useState(p.initialSearch);
  const [searching, setSearching] = useState(Boolean(p.initialSearch));
  const [available, setAvailable] = useState(false);
  const closeSearch = () => {
    searchButton.current?.focus();
    setSearching(false);
    setSearch("");
  };

  const term = search.trim().toLowerCase();
  const latest = p.state.history[0];
  const success = p.state.history.find((entry) => entry.failure === null);
  const applied = new Set(success?.excludedStatuses);
  const excluded = p.config.excludedStatuses ?? [];
  const changed = Boolean(
    success && (applied.size !== excluded.length || excluded.some((s) => !applied.has(s))),
  );
  const mappings = new Map(p.config.projects.map((c) => [c.gid, c]));
  const filter = mappings.has(projectFilter) ? projectFilter : "";
  const filterCount = Number(Boolean(filter)) + Number(Boolean(detailFilter));
  const pickedSet = new Set(p.picked);
  const results = scanTasks(p.state, p.runs);

  const views: ReadonlyArray<readonly [string, string, (t: AsanaAutoRunTask) => boolean]> = [
    ["", gt`All tasks`, () => true],
    ["model", gt`Model estimates`, (t) => Boolean(t.explanation)],
    ["conflict", gt`Task ID conflicts`, (t) => Boolean(t.titleKey)],
    ["followUp", gt`Follow-up requests`, (t) => Boolean(t.feedback)],
    ["work", gt`Existing work`, (t) => Boolean(t.commit || (t.work && t.work !== "unchecked"))],
    ["overrides", gt`Manual overrides`, (t) => Boolean(t.override)],
    [
      "incomplete",
      gt`Incomplete checks`,
      (t) => t.work === "unchecked" || t.assessment?.reason === "modelFailed",
    ],
  ];
  const [, viewLabel, viewMatches] = views.find(([k]) => k === detailFilter) ?? views[0]!;

  let allCount = 0;
  let eligibleCount = 0;
  let totalEligible = 0;
  let filteredCount = 0;
  const selected: AsanaAutoRunTask[] = [];
  const grouped: Record<
    AsanaAutoRunTask["decision"],
    Array<{ task: AsanaAutoRunTask; runnable: boolean }>
  > = { candidate: [], review: [], manual: [], skipped: [] };
  for (const task of results) {
    const runnable = isAsanaLocalRunnable(task);
    if (runnable) {
      totalEligible++;
      if (pickedSet.has(task.gid)) selected.push(task);
    }
    if (
      (!filter || task.projectGid === filter) &&
      viewMatches(task) &&
      (!term ||
        task.name.toLowerCase().includes(term) ||
        Boolean(task.key?.toLowerCase().includes(term)) ||
        Boolean(task.titleKey?.toLowerCase().includes(term)))
    ) {
      allCount++;
      if (runnable) eligibleCount++;
      if (available && !runnable) continue;
      grouped[task.decision].push({ task, runnable });
      filteredCount++;
    }
  }
  const limit = Math.min(
    totalEligible,
    Math.max(0, ASANA_LOCAL_LIMIT - p.runs.filter(isAsanaLocalActive).length),
  );
  const locked = p.busy || changed || latest?.failure !== null;

  const groups = [
    ["candidate", gt`Low risk`, "success"],
    ["review", gt`Needs review`, "warning"],
    ["manual", gt`Manual only`, "secondary"],
    ["skipped", gt`Skipped`, "secondary"],
  ] as const;
  const labels = {
    presentation: gt`Small copy or styling change`,
    shared: gt`Shared logic or subtasks`,
    complex: gt`Multiple systems or substantial changes`,
    restricted: gt`Sensitive operation`,
    unclear: gt`Scope needs clarification`,
    blocked: gt`Excluded by status or tag`,
    dependency: gt`Check dependencies`,
    ambiguous: gt`Conflicting project mappings`,
    unmapped: gt`Project unavailable`,
    missingKey: gt`Missing or invalid task ID`,
    duplicate: gt`Duplicate branch name`,
    unavailable: gt`Task changed or unavailable`,
    keyConflict: gt`Task ID conflict`,
    laterStage: gt`In review or ready for release`,
    needsInfo: gt`Waiting for information`,
    existing: gt`Existing work`,
    unchecked: gt`Could not verify existing work`,
    model: gt`Model estimate`,
    modelFailed: gt`Model unavailable`,
    override: gt`Manual override`,
  } satisfies Record<AsanaAutoRunTask["reason"], string>;
  const sources = {
    title: gt`Title`,
    description: gt`Description`,
    comment: gt`Comment`,
    subtask: gt`Subtask`,
    dependency: gt`Dependency`,
    tag: gt`Tag`,
    status: gt`Status`,
    section: gt`Section`,
  };
  const workLabels = {
    thread: gt`Matching T3 thread`,
    branch: gt`Matching branch`,
    commit: gt`Matching commit`,
    pullRequest: gt`Open pull request`,
    unchecked: labels.unchecked,
  };

  return (
    <>
      {!p.canStart && (
        <p role="status" className="text-sm text-muted-foreground">
          <T>You can review tasks here. Local runs require permission.</T>
        </p>
      )}
      {latest?.failure && (
        <p
          className="rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm text-warning-foreground"
          role="alert"
        >
          {latest.failure === "rate-limited"
            ? gt`Asana rate limit reached. Try again later.`
            : gt`Scan failed. Check the Asana connection and retry.`}
        </p>
      )}
      {changed && (
        <p role="status" className="text-xs text-warning-foreground">
          <T>These results use the previous status filters. Scan again to apply your changes.</T>
        </p>
      )}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
        <h3 className="text-xl font-semibold tracking-tight">
          <T>Triage</T>
        </h3>
        {p.controls}
        <div className="col-span-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {!p.config.enabled && (
            <span className="text-warning-foreground">
              <T>Scans paused</T>
            </span>
          )}
          {success ? (
            <>
              <span className="flex items-center gap-1.5">
                <CircleCheckIcon className="size-4 text-success" />
                {formatDateTimeTimestamp(new Date(success.finishedAt).toISOString(), format)}
              </span>
              <div>
                <span>{gt`${{ included: success.included }} of ${{ assigned: success.assigned }} assigned tasks included`}</span>
                {Boolean(success.excludedStatuses?.length) && (
                  <details className="group mt-1">
                    <summary className="flex cursor-pointer list-none items-center gap-1 [&::-webkit-details-marker]:hidden">
                      <ChevronRightIcon className="size-3 group-open:rotate-90" />
                      {gt`${{ count: success.excludedByStatus ?? 0 }} excluded by status`}
                    </summary>
                    <p className="mt-1 max-w-xs">{success.excludedStatuses?.join(", ")}</p>
                  </details>
                )}
              </div>
            </>
          ) : (
            <span>
              {gt`Included projects`} · {p.config.projects.length}
            </span>
          )}
        </div>
      </div>
      {success && (
        <>
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-2 border-b">
            <div className="flex flex-wrap gap-x-4">
              {(
                [
                  [false, gt`All tasks`, allCount],
                  [true, gt`Available to run`, eligibleCount],
                ] as const
              ).map(([only, label, count]) => (
                <button
                  type="button"
                  key={label}
                  aria-pressed={available === only}
                  onClick={() => setAvailable(only)}
                  className="-mb-px flex min-h-11 items-center gap-1.5 border-b-2 border-transparent text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-ring aria-pressed:border-foreground aria-pressed:text-foreground @xl:text-sm"
                >
                  {label}
                  <Badge variant="secondary">{count}</Badge>
                </button>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-1">
              <Button
                ref={searchButton}
                aria-expanded={searching}
                variant="ghost"
                size="sm"
                aria-label={gt`Search`}
                onClick={() => (searching ? closeSearch() : setSearching(true))}
              >
                <SearchIcon />
                <span className="hidden @xl:inline">
                  <T>Search</T>
                </span>
              </Button>
              <Popover>
                <PopoverTrigger
                  aria-label={gt`Filters`}
                  render={<Button size="sm" variant="ghost" />}
                >
                  <ListFilterIcon />
                  <span className="hidden @xl:inline">
                    <T>Filters</T>
                  </span>
                  {filterCount > 0 && <Badge variant="secondary">{filterCount}</Badge>}
                </PopoverTrigger>
                <PopoverPopup align="end" width="sm">
                  <div className="grid gap-3 text-xs text-muted-foreground">
                    <div className="grid gap-1">
                      {gt`Filter by check`}
                      <OptionSelect
                        value={detailFilter}
                        display={viewLabel}
                        label={gt`Filter by check`}
                        options={views.map(([k, l]) => [k, l] as const)}
                        onChange={setDetailFilter}
                      />
                    </div>
                    <div className="grid gap-1">
                      {gt`Filter by project`}
                      <OptionSelect
                        value={filter}
                        display={mappings.get(filter)?.name ?? gt`All projects`}
                        label={gt`Filter by project`}
                        wrap="max-w-60"
                        options={[
                          ["", gt`All projects`],
                          ...p.config.projects.map((c) => [c.gid, c.name] as const),
                        ]}
                        onChange={setFilter}
                      />
                    </div>
                    {(filter || detailFilter) && (
                      <InlineButton
                        onClick={() => {
                          setFilter("");
                          setDetailFilter("");
                        }}
                      >
                        <T>Clear filters</T>
                      </InlineButton>
                    )}
                  </div>
                </PopoverPopup>
              </Popover>
            </div>
          </div>
          {searching && (
            <div className="flex min-w-32 w-full items-center gap-1 py-1">
              <Input
                autoFocus
                type="search"
                size="sm"
                value={search}
                onChange={(e) => setSearch(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    closeSearch();
                  }
                }}
                placeholder={gt`Search by title or task ID`}
                aria-label={gt`Search by title or task ID`}
              />
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Close search`}
                onClick={closeSearch}
              >
                <XIcon />
              </Button>
            </div>
          )}
          {(filter || detailFilter) && (
            <div className="flex flex-wrap gap-2">
              {detailFilter && (
                <Button size="sm" variant="secondary" onClick={() => setDetailFilter("")}>
                  {viewLabel}
                  <XIcon />
                </Button>
              )}
              {filter && (
                <Button size="sm" variant="secondary" onClick={() => setFilter("")}>
                  <span className="max-w-40 truncate">{mappings.get(filter)?.name}</span>
                  <XIcon />
                </Button>
              )}
            </div>
          )}
        </>
      )}
      {p.canStart && success && (selected.length > 0 || (!limit && eligibleCount > 0)) && (
        <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span role="status" className="text-muted-foreground">
              {limit
                ? gt`${{ count: selected.length }} of ${{ limit }} selected`
                : gt`All local run slots are in use.`}
            </span>
            {selected.length > 0 && (
              <InlineButton onClick={() => p.setPicked([])}>
                <T>Clear</T>
              </InlineButton>
            )}
          </div>
          {selected.length > 0 && (
            <LocalRunSelection
              briefs={p.briefs}
              setBriefs={p.setBriefs}
              config={p.config}
              scanAt={success.finishedAt}
              projects={p.projects}
              tasks={selected}
              disabled={locked || selected.length > limit}
              onStarted={() => {
                p.setPicked([]);
                p.setBriefs({});
                navigate({ tab: "local" });
              }}
            />
          )}
        </div>
      )}
      {!filteredCount && (
        <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
          <ScanSearchIcon className="size-6" />
          {p.state.startedAt !== null ? (
            <Skeleton className="h-2 w-32" />
          ) : success ? (
            <>
              <T>No matching Asana tasks</T>
              {(filter || detailFilter || search || available) && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setFilter("");
                    setDetailFilter("");
                    setAvailable(false);
                    closeSearch();
                  }}
                >
                  <T>Clear filters</T>
                </Button>
              )}
            </>
          ) : (
            <T>Run a scan to preview task decisions.</T>
          )}
        </div>
      )}
      <div className="[&>section]:mb-5">
        {groups.map(([key, label, color]) => {
          const rows = grouped[key];
          if (!rows.length) return null;
          const ordered = rows.toSorted((a, b) => Number(b.runnable) - Number(a.runnable));
          return (
            <AutoRunGroup
              key={key}
              label={label}
              color={color}
              count={ordered.length}
              collapsed={
                (key === "manual" || key === "skipped") &&
                !term &&
                !filter &&
                !detailFilter &&
                !available
              }
            >
              <div className="divide-y rounded-xl border bg-card px-3">
                {ordered.map(({ task, runnable }) => {
                  const mapping = mappings.get(task.projectGid);
                  const reason =
                    task.reason === "existing" && task.work
                      ? workLabels[task.work]
                      : task.feedback && runnable
                        ? gt`Follow-up request`
                        : labels[task.reason];
                  const trigger = task.assessment?.trigger ?? task.trigger;
                  const isPicked = pickedSet.has(task.gid);
                  return (
                    <div key={task.gid} className="flex items-start gap-3">
                      <div className="flex h-[4.25rem] shrink-0 items-center">
                        {p.canStart && runnable ? (
                          <Checkbox
                            variant="contrast"
                            aria-label={gt`Select ${{ task: task.key }}`}
                            checked={isPicked}
                            disabled={locked || (!isPicked && selected.length >= limit)}
                            onCheckedChange={(checked) =>
                              p.setPicked((prev) =>
                                checked ? [...prev, task.gid] : prev.filter((g) => g !== task.gid),
                              )
                            }
                          />
                        ) : (
                          <LockKeyholeIcon
                            aria-hidden="true"
                            className="size-4 text-muted-foreground"
                          />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <details className="group">
                          <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-sm py-3 pr-1 hover:bg-accent/50 @xl:flex focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                            <div className="min-w-0 flex-1">
                              <div className="wrap-anywhere text-sm font-medium @xl:group-not-open:truncate">
                                {asanaTaskDisplayTitle({ name: task.name, customId: task.key })}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                                {task.key && <code>{task.key}</code>}
                                {task.titleKey && (
                                  <Badge variant="warning">
                                    {labels.keyConflict} · {task.titleKey}
                                  </Badge>
                                )}
                                <span className="truncate">{mapping?.name}</span>
                                {task.status && <span className="truncate">· {task.status}</span>}
                                {runnable && asanaNeedsBrief(task) && (
                                  <Badge variant="outline">
                                    <T>Brief required</T>
                                  </Badge>
                                )}
                                {task.override && <Badge variant="info">{labels.override}</Badge>}
                              </div>
                              {task.reason !== "keyConflict" && (
                                <p className="mt-1 text-xs text-muted-foreground @3xl:hidden">
                                  {reason}
                                </p>
                              )}
                            </div>
                            <span className="hidden max-w-60 text-end text-xs text-muted-foreground @3xl:block">
                              {task.reason !== "keyConflict" && reason}
                            </span>
                            <div className="col-start-1 flex shrink-0 @xl:w-20 @xl:justify-end">
                              {!task.assessment && task.complexity === "unclear" ? (
                                <span className="text-right text-xs text-muted-foreground">{gt`Not scored`}</span>
                              ) : (
                                <Badge variant={COMPLEXITY_BADGE[task.complexity]}>
                                  {levels[task.complexity]}
                                </Badge>
                              )}
                            </div>
                            <ChevronRightIcon className="col-start-2 row-start-1 row-end-3 size-4 shrink-0 text-muted-foreground group-open:rotate-90" />
                          </summary>
                          {(task.assessment || trigger) && (
                            <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-md bg-muted/50 px-3 py-2.5 text-xs">
                              <div className="min-w-40 flex-1 space-y-1">
                                {task.commit && (
                                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground">
                                    {workLabels.commit} <code>{task.commit.hash.slice(0, 9)}</code>{" "}
                                    ·{" "}
                                    {formatDateTimeTimestamp(
                                      new Date(task.commit.at).toISOString(),
                                      format,
                                    )}
                                  </div>
                                )}
                                {task.feedback && (
                                  <div className="my-2 space-y-1 border-s-2 ps-2">
                                    <p className="font-medium">
                                      {gt`Follow-up request`} ·{" "}
                                      {formatDateTimeTimestamp(
                                        new Date(task.feedback.at).toISOString(),
                                        format,
                                      )}
                                    </p>
                                    <p className="wrap-anywhere">{task.feedback.excerpt}</p>
                                  </div>
                                )}
                                {task.assessment && (
                                  <p className="font-medium">
                                    {labels[task.assessment.reason]} ·{" "}
                                    {levels[task.assessment.complexity]}
                                  </p>
                                )}
                                {trigger && (
                                  <p className="wrap-anywhere text-muted-foreground">
                                    {gt`Matched “${{ term: trigger.term }}” in ${{ source: sources[trigger.source] }}`}
                                  </p>
                                )}
                                {task.explanation && (
                                  <p className="wrap-anywhere text-muted-foreground">
                                    {task.explanation}
                                  </p>
                                )}
                                {!runnable && task.assessment?.complexity === "high" && (
                                  <p>
                                    <T>
                                      A complexity override cannot make a high-risk task eligible.
                                    </T>
                                  </p>
                                )}
                                {task.work === "unchecked" && task.reason !== "unchecked" && (
                                  <p>{labels.unchecked}</p>
                                )}
                              </div>
                              {success &&
                                p.onOverride &&
                                task.assessment &&
                                task.assessment.complexity !== "high" && (
                                  <OptionSelect
                                    value={task.override ?? ""}
                                    display={
                                      task.override ? levels[task.override] : gt`Use estimate`
                                    }
                                    label={gt`Override complexity`}
                                    disabled={locked}
                                    wrap="min-w-36"
                                    options={[
                                      ["", gt`Use estimate`],
                                      ...(["low", "medium", "high", "unclear"] as const).map(
                                        (level) => [level, levels[level]] as const,
                                      ),
                                    ]}
                                    onChange={(value) => {
                                      if (value === (task.override ?? "")) return;
                                      void p.onOverride?.({
                                        userGid: p.config.userGid,
                                        workspaceGid: p.config.workspaceGid,
                                        scanAt: success.finishedAt,
                                        gid: task.gid,
                                        modifiedAt: task.modifiedAt,
                                        previous: task.override ?? null,
                                        complexity:
                                          value === "" ? null : (value as AsanaComplexity),
                                      });
                                    }}
                                  />
                                )}
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-3 pb-3 text-xs text-muted-foreground">
                            <span className="flex items-center gap-1">
                              <FolderGit2Icon className="size-3.5" />
                              {mapping ? project(mapping.projectId) : gt`Project unavailable`}
                            </span>
                            {task.branch && (
                              <code className="flex items-center gap-1 break-all">
                                <GitBranchIcon className="size-3.5 shrink-0" />
                                {task.branch}
                              </code>
                            )}
                            <AsanaTaskLink projectGid={task.projectGid} gid={task.gid} withIcon />
                          </div>
                        </details>
                        {isPicked && p.canStart && runnable && (
                          <BriefField
                            task={task}
                            className="grid gap-1.5 pb-3 text-xs"
                            value={p.briefs[task.gid] ?? ""}
                            onChange={(v) => p.setBriefs({ ...p.briefs, [task.gid]: v })}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </AutoRunGroup>
          );
        })}
        {p.state.history.length > 0 && (
          <div className="border-t">
            <ScanHistory state={p.state} />
          </div>
        )}
      </div>
    </>
  );
}

function BatchProgress({ batch, projectName }: { batch: AsanaBatch; projectName: string }) {
  const gt = useGT();
  const { navigate } = useAutoRun();
  const { deployment: labels } = useAutoRunLabels();
  const stage = batch.deployment;
  const ok = batch.status === "passed" && !batch.evidenceExpired;
  const pending = isAsanaBatchActive(batch);
  const deployed =
    !batch.evidenceExpired &&
    Boolean(stage?.verifiedAt || stage?.status === "checking" || stage?.problem === "functional");
  return (
    <AsanaBatchProgress
      project={`${projectName} · ${batch.stagingBranch}`}
      local={{
        label: ok ? gt`Passed` : pending ? gt`Testing locally` : gt`Check required`,
        done: ok,
        open: () => navigate({ tab: "batches", id: batch.id }),
      }}
      deployment={{
        label: batch.evidenceExpired
          ? gt`Check required`
          : stage
            ? labels[stage.status]
            : gt`Not deployed`,
        done: deployed,
        open: () => navigate({ tab: ok ? "staging" : "batches", id: batch.id }),
      }}
      staging={Boolean(stage)}
      rows={batch.tasks.map((task) => {
        const failed = stage
          ? task.stagingFailure
          : ["failed", "conflict", "changed"].includes(task.status);
        const passed = stage
          ? stage.commit && task.stagingEvidence?.revision === stage.commit
          : task.status === "passed";
        return {
          id: task.threadId,
          key: task.key,
          title: taskTitle(task),
          branch: task.branch,
          status: failed ? "failed" : passed ? "passed" : pending ? "pending" : "unverified",
          openWorktree: () => navigate({ tab: "local", id: task.threadId }),
          openCheck: () => navigate({ ...reportView(batch), taskId: task.threadId }),
        };
      })}
      openReport={() => navigate(reportView(batch))}
    />
  );
}

function AsanaOverview(p: {
  runsLoaded: boolean;
  state: AsanaAutoRunState;
  runs: readonly AsanaLocalRun[];
  batches: readonly AsanaBatchReport[];
  controls: ReactNode;
  schedule: ReactNode;
  workspace: string;
}) {
  const gt = useGT();
  const { navigate, project } = useAutoRun();
  const format = useClientSettings((s) => s.timestampFormat);
  const latest = p.state.history[0];
  const available = scanTasks(p.state, p.runs).filter(isAsanaLocalRunnable);
  const needsBrief = available.filter(asanaNeedsBrief).length;

  const seenTargets = new Set<string>();
  const currentSet = new Set<AsanaBatch>();
  const testedApprovals = new Set<string>();
  const completed: AsanaBatch[] = [];
  let featured: AsanaBatch | undefined;
  const visibleBatches: AsanaBatch[] = [];
  for (const batch of p.batches) {
    if (batch.mode === "test" && batch.status !== "stopped")
      for (const t of batch.tasks)
        if (t.approvedAt !== undefined) testedApprovals.add(`${t.threadId}\0${t.approvedAt}`);
    const b = batch.tasks.some((t) => t.archivedAt !== undefined)
      ? { ...batch, tasks: batch.tasks.filter((t) => t.archivedAt === undefined) }
      : batch;
    const key = b.projectId + "\0" + b.stagingBranch;
    const current = b.mode === "test" && !batch.superseded && !seenTargets.has(key);
    if (b.mode === "test") seenTargets.add(key);
    if (!b.tasks.length) continue;
    visibleBatches.push(b);
    if (b.deployment?.verifiedAt) completed.push(b);
    if (current) {
      currentSet.add(b);
      if (!featured || (isAsanaBatchActive(b) && !isAsanaBatchActive(featured))) featured = b;
    }
  }
  const activeReports = visibleBatches.filter((b) => isAsanaBatchActive(b) && b !== featured);
  const attention = visibleBatches.filter(
    (b) =>
      !isAsanaBatchActive(b) &&
      ((!b.deployment?.verifiedAt &&
        currentSet.has(b) &&
        (b.status === "blocked" ||
          b.deployment?.status === "blocked" ||
          b.deployment?.status === "stopped")) ||
        (b.deployment?.verifiedAt && b.tasks.some((t) => !t.prNumber))),
  );
  const review: AsanaLocalRun[] = [];
  const active: AsanaLocalRun[] = [];
  const approved: AsanaLocalRun[] = [];
  for (const r of p.runs) {
    if (isAsanaLocalActive(r)) active.push(r);
    else if (r.status === "review" || r.status === "blocked" || r.status === "failed")
      review.push(r);
    else if (
      r.site &&
      r.status === "approved" &&
      !r.stagingVerified &&
      !testedApprovals.has(`${r.threadId}\0${r.updatedAt}`)
    )
      approved.push(r);
  }

  const runIds = new Set(p.runs.map((r) => r.threadId));
  const attentionRows: Array<{
    key: string;
    icon: ReactNode;
    title: string;
    subtitle: string;
    cta: ReactNode;
    onClick: () => void;
  }> = [
    ...attention.map((b) => {
      const failed = b.tasks.find(
        (t) => t.stagingFailure || t.status === "failed" || t.status === "conflict",
      );
      const deliver = Boolean(b.deployment?.verifiedAt);
      const expired =
        deliver &&
        (b.evidenceExpired || (p.runsLoaded && b.tasks.some((t) => !runIds.has(t.threadId))));
      return {
        key: b.id,
        icon:
          deliver && !expired ? (
            <PullRequestGlyph.pullRequest className="size-4 text-muted-foreground" />
          ) : (
            <CircleAlertIcon className="size-4 text-warning-foreground" />
          ),
        title: failed
          ? `${failed.key} · ${taskTitle(failed)}`
          : `${project(b.projectId)} · ${b.tasks.map((t) => t.key).join(", ")}`,
        subtitle:
          (failed ? `${project(b.projectId)} · ` : "") +
          (expired
            ? gt`Verification expired. Run the task again.`
            : deliver
              ? gt`Review drafts and pull requests`
              : failed?.stagingFailure
                ? failed.stagingFailure.device === "mobile"
                  ? gt`Mobile check failed on staging`
                  : gt`Desktop check failed on staging`
                : b.deployment?.status === "stopped"
                  ? gt`Verification stopped`
                  : gt`Check required`),
        cta: deliver ? gt`Review delivery` : failed ? gt`Review failure` : gt`View report`,
        onClick: () => navigate(reportView(b)),
      };
    }),
    ...review.map((r) => ({
      key: r.threadId,
      icon:
        r.status === "review" ? (
          <MonitorCheckIcon className="size-4 text-success" />
        ) : (
          <CircleAlertIcon className="size-4 text-warning-foreground" />
        ),
      title: `${r.key} · ${taskTitle(r)}`,
      subtitle: `${project(r.projectId)} · ${r.status === "review" ? gt`Local checks passed, awaiting approval` : gt`Check required`}`,
      cta: r.status === "review" ? gt`Review changes` : gt`View run`,
      onClick: () => navigate({ tab: "local", id: r.threadId }),
    })),
    ...(approved.length
      ? [
          {
            key: "approved",
            icon: <LayersIcon className="size-4 text-muted-foreground" />,
            title: gt`${{ count: approved.length }} approved`,
            subtitle: approved.map((r) => r.key).join(", "),
            cta: <T>Review batch</T>,
            onClick: () => navigate({ tab: "batches" }),
          },
        ]
      : []),
  ];

  const runningRows = [
    ...activeReports.map((b) => ({
      key: b.id,
      label: `${project(b.projectId)} · ${b.tasks.map((t) => t.key).join(", ")}`,
      status: b.mode === "check" ? gt`Conflict check` : gt`Running`,
      onClick: () => navigate(reportView(b)),
    })),
    ...active.map((r) => ({
      key: r.threadId,
      label: `${r.key} · ${r.name}`,
      status:
        r.status === "preparing"
          ? gt`Preparing worktree`
          : r.status === "verifying"
            ? gt`Verifying locally`
            : gt`Running`,
      onClick: () => navigate({ tab: "local", id: r.threadId }),
    })),
  ];

  return (
    <>
      <h3 className="text-xl font-semibold tracking-tight">
        <T>Overview</T>
      </h3>
      <AutoRunGroup label={gt`Needs attention`} color="warning" count={attentionRows.length}>
        <div className="divide-y rounded-xl border bg-card">
          {attentionRows.map((row, i) => (
            <div key={row.key} className="flex flex-wrap items-center gap-3 px-4 py-3">
              {row.icon}
              <div className="min-w-36 flex-1 text-sm">
                <p className="wrap-anywhere font-medium">{row.title}</p>
                <p className="mt-1 truncate text-xs text-muted-foreground">{row.subtitle}</p>
              </div>
              <Button size="sm" variant={i === 0 ? "default" : "outline"} onClick={row.onClick}>
                {row.cta}
              </Button>
            </div>
          ))}
        </div>
      </AutoRunGroup>
      <AutoRunGroup label={gt`Running`} count={runningRows.length}>
        <div className="divide-y rounded-xl border bg-card">
          {runningRows.map((row) => (
            <button
              key={row.key}
              type="button"
              onClick={row.onClick}
              className="flex w-full items-center gap-3 px-4 py-3 text-start text-sm hover:bg-muted"
            >
              <span className="min-w-0 flex-1 truncate">{row.label}</span>
              <Badge variant="info">{row.status}</Badge>
              <ChevronRightIcon className="size-4" />
            </button>
          ))}
        </div>
      </AutoRunGroup>
      {featured && (
        <BatchProgress
          key={featured.id}
          batch={featured}
          projectName={project(featured.projectId)}
        />
      )}
      {Boolean(p.state.config?.projects.length) && (
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-semibold">
              <T>Assigned tasks</T>
            </h3>
            {p.controls}
          </div>
          <div className="divide-y rounded-xl border bg-card text-sm">
            <div className="flex items-center gap-3 px-4 py-3">
              <ClockIcon className="size-4 shrink-0 text-muted-foreground" />
              <div>
                <div className="font-medium">{p.schedule}</div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {p.workspace} · <T>Included projects</T> · {p.state.config?.projects.length} ·{" "}
                  <T>Excluded statuses</T> · {p.state.config?.excludedStatuses?.length ?? 0}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 px-4 py-3">
              <ListChecksIcon className="size-4 text-muted-foreground" />
              <div className="min-w-36 flex-1">
                <div className="font-medium">
                  {latest?.failure
                    ? gt`Scan failed`
                    : latest
                      ? gt`${{ count: available.length }} available to run`
                      : gt`Run a scan to preview task decisions.`}
                </div>
                {latest && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {formatDateTimeTimestamp(new Date(latest.finishedAt).toISOString(), format)} ·{" "}
                    {latest.failure
                      ? latest.failure === "rate-limited"
                        ? gt`Asana rate limit reached. Try again later.`
                        : gt`Check the Asana connection and retry.`
                      : gt`${{ count: latest.assigned }} assigned`}
                    {!latest.failure && needsBrief
                      ? ` · ${gt`Brief required`} · ${needsBrief}`
                      : null}
                  </p>
                )}
              </div>
              {latest && (
                <Button size="sm" variant="outline" onClick={() => navigate({ tab: "triage" })}>
                  <T>Review tasks</T>
                  <ChevronRightIcon />
                </Button>
              )}
            </div>
          </div>
        </section>
      )}
      {(completed.length > 0 || p.state.history.length > 0) && (
        <section className="space-y-2.5">
          <h3 className="text-base font-semibold">
            <T>History</T>
          </h3>
          <div className="divide-y rounded-xl border bg-card text-sm">
            {completed.length > 0 && (
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3">
                  <ChevronRightIcon className="size-4 text-muted-foreground group-open:rotate-90" />
                  <T>Completed batches</T>
                  <Badge variant="secondary">{completed.length}</Badge>
                </summary>
                {completed.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    className="flex w-full flex-wrap items-center gap-2 border-t px-4 py-3 text-start hover:bg-accent"
                    onClick={() => navigate(reportView(b))}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {project(b.projectId)} · {b.tasks.map((t) => t.key).join(", ")}
                    </span>
                    <span className="text-xs text-muted-foreground">{gt`${{ open: b.tasks.filter((t) => t.prNumber).length }} of ${{ total: b.tasks.length }} PRs created`}</span>
                    <ChevronRightIcon className="size-4" />
                  </button>
                ))}
              </details>
            )}
            <div className="px-4">
              <ScanHistory state={p.state} />
            </div>
          </div>
        </section>
      )}
      <p className="flex gap-2 text-xs text-muted-foreground">
        <ShieldCheckIcon className="size-4 shrink-0" />
        <T>
          Scheduled scans only read assignments. You confirm each local run, staging push and pull
          request.
        </T>
      </p>
    </>
  );
}

function ScanHistory({ state }: { state: AsanaAutoRunState }) {
  const gt = useGT();
  const format = useClientSettings((s) => s.timestampFormat);
  if (!state.history.length) return null;
  return (
    <details className="group">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon className="size-4 group-open:rotate-90" />
        <T>Scan history</T>
        <Badge variant="secondary">{state.history.length}</Badge>
      </summary>
      <div className="divide-y">
        {state.history.map((run) => (
          <div
            key={run.startedAt}
            className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-muted-foreground"
          >
            <span>{formatDateTimeTimestamp(new Date(run.finishedAt).toISOString(), format)}</span>
            <span>{run.trigger === "manual" ? gt`Manual` : gt`Scheduled`}</span>
            {run.failure ? (
              <Badge variant="error">
                <T>Failed</T>
              </Badge>
            ) : (
              <span>
                {gt`Low risk`} · {run.candidates} / {run.included}
              </span>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}
