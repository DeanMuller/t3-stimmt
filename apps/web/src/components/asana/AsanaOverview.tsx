import {
  type AsanaAutoRunState,
  type AsanaBatch,
  type AsanaLocalRun,
  isAsanaBatchActive,
  isAsanaLocalActive,
  asanaNeedsBrief,
  isAsanaLocalRunnable,
} from "@t3tools/contracts";
import { asanaTaskDisplayTitle } from "@t3tools/client-runtime/asana-quick-run";
import { T, useGT } from "gt-react";
import {
  HistoryIcon,
  ActivityIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  CloudUploadIcon,
  GitBranchIcon,
  LayersIcon,
  LayoutDashboardIcon,
  ListChecksIcon,
  MonitorCheckIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { useId, useState, type ReactNode } from "react";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDateTimeTimestamp } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { useDeploymentLabels } from "./AsanaDeployment";

export type AsanaView = {
  tab: "overview" | "triage" | "local" | "batches" | "staging" | "delivery";
  id?: string;
  taskId?: string;
  submitted?: {
    mode: AsanaBatch["mode"];
    threadIds: readonly string[];
    previous: readonly string[];
  };
};
export type NavigateAutoRun = (view: AsanaView) => void;

export function AutoRunNavigation({
  view,
  navigate,
}: {
  view: AsanaView;
  navigate: NavigateAutoRun;
}) {
  const gt = useGT();
  const tabs = [
    ["overview", gt`Overview`, LayoutDashboardIcon],
    ["triage", gt`Triage`, ListChecksIcon],
    ["local", gt`Local runs`, GitBranchIcon],
    ["batches", gt`Batches`, LayersIcon],
    ["staging", gt`Staging`, CloudUploadIcon],
    ["delivery", gt`Delivery`, PullRequestGlyph.pullRequest],
  ] as const;
  return (
    <nav
      aria-label={gt`Auto-run`}
      className="grid min-w-0 grid-cols-3 gap-1 rounded-lg bg-muted p-1 @2xl:grid-cols-6 @5xl:sticky @5xl:top-2 @5xl:flex @5xl:flex-col @5xl:self-start @5xl:bg-transparent @5xl:p-0"
    >
      {tabs.map(([tab, title, Icon]) => (
        <button
          type="button"
          className="flex min-h-8 min-w-0 items-center justify-center gap-2 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-ring aria-[current=page]:bg-background aria-[current=page]:text-foreground aria-[current=page]:shadow-xs aria-[current=page]:font-medium pointer-coarse:min-h-11 @5xl:justify-start @5xl:text-sm @5xl:aria-[current=page]:bg-accent"
          key={tab}
          aria-current={tab === view.tab ? "page" : undefined}
          onClick={() => navigate({ tab })}
        >
          <Icon className="hidden size-4 shrink-0 @5xl:block" />
          <span className="wrap-anywhere">{title}</span>
        </button>
      ))}
    </nav>
  );
}

