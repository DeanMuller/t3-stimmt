import { useAtom, useAtomValue } from "@effect/atom-react";
import { asanaTaskDisplayTitle } from "@t3tools/client-runtime/asana-quick-run";
import { asanaErrorMessage } from "@t3tools/client-runtime/state/asana";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  asanaNeedsBrief,
  ASANA_LOCAL_LIMIT,
  isAsanaLocalActive,
  isAsanaLocalRunnable,
  type AsanaLocalRun,
  isAsanaBranchName,
  isAsanaStaging,
  isDeploymentBranch,
  isAsanaSitePath,
  type AsanaAutoRunConfig,
  type AsanaAutoRunTask,
  type AsanaAutoRunOverride,
  type AsanaComplexity,
  type AsanaAutoRunState,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  ActivityIcon,
  ArrowUpRightIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  FolderGit2Icon,
  GitBranchIcon,
  ListFilterIcon,
  LockKeyholeIcon,
  LayersIcon,
  PauseIcon,
  PlayIcon,
  ScanSearchIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { asanaEnvironment, asanaPreviewStageAtom } from "~/state/asana";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDateTimeTimestamp, formatShortTimestamp } from "~/timestampFormat";
import { AsanaRunModels } from "./AsanaRunModels";
import { LocalRunSelection } from "./AsanaLocalRuns";
import {
  AsanaOverview,
  AutoRunNavigation,
  scanTasks,
  ScanHistory,
  type AsanaView,
  type NavigateAutoRun,
} from "./AsanaOverview";
import type { DraftEdits } from "./AsanaTaskDelivery";
import { AsanaLocalActivity } from "./AsanaBatches";
import { AsanaSiteOptions } from "./AsanaSiteOptions";
import { AsanaStagingOptions } from "./AsanaStagingOptions";
import { Checkbox } from "../ui/checkbox";
import { AsanaStatusOptions } from "./AsanaStatusOptions";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuSeparator } from "../ui/menu";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";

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

