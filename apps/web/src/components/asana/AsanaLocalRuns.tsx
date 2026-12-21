import { useAtomValue } from "@effect/atom-react";
import { asanaTaskDisplayTitle } from "@t3tools/client-runtime/asana-quick-run";
import { isReasoningControl } from "@t3tools/client-runtime/model-traits";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { asanaErrorMessage } from "@t3tools/client-runtime/state/asana";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_SERVER_SETTINGS,
  asanaNeedsBrief,
  asanaRunModel,
  isAsanaBranchName,
  isAsanaLocalActive,
  isAsanaSitePath,
  type AsanaSiteCheck,
  type AsanaAutoRunConfig,
  type AsanaAutoRunTask,
  type AsanaLocalAction,
  type AsanaLocalRun,
  type AsanaLocalStart,
  type EnvironmentId,
} from "@t3tools/contracts";
import { getProviderOptionCurrentLabel, getProviderOptionDescriptors } from "@t3tools/shared/model";
import { Link } from "@tanstack/react-router";
import * as Equal from "effect/Equal";
import type { NavigateAutoRun } from "./AsanaOverview";
import { T, useGT } from "gt-react";
import {
  ActivityIcon,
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
import { isProviderInstancePickerReady, providerInstanceEntriesFor } from "~/providerInstances";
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
import { Textarea } from "../ui/textarea";
import { resolveAsanaDefaultModelSelection } from "./useAsanaQuickRun";
import { AsanaSiteOptions } from "./AsanaSiteOptions";

interface SelectionProps {
  briefs: Record<string, string>;
  setBriefs: (v: Record<string, string>) => void;
  environmentId: EnvironmentId;
  config: AsanaAutoRunConfig;
  projects: ReadonlyArray<EnvironmentProject>;
  tasks: ReadonlyArray<AsanaAutoRunTask>;
  scanAt: number;
  disabled: boolean;
  onStarted: () => void;
}

export function LocalRunSelection(props: SelectionProps) {
  const [review, setReview] = useState<Pick<SelectionProps, "tasks" | "config"> | null>(null);
  const changed =
    !!review &&
    (!Equal.equals(review.config.projects, props.config.projects) ||
      !Equal.equals(review.config.modelsByComplexity, props.config.modelsByComplexity) ||
      review.tasks.length !== props.tasks.length ||
      review.tasks.some((task) => {
        const current = props.tasks.find((item) => item.gid === task.gid);
        return (
          !current ||
          current.modifiedAt !== task.modifiedAt ||
          current.key !== task.key ||
          current.name !== task.name ||
          current.status !== task.status ||
          current.branch !== task.branch ||
          current.projectGid !== task.projectGid ||
          current.complexity !== task.complexity ||
          asanaNeedsBrief(current) !== asanaNeedsBrief(task)
        );
      }));
  return (
    <Dialog
      open={!!review}
      onOpenChange={(open) => setReview(open ? { tasks: props.tasks, config: props.config } : null)}
    >
      <DialogTrigger render={<Button size="sm" disabled={props.disabled || !props.tasks.length} />}>
        <T>Review selection</T>
        <ChevronRightIcon />
      </DialogTrigger>
      {review ? (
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
      ) : null}
    </Dialog>
  );
}

function LaunchDialog({
  environmentId,
  config,
  projects,
  tasks,
  scanAt,
  disabled,
  changed,
  briefs,
  setBriefs,
  onRefresh,
  onStarted,
}: SelectionProps & {
  changed: boolean;
  onRefresh: (() => void) | undefined;
}) {
  const gt = useGT();
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const serverSettings =
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId)) ?? DEFAULT_SERVER_SETTINGS;
  const settings = useMergedSettings(serverSettings);
  const start = useAtomCommand(asanaEnvironment.startLocal, { reportFailure: false });
  const [bases, setBases] = useState<Record<string, string>>({});
  const [sites, setSites] = useState<Record<string, AsanaSiteCheck | undefined>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const levels = { low: gt`Low`, medium: gt`Medium`, high: gt`High`, unclear: gt`Unclear` };
  const items = tasks.map((task) => {
    const mapping = config.projects.find((p) => p.gid === task.projectGid);
    const project = projects.find((p) => p.id === mapping?.projectId) ?? null;
    const site = Object.hasOwn(sites, task.gid) ? sites[task.gid] : mapping?.site;
    const override = asanaRunModel(config, task.complexity);
    const selection =
      override ??
      resolveAsanaDefaultModelSelection({
        project,
        providers,
        serverSettings,
      });
    const provider = providerInstanceEntriesFor(
      providers,
      serverSettings,
      project?.id ?? null,
    ).find((entry) => entry.instanceId === selection?.instanceId);
    const modelSelection =
      override &&
      (!provider ||
        !isProviderInstancePickerReady(provider) ||
        !getAppModelOptionsForInstance(settings, provider, override.model, {
          keepHiddenSelection: true,
        }).some((option) => option.slug === override.model && !option.isUnavailable))
        ? null
        : selection;
    const effort =
      modelSelection && provider
        ? getProviderOptionCurrentLabel(
            getProviderOptionDescriptors({
              caps: getProviderModelCapabilities(
                provider.models,
                modelSelection.model,
                provider.driverKind,
              ),
              selections: modelSelection.options,
            }).find(isReasoningControl),
            modelSelection,
          )
        : undefined;
    const fixedBase = !!mapping?.staging;
    const baseRef = fixedBase ? "master" : (bases[task.gid] ?? "master");
    const brief = briefs[task.gid] ?? "";
    return { task, project, modelSelection, effort, baseRef, fixedBase, brief, site };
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
    setBusy(true);
    setError(null);
    const result = await start({
      environmentId,
      input: {
        userGid: config.userGid,
        workspaceGid: config.workspaceGid,
        scanAt,
        tasks: requests,
      },
    });
    setBusy(false);
    if (result._tag === "Failure")
      setError(asanaErrorMessage(squashAtomCommandFailure(result)) ?? gt`The request failed.`);
    else onStarted();
  };
  return (
    <DialogPopup className="max-w-2xl">
      <DialogHeader>
        <DialogTitle>
          <T>Review selection</T> · {tasks.length}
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
                  <p className="wrap-anywhere text-sm font-medium">
                    {asanaTaskDisplayTitle({ name: task.name, customId: task.key }, task.key)}
                  </p>
                  {task.explanation ? (
                    <p className="text-xs text-muted-foreground">{task.explanation}</p>
                  ) : null}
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
                      onChange={(event) =>
                        setBases({ ...bases, [task.gid]: event.currentTarget.value })
                      }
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
                {fixedBase ? (
                  <p className="text-xs text-muted-foreground">
                    <T>Staging requires a branch based on master.</T>
                  </p>
                ) : null}
                <label className="block space-y-1 text-xs">
                  {asanaNeedsBrief(task)
                    ? gt`Clarify the scope to continue`
                    : gt`Instructions (optional)`}
                  <Textarea
                    size="sm"
                    rows={2}
                    maxLength={2000}
                    value={brief}
                    placeholder={gt`Describe the change and how to verify it.`}
                    onChange={(event) =>
                      setBriefs({ ...briefs, [task.gid]: event.currentTarget.value })
                    }
                  />
                </label>
                <AsanaSiteOptions
                  site={site}
                  onChange={(value) => setSites({ ...sites, [task.gid]: value })}
                />
                <div className="text-xs text-muted-foreground">
                  {modelSelection ? (
                    <>
                      {modelSelection.instanceId} · {modelSelection.model}
                      {effort ? <> · {effort}</> : null}
                    </>
                  ) : (
                    gt`Model unavailable`
                  )}
                </div>
              </div>
            ),
          )}
        </div>
        <p className="mt-4 text-xs text-muted-foreground">
          <T>Model usage charges may apply. No push, deployment, PR or Asana comment.</T>
        </p>
        {changed ? (
          <div role="alert" className="mt-2 space-y-2 text-sm text-warning-foreground">
            <p>
              <T>
                The selection changed. Review the latest tasks before starting. Your instructions
                are kept.
              </T>
            </p>
            {onRefresh ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setBases({});
                  setSites({});
                  setError(null);
                  onRefresh();
                }}
              >
                <T>Review latest tasks</T>
              </Button>
            ) : null}
          </div>
        ) : error ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" disabled={busy} />}>
          <T>Cancel</T>
        </DialogClose>
        <Button
          disabled={
            busy ||
            disabled ||
            changed ||
            !permitted ||
            !tasks.length ||
            requests.length !== tasks.length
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

interface RunProps {
  environmentId: EnvironmentId;
  run: AsanaLocalRun;
}

function RunBadge({ run }: { run: AsanaLocalRun }) {
  const gt = useGT();
  const labels = {
    preparing: gt`Preparing worktree`,
    running: gt`Running`,
    verifying: gt`Verifying locally`,
    review: gt`Ready for review`,
    approved: gt`Approved for batch`,
    failed: gt`Failed`,
    stopped: gt`Stopped`,
    blocked: gt`Check required`,
  };
  return (
    <Badge
      variant={
        isAsanaLocalActive(run)
          ? "info"
          : run.status === "review" || run.status === "approved"
            ? "success"
            : run.status === "failed"
              ? "error"
              : run.status === "blocked"
                ? "warning"
                : "secondary"
      }
    >
      {labels[run.status]}
    </Badge>
  );
}

export function LocalRunHistory({
  environmentId,
  runs,
  selected,
  navigate,
  onCheck,
}: {
  environmentId: EnvironmentId;
  runs: ReadonlyArray<AsanaLocalRun>;
  selected: string | undefined;
  navigate: NavigateAutoRun;
  onCheck?: ((run: AsanaLocalRun) => void) | undefined;
}) {
  const gt = useGT();
  const format = useClientSettings((s) => s.timestampFormat);
  const [expanded, setExpanded] = useState(false);

  const current = runs.find((run) => run.threadId === selected);
  if (current)
    return (
      <RunDetail
        key={current.threadId}
        environmentId={environmentId}
        run={current}
        navigate={navigate}
        onCheck={onCheck ? () => onCheck(current) : undefined}
      />
    );
  const sorted = [...runs].sort(
    (a, b) => Number(isAsanaLocalActive(b)) - Number(isAsanaLocalActive(a)),
  );
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <ActivityIcon className="size-4 text-muted-foreground" />
          <T>Local runs</T>
          <Badge variant="secondary">{runs.length}</Badge>
        </h3>
        {runs.length > 3 ? (
          <InlineButton onClick={() => setExpanded(!expanded)}>
            {expanded ? gt`Show less` : gt`Show all`}
          </InlineButton>
        ) : null}
      </div>
      <div className="divide-y overflow-hidden rounded-xl border bg-card">
        {sorted.slice(0, expanded ? undefined : 3).map((run) => (
          <button
            type="button"
            key={run.threadId}
            className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-3 text-left hover:bg-accent/50 focus-visible:outline-ring"
            onClick={() => navigate({ tab: "local", id: run.threadId })}
          >
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">
                {run.key} · {asanaTaskDisplayTitle({ name: run.name, customId: run.key }, run.key)}
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                <GitBranchIcon className="size-3.5 shrink-0" />
                <code className="truncate">{run.branch}</code>
              </div>
            </div>
            <span className="hidden text-xs text-muted-foreground sm:inline">
              {formatShortTimestamp(new Date(run.updatedAt).toISOString(), format)}
            </span>
            <RunBadge run={run} />
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
          </button>
        ))}
      </div>
    </section>
  );
}