export function scanTasks(state: AsanaAutoRunState, runs: readonly AsanaLocalRun[]) {
  const last = state.history.find((s) => s.failure === null);
  const launched = new Set(
    runs
      .filter((r) => isAsanaLocalActive(r) || (r.runId && r.startedAt >= (last?.finishedAt ?? 0)))
      .map((r) => r.gid),
  );
  return state.tasks.map((task) =>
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

export function reportView(batch: AsanaBatch): AsanaView {
  return {
    tab: batch.deployment?.verifiedAt ? "delivery" : batch.deployment ? "staging" : "batches",
    id: batch.id,
  };
}
export function batchWarning(batch: AsanaBatch) {
  return batch.tasks.some(
    (task) =>
      task.evidence?.flow?.differentLock ||
      task.evidence?.flow?.missingImages ||
      task.stagingEvidence?.flow?.missingImages,
  );
}

function BatchProgress({
  batch,
  project,
  navigate,
}: {
  batch: AsanaBatch;
  project: string;
  navigate: NavigateAutoRun;
}) {
  const gt = useGT();
  const patternId = useId();
  const [map, setMap] = useState(true);
  const stage = batch.deployment;
  const labels = useDeploymentLabels();
  const rows = batch.tasks;
  const passed = rows.filter((t) =>
    stage
      ? t.stagingEvidence?.revision && t.stagingEvidence.revision === stage.commit
      : t.status === "passed",
  ).length;
  const open = () => navigate(reportView(batch));
  const height = rows.length * 52;
  const center = height / 2;
  const ok = batch.status === "passed";
  const pending = isAsanaBatchActive(batch);
  const onSite =
    !!stage?.verifiedAt || stage?.status === "checking" || stage?.problem === "functional";
  const checks = rows.map((task) => {
    const failure =
      !!task.stagingFailure || (!stage && ["failed", "conflict", "changed"].includes(task.status));
    const success = stage
      ? !!task.stagingEvidence && task.stagingEvidence.revision === stage.commit
      : task.status === "passed";
    const label = failure
      ? gt`Failed`
      : success
        ? gt`Passed`
        : pending
          ? gt`Pending`
          : gt`Not verified`;
    const Icon = failure ? CircleAlertIcon : success ? CircleCheckIcon : ClockIcon;
    return { task, label, Icon, success, failure };
  });
  const list = !map || rows.length > 4;
  return (
    <section className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold">
          <T>Batch progress</T>
        </h3>
        {rows.length <= 4 ? (
          <ToggleGroup
            aria-label={gt`Batch progress`}
            value={[map ? "map" : "list"]}
            onValueChange={([v]) => {
              if (v) setMap(v === "map");
            }}
          >
            <ToggleGroupItem value="map">
              <T>Map</T>
            </ToggleGroupItem>
            <ToggleGroupItem value="list">
              <T>List</T>
            </ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        <span className="ms-auto truncate text-xs text-muted-foreground">
          {project} · {batch.stagingBranch}
        </span>
      </div>
      <div className="divide-y overflow-hidden rounded-xl border bg-card">
        {list ? (
          <div className="divide-y">
            {checks.map(({ task, label, Icon, success, failure }) => (
              <button
                key={task.threadId}
                type="button"
                onClick={() => navigate({ ...reportView(batch), taskId: task.threadId })}
                className="flex w-full items-center gap-2 px-4 py-3 text-start text-sm hover:bg-muted focus-visible:outline-ring"
              >
                <code className="text-xs">{task.key}</code>
                <span className="min-w-0 flex-1 truncate">
                  {asanaTaskDisplayTitle({ name: task.name, customId: task.key }, task.key)}
                </span>
                <Icon
                  className={
                    success
                      ? "size-4 text-success"
                      : failure
                        ? "size-4 text-warning-foreground"
                        : "size-4 text-muted-foreground"
                  }
                />
                {label}
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
              </button>
            ))}
          </div>
        ) : (
          <div className="relative py-3">
            <svg
              className="pointer-events-none absolute inset-0 size-full text-border"
              aria-hidden="true"
            >
              <defs>
                <pattern id={patternId} width="16" height="16" patternUnits="userSpaceOnUse">
                  <circle cx="2" cy="2" r="1" fill="currentColor" />
                </pattern>
              </defs>
              <rect width="100%" height="100%" fill={`url(#${patternId})`} />
            </svg>
            <div className="grid grid-cols-4 items-end text-center text-xs text-muted-foreground">
              <span>
                <T>Worktrees</T>
              </span>
              <span>
                <T>Local batch</T>
              </span>
              <span>
                <T>Staging</T>
              </span>
              <span>{stage ? gt`Site checks` : gt`Local checks`}</span>
            </div>
            <div className="relative mt-1 grid grid-cols-4 items-center justify-items-center">
              <svg
                className="pointer-events-none absolute inset-0 size-full"
                viewBox={`0 0 800 ${height}`}
                preserveAspectRatio="none"
                fill="none"
                aria-hidden="true"
              >
                {checks.map(({ task, success, failure }, i) => {
                  const y = i * 52 + 26;
                  return (
                    <g key={task.threadId}>
                      <path
                        d={`M100 ${y} H170 C230 ${y} 210 ${center} 270 ${center} H300`}
                        stroke="currentColor"
                        className={ok ? "text-success" : "text-muted-foreground/60"}
                        strokeWidth="1.5"
                        vectorEffect="non-scaling-stroke"
                      />
                      <path
                        d={`M500 ${center} H530 C590 ${center} 570 ${y} 630 ${y} H700`}
                        stroke="currentColor"
                        strokeDasharray={success ? undefined : "4 4"}
                        className={
                          success
                            ? "text-success"
                            : failure
                              ? "text-warning-foreground"
                              : "text-muted-foreground/60"
                        }
                        strokeWidth="1.5"
                        vectorEffect="non-scaling-stroke"
                      />
                    </g>
                  );
                })}
                <path
                  d={`M300 ${center} H500`}
                  stroke="currentColor"
                  className={onSite ? "text-success" : "text-muted-foreground/60"}
                  strokeDasharray={onSite ? undefined : "4 4"}
                  strokeWidth="1.5"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
              <div className="relative w-full">
                {rows.map((t) => (
                  <div className="flex h-[52px] items-center justify-center px-1" key={t.threadId}>
                    <button
                      className="flex min-h-8 min-w-0 items-center gap-1.5 rounded-lg border border-input bg-card px-2 text-xs hover:bg-popover focus-visible:outline-ring"
                      aria-label={t.key + " · " + t.branch}
                      type="button"
                      onClick={() => navigate({ tab: "local", id: t.threadId })}
                    >
                      <GitBranchIcon className="hidden size-3.5 shrink-0 text-muted-foreground @xl:block" />
                      <code className="truncate">{t.key}</code>
                    </button>
                  </div>
                ))}
              </div>
              {(
                [
                  [
                    "local",
                    LayersIcon,
                    ok ? gt`Passed` : pending ? gt`Testing locally` : gt`Check required`,
                    ok,
                  ],
                  [
                    "staging",
                    CloudUploadIcon,
                    stage ? labels[stage.status] : gt`Not deployed`,
                    !!stage?.verifiedAt,
                  ],
                ] as const
              ).map(([step, Icon, text, done]) => (
                <button
                  type="button"
                  key={step}
                  aria-label={text}
                  onClick={() =>
                    navigate({
                      tab: step === "staging" && ok ? "staging" : "batches",
                      id: batch.id,
                    })
                  }
                  className="relative flex min-h-9 max-w-[94%] items-center justify-center gap-2 rounded-lg border border-input bg-popover px-3 py-1 text-xs shadow-xs hover:border-muted-foreground focus-visible:outline-ring"
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="hidden min-w-0 wrap-anywhere @xl:block">{text}</span>
                  {done ? (
                    <span className="absolute -bottom-1 right-2 size-2 rounded-full bg-success ring-2 ring-card" />
                  ) : null}
                </button>
              ))}
              <div className="relative w-full">
                {checks.map(({ task, Icon, success, failure, label }) => (
                  <div
                    className="flex h-[52px] items-center justify-center px-1"
                    key={task.threadId}
                  >
                    <button
                      type="button"
                      onClick={() => navigate({ ...reportView(batch), taskId: task.threadId })}
                      aria-label={task.key + " · " + label}
                      className="flex min-h-8 min-w-0 items-center gap-1 rounded-lg border border-input bg-card px-1.5 text-xs hover:bg-popover focus-visible:outline-ring"
                    >
                      <Icon
                        className={
                          success
                            ? "size-3.5 shrink-0 text-success"
                            : failure
                              ? "size-3.5 shrink-0 text-warning-foreground"
                              : "size-3.5 shrink-0 text-muted-foreground"
                        }
                      />
                      <code className="truncate">{task.key}</code>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-success" />
            {gt`${{ count: rows.length }} approved`}
          </span>
          <span aria-live="polite">
            {stage
              ? gt`${{ passed }} of ${{ total: rows.length }} verified on staging`
              : gt`${{ passed }} of ${{ total: rows.length }} passed locally`}
          </span>
          <span className="ms-auto">
            <InlineButton tone="muted" touchTarget="padded" onClick={open}>
              <T>View report</T>
              <ChevronRightIcon className="size-3.5" />
            </InlineButton>
          </span>
        </div>
      </div>
    </section>
  );
}

export function AsanaOverview({
  state,
  runs,
  batches,
  project,
  navigate,
  controls,
  schedule,
  workspace,
}: {
  state: AsanaAutoRunState;
  runs: readonly AsanaLocalRun[];
  batches: readonly AsanaBatch[];
  project: (id: string) => string;
  navigate: NavigateAutoRun;
  controls: ReactNode;
  schedule: ReactNode;
  workspace: string;
}) {
  const gt = useGT();
  const format = useClientSettings((s) => s.timestampFormat);
  const latest = state.history[0];
  const available = scanTasks(state, runs).filter(isAsanaLocalRunnable);
  const needsBrief = available.filter(asanaNeedsBrief).length;
  const current = batches.filter(
    (b, i) =>
      b.mode === "test" &&
      !batches
        .slice(0, i)
        .some(
          (newer) =>
            newer.mode === "test" &&
            newer.projectId === b.projectId &&
            newer.stagingBranch === b.stagingBranch,
        ),
  );
  const featured = current.find(isAsanaBatchActive) ?? current[0];
  const activeReports = batches.filter((b) => isAsanaBatchActive(b) && b !== featured);
  const attention = batches.filter(
    (b) =>
      !isAsanaBatchActive(b) &&
      ((current.includes(b) &&
        (b.status === "blocked" ||
          b.deployment?.status === "blocked" ||
          b.deployment?.status === "stopped")) ||
        (b.deployment?.verifiedAt && b.tasks.some((t) => !t.prNumber))),
  );
  const review = runs.filter(
    (r) => r.status === "review" || r.status === "blocked" || r.status === "failed",
  );
  const active = runs.filter(isAsanaLocalActive);
  const approved = runs.filter(
    (r) =>
      r.site &&
      r.status === "approved" &&
      !batches.some(
        (b) =>
          b.mode === "test" &&
          b.status !== "stopped" &&
          b.tasks.some((t) => t.threadId === r.threadId && t.approvedAt === r.updatedAt),
      ),
  );
  const waiting = attention.length + review.length + Number(approved.length > 0);
  const completed = batches.filter((b) => b.deployment?.verifiedAt);
  return (
    <>
      {waiting ? (
        <section className="space-y-2.5">
          <h3 className="flex items-center gap-2 text-base font-semibold">
            <T>Needs attention</T>
            <Badge variant="secondary">{waiting}</Badge>
          </h3>
          <div className="divide-y rounded-xl border bg-card">
            {attention.map((b, i) => {
              const failed = b.tasks.find(
                (t) => t.stagingFailure || t.status === "failed" || t.status === "conflict",
              );
              const deliver = !!b.deployment?.verifiedAt;
              return (
                <div key={b.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  {deliver ? (
                    <PullRequestGlyph.pullRequest className="size-4 text-muted-foreground" />
                  ) : (
                    <CircleAlertIcon className="size-4 text-warning-foreground" />
                  )}
                  <div className="min-w-36 flex-1 text-sm">
                    <p className="wrap-anywhere font-medium">
                      {failed
                        ? failed.key +
                          " · " +
                          asanaTaskDisplayTitle(
                            { name: failed.name, customId: failed.key },
                            failed.key,
                          )
                        : project(b.projectId) + " · " + b.tasks.map((t) => t.key).join(", ")}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {failed ? project(b.projectId) + " · " : null}
                      {deliver
                        ? gt`Review drafts and pull requests`
                        : failed?.stagingFailure
                          ? failed.stagingFailure.device === "mobile"
                            ? gt`Mobile check failed on staging`
                            : gt`Desktop check failed on staging`
                          : b.deployment?.status === "stopped"
                            ? gt`Verification stopped`
                            : gt`Check required`}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant={i === 0 ? "default" : "outline"}
                    onClick={() => navigate(reportView(b))}
                  >
                    {deliver ? gt`Review delivery` : failed ? gt`Review failure` : gt`View report`}
                  </Button>
                </div>
              );
            })}
            {review.map((r, i) => (
              <div key={r.threadId} className="flex flex-wrap items-center gap-3 px-4 py-3">
                {r.status === "review" ? (
                  <MonitorCheckIcon className="size-4 text-success" />
                ) : (
                  <CircleAlertIcon className="size-4 text-warning-foreground" />
                )}
                <div className="min-w-36 flex-1 text-sm">
                  <p className="wrap-anywhere font-medium">
                    {r.key} · {asanaTaskDisplayTitle({ name: r.name, customId: r.key }, r.key)}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {project(r.projectId)} ·{" "}
                    {r.status === "review"
                      ? gt`Local checks passed, awaiting approval`
                      : gt`Check required`}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant={!attention.length && !i ? "default" : "outline"}
                  onClick={() => navigate({ tab: "local", id: r.threadId })}
                >
                  {r.status === "review" ? gt`Review changes` : gt`View run`}
                </Button>
              </div>
            ))}
            {approved.length ? (
              <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                <LayersIcon className="size-4 text-muted-foreground" />
                <div className="min-w-36 flex-1 text-sm">
                  <p className="font-medium">{gt`${{ count: approved.length }} approved`}</p>
                  <p className="mt-1 truncate text-xs text-muted-foreground">
                    {approved.map((r) => r.key).join(", ")}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant={waiting === 1 ? "default" : "outline"}
                  onClick={() => navigate({ tab: "batches" })}
                >
                  <T>Review batch</T>
                </Button>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}
      {active.length || activeReports.length ? (
        <section className="space-y-2">
          <h3 className="flex items-center gap-2 text-base font-semibold">
            <ActivityIcon className="size-4" />
            <T>Running</T>
            <Badge variant="secondary">{active.length + activeReports.length}</Badge>
          </h3>
          <div className="divide-y rounded-xl border bg-card">
            {activeReports.map((b) => (
              <button
                type="button"
                className="flex w-full items-center gap-3 px-4 py-3 text-start text-sm hover:bg-muted"
                key={b.id}
                onClick={() => navigate(reportView(b))}
              >
                <span className="min-w-0 flex-1 truncate">
                  {project(b.projectId)} · {b.tasks.map((t) => t.key).join(", ")}
                </span>
                <Badge variant="info">
                  {b.mode === "check" ? gt`Conflict check` : gt`Running`}
                </Badge>
                <ChevronRightIcon className="size-4" />
              </button>
            ))}
            {active.map((r) => (
              <button
                key={r.threadId}
                type="button"
                onClick={() => navigate({ tab: "local", id: r.threadId })}
                className="flex w-full items-center gap-3 px-4 py-3 text-start text-sm hover:bg-muted"
              >
                <span className="min-w-0 flex-1 truncate">
                  {r.key} · {r.name}
                </span>
                <Badge variant="info">
                  {r.status === "preparing"
                    ? gt`Preparing worktree`
                    : r.status === "verifying"
                      ? gt`Verifying locally`
                      : gt`Running`}
                </Badge>
                <ChevronRightIcon className="size-4" />
              </button>
            ))}
          </div>
        </section>
      ) : null}
      {featured ? (
        <BatchProgress
          key={featured.id}
          batch={featured}
          project={project(featured.projectId)}
          navigate={navigate}
        />
      ) : null}
      {state.config?.projects.length ? (
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-semibold">
              <T>Assigned tasks</T>
            </h3>
            {controls}
          </div>
          <div className="divide-y rounded-xl border bg-card text-sm">
            <div className="flex items-center gap-3 px-4 py-3">
              <ClockIcon className="size-4 shrink-0 text-muted-foreground" />
              <div>
                <div className="font-medium">{schedule}</div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {workspace} · <T>Included projects</T> · {state.config?.projects.length} ·{" "}
                  <T>Excluded statuses</T> · {state.config?.excludedStatuses?.length ?? 0}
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
                {latest ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {formatDateTimeTimestamp(new Date(latest.finishedAt).toISOString(), format)} ·{" "}
                    {latest.failure
                      ? latest.failure === "rate-limited"
                        ? gt`Asana rate limit reached. Try again later.`
                        : gt`Check the Asana connection and retry.`
                      : gt`${{ count: latest.assigned }} assigned`}
                    {!latest.failure && needsBrief
                      ? " · " + gt`Brief required` + " · " + needsBrief
                      : null}
                  </p>
                ) : null}
              </div>
              {latest ? (
                <Button size="sm" variant="outline" onClick={() => navigate({ tab: "triage" })}>
                  <T>Review tasks</T>
                  <ChevronRightIcon />
                </Button>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}
      {completed.length || state.history.length ? (
        <section className="space-y-2.5">
          <h3 className="text-base font-semibold">
            <T>History</T>
          </h3>
          <div className="divide-y rounded-xl border bg-card text-sm">
            {completed.length ? (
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
                    <span className="text-xs text-muted-foreground">{gt`${{ open: b.tasks.filter((t) => t.prNumber).length }} of ${{ total: b.tasks.length }} PRs open`}</span>
                    <ChevronRightIcon className="size-4" />
                  </button>
                ))}
              </details>
            ) : null}
            <ScanHistory state={state} />
          </div>
        </section>
      ) : null}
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

export function ScanHistory({ state }: { state: AsanaAutoRunState }) {
  const gt = useGT();
  const format = useClientSettings((s) => s.timestampFormat);
  return (
    <>
      {" "}
      {state.history.length ? (
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
            <HistoryIcon className="size-4 text-muted-foreground" />
            <T>Scan history</T>
            <Badge variant="secondary">{state.history.length}</Badge>
            <ChevronRightIcon className="ml-auto size-4 group-open:rotate-90" />
          </summary>
          <div className="divide-y">
            {state.history.map((run) => (
              <div
                key={run.startedAt}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-muted-foreground"
              >
                <span>
                  {formatDateTimeTimestamp(new Date(run.finishedAt).toISOString(), format)}
                </span>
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
      ) : null}
    </>
  );
}