export function AsanaAutoRunDashboard(props: DashboardProps) {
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
  const navigate: NavigateAutoRun = (next) => {
    setView(next);
    setEditing(false);
    props.resetScrollTop();
  };
  const canStart = useAtomValue(asanaEnvironment.startLocal.permissionAtom(environmentId));
  const canEdit = useAtomValue(
    asanaEnvironment.saveAutoRun.permissionAtom(environmentId, query.data?.config ?? undefined),
  );
  const canScan = useAtomValue(asanaEnvironment.scanAutoRun.permissionAtom(environmentId));
  const canOverride = useAtomValue(asanaEnvironment.overrideAutoRun.permissionAtom(environmentId));
  const override = useAtomCommand(asanaEnvironment.overrideAutoRun, { reportFailure: false });
  const save = useAtomCommand(asanaEnvironment.saveAutoRun, { reportFailure: false });
  const scan = useAtomCommand(asanaEnvironment.scanAutoRun, { reportFailure: false });
  const format = useClientSettings((s) => s.timestampFormat);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = query.data;
  if (query.error)
    return (
      <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
        {query.error}
        <Button variant="outline" size="sm" onClick={query.refresh}>
          <T>Retry</T>
        </Button>
      </div>
    );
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
  const runCommand = async (next?: AsanaAutoRunConfig, correction?: AsanaAutoRunOverride) => {
    setBusy(true);
    setError(null);
    const result = correction
      ? await override({ environmentId, input: correction })
      : next
        ? await save({ environmentId, input: next })
        : await scan({ environmentId, input: {} });
    setBusy(false);
    if (result._tag === "Failure") {
      setError(asanaErrorMessage(squashAtomCommandFailure(result)) ?? gt`The request failed.`);
      return;
    }
    if (editing || !configured) {
      setPicked([]);
      props.resetScrollTop();
    }
    setEditing(false);
  };
  const controls =
    config && configured ? (
      <div className="flex flex-wrap items-center gap-2">
        {canEdit ? (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => void runCommand({ ...config, enabled: !config.enabled })}
          >
            {config.enabled ? (
              <>
                <PauseIcon />
                <T>Pause</T>
              </>
            ) : (
              <>
                <PlayIcon />
                <T>Resume</T>
              </>
            )}
          </Button>
        ) : null}
        {canScan ? (
          <Button
            size="sm"
            variant={state.history.length ? "outline" : "default"}
            disabled={disabled}
            onClick={() => void runCommand()}
          >
            <ScanSearchIcon />
            {running ? gt`Scanning Asana` : gt`Scan now`}
          </Button>
        ) : null}
      </div>
    ) : null;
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
  const configure = () => {
    setError(null);
    setEditing(true);
    props.resetScrollTop();
  };
  const project = (id: string) =>
    props.projects.find((p) => p.id === id)?.title ?? gt`Project unavailable`;
  return (
    <section className="@container mx-auto flex w-full max-w-6xl flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <h2 className="text-xl font-semibold tracking-tight">
            {configuring ? gt`Configure auto-run` : gt`Auto-run`}
          </h2>
          <span className="truncate text-sm text-muted-foreground">{props.workspace}</span>
        </div>
        {!configuring || (!configured && !editing) ? (
          <div className="flex flex-wrap items-center gap-2">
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
            {!configuring && canEdit ? (
              <Button size="sm" variant="outline" disabled={disabled} onClick={configure}>
                <SlidersHorizontalIcon />
                <T>Configure</T>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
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
          {Object.entries({ local, reports }).map(([name, result]) =>
            result.error ? (
              <div
                key={name}
                role="alert"
                className="flex items-center gap-3 text-sm text-destructive"
              >
                {result.error}
                <Button variant="outline" size="sm" onClick={result.refresh}>
                  <T>Retry</T>
                </Button>
              </div>
            ) : null,
          )}
          <div className="grid gap-5 @5xl:grid-cols-[11rem_minmax(0,1fr)] @5xl:gap-8">
            <AutoRunNavigation view={view} navigate={navigate} />
            <div className="min-w-0 space-y-6">
              {view.tab === "overview" &&
              (configured || local.data?.length || reports.data?.length) ? (
                <AsanaOverview
                  state={state}
                  runs={local.data ?? []}
                  batches={reports.data ?? []}
                  project={project}
                  navigate={navigate}
                  controls={controls}
                  schedule={schedule}
                  workspace={props.workspace}
                />
              ) : null}
              {view.tab === "triage" && configured && config ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h3 className="text-base font-semibold">
                      <T>Triage</T>
                    </h3>
                    {controls}
                  </div>
                  <ScanResults
                    briefs={briefs}
                    setBriefs={setBriefs}
                    picked={picked}
                    setPicked={setPicked}
                    navigate={navigate}
                    key={JSON.stringify([environmentId, config.userGid, config.workspaceGid])}
                    environmentId={environmentId}
                    runs={local.data ?? []}
                    canStart={canStart && local.isSuccess}
                    state={state}
                    config={config}
                    projects={props.projects}
                    busy={disabled}
                    onOverride={canOverride ? (input) => runCommand(undefined, input) : undefined}
                  />
                </>
              ) : null}
              {!configured && (view.tab === "overview" || view.tab === "triage") ? (
                <p className="text-sm text-muted-foreground">
                  <T>No projects selected</T>
                </p>
              ) : null}
              {view.tab !== "overview" && view.tab !== "triage" ? (
                local.data && reports.data ? (
                  <AsanaLocalActivity
                    picked={batchSelection}
                    setPicked={setBatchSelection}
                    drafts={drafts}
                    onEdit={(key, value) => setDrafts((current) => ({ ...current, [key]: value }))}
                    config={config}
                    environmentId={environmentId}
                    runs={local.data}
                    projects={props.projects}
                    userGid={props.userGid}
                    workspaceGid={props.workspaceGid}
                    view={view}
                    navigate={navigate}
                    batches={reports.data}
                    unavailable={!!reports.error || !!local.error}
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
  );
}

function AutoRunSettings({
  config,
  environmentId,
  userGid,
  workspaceGid,
  mappings,
  hiddenStatuses,
  projects,
  busy,
  canScan,
  onSave,
  onCancel,
}: DashboardProps & {
  config: AsanaAutoRunConfig | null;
  busy: boolean;
  canScan: boolean;
  onSave: (next: AsanaAutoRunConfig) => Promise<void>;
  onCancel: (() => void) | undefined;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<AsanaAutoRunConfig>(
    () =>
      config ?? {
        enabled: false,
        intervalMinutes: 15,
        prefix: "feature/",
        suffix: "-cron",
        userGid,
        workspaceGid,
        projects: [],
      },
  );
  const [query, setQuery] = useState("");
  const canConfigureStaging = useAtomValue(
    asanaEnvironment.saveAutoRun.permissionAtom(environmentId, { projects: [{ staging: {} }] }),
  );
  const [includeWorkspace, setIncludeWorkspace] = useState(false);
  const [limit, setLimit] = useState(25);
  const assignments = useEnvironmentQuery(
    asanaEnvironment.myTasks({ environmentId, input: { workspaceGid } }),
  );
  const workspace = useEnvironmentQuery(
    includeWorkspace
      ? asanaEnvironment.workspaceProjects({ environmentId, input: { userGid, workspaceGid } })
      : null,
  );
  const choicesQuery = includeWorkspace ? workspace : assignments;
  const names = new Map<string, string>();
  for (const selection of draft.projects) names.set(selection.gid, selection.name);
  const excluded = draft.excludedStatuses ?? [];
  const statuses = new Set([...excluded, ...hiddenStatuses]);
  for (const task of assignments.data?.tasks ?? []) {
    if (task.completed) continue;
    if (task.status) statuses.add(task.status);
    if (!includeWorkspace)
      for (const project of task.projects) names.set(project.gid, project.name);
  }
  for (const project of workspace.data ?? []) names.set(project.gid, project.name);
  const active = projects.filter((project) => !project.archivedAt);
  const byId = new Map(active.map((project) => [project.id, project]));
  const selected = new Map(draft.projects.map((project) => [project.gid, project]));
  const filtered = Array.from(names)
    .filter(([, name]) => name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => a[1].localeCompare(b[1]));
  const validProject = (project: AsanaAutoRunConfig["projects"][number]) =>
    byId.has(project.projectId) &&
    isAsanaBranchName(project.stagingBranch ?? "staging") &&
    (!project.staging ||
      (canConfigureStaging &&
        isAsanaStaging(project.staging) &&
        isDeploymentBranch(project.stagingBranch ?? "staging"))) &&
    (!project.site || isAsanaSitePath(project.site.path));
  const valid = draft.projects.every(validProject);
  const preview = draft.prefix + "MI-315" + draft.suffix;
  const branchOk =
    isAsanaBranchName(preview) &&
    !(draft.projects.some((p) => p.staging) && isDeploymentBranch(preview));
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
        <Select
          value={draft.intervalMinutes}
          onValueChange={(value) => {
            if (value === 15 || value === 30 || value === 60)
              setDraft({ ...draft, intervalMinutes: value });
          }}
        >
          <SelectTrigger aria-label={gt`Scan interval`} className="w-auto min-w-40" size="sm">
            <SelectValue>{gt`Every ${{ minutes: draft.intervalMinutes }} min`}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {([15, 30, 60] as const).map((minutes) => (
              <SelectItem key={minutes} value={minutes}>{gt`Every ${{ minutes }} min`}</SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="space-y-1.5">
        <label className="flex items-center gap-3 text-sm font-medium">
          <Switch
            checked={draft.useModel ?? false}
            disabled={!canScan}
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
        environmentId={environmentId}
        models={draft.modelsByComplexity}
        onChange={(modelsByComplexity) => setDraft({ ...draft, modelsByComplexity })}
      />
      {statuses.size > 0 ? (
        <section className="flex flex-wrap items-center justify-between gap-3 border-y py-4">
          <div className="min-w-44 flex-1 space-y-1.5">
            <h3 className="text-sm font-medium">
              <T>Excluded statuses</T>
            </h3>
            <p className="text-xs text-muted-foreground">
              <T>Skip these tasks before checking for existing work or estimating complexity.</T>
            </p>
            {excluded.length ? (
              <div className="flex flex-wrap gap-1">
                {excluded.map((value) => (
                  <Badge key={value} variant="secondary">
                    {value}
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>
          <Menu>
            <MenuTrigger
              aria-label={gt`Exclude tasks by status`}
              render={<Button size="sm" variant="outline" />}
            >
              <ListFilterIcon />
              <T>Filters</T>
              {excluded.length ? (
                <Badge variant="secondary" size="sm">
                  {excluded.length}
                </Badge>
              ) : null}
            </MenuTrigger>
            <MenuPopup align="end">
              <AsanaStatusOptions
                label={<T>Exclude tasks by status</T>}
                statuses={statuses}
                selected={excluded}
                onChange={(excludedStatuses) => setDraft({ ...draft, excludedStatuses })}
              />
              {hiddenStatuses.length || excluded.length ? <MenuSeparator /> : null}
              {hiddenStatuses.length ? (
                <MenuItem onClick={() => setDraft({ ...draft, excludedStatuses: hiddenStatuses })}>
                  <T>Use filters from My tasks</T>
                </MenuItem>
              ) : null}
              {excluded.length ? (
                <MenuItem onClick={() => setDraft({ ...draft, excludedStatuses: [] })}>
                  <T>Show all statuses</T>
                </MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
        </section>
      ) : null}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <FolderGit2Icon className="size-4 text-muted-foreground" />
            <T>Included projects</T>
            <Badge variant="secondary">{draft.projects.length}</Badge>
          </h3>
          {names.size > 7 || query ? (
            <div className="w-full sm:w-56">
              <Input
                type="search"
                size="sm"
                value={query}
                placeholder={gt`Search projects`}
                aria-label={gt`Search projects`}
                onChange={(event) => {
                  setLimit(25);
                  setQuery(event.currentTarget.value);
                }}
              />
            </div>
          ) : null}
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
        {choicesQuery.error ? (
          <div className="flex items-center gap-2 text-xs text-destructive" role="alert">
            {choicesQuery.error}
            <Button size="xs" variant="outline" onClick={choicesQuery.refresh}>
              <T>Retry</T>
            </Button>
          </div>
        ) : null}
        {choicesQuery.isPending ? <Skeleton className="h-2 w-full" /> : null}
        <div className="max-h-[min(65vh,42rem)] divide-y overflow-y-auto rounded-lg border">
          {filtered.slice(0, limit).map(([gid, name]) => {
            const selection = selected.get(gid);
            const mapped = selection?.projectId;
            const preferred = mappings[gid];
            const choices =
              preferred && byId.has(preferred)
                ? [byId.get(preferred)!, ...active.filter((p) => p.id !== preferred)]
                : active;
            return (
              <div
                key={gid}
                className="grid grid-cols-1 items-center gap-2 px-3 py-2 sm:grid-cols-2 sm:gap-4"
              >
                <span className="wrap-anywhere text-sm">{name}</span>
                <Select
                  value={mapped ?? ""}
                  onValueChange={(value) => {
                    if (value === null || value === mapped) return;
                    const next = draft.projects.filter((project) => project.gid !== gid);
                    const project = byId.get(value as ProjectId);
                    if (project) next.push({ gid, name, projectId: project.id });
                    setDraft({ ...draft, projects: next });
                  }}
                >
                  <SelectTrigger aria-label={name} size="sm" className="w-full">
                    <SelectValue>
                      {mapped ? (byId.get(mapped)?.title ?? gt`Project unavailable`) : gt`Excluded`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="">{gt`Excluded`}</SelectItem>
                    {choices.map((project) => (
                      <SelectItem key={project.id} value={project.id}>
                        {project.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                {selection ? (
                  <details className="group space-y-3 sm:col-span-2">
                    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <ChevronRightIcon className="size-3.5 group-open:rotate-90" />
                      {selection.site?.kind === "magento"
                        ? gt`Magento cart`
                        : selection.site
                          ? gt`Craft CMS navigation`
                          : gt`Local page`}{" "}
                      · <code>{selection.stagingBranch ?? "staging"}</code> ·{" "}
                      {selection.staging ? gt`Staging enabled` : gt`Local only`}
                      {!validProject(selection) ? (
                        <Badge variant="warning">
                          <T>Check required</T>
                        </Badge>
                      ) : null}
                    </summary>
                    <label className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <T>Staging branch</T>
                      <div className="w-full sm:w-56">
                        <Input
                          size="sm"
                          maxLength={150}
                          value={selection.stagingBranch ?? "staging"}
                          aria-invalid={!isAsanaBranchName(selection.stagingBranch ?? "staging")}
                          onChange={(event) => {
                            const stagingBranch = event.currentTarget.value;
                            setDraft({
                              ...draft,
                              projects: draft.projects.map((p) =>
                                p.gid === gid ? { ...p, stagingBranch } : p,
                              ),
                            });
                          }}
                        />
                      </div>
                    </label>
                    <AsanaSiteOptions
                      site={selection.site}
                      onChange={(site) =>
                        setDraft({
                          ...draft,
                          projects: draft.projects.map((p) => (p.gid === gid ? { ...p, site } : p)),
                        })
                      }
                    />
                    {canConfigureStaging ? (
                      <AsanaStagingOptions
                        environmentId={environmentId}
                        branch={selection.stagingBranch ?? "staging"}
                        value={selection.staging}
                        onChange={(staging) =>
                          setDraft({
                            ...draft,
                            projects: draft.projects.map((p) =>
                              p.gid === gid ? { ...p, staging } : p,
                            ),
                          })
                        }
                      />
                    ) : null}
                  </details>
                ) : null}
              </div>
            );
          })}
          {filtered.length > limit ? (
            <div className="flex justify-center p-2">
              <Button size="xs" variant="ghost" onClick={() => setLimit(limit + 25)}>
                <T>Show more</T>
              </Button>
            </div>
          ) : null}
          {!filtered.length && !choicesQuery.isPending ? (
            <p className="p-4 text-sm text-muted-foreground">
              <T>No matching projects</T>
            </p>
          ) : null}
        </div>
        {!valid || !active.length ? (
          <p className="text-sm text-warning-foreground">
            {!active.length || draft.projects.some((p) => !byId.has(p.projectId))
              ? gt`Choose an available T3 project.`
              : gt`Check the branch, site path and staging settings for the selected projects.`}
          </p>
        ) : null}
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
        {onCancel ? (
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            <T>Cancel</T>
          </Button>
        ) : null}
        <Button
          disabled={
            busy ||
            (draft.useModel && !canScan) ||
            !branchOk ||
            !valid ||
            (!draft.projects.length && (draft.enabled || !config?.projects.length))
          }
          onClick={() => void onSave(draft)}
        >
          <T>Save settings</T>
        </Button>
      </div>
    </div>
  );
}

function ScanResults({
  briefs,
  setBriefs,
  picked,
  setPicked,
  navigate,
  environmentId,
  runs,
  canStart,
  state,
  config,
  projects,
  busy,
  onOverride,
}: {
  environmentId: EnvironmentId;
  navigate: NavigateAutoRun;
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
  const format = useClientSettings((s) => s.timestampFormat);
  const [filter, setFilter] = useState("");
  const [detailFilter, setDetailFilter] = useState("");
  const [search, setSearch] = useState("");

  const term = search.trim().toLowerCase();
  const latest = state.history[0];
  const success = state.history.find((entry) => entry.failure === null);
  const applied = new Set(success?.excludedStatuses);
  const excluded = config.excludedStatuses ?? [];
  const changed =
    success &&
    (applied.size !== excluded.length || excluded.some((status) => !applied.has(status)));
  const mappings = new Map(config.projects.map((project) => [project.gid, project]));
  const projectNames = new Map(projects.map((project) => [project.id, project.title]));
  const results = scanTasks(state, runs);
  const eligible = results.filter(isAsanaLocalRunnable);
  const selected = eligible.filter((task) => picked.includes(task.gid));
  const limit = Math.min(
    eligible.length,
    Math.max(0, ASANA_LOCAL_LIMIT - runs.filter(isAsanaLocalActive).length),
  );
  const locked = busy || Boolean(changed) || latest?.failure !== null;
  const views = [
    { key: "", label: gt`All tasks`, matches: () => true },
    { key: "selectable", label: gt`Available to run`, matches: isAsanaLocalRunnable },
    {
      key: "model",
      label: gt`Model estimates`,
      matches: (task: AsanaAutoRunTask) => Boolean(task.explanation),
    },
    {
      key: "conflict",
      label: gt`Task ID conflicts`,
      matches: (task: AsanaAutoRunTask) => Boolean(task.titleKey),
    },
    {
      key: "work",
      label: gt`Existing work`,
      matches: (task: AsanaAutoRunTask) => Boolean(task.work && task.work !== "unchecked"),
    },
    {
      key: "overrides",
      label: gt`Manual overrides`,
      matches: (task: AsanaAutoRunTask) => Boolean(task.override),
    },
    {
      key: "incomplete",
      label: gt`Incomplete checks`,
      matches: (task: AsanaAutoRunTask) =>
        task.work === "unchecked" || task.assessment?.reason === "modelFailed",
    },
  ];
  const view = views.find((item) => item.key === detailFilter) ?? views[0]!;
  const tasks = results.filter(
    (task) =>
      (!filter || task.projectGid === filter) &&
      view.matches(task) &&
      (!term ||
        [task.name, task.key, task.titleKey].some((value) => value?.toLowerCase().includes(term))),
  );
  const groups = [
    { key: "candidate", label: gt`Low risk`, color: "success" },
    { key: "review", label: gt`Needs review`, color: "warning" },
    { key: "manual", label: gt`Manual only`, color: "secondary" },
    { key: "skipped", label: gt`Skipped`, color: "secondary" },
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
  const workLabels = {
    thread: gt`Matching T3 thread`,
    branch: gt`Matching branch`,
    commit: gt`Matching commit`,
    pullRequest: gt`Open pull request`,
    unchecked: labels.unchecked,
  };
  const levels = { low: gt`Low`, medium: gt`Medium`, high: gt`High`, unclear: gt`Unclear` };
  return (
    <>
      {!canStart ? (
        <p role="status" className="text-sm text-muted-foreground">
          <T>You can review tasks here. Local runs require permission.</T>
        </p>
      ) : null}
      {latest?.failure ? (
        <p
          className="rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm text-warning-foreground"
          role="alert"
        >
          {latest.failure === "rate-limited"
            ? gt`Asana rate limit reached. Try again later.`
            : gt`Scan failed. Check the Asana connection and retry.`}
        </p>
      ) : null}
      {changed ? (
        <p role="status" className="text-xs text-warning-foreground">
          <T>These results use the previous status filters. Scan again to apply your changes.</T>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3 border-y py-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {success ? (
            <>
              <span className="flex items-center gap-1.5">
                <CircleCheckIcon className="size-4 text-success" />
                {formatDateTimeTimestamp(new Date(success.finishedAt).toISOString(), format)}
              </span>
              <div>
                <span>{gt`${{ included: success.included }} of ${{ assigned: success.assigned }} assigned tasks included`}</span>
                {success.excludedStatuses?.length ? (
                  <details className="group mt-1">
                    <summary className="flex cursor-pointer list-none items-center gap-1 [&::-webkit-details-marker]:hidden">
                      <ChevronRightIcon className="size-3 group-open:rotate-90" />
                      {gt`${{ count: success.excludedByStatus ?? 0 }} excluded by status`}
                    </summary>
                    <p className="mt-1 max-w-xs">{success.excludedStatuses.join(", ")}</p>
                  </details>
                ) : null}
              </div>
            </>
          ) : (
            <span>
              {gt`Included projects`} · {config.projects.length}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Select value={detailFilter} onValueChange={(value) => setDetailFilter(value ?? "")}>
            <SelectTrigger size="sm" className="w-auto max-w-56" aria-label={gt`Filter by check`}>
              <SelectValue>{view.label}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {views.map((item) => (
                <SelectItem key={item.key} value={item.key}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Select value={filter} onValueChange={(value) => setFilter(value ?? "")}>
            <SelectTrigger size="sm" className="w-auto max-w-60" aria-label={gt`Filter by project`}>
              <SelectValue>{mappings.get(filter)?.name ?? gt`All projects`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="">{gt`All projects`}</SelectItem>
              {config.projects.map((item) => (
                <SelectItem key={item.gid} value={item.gid}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>
      {success ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm font-medium">
            {gt`All tasks`} · {tasks.length}
          </span>
          <div className="w-full sm:w-56">
            <Input
              type="search"
              size="sm"
              value={search}
              onChange={(e) => setSearch(e.currentTarget.value)}
              placeholder={gt`Search by title or task ID`}
              aria-label={gt`Search by title or task ID`}
            />
          </div>
        </div>
      ) : null}
      {canStart && success && (eligible.length || picked.length) ? (
        <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Button
              size="sm"
              variant={detailFilter === "selectable" ? "secondary" : "ghost"}
              onClick={() => setDetailFilter(detailFilter === "selectable" ? "" : "selectable")}
            >
              <T>Available to run</T> · {eligible.length}
            </Button>
            <span role="status" className="text-muted-foreground">
              {limit
                ? gt`${{ count: selected.length }} of ${{ limit }} selected`
                : gt`All local run slots are in use.`}
            </span>
            {picked.length ? (
              <InlineButton onClick={() => setPicked([])}>
                <T>Clear</T>
              </InlineButton>
            ) : null}
          </div>
          <LocalRunSelection
            briefs={briefs}
            setBriefs={setBriefs}
            environmentId={environmentId}
            config={config}
            scanAt={success.finishedAt}
            projects={projects}
            tasks={selected}
            disabled={locked || selected.length > limit}
            onStarted={() => {
              setPicked([]);
              setBriefs({});
              navigate({ tab: "local" });
            }}
          />
        </div>
      ) : null}
      {!tasks.length ? (
        <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
          <ScanSearchIcon className="size-6" />
          {state.startedAt !== null ? (
            <Skeleton className="h-2 w-32" />
          ) : success ? (
            <>
              <T>No matching Asana tasks</T>
              {filter || detailFilter || search ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setFilter("");
                    setDetailFilter("");
                    setSearch("");
                  }}
                >
                  <T>Clear filters</T>
                </Button>
              ) : null}
            </>
          ) : (
            <T>Run a scan to preview task decisions.</T>
          )}
        </div>
      ) : null}
      {groups.map((group) => {
        const rows = tasks
          .filter((task) => task.decision === group.key)
          .sort((a, b) => Number(isAsanaLocalRunnable(b)) - Number(isAsanaLocalRunnable(a)));
        if (!rows.length) return null;
        return (
          <section key={group.key}>
            <h3 className="mb-2 flex items-center gap-2 text-sm font-medium">
              {group.label}
              <Badge variant={group.color}>{rows.length}</Badge>
            </h3>
            <div className="divide-y rounded-xl border bg-card px-3">
              {rows.map((task) => {
                const mapping = mappings.get(task.projectGid);
                const reason =
                  task.reason === "existing" && task.work
                    ? workLabels[task.work]
                    : labels[task.reason];
                const title = asanaTaskDisplayTitle({ name: task.name, customId: task.key });
                return (
                  <div key={task.gid} className="flex items-start gap-3">
                    {canStart && isAsanaLocalRunnable(task) ? (
                      <div className="flex h-[4.25rem] shrink-0 items-center">
                        <Checkbox
                          variant="contrast"
                          aria-label={gt`Select ${{ task: task.key }}`}
                          checked={picked.includes(task.gid)}
                          disabled={
                            locked || (!picked.includes(task.gid) && selected.length >= limit)
                          }
                          onCheckedChange={(checked) =>
                            setPicked((previous) =>
                              checked
                                ? [...previous, task.gid]
                                : previous.filter((gid) => gid !== task.gid),
                            )
                          }
                        />
                      </div>
                    ) : (
                      <div className="flex h-[4.25rem] shrink-0 items-center">
                        <LockKeyholeIcon
                          aria-hidden="true"
                          className="size-4 text-muted-foreground"
                        />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <details className="group">
                        <summary className="flex cursor-pointer list-none items-center gap-3 rounded-sm py-3 pr-1 hover:bg-accent/50 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                          <div className="min-w-0 flex-1">
                            <div className="wrap-anywhere text-sm font-medium group-not-open:truncate">
                              {title}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                              {task.key ? <code>{task.key}</code> : null}
                              {task.titleKey ? (
                                <Badge variant="warning">
                                  {labels.keyConflict} · {task.titleKey}
                                </Badge>
                              ) : null}
                              <span className="truncate">{mapping?.name}</span>
                              {task.status ? (
                                <span className="truncate">· {task.status}</span>
                              ) : null}
                              {isAsanaLocalRunnable(task) && asanaNeedsBrief(task) ? (
                                <Badge variant="outline">
                                  <T>Brief required</T>
                                </Badge>
                              ) : null}
                              {task.override ? (
                                <Badge variant="info">{labels.override}</Badge>
                              ) : null}
                            </div>
                            <p className="mt-1 text-xs text-muted-foreground sm:hidden">{reason}</p>
                          </div>
                          <span className="hidden max-w-60 text-end text-xs text-muted-foreground sm:block">
                            {reason}
                          </span>
                          <div className="flex w-20 shrink-0 justify-end">
                            {!task.assessment && task.complexity === "unclear" ? (
                              <span className="text-right text-xs text-muted-foreground">{gt`Not scored`}</span>
                            ) : (
                              <Badge
                                variant={
                                  task.complexity === "low"
                                    ? "success"
                                    : task.complexity === "medium"
                                      ? "warning"
                                      : task.complexity === "high"
                                        ? "error"
                                        : "secondary"
                                }
                              >
                                {levels[task.complexity]}
                              </Badge>
                            )}
                          </div>
                          <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-90" />
                        </summary>
                        {task.assessment ? (
                          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-md bg-muted/50 px-3 py-2.5 text-xs">
                            <div className="min-w-40 flex-1 space-y-1">
                              <p className="font-medium">
                                {labels[task.assessment.reason]} ·{" "}
                                {levels[task.assessment.complexity]}
                              </p>
                              {task.explanation ? (
                                <p className="wrap-anywhere text-muted-foreground">
                                  {task.explanation}
                                </p>
                              ) : null}
                              {!isAsanaLocalRunnable(task) &&
                              task.assessment.complexity === "high" ? (
                                <p>
                                  <T>
                                    A complexity override cannot make a high-risk task eligible.
                                  </T>
                                </p>
                              ) : null}
                              {task.work === "unchecked" && task.reason !== "unchecked" ? (
                                <p>{labels.unchecked}</p>
                              ) : null}
                            </div>
                            {success && onOverride ? (
                              <Select
                                value={task.override ?? ""}
                                disabled={locked}
                                onValueChange={(value) => {
                                  if (value === null || value === (task.override ?? "")) return;
                                  void onOverride({
                                    userGid: config.userGid,
                                    workspaceGid: config.workspaceGid,
                                    scanAt: success.finishedAt,
                                    gid: task.gid,
                                    modifiedAt: task.modifiedAt,
                                    previous: task.override ?? null,
                                    complexity: value === "" ? null : (value as AsanaComplexity),
                                  });
                                }}
                              >
                                <SelectTrigger
                                  size="sm"
                                  className="w-auto min-w-36"
                                  aria-label={gt`Override complexity`}
                                >
                                  <SelectValue>
                                    {task.override ? levels[task.override] : gt`Use estimate`}
                                  </SelectValue>
                                </SelectTrigger>
                                <SelectPopup>
                                  <SelectItem value="">{gt`Use estimate`}</SelectItem>
                                  {(["low", "medium", "high", "unclear"] as const).map((level) => (
                                    <SelectItem key={level} value={level}>
                                      {levels[level]}
                                    </SelectItem>
                                  ))}
                                </SelectPopup>
                              </Select>
                            ) : null}
                          </div>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-3 pb-3 text-xs text-muted-foreground">
                          <span className="flex items-center gap-1">
                            <FolderGit2Icon className="size-3.5" />
                            {(mapping && projectNames.get(mapping.projectId)) ||
                              gt`Project unavailable`}
                          </span>
                          {task.branch ? (
                            <code className="flex items-center gap-1 break-all">
                              <GitBranchIcon className="size-3.5 shrink-0" />
                              {task.branch}
                            </code>
                          ) : null}
                          <InlineButton
                            render={
                              <a
                                href={`https://app.asana.com/0/${encodeURIComponent(task.projectGid)}/${encodeURIComponent(task.gid)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                              />
                            }
                          >
                            <T>Open in Asana</T>
                            <ArrowUpRightIcon className="size-3.5" />
                          </InlineButton>
                        </div>
                      </details>
                      {picked.includes(task.gid) && canStart && isAsanaLocalRunnable(task) ? (
                        <label className="grid gap-1.5 pb-3 text-xs">
                          {asanaNeedsBrief(task)
                            ? gt`Clarify the scope to continue`
                            : gt`Instructions (optional)`}
                          <Textarea
                            size="sm"
                            rows={2}
                            maxLength={2000}
                            required={asanaNeedsBrief(task)}
                            placeholder={gt`Describe the change and how to verify it.`}
                            value={briefs[task.gid] ?? ""}
                            onChange={(event) =>
                              setBriefs({ ...briefs, [task.gid]: event.currentTarget.value })
                            }
                          />
                        </label>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
      <ScanHistory state={state} />
    </>
  );
}
