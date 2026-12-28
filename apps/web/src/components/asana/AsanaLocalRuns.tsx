import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isReasoningControl } from "@t3tools/client-runtime/model-traits";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  ASANA_LOCAL_LIMIT,
  asanaNeedsBrief,
  asanaRunModel,
  isAsanaBranchName,
  isAsanaLocalActive,
  isAsanaSitePath,
  type AsanaAutoRunConfig,
  type AsanaAutoRunTask,
  type AsanaLocalAction,
  type AsanaLocalRun,
  type AsanaLocalStart,
  type AsanaSiteCheck,
} from "@t3tools/contracts/asana";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { getProviderOptionCurrentLabel, getProviderOptionDescriptors } from "@t3tools/shared/model";
import { Link } from "@tanstack/react-router";
import * as Equal from "effect/Equal";
import { T, useGT } from "gt-react";
import {
  ActivityIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronRightIcon,
  GitBranchIcon,
  ImagesIcon,
  MonitorCheckIcon,
  PlayIcon,
  SquareIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { useClientSettings, useMergedSettings } from "~/hooks/useSettings";
import { getAppModelOptionsForInstance } from "~/modelSelection";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { getProviderModelCapabilities } from "~/providerModels";
import { asanaEnvironment } from "~/state/asana";
import { useQuietThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatShortTimestamp } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import {
  AsanaSiteOptions,
  AutoRunError,
  AutoRunGroup,
  BriefField,
  hasAvailableModel,
  taskTitle,
  useAsanaCommandError,
  useAutoRun,
  useAutoRunLabels,
} from "./asanaAutoRunUi";
import { resolveAsanaDefaultModelSelection } from "./useAsanaQuickRun";

interface SelectionProps {
  briefs: Record<string, string>;
  setBriefs: (v: Record<string, string>) => void;
  config: AsanaAutoRunConfig;
  projects: ReadonlyArray<EnvironmentProject>;
  tasks: ReadonlyArray<AsanaAutoRunTask>;
  scanAt: number;
  disabled: boolean;
  onStarted: () => void;
}

const taskSig = (t: AsanaAutoRunTask) => [
  t.gid,
  t.modifiedAt,
  t.key,
  t.name,
  t.status,
  t.branch,
  t.projectGid,
  t.complexity,
  t.commit,
  t.feedback,
  asanaNeedsBrief(t),
];

export function LocalRunSelection(props: SelectionProps) {
  const [review, setReview] = useState<Pick<SelectionProps, "tasks" | "config"> | null>(null);
  const changed = Boolean(
    review &&
    (!Equal.equals(review.config.projects, props.config.projects) ||
      !Equal.equals(review.config.modelsByComplexity, props.config.modelsByComplexity) ||
      !Equal.equals(review.tasks.map(taskSig), props.tasks.map(taskSig))),
  );
  return (
    <Dialog
      open={Boolean(review)}
      onOpenChange={(open) => setReview(open ? { tasks: props.tasks, config: props.config } : null)}
    >
      <DialogTrigger render={<Button size="sm" disabled={props.disabled || !props.tasks.length} />}>
        <T>Review selection</T>
        <ChevronRightIcon />
      </DialogTrigger>
      {review && (
        <LaunchDialog
          {...props}
          {...review}
          changed={changed}
          onRefresh={
            props.tasks.length
              ? () => setReview({ tasks: props.tasks, config: props.config })
              : undefined
          }
          onStarted={() => {
            setReview(null);
            props.onStarted();
          }}
        />
      )}
    </Dialog>
  );
}

function LaunchDialog(
  p: SelectionProps & { changed: boolean; onRefresh: (() => void) | undefined },
) {
  const gt = useGT();
  const { environmentId } = useAutoRun();
  const { complexity: levels } = useAutoRunLabels();
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const serverSettings =
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId)) ?? DEFAULT_SERVER_SETTINGS;
  const settings = useMergedSettings(serverSettings);
  const start = useAtomCommand(asanaEnvironment.startLocal, { reportFailure: false });
  const { busy, error, setError, run: runStart } = useAsanaCommandError();
  const [bases, setBases] = useState<Record<string, string>>({});
  const [sites, setSites] = useState<Record<string, AsanaSiteCheck | undefined>>({});

  const configByGid = new Map(p.config.projects.map((c) => [c.gid, c]));
  const projectById = new Map(p.projects.map((c) => [c.id, c]));
  const items = p.tasks.map((task) => {
    const mapping = configByGid.get(task.projectGid);
    const project = (mapping ? projectById.get(mapping.projectId) : undefined) ?? null;
    const site = Object.hasOwn(sites, task.gid) ? sites[task.gid] : mapping?.site;
    const override = asanaRunModel(p.config, task.complexity);
    const sel =
      override ?? resolveAsanaDefaultModelSelection({ project, providers, serverSettings });
    const prov = providerInstanceEntriesFor(providers, serverSettings, project?.id ?? null).find(
      (e) => e.instanceId === sel?.instanceId,
    );
    const modelSelection =
      override &&
      !hasAvailableModel(
        prov,
        prov
          ? getAppModelOptionsForInstance(settings, prov, override.model, {
              keepHiddenSelection: true,
            })
          : undefined,
        override.model,
      )
        ? null
        : sel;
    const effort =
      modelSelection && prov
        ? getProviderOptionCurrentLabel(
            getProviderOptionDescriptors({
              caps: getProviderModelCapabilities(
                prov.models,
                modelSelection.model,
                prov.driverKind,
              ),
              selections: modelSelection.options,
            }).find(isReasoningControl),
            modelSelection,
          )
        : undefined;
    const fixedBase = Boolean(mapping?.staging);
    const baseRef = fixedBase ? "master" : (bases[task.gid] ?? "master");
    return {
      task,
      project,
      modelSelection,
      effort,
      baseRef,
      fixedBase,
      brief: p.briefs[task.gid] ?? "",
      site,
    };
  });

  const requests: AsanaLocalStart["tasks"] = items.flatMap(
    ({ task, project, modelSelection, baseRef, brief, site }) =>
      project &&
      modelSelection &&
      task.modifiedAt &&
      task.branch &&
      isAsanaBranchName(baseRef) &&
      (!site || isAsanaSitePath(site.path)) &&
      (!asanaNeedsBrief(task) || brief.trim())
        ? [
            {
              gid: task.gid,
              projectId: project.id,
              branch: task.branch,
              baseRef,
              brief,
              site,
              complexity: task.complexity,
              modifiedAt: task.modifiedAt,
              modelSelection,
            },
          ]
        : [],
  );
  const permitted = useAtomValue(
    asanaEnvironment.startLocal.permissionAtom(environmentId, { tasks: requests }),
  );
  const submit = async () => {
    const ok = await runStart(() =>
      start({
        environmentId,
        input: {
          userGid: p.config.userGid,
          workspaceGid: p.config.workspaceGid,
          scanAt: p.scanAt,
          tasks: requests,
        },
      }),
    );
    if (ok) p.onStarted();
  };
  return (
    <DialogPopup className="max-w-2xl">
      <DialogHeader>
        <DialogTitle>
          <T>Review selection</T> · {p.tasks.length}
        </DialogTitle>
        <DialogDescription>
          <T>
            Each task starts a supervised thread in a new worktree. Review local changes and
            Playwright screenshots before staging.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="divide-y">
          {items.map(
            ({ task, project, modelSelection, effort, baseRef, fixedBase, brief, site }) => (
              <div key={task.gid} className="space-y-3 py-4 first:pt-0 last:pb-0">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <code>{task.key}</code>
                    <Badge variant={task.complexity === "low" ? "success" : "warning"}>
                      {levels[task.complexity]}
                    </Badge>
                    <span className="truncate">{project?.title}</span>
                  </div>
                  <p className="wrap-anywhere text-sm font-medium">{taskTitle(task)}</p>
                  {task.feedback && (
                    <p className="wrap-anywhere border-s-2 ps-2 text-xs">
                      <span className="font-medium">{gt`Follow-up request`}</span> ·{" "}
                      {task.feedback.excerpt}
                    </p>
                  )}
                  {task.explanation && (
                    <p className="text-xs text-muted-foreground">{task.explanation}</p>
                  )}
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <label className="w-36 space-y-1 text-xs">
                    <T>Base branch</T>
                    <Input
                      size="sm"
                      maxLength={150}
                      value={baseRef}
                      readOnly={fixedBase}
                      aria-invalid={!isAsanaBranchName(baseRef)}
                      onChange={(e) => setBases({ ...bases, [task.gid]: e.currentTarget.value })}
                    />
                  </label>
                  <div className="min-w-40 flex-1 space-y-1 text-xs">
                    <T>New branch</T>
                    <code className="flex min-h-8 items-center gap-1 break-all rounded-md bg-muted px-2 py-1">
                      <GitBranchIcon className="size-3.5 shrink-0" />
                      {task.branch}
                    </code>
                  </div>
                </div>
                {fixedBase && (
                  <p className="text-xs text-muted-foreground">
                    <T>Staging requires a branch based on master.</T>
                  </p>
                )}
                <BriefField
                  task={task}
                  value={brief}
                  onChange={(v) => p.setBriefs({ ...p.briefs, [task.gid]: v })}
                />
                <AsanaSiteOptions
                  site={site}
                  onChange={(v) => setSites({ ...sites, [task.gid]: v })}
                />
                <p className="text-xs text-muted-foreground">
                  {modelSelection
                    ? `${modelSelection.instanceId} · ${modelSelection.model}${effort ? ` · ${effort}` : ""}`
                    : gt`Model unavailable`}
                </p>
              </div>
            ),
          )}
        </div>
        <p className="mt-4 text-xs text-muted-foreground">
          <T>Model usage charges may apply. No push, deployment, PR or Asana comment.</T>
        </p>
        {p.changed ? (
          <div role="alert" className="mt-2 space-y-2 text-sm text-warning-foreground">
            <p>
              <T>
                The selection changed. Review the latest tasks before starting. Your instructions
                are kept.
              </T>
            </p>
            {p.onRefresh && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setBases({});
                  setSites({});
                  setError(null);
                  p.onRefresh?.();
                }}
              >
                <T>Review latest tasks</T>
              </Button>
            )}
          </div>
        ) : error ? (
          <AutoRunError message={error} onDismiss={() => setError(null)} />
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" disabled={busy} />}>
          <T>Cancel</T>
        </DialogClose>
        <Button
          disabled={
            busy ||
            p.disabled ||
            p.changed ||
            !permitted ||
            !p.tasks.length ||
            requests.length !== p.tasks.length
          }
          onClick={() => void submit()}
        >
          <PlayIcon />
          {busy ? gt`Checking selection…` : gt`Run locally`}
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}