function RunDiff({ environmentId, run }: RunProps) {
  const shell = useQuietThreadShell(scopeThreadRef(environmentId, run.threadId));
  const cwd = shell?.worktreePath;
  const preview = useEnvironmentQuery(
    cwd
      ? reviewEnvironment.diffPreview({ environmentId, input: { cwd, sourceKind: "working-tree" } })
      : null,
  );
  if (cwd && !preview.error && (!preview.data || preview.data.incomplete))
    return <Skeleton className="mt-2 h-16 w-full" />;
  const diff = preview.data?.sources.map((source) => source.diff).join("\n");
  const lines = diff ? Array.from(diff.slice(0, 50000).matchAll(/^.*$/gm)).slice(0, 501) : [];
  return (
    <div className="mt-2">
      {diff ? (
        <pre className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-5">
          {lines.slice(0, 500).map(({ 0: line, index: offset }) => (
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
      ) : null}
      {!diff ||
      lines.length > 500 ||
      diff.length > 50000 ||
      preview.data?.sources.some((source) => source.truncated) ? (
        <div className="text-xs text-muted-foreground">
          <T>Open the thread for the full diff.</T>
        </div>
      ) : null}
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
          {run.fileCount > run.files.length ? (
            <span>+{run.fileCount - run.files.length}</span>
          ) : null}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
type EvidenceRun = Pick<AsanaLocalRun, "threadId" | "branch" | "site" | "check" | "evidence">;
export function RunEvidence({
  environmentId,
  run,
  removed = true,
}: {
  removed?: boolean;
  environmentId: EnvironmentId;
  run: EvidenceRun;
}) {
  const gt = useGT();
  return run.evidence ? (
    <div className="space-y-2">
      <h4 className="flex items-center gap-2 font-medium">
        <MonitorCheckIcon className="size-4 text-success" />
        {run.evidence.flow
          ? run.site?.kind === "magento"
            ? gt`Magento cart passed`
            : gt`Craft CMS navigation passed`
          : gt`Playwright passed`}
      </h4>
      <p className="wrap-anywhere text-xs text-muted-foreground">
        {run.evidence.flow ? (
          <>
            {run.evidence.flow.path}
            {run.site?.expected ? " · “" + run.site.expected + "”" : ""}
            {removed ? (
              <>
                {" "}
                · <T>Temporary site removed</T>
              </>
            ) : null}
          </>
        ) : run.check ? (
          <>
            {run.check.url} · “{run.check.expected}”
          </>
        ) : null}
      </p>
      {run.evidence.flow?.differentLock ? (
        <p className="text-xs text-warning-foreground">
          <T>
            The installed project dependencies were used. The worktree has a different Composer
            lockfile.
          </T>
        </p>
      ) : null}
      {run.evidence.flow?.missingImages ? (
        <p className="text-xs text-warning-foreground">
          <T>Some images failed to load in the isolated site. Review the screenshots.</T>
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-[2fr_1fr]">
        <Capture
          run={run}
          environmentId={environmentId}
          path={run.evidence.desktop}
          label={gt`Desktop` + " · 1440 × 900"}
        />
        <Capture
          run={run}
          environmentId={environmentId}
          path={run.evidence.mobile}
          label={gt`Mobile` + " · 390 × 844"}
        />
      </div>
      {run.evidence.flow ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-[2fr_1fr]">
          <Capture
            run={run}
            environmentId={environmentId}
            path={run.evidence.flow.desktop}
            label={
              run.site?.kind === "magento" ? gt`Guest cart · Desktop` : gt`Linked page · Desktop`
            }
          />
          <Capture
            run={run}
            environmentId={environmentId}
            path={run.evidence.flow.mobile}
            label={
              run.site?.kind === "magento" ? gt`Guest cart · Mobile` : gt`Linked page · Mobile`
            }
          />
          {run.evidence.flow.unavailable ? (
            <Capture
              run={run}
              environmentId={environmentId}
              path={run.evidence.flow.unavailable}
              label={gt`Out of stock`}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  ) : null;
}

export function Capture({
  environmentId,
  run,
  path,
  label,
}: {
  path: string;
  label: string;
  environmentId: EnvironmentId;
  run: EvidenceRun;
}) {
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
          {asset._tag === "Success" ? (
            <img
              className="mx-auto max-h-[72vh] max-w-full object-contain"
              src={asset.url}
              alt={label}
            />
          ) : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function RunDetail({
  navigate,
  environmentId,
  run,
  onCheck,
}: RunProps & { navigate: NavigateAutoRun; onCheck?: (() => void) | undefined }) {
  const gt = useGT();
  const command = useAtomCommand(asanaEnvironment.localAction, { reportFailure: false });
  const allowed = useAtomValue(
    asanaEnvironment.localAction.permissionAtom(environmentId, {
      action: run.status === "running" ? "stop" : "verify",
    }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  const problems = {
    launch: gt`Could not start the thread. Check the project and base branch.`,
    agent: gt`Open the thread to inspect the failed run.`,
    workspace: gt`Could not verify the worktree and branch.`,
    empty: gt`No local changes found.`,
    check: gt`Start the worktree’s dev server and enter the page to check.`,
    playwright: gt`Playwright could not confirm the text on both screens. Check the server, URL and text, then retry.`,
    changed: gt`Files changed. Verify again before approval.`,
    ddev: gt`Check Docker, the stopped DDEV project, its local images and its MySQL volume.`,
    setup: gt`Could not prepare the isolated site. Check dependencies, the database and the page path.`,
    functional: gt`The site check failed. Check the page, expected text and local assets, then retry.`,
    cleanup: gt`Could not remove the isolated site. Check Docker and retry verification.`,
  };
  const submit = async (action: AsanaLocalAction["action"]) => {
    setBusy(true);
    setError(null);
    const result = await command({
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
    });
    setBusy(false);
    if (result._tag === "Failure")
      setError(asanaErrorMessage(squashAtomCommandFailure(result)) ?? gt`The request failed.`);
    else setEditing(false);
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
            {run.key} · {asanaTaskDisplayTitle({ name: run.name, customId: run.key }, run.key)}
          </h3>
          <code className="break-all text-xs text-muted-foreground">
            {run.baseRef} → {run.branch}
          </code>
        </div>
        <div className="p-4">
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <RunBadge run={run} />
              {run.runId ? (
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
              ) : null}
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
            {run.status === "running" || run.status === "stopped" ? (
              <p className="text-xs text-muted-foreground">
                <T>Stopping keeps the worktree and its changes.</T>
              </p>
            ) : null}
            {run.problem ? (
              <p role="status" className="text-muted-foreground">
                {problems[run.problem]}
              </p>
            ) : null}

            {run.fileCount ? (
              <RunFiles run={run}>
                <InlineButton
                  tone="muted"
                  touchTarget="padded"
                  aria-expanded={showDiff}
                  onClick={() => setShowDiff(!showDiff)}
                >
                  {showDiff ? gt`Hide diff` : gt`View diff`}
                </InlineButton>

                {onCheck && run.evidence && !verifying ? (
                  <span className="ms-auto">
                    <InlineButton
                      tone="muted"
                      touchTarget="padded"
                      disabled={busy}
                      onClick={onCheck}
                    >
                      <T>Check conflicts</T>
                    </InlineButton>
                  </span>
                ) : null}
              </RunFiles>
            ) : null}
            {showDiff && run.fileCount ? (
              <RunDiff key={run.updatedAt} environmentId={environmentId} run={run} />
            ) : null}
            <RunEvidence run={run} environmentId={environmentId} />
            {verifying ? (
              <div className="space-y-3 border-t pt-3">
                <AsanaSiteOptions site={site} onChange={setSite} />
                {!site ? (
                  <>
                    <label className="block space-y-1 text-xs">
                      <T>Local page URL</T>
                      <Input
                        type="url"
                        size="sm"
                        value={pageUrl}
                        maxLength={1024}
                        onChange={(event) => setUrl(event.currentTarget.value)}
                        placeholder="http://127.0.0.1:3000/"
                      />
                    </label>
                    <label className="block space-y-1 text-xs">
                      <T>Text visible on desktop and mobile</T>
                      <Input
                        size="sm"
                        maxLength={300}
                        value={visible}
                        onChange={(event) => setExpected(event.currentTarget.value)}
                      />
                    </label>
                  </>
                ) : null}
              </div>
            ) : null}
            {run.evidence && !run.site && !verifying ? (
              <p className="text-xs text-muted-foreground">
                <T>
                  Local review only. Choose Magento or Craft CMS to include this task in a batch.
                </T>
              </p>
            ) : run.evidence ? (
              <p className="text-xs text-muted-foreground">
                <T>Approval records this version locally. Nothing is merged or deployed.</T>
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 p-4 empty:hidden">
          {allowed && run.status === "running" ? (
            <Button variant="destructive" disabled={busy} onClick={() => void submit("stop")}>
              <SquareIcon />
              <T>Stop run</T>
            </Button>
          ) : null}
          {verifying ? (
            <>
              {run.evidence ? (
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
              ) : null}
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
          ) : null}
          {allowed && run.status === "review" && !verifying ? (
            <>
              <Button
                variant={run.site ? "outline" : "default"}
                disabled={busy}
                onClick={() => setEditing(true)}
              >
                {run.site ? gt`Verify again` : gt`Verify for batch`}
              </Button>
              {run.site ? (
                <Button disabled={busy} onClick={() => void submit("approve")}>
                  <CheckIcon />
                  <T>Approve for batch</T>
                </Button>
              ) : null}
            </>
          ) : null}
          {run.status === "approved" ? (
            <>
              {allowed ? (
                <Button variant="outline" disabled={busy} onClick={() => void submit("revoke")}>
                  <T>Undo approval</T>
                </Button>
              ) : null}
              {run.site ? (
                <Button disabled={busy} onClick={() => navigate({ tab: "batches" })}>
                  <T>Review batch</T>
                  <ChevronRightIcon />
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