const RUN_BADGE = {
  preparing: "info",
  running: "info",
  verifying: "info",
  review: "success",
  approved: "success",
  failed: "error",
  blocked: "warning",
  stopped: "secondary",
} as const;

function RunBadge({ run, verified }: { run: AsanaLocalRun; verified: boolean }) {
  const gt = useGT();
  const labels = {
    preparing: gt`Preparing worktree`,
    running: gt`Running`,
    verifying: gt`Verifying locally`,
    review: gt`Ready for review`,
    approved: verified ? gt`Staging verified` : gt`Approved for batch`,
    failed: gt`Failed`,
    stopped: gt`Stopped`,
    blocked: gt`Check required`,
  };
  return <Badge variant={RUN_BADGE[run.status]}>{labels[run.status]}</Badge>;
}

export function LocalRunHistory({
  runs,
  verifiedApprovals,
  selected,
  onCheck,
}: {
  runs: ReadonlyArray<AsanaLocalRun>;
  verifiedApprovals: ReadonlySet<string>;
  selected: string | undefined;
  onCheck?: ((run: AsanaLocalRun) => void) | undefined;
}) {
  const gt = useGT();
  const { navigate, project } = useAutoRun();
  const format = useClientSettings((s) => s.timestampFormat);
  const verified = (r: AsanaLocalRun) =>
    r.status === "approved" &&
    (r.stagingVerified || verifiedApprovals.has(r.threadId + "\0" + r.updatedAt));
  const current = selected ? runs.find((run) => run.threadId === selected) : undefined;
  if (current)
    return (
      <RunDetail
        key={current.threadId}
        run={current}
        verified={verified(current)}
        onCheck={onCheck ? () => onCheck(current) : undefined}
      />
    );
  const review = [],
    active = [],
    problems = [],
    approved = [],
    previous = [];
  for (const run of runs) {
    if (isAsanaLocalActive(run)) active.push(run);
    else if (run.status === "review") review.push(run);
    else if (run.status === "failed" || run.status === "blocked") problems.push(run);
    else if (run.status === "approved" && !verified(run)) approved.push(run);
    else previous.push(run);
  }
  const groups = [
    [gt`Check required`, problems, false, "warning"],
    [gt`Ready for review`, review, false, "success"],
    [gt`In progress`, active, false],
    [gt`Approved for batch`, approved, true],
    [gt`Previous runs`, previous, true],
  ] as const;
  return (
    <section className="[&>section]:mb-5">
      <div className="mb-5 space-y-1">
        <h3 className="text-xl font-semibold tracking-tight">
          <T>Local runs</T>
        </h3>
        <p className="text-xs text-muted-foreground">{gt`${{ count: active.length }} of ${{ limit: ASANA_LOCAL_LIMIT }} slots in use`}</p>
      </div>
      {groups.map(([label, items, collapsed, color]) => (
        <AutoRunGroup
          color={color ?? "secondary"}
          key={label}
          label={label}
          count={items.length}
          collapsed={collapsed}
        >
          <div className="divide-y overflow-hidden rounded-xl border bg-card">
            {items.map((run) => (
              <button
                key={run.threadId}
                type="button"
                onClick={() => navigate({ tab: "local", id: run.threadId })}
                className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-3 text-start hover:bg-accent/50 focus-visible:outline-ring @xl:flex"
              >
                {isAsanaLocalActive(run) ? (
                  <ActivityIcon className="size-4 shrink-0 text-info" />
                ) : run.status === "blocked" || run.status === "failed" ? (
                  <CircleAlertIcon className="size-4 shrink-0 text-warning-foreground" />
                ) : run.status === "stopped" ? (
                  <SquareIcon className="size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <CircleCheckIcon className="size-4 shrink-0 text-success" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="wrap-anywhere text-sm font-medium @xl:truncate">
                    {taskTitle(run)}
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                    <code>{run.key}</code>
                    <span className="truncate">{project(run.projectId)}</span>
                    <span className="hidden min-w-0 items-center gap-1 @3xl:flex">
                      <GitBranchIcon className="size-3.5 shrink-0" />
                      <code className="truncate">{run.branch}</code>
                    </span>
                  </div>
                </div>
                <span className="hidden text-xs text-muted-foreground @xl:inline">
                  {formatShortTimestamp(new Date(run.updatedAt).toISOString(), format)}
                </span>
                <span className="col-start-2 row-start-2">
                  {run.status === "review" ? (
                    <span className="text-xs text-muted-foreground">
                      {gt`Changed files`} · {run.fileCount}
                    </span>
                  ) : (
                    <RunBadge run={run} verified={verified(run)} />
                  )}
                </span>
                <ChevronRightIcon className="col-start-3 row-start-1 row-end-3 size-4 shrink-0 text-muted-foreground" />
              </button>
            ))}
          </div>
        </AutoRunGroup>
      ))}
    </section>
  );
}

function RunDiff({ run }: { run: AsanaLocalRun }) {
  const { environmentId } = useAutoRun();
  const cwd = useQuietThreadShell(scopeThreadRef(environmentId, run.threadId))?.worktreePath;
  const preview = useEnvironmentQuery(
    cwd
      ? reviewEnvironment.diffPreview({ environmentId, input: { cwd, sourceKind: "working-tree" } })
      : null,
  );
  if (cwd && !preview.error && (!preview.data || preview.data.incomplete))
    return <Skeleton className="mt-2 h-16 w-full" />;
  const diff = preview.data?.sources.map((s) => s.diff).join("\n");
  const lines: Array<{ offset: number; line: string }> = [];
  let truncated = false;
  if (diff) {
    const slice = diff.slice(0, 50000);
    for (let pos = 0; pos <= slice.length;) {
      if (lines.length === 500) {
        truncated = true;
        break;
      }
      const next = slice.indexOf("\n", pos);
      lines.push({ offset: pos, line: slice.slice(pos, next === -1 ? slice.length : next) });
      if (next === -1) break;
      pos = next + 1;
    }
  }
  return (
    <div className="mt-2">
      {diff && (
        <pre className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-5">
          {lines.map(({ offset, line }) => (
            <span
              key={offset}
              className={
                line.startsWith("+")
                  ? "block bg-success/10 text-success-foreground"
                  : line.startsWith("-")
                    ? "block bg-destructive/10 text-destructive"
                    : line.startsWith("@@")
                      ? "block text-info"
                      : "block"
              }
            >
              {line || " "}
            </span>
          ))}
        </pre>
      )}
      {(!diff ||
        truncated ||
        diff.length > 50000 ||
        preview.data?.sources.some((s) => s.truncated)) && (
        <div className="text-xs text-muted-foreground">
          <T>Open the thread for the full diff.</T>
        </div>
      )}
    </div>
  );
}

export function RunFiles({
  run,
  children,
}: {
  run: Pick<AsanaLocalRun, "files" | "fileCount">;
  children?: ReactNode;
}) {
  return (
    <Collapsible>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <h4>
          <CollapsibleTrigger className="group flex min-h-6 items-center gap-1.5 font-medium text-muted-foreground hover:text-foreground focus-visible:outline-ring pointer-coarse:min-h-11">
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 transition-transform duration-200 group-data-panel-open:rotate-90 motion-reduce:transition-none"
            />
            <T>Changed files</T>
            <Badge variant="secondary">{run.fileCount}</Badge>
          </CollapsibleTrigger>
        </h4>
        {children}
      </div>
      <CollapsiblePanel>
        <div className="mt-2 max-h-28 overflow-auto rounded-md bg-muted px-3 py-2">
          {run.files.map((file) => (
            <div key={file} className="break-all font-mono text-xs leading-5">
              {file}
            </div>
          ))}
          {run.fileCount > run.files.length && <span>+{run.fileCount - run.files.length}</span>}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

type EvidenceRun = Pick<AsanaLocalRun, "threadId" | "branch" | "site" | "check" | "evidence">;

export function Capture({ run, path, label }: { path: string; label: string; run: EvidenceRun }) {
  const { environmentId } = useAutoRun();
  const asset = useAssetUrlState(environmentId, {
    _tag: "media-file",
    threadId: run.threadId,
    path,
    hostOnly: true,
  });
  return (
    <Dialog>
      <DialogTrigger disabled={asset._tag !== "Success"} className="group min-w-0 text-left">
        <div className="flex min-h-8 items-end gap-1 text-xs text-muted-foreground sm:min-h-4">
          <ImagesIcon className="size-3.5" />
          {label}
        </div>
        <div className="mt-2 flex h-36 items-center justify-center overflow-hidden rounded-md border bg-muted/40 group-hover:border-ring">
          {asset._tag === "Success" ? (
            <img src={asset.url} className="size-full object-contain" alt={label} />
          ) : asset._tag === "Failure" ? (
            <T>Unavailable</T>
          ) : null}
        </div>
      </DialogTrigger>
      <DialogPopup className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{run.branch}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {asset._tag === "Success" && (
            <img
              className="mx-auto max-h-[72vh] max-w-full object-contain"
              src={asset.url}
              alt={label}
            />
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function RunEvidence({ run, removed = true }: { removed?: boolean; run: EvidenceRun }) {
  const gt = useGT();
  if (!run.evidence) return null;
  const { flow } = run.evidence;
  const magento = run.site?.kind === "magento";
  return (
    <div className="space-y-2">
      <h4 className="flex items-center gap-2 font-medium">
        <MonitorCheckIcon className="size-4 text-success" />
        {flow
          ? magento
            ? gt`Magento cart passed`
            : gt`Craft CMS navigation passed`
          : gt`Playwright passed`}
      </h4>
      <p className="wrap-anywhere text-xs text-muted-foreground">
        {flow ? (
          <>
            {flow.path}
            {run.site?.expected ? ` · “${run.site.expected}”` : ""}
            {removed && (
              <>
                {" "}
                · <T>Temporary site removed</T>
              </>
            )}
          </>
        ) : run.check ? (
          `${run.check.url} · “${run.check.expected}”`
        ) : null}
      </p>
      {flow?.differentLock && (
        <p className="text-xs text-warning-foreground">
          <T>
            The installed project dependencies were used. The worktree has a different Composer
            lockfile.
          </T>
        </p>
      )}
      {flow?.missingImages && (
        <p className="text-xs text-warning-foreground">
          <T>Some images failed to load in the isolated site. Review the screenshots.</T>
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-[2fr_1fr]">
        <Capture run={run} path={run.evidence.desktop} label={`${gt`Desktop`} · 1440 × 900`} />
        <Capture run={run} path={run.evidence.mobile} label={`${gt`Mobile`} · 390 × 844`} />
      </div>
      {flow && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-[2fr_1fr]">
          <Capture
            run={run}
            path={flow.desktop}
            label={magento ? gt`Guest cart · Desktop` : gt`Linked page · Desktop`}
          />
          <Capture
            run={run}
            path={flow.mobile}
            label={magento ? gt`Guest cart · Mobile` : gt`Linked page · Mobile`}
          />
          {flow.unavailable && (
            <Capture run={run} path={flow.unavailable} label={gt`Out of stock`} />
          )}
        </div>
      )}
    </div>
  );
}

function RunDetail({
  run,
  onCheck,
  verified,
}: {
  run: AsanaLocalRun;
  verified: boolean;
  onCheck?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { environmentId, navigate } = useAutoRun();
  const { problems: shared } = useAutoRunLabels();
  const command = useAtomCommand(asanaEnvironment.localAction, { reportFailure: false });
  const { busy, error, setError, run: runAction } = useAsanaCommandError();
  const allowed = useAtomValue(
    asanaEnvironment.localAction.permissionAtom(environmentId, {
      action: run.status === "running" ? "stop" : "verify",
    }),
  );
  const [showDiff, setShowDiff] = useState(false);
  const [editing, setEditing] = useState(false);
  const [site, setSite] = useState(run.site);
  const canVerify = useAtomValue(
    asanaEnvironment.localAction.permissionAtom(environmentId, { action: "verify", site }),
  );
  const [url, setUrl] = useState<string>();
  const [expected, setExpected] = useState<string>();
  const pageUrl = url ?? run.check?.url ?? "";
  const visible = expected ?? run.check?.expected ?? "";
  const problems: Record<NonNullable<AsanaLocalRun["problem"]>, string> = {
    launch: gt`Could not start the thread. Check the project and base branch.`,
    agent: gt`Open the thread to inspect the failed run.`,
    workspace: shared.workspace,
    empty: gt`No local changes found.`,
    check: gt`Start the worktree’s dev server and enter the page to check.`,
    playwright: gt`Playwright could not confirm the text on both screens. Check the server, URL and text, then retry.`,
    changed: gt`Files changed. Verify again before approval.`,
    ddev: shared.ddev,
    setup: shared.setup,
    functional: shared.functional,
    cleanup: gt`Could not remove the isolated site. Check Docker and retry verification.`,
  };
  const submit = async (action: AsanaLocalAction["action"]) => {
    const ok = await runAction(() =>
      command({
        environmentId,
        input: {
          action,
          userGid: run.userGid,
          workspaceGid: run.workspaceGid,
          threadId: run.threadId,
          updatedAt: run.updatedAt,
          ...(action === "verify"
            ? site
              ? { site }
              : { check: { url: pageUrl.trim(), expected: visible.trim() } }
            : {}),
        },
      }),
    );
    if (ok) setEditing(false);
  };
  const verifying =
    allowed &&
    run.runId &&
    !isAsanaLocalActive(run) &&
    run.status !== "approved" &&
    (editing || !run.evidence);
  return (
    <section className="space-y-4">
      <InlineButton tone="muted" onClick={() => navigate({ tab: "local" })}>
        <ChevronRightIcon className="size-4 rotate-180" />
        <T>All local runs</T>
      </InlineButton>
      <div className="divide-y rounded-xl border bg-card">
        <div className="space-y-1 px-4 py-3">
          <h3 className="wrap-anywhere text-base font-semibold">
            {run.key} · {taskTitle(run)}
          </h3>
          <code className="break-all text-xs text-muted-foreground">
            {run.baseRef} → {run.branch}
          </code>
        </div>
        <div className="space-y-4 p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <RunBadge run={run} verified={verified} />
            {run.runId && (
              <InlineButton
                render={
                  <Link
                    to="/$environmentId/$threadId"
                    params={buildThreadRouteParams(scopeThreadRef(environmentId, run.threadId))}
                  />
                }
              >
                <T>Open thread</T>
                <ArrowUpRightIcon className="size-3.5" />
              </InlineButton>
            )}
          </div>
          {run.status === "verifying" && run.site ? (
            <p role="status" className="text-muted-foreground">
              <T>
                Preparing and testing a temporary site. Large databases can take several minutes.
              </T>
            </p>
          ) : isAsanaLocalActive(run) ? (
            <p className="text-muted-foreground">
              <T>Follow progress and respond to approval requests in the thread.</T>
            </p>
          ) : null}
          {(run.status === "running" || run.status === "stopped") && (
            <p className="text-xs text-muted-foreground">
              <T>Stopping keeps the worktree and its changes.</T>
            </p>
          )}
          {run.problem && (
            <p role="status" className="text-muted-foreground">
              {problems[run.problem]}
            </p>
          )}
          {run.fileCount > 0 && (
            <RunFiles run={run}>
              <InlineButton
                tone="muted"
                touchTarget="padded"
                aria-expanded={showDiff}
                onClick={() => setShowDiff(!showDiff)}
              >
                {showDiff ? gt`Hide diff` : gt`View diff`}
              </InlineButton>
              {onCheck && run.evidence && !verifying && (
                <span className="ms-auto">
                  <InlineButton tone="muted" touchTarget="padded" disabled={busy} onClick={onCheck}>
                    <T>Check conflicts</T>
                  </InlineButton>
                </span>
              )}
            </RunFiles>
          )}
          {showDiff && run.fileCount > 0 && <RunDiff key={run.updatedAt} run={run} />}
          <RunEvidence run={run} />
          {verifying && (
            <div className="space-y-3 border-t pt-3">
              <AsanaSiteOptions site={site} onChange={setSite} />
              {!site && (
                <>
                  <label className="block space-y-1 text-xs">
                    <T>Local page URL</T>
                    <Input
                      type="url"
                      size="sm"
                      value={pageUrl}
                      maxLength={1024}
                      onChange={(e) => setUrl(e.currentTarget.value)}
                      placeholder="http://127.0.0.1:3000/"
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <T>Text visible on desktop and mobile</T>
                    <Input
                      size="sm"
                      maxLength={300}
                      value={visible}
                      onChange={(e) => setExpected(e.currentTarget.value)}
                    />
                  </label>
                </>
              )}
            </div>
          )}
          {run.evidence && !run.site && !verifying ? (
            <p className="text-xs text-muted-foreground">
              <T>Local review only. Choose Magento or Craft CMS to include this task in a batch.</T>
            </p>
          ) : run.evidence ? (
            <p className="text-xs text-muted-foreground">
              <T>Approval records this version locally. Nothing is merged or deployed.</T>
            </p>
          ) : null}
          {error && <AutoRunError message={error} onDismiss={() => setError(null)} />}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 p-4 empty:hidden">
          {allowed && run.status === "running" && (
            <Button variant="destructive" disabled={busy} onClick={() => void submit("stop")}>
              <SquareIcon />
              <T>Stop run</T>
            </Button>
          )}
          {verifying && (
            <>
              {run.evidence && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setSite(run.site);
                    setUrl(undefined);
                    setExpected(undefined);
                    setError(null);
                    setEditing(false);
                  }}
                >
                  <T>Cancel</T>
                </Button>
              )}
              <Button
                disabled={
                  busy ||
                  !canVerify ||
                  (site ? !isAsanaSitePath(site.path) : !pageUrl.trim() || !visible.trim())
                }
                onClick={() => void submit("verify")}
              >
                <MonitorCheckIcon />
                <T>Verify locally</T>
              </Button>
            </>
          )}
          {allowed && run.status === "review" && !verifying && (
            <>
              <Button
                variant={run.site ? "outline" : "default"}
                disabled={busy}
                onClick={() => setEditing(true)}
              >
                {run.site ? gt`Verify again` : gt`Verify for batch`}
              </Button>
              {run.site && (
                <Button disabled={busy} onClick={() => void submit("approve")}>
                  <CheckIcon />
                  <T>Approve for batch</T>
                </Button>
              )}
            </>
          )}
          {run.status === "approved" && (
            <>
              {allowed && (
                <Button variant="outline" disabled={busy} onClick={() => void submit("revoke")}>
                  <T>Undo approval</T>
                </Button>
              )}
              {run.site && !verified && (
                <Button
                  disabled={busy}
                  onClick={() => navigate({ tab: "batches", taskId: run.threadId })}
                >
                  <T>Review batch</T>
                  <ChevronRightIcon />
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
