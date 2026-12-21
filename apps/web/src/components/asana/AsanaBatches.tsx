import { useAtomValue } from "@effect/atom-react";
import { asanaTaskDisplayTitle } from "@t3tools/client-runtime/asana-quick-run";
import { asanaErrorMessage } from "@t3tools/client-runtime/state/asana";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  ASANA_BATCH_LIMIT,
  isAsanaBatchActive,
  asanaStagingTarget,
  sameStagingTarget,
  type AsanaStaging,
  type AsanaAutoRunConfig,
  type AsanaBatch,
  type AsanaBatchAction,
  type AsanaLocalRun,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, GitBranchIcon, LayersIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useState } from "react";
import { useClientSettings } from "~/hooks/useSettings";
import { asanaEnvironment } from "~/state/asana";

import { useAtomCommand } from "~/state/use-atom-command";
import { formatShortTimestamp } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsibleTrigger, CollapsiblePanel } from "../ui/collapsible";
import { type AsanaView, type NavigateAutoRun, batchWarning } from "./AsanaOverview";
import { LocalRunHistory, RunEvidence, RunFiles } from "./AsanaLocalRuns";
import { TaskDelivery, type DraftEdits } from "./AsanaTaskDelivery";
import { DeploymentPanel, StagingComparison, useDeploymentLabels } from "./AsanaDeployment";

type DraftProps = {
  drafts: Readonly<Record<string, DraftEdits>>;
  onEdit: (key: string, edits: DraftEdits) => void;
};
type Props = DraftProps & {
  picked: Record<string, readonly string[]>;
  setPicked: (next: Record<string, readonly string[]>) => void;
  view: AsanaView;
  navigate: NavigateAutoRun;
  batches: readonly AsanaBatch[];
  unavailable: boolean;
  onConfigure: (() => void) | undefined;
  config: AsanaAutoRunConfig | null;
  environmentId: EnvironmentId;
  userGid: string;
  workspaceGid: string;
  projects: readonly EnvironmentProject[];
  runs: readonly AsanaLocalRun[];
};

function batchGroups(runs: Props["runs"]) {
  const groups = new Map<string, AsanaLocalRun[]>();
  for (const run of runs) {
    if (run.status !== "approved") continue;
    const key = JSON.stringify([run.projectId, run.stagingBranch ?? "staging", run.site?.kind]);
    const group = groups.get(key) ?? [];
    group.push(run);
    groups.set(key, group);
  }
  return groups;
}

export function AsanaLocalActivity({
  picked,
  setPicked,
  config,
  environmentId,
  projects,
  runs,
  userGid,
  workspaceGid,
  view,
  navigate,
  batches,
  unavailable,
  onConfigure,
  drafts,
  onEdit,
}: Props) {
  const gt = useGT();

  const command = useAtomCommand(asanaEnvironment.batchAction, { reportFailure: false });
  const canCheck = useAtomValue(
    asanaEnvironment.batchAction.permissionAtom(environmentId, { action: "check" }),
  );
  const canTest = useAtomValue(
    asanaEnvironment.batchAction.permissionAtom(environmentId, { action: "test" }),
  );
  const canStop = useAtomValue(
    asanaEnvironment.batchAction.permissionAtom(environmentId, { action: "stop" }),
  );
  const canDeploy = useAtomValue(
    asanaEnvironment.batchAction.permissionAtom(environmentId, { action: "deploy" }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ batchId?: string; message: string } | null>(null);
  const [all, setAll] = useState(false);

  const active = batches.filter(isAsanaBatchActive);
  const groups = batchGroups(
    runs.filter(
      (r) =>
        !batches.some(
          (b) =>
            b.deployment?.verifiedAt &&
            b.tasks.some((t) => t.threadId === r.threadId && t.approvedAt === r.updatedAt),
        ),
    ),
  );
  const local = view.tab === "local";
  const builder = view.tab === "batches";
  const staging = view.tab === "staging";
  const visible = batches.filter(
    (b) =>
      builder ||
      (staging ? b.mode === "test" && b.status === "passed" : !!b.deployment?.verifiedAt),
  );
  const submission = view.submitted;
  const selected = submission
    ? visible.find(
        (b) =>
          b.mode === submission.mode &&
          !submission.previous.includes(b.id) &&
          b.tasks.length === submission.threadIds.length &&
          b.tasks.every((t) => submission.threadIds.includes(t.threadId)),
      )
    : visible.find((b) => b.id === view.id);
  const ordered = visible.toSorted(
    (a, b) => Number(isAsanaBatchActive(b)) - Number(isAsanaBatchActive(a)),
  );
  const count = Math.max(5, active.length);
  const project = (id: string) =>
    projects.find((p) => p.id === id)?.title ?? gt`Project unavailable`;
  const send = async (input: AsanaBatchAction) => {
    setError(null);
    setBusy(true);
    const result = await command({ environmentId, input });
    setBusy(false);
    if (result._tag === "Success" && (input.action === "check" || input.action === "test")) {
      setAll(false);
      navigate({
        tab: "batches",
        submitted: {
          mode: input.action,
          threadIds: input.tasks.map((t) => t.threadId),
          previous: batches.map((b) => b.id),
        },
      });
    }
    if (result._tag === "Failure")
      setError({
        ...("id" in input ? { batchId: input.id } : {}),
        message: asanaErrorMessage(squashAtomCommandFailure(result)) ?? gt`The request failed.`,
      });
  };
  const submit = (action: "check" | "test", items: Props["runs"]) =>
    void send({
      userGid,
      workspaceGid,
      action,
      tasks: items.map(({ threadId, updatedAt }) => ({ threadId, updatedAt })),
    });
  const pending = busy || unavailable;
  const problem =
    error && !error.batchId ? (
      <p role="alert" className="text-sm text-destructive">
        {error.message}
      </p>
    ) : null;
  if (local)
    return (
      <>
        {problem}
        {runs.length ? (
          <LocalRunHistory
            environmentId={environmentId}
            runs={runs}
            selected={view.id}
            navigate={navigate}
            onCheck={canCheck && !pending ? (run) => submit("check", [run]) : undefined}
          />
        ) : (
          <div className="space-y-3 rounded-xl border bg-card p-5 text-sm">
            <p>
              <T>Select tasks in Triage to start a local run.</T>
            </p>
            <Button variant="outline" size="sm" onClick={() => navigate({ tab: "triage" })}>
              <T>Review tasks</T>
            </Button>
          </div>
        )}
      </>
    );
  const heading = builder ? gt`Batches` : staging ? gt`Staging` : gt`Delivery`;
  if (selected) {
    const group = [...groups].find(([, items]) =>
      items.some((item) => selected.tasks.some((t) => t.threadId === item.threadId)),
    );
    return (
      <section className="space-y-3">
        <InlineButton
          tone="muted"
          onClick={() => {
            setError(null);
            navigate({ tab: view.tab });
          }}
        >
          <ChevronRightIcon className="size-4 rotate-180" />
          {heading}
        </InlineButton>
        <BatchReport
          key={selected.id}
          environmentId={environmentId}
          title={project(selected.projectId)}
          batch={selected}
          target={asanaStagingTarget(config, selected)}
          view={view}
          navigate={navigate}
          drafts={drafts}
          onEdit={onEdit}
          onConfigure={onConfigure}
          runs={runs}
          disabled={
            pending ||
            active.some((row) => row.projectId === selected.projectId && row.id !== selected.id)
          }
          onDeliver={canDeploy ? (input) => void send(input) : undefined}
          error={error?.batchId === selected.id ? error.message : null}
          onExclude={
            group && canTest && !pending && !selected.deployment
              ? (id) => {
                  const [key, items] = group;
                  const previous =
                    selected.mode === "check"
                      ? (picked[key] ?? items.slice(0, ASANA_BATCH_LIMIT).map((t) => t.threadId))
                      : selected.tasks.map((t) => t.threadId);
                  setPicked({ ...picked, [key]: previous.filter((thread) => thread !== id) });
                  navigate({ tab: "batches" });
                }
              : undefined
          }
          onStop={
            canStop
              ? () => void send({ action: "stop", id: selected.id, userGid, workspaceGid })
              : undefined
          }
        />
      </section>
    );
  }
  return (
    <section className="space-y-4">
      <h3 className="text-base font-semibold">{heading}</h3>
      {problem}
      {builder
        ? Array.from(groups, ([key, items]) => (
            <BatchSelection
              key={key}
              items={items}
              title={project(items[0]!.projectId)}
              disabled={pending || active.some((row) => row.projectId === items[0]!.projectId)}
              onStart={canTest ? (selection) => submit("test", selection) : undefined}
              picked={picked[key]}
              setPicked={(ids) => setPicked({ ...picked, [key]: ids })}
              onReview={(id) => navigate({ tab: "local", id })}
            />
          ))
        : null}
      {!visible.length && (!builder || !groups.size) ? (
        <div className="space-y-3 rounded-xl border bg-card p-5 text-sm">
          <p>
            {builder
              ? gt`Approve verified tasks to test them together on a local copy of staging.`
              : staging
                ? gt`Test a batch locally before reviewing a staging deployment.`
                : gt`Verify a batch on staging to prepare drafts and pull requests.`}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => navigate({ tab: builder ? "local" : staging ? "batches" : "staging" })}
          >
            {builder ? gt`Local runs` : staging ? gt`Batches` : gt`Staging`}
            <ChevronRightIcon />
          </Button>
        </div>
      ) : null}
      {ordered.length ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <h4 className="flex items-center gap-2 text-sm font-medium">
              <LayersIcon className="size-4 text-muted-foreground" />
              <T>Reports</T>
            </h4>
            {visible.length > count ? (
              <InlineButton tone="muted" onClick={() => setAll(!all)}>
                {all ? gt`Show less` : gt`Show all`}
              </InlineButton>
            ) : null}
          </div>
          <div className="divide-y overflow-hidden rounded-xl border bg-card">
            {ordered.slice(0, all ? undefined : count).map((batch) => (
              <ReportRow
                key={batch.id}
                title={project(batch.projectId)}
                batch={batch}
                open={() => {
                  setError(null);
                  navigate({ tab: view.tab, id: batch.id });
                }}
              />
            ))}
          </div>
        </>
      ) : null}
    </section>
  );
}

function BatchSelection({
  picked,
  setPicked,
  onReview,
  items,
  title,
  disabled,
  onStart,
}: {
  items: Props["runs"];
  picked: readonly string[] | undefined;
  setPicked: (ids: readonly string[]) => void;
  onReview: (id: string) => void;
  title: string;
  disabled: boolean;
  onStart: ((runs: Props["runs"]) => void) | undefined;
}) {
  const gt = useGT();

  const first = items[0]!;
  const selected = picked
    ? items.filter((item) => picked.includes(item.threadId))
    : items.slice(0, ASANA_BATCH_LIMIT);
  return (
    <div className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
          <span className="truncate">{title}</span>
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <GitBranchIcon className="size-3.5" />
            <code className="break-all">{first.stagingBranch ?? "staging"}</code>
          </span>
          {first.site ? (
            <Badge variant="secondary">
              {first.site.kind === "magento" ? gt`Magento cart` : gt`Craft CMS navigation`}
            </Badge>
          ) : null}
        </div>
        {first.site && onStart ? (
          <Button
            size="sm"
            disabled={disabled || !selected.length}
            onClick={() => onStart(selected)}
          >
            <PlayIcon />
            <T>Test batch locally</T> · {selected.length}
          </Button>
        ) : null}
      </div>
      {items.map((item) => (
        <div key={item.threadId} className="flex min-h-8 min-w-0 items-center gap-2 text-sm">
          <label className="flex min-w-0 flex-1 items-center gap-2">
            {first.site && onStart ? (
              <Checkbox
                aria-label={gt`Select ${{ task: item.key }}`}
                variant="contrast"
                checked={selected.includes(item)}
                disabled={
                  disabled || (!selected.includes(item) && selected.length === ASANA_BATCH_LIMIT)
                }
                onCheckedChange={(checked) => {
                  const next = checked
                    ? [...selected, item]
                    : selected.filter((run) => run !== item);
                  setPicked(next.map((run) => run.threadId));
                }}
              />
            ) : null}
            <code className="shrink-0 text-xs text-muted-foreground">{item.key}</code>
            <span className="truncate">
              {asanaTaskDisplayTitle({ name: item.name, customId: item.key }, item.key)}
            </span>
          </label>
          <InlineButton tone="muted" touchTarget="padded" onClick={() => onReview(item.threadId)}>
            <T>Review</T>
          </InlineButton>
        </div>
      ))}
      <p className="text-xs text-muted-foreground">
        {first.site
          ? gt`One temporary site for all selected tasks. No push or deployment.`
          : gt`Undo approval and verify with Magento or Craft CMS to test this task in a batch.`}
      </p>
    </div>
  );
}

function useReportLabels(batch: AsanaBatch) {
  const gt = useGT();
  const format = useClientSettings((s) => s.timestampFormat);
  const active = isAsanaBatchActive(batch);
  const stage = batch.deployment;
  const deploymentLabels = useDeploymentLabels();
  const conflicts = batch.tasks.flatMap((task) => task.conflicts);
  const labels = {
    preparing: gt`Combining changes`,
    building: gt`Preparing site`,
    checking: gt`Testing locally`,
    passed: batch.mode === "check" ? gt`No conflicts` : gt`Batch passed`,
    blocked: conflicts.length ? gt`Conflicts` : gt`Check required`,
    stopped: gt`Stopped`,
  };
  const tasks = {
    pending: active ? gt`Pending` : gt`Skipped`,
    applied: gt`Applied locally`,
    checking: active ? gt`Testing locally` : gt`Stopped`,
    passed: gt`Passed`,
    failed: gt`Failed`,
    conflict: gt`Conflicts`,
    changed: gt`Changed`,
  };
  const steps = {
    page: gt`Page load`,
    text: gt`Expected text`,
    quantity: gt`Quantity controls`,
    cart: gt`Guest cart`,
    stock: gt`Out of stock`,
    link: gt`Internal link`,
    back: gt`Back navigation`,
  };
  const problems = {
    target: gt`Staging branch unavailable. Check your local Git references.`,
    moved: gt`The staging branch moved during testing. Run the batch again.`,
    changed: gt`Files or approvals changed. Verify the affected tasks again.`,
    conflict: gt`Resolve the conflicts and verify again, or exclude this task from the batch.`,
    integrate: gt`Could not apply the changes. Check for duplicate or incompatible changes.`,
    workspace: gt`Could not verify the worktree and branch.`,
    ddev: gt`Check Docker, the stopped DDEV project, its local images and its MySQL volume.`,
    setup: gt`Could not prepare the isolated site. Check dependencies, the database and the page path.`,
    functional: gt`The site check failed. Check the page, expected text and local assets, then retry.`,
    cleanup: gt`Cleanup failed. Check the temporary worktree and Docker resources.`,
    interrupted: gt`The server restarted. Run the batch again.`,
  };
  const heading = stage?.verifiedAt
    ? gt`Delivery`
    : stage
      ? gt`Staging`
      : batch.mode === "check"
        ? gt`Conflict check`
        : gt`Local batch`;
  const base = batch.baseRef ?? batch.stagingBranch;
  const badge = (
    <Badge
      variant={
        active
          ? "info"
          : stage?.status === "blocked" || stage?.status === "stopped"
            ? "warning"
            : batch.status === "passed"
              ? "success"
              : batch.status === "blocked"
                ? "warning"
                : "secondary"
      }
    >
      {stage ? deploymentLabels[stage.status] : labels[batch.status]}
    </Badge>
  );
  const when = formatShortTimestamp(new Date(batch.startedAt).toISOString(), format);
  return { active, stage, deploymentLabels, heading, base, when, badge, tasks, steps, problems };
}

function ReportRow({ batch, title, open }: { batch: AsanaBatch; title: string; open: () => void }) {
  const gt = useGT();
  const { heading, base, when, badge, stage } = useReportLabels(batch);
  const done = batch.tasks.filter((t) =>
    stage ? t.stagingEvidence : t.status === "passed" || t.status === "failed",
  ).length;
  return (
    <button type="button" onClick={open} className="w-full text-start focus-visible:outline-ring">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-3 hover:bg-accent/50">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">
            {title} · {heading}
          </div>
          <div className="mt-1 truncate font-mono text-xs text-muted-foreground">
            {base} · {batch.tasks.map((t) => t.key).join(", ")}
          </div>
        </div>
        {stage?.verifiedAt ? (
          <span className="text-xs text-muted-foreground">{gt`${{ open: batch.tasks.filter((t) => t.prNumber).length }} of ${{ total: batch.tasks.length }} PRs open`}</span>
        ) : batch.status === "checking" || stage?.status === "checking" ? (
          <span className="text-xs text-muted-foreground">
            {done}/{batch.tasks.length}
          </span>
        ) : null}
        <span className="hidden text-xs text-muted-foreground sm:inline">{when}</span>
        {badge}
        <ChevronRightIcon className="size-4 text-muted-foreground" />
      </div>
    </button>
  );
}
function BatchReport({
  target,
  onDeliver,
  error,
  environmentId,
  batch,
  title,
  disabled,
  onStop,
  view,
  navigate,
  runs,
  onExclude,
  onConfigure,
  drafts,
  onEdit,
}: DraftProps & {
  environmentId: EnvironmentId;
  batch: AsanaBatch;
  target: AsanaStaging | undefined;
  onDeliver: ((input: AsanaBatchAction) => void) | undefined;
  error: string | null;
  title: string;
  disabled: boolean;
  onStop: (() => void) | undefined;
  view: AsanaView;
  navigate: NavigateAutoRun;
  runs: Props["runs"];
  onExclude: ((id: string) => void) | undefined;
  onConfigure: Props["onConfigure"];
}) {
  const gt = useGT();
  const { active, stage, deploymentLabels, heading, base, when, badge, tasks, steps, problems } =
    useReportLabels(batch);
  const stale =
    batch.mode === "test" &&
    batch.status === "passed" &&
    batch.tasks.some(
      (t) =>
        !runs.some(
          (r) =>
            r.threadId === t.threadId &&
            r.status === "approved" &&
            r.updatedAt === t.approvedAt &&
            r.evidence?.revision === t.revision,
        ),
    );
  const action =
    target && onDeliver && !stale
      ? {
          id: batch.id,
          target,
          version: stage?.version ?? 0,
          userGid: batch.userGid,
          workspaceGid: batch.workspaceGid,
        }
      : undefined;
  const delivery = view.tab === "delivery";
  const focus =
    batch.tasks.find((t) => t.threadId === view.taskId) ??
    batch.tasks.find(
      (t) => t.stagingFailure || ["failed", "conflict", "changed"].includes(t.status),
    ) ??
    batch.tasks.find((t) => stage?.verifiedAt && !t.prNumber) ??
    batch.tasks[0];
  const ready = batch.mode === "test" && batch.status === "passed";
  return (
    <div className="divide-y rounded-xl border bg-card text-sm">
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="wrap-anywhere text-base font-semibold">
              {title} · {delivery ? gt`Delivery` : heading}
            </h3>
            <div className="mt-1 break-all text-xs text-muted-foreground">
              <code>
                {base}
                {batch.baseSha ? " · " + batch.baseSha.slice(0, 10) : ""}
              </code>{" "}
              · {when}
            </div>
          </div>
          {active && onStop ? (
            <Button size="sm" variant="destructive" disabled={disabled} onClick={onStop}>
              <SquareIcon />
              {stage?.status === "opening"
                ? gt`Stop`
                : stage
                  ? gt`Stop verification`
                  : gt`Stop batch`}
            </Button>
          ) : null}
          {stage?.verifiedAt && !delivery ? (
            <Button size="sm" onClick={() => navigate({ tab: "delivery", id: batch.id })}>
              <T>Review delivery</T>
              <ChevronRightIcon />
            </Button>
          ) : ready && !stage && view.tab === "batches" ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => navigate({ tab: "staging", id: batch.id })}
            >
              <T>Review staging</T>
              <ChevronRightIcon />
            </Button>
          ) : null}
        </div>
        {delivery ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {badge}
            {gt`${{ open: batch.tasks.filter((t) => t.prNumber).length }} of ${{ total: batch.tasks.length }} PRs open`}
          </div>
        ) : null}
        {!stage ? (
          <div className="flex flex-wrap items-center gap-2">
            {badge}
            <span className="text-xs text-muted-foreground">
              <T>Local only. Nothing was pushed or deployed.</T>
            </span>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        {stale && !active ? (
          <p role="status" className="text-xs text-warning-foreground">
            {problems.changed}
          </p>
        ) : null}
        {delivery &&
        !active &&
        !stale &&
        stage &&
        batch.tasks.some((t) => !t.prNumber) &&
        (!target || !sameStagingTarget(target, stage.target)) ? (
          <p role="status" className="text-xs text-warning-foreground">
            <T>Check the staging settings and task approvals before continuing.</T>
          </p>
        ) : null}
        {(!delivery || stage?.problem || stage?.status !== "verified") &&
        (view.tab !== "batches" || stage) ? (
          <DeploymentPanel
            batch={batch}
            target={target}
            disabled={disabled || stale}
            onDeploy={
              action && onDeliver ? (kind) => onDeliver({ ...action, action: kind }) : undefined
            }
          />
        ) : null}
        {stale ||
        stage?.problem === "moved" ||
        stage?.problem === "changed" ||
        (batch.mode === "check" && !active && batch.status === "passed") ? (
          <Button size="sm" variant="outline" onClick={() => navigate({ tab: "batches" })}>
            <T>Review batch</T>
          </Button>
        ) : null}
        {view.tab === "staging" &&
        ((!stage && !target) || stage?.problem === "configuration" || stage?.problem === "auth") ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {!stage ? (
              <T>Check the staging settings and task approvals before continuing.</T>
            ) : null}
            {onConfigure ? (
              <Button variant="outline" size="sm" onClick={onConfigure}>
                <T>Configure</T>
              </Button>
            ) : null}
          </div>
        ) : null}
        {batchWarning(batch) ? (
          <p className="text-xs text-warning-foreground">
            <T>Review the screenshots and local environment warnings before continuing.</T>
          </p>
        ) : null}
        {active && !stage ? (
          <p
            className="text-xs text-muted-foreground"
            role="status"
          >{gt`${{ passed: batch.tasks.filter((t) => t.status === "passed").length }} of ${{ total: batch.tasks.length }} passed locally`}</p>
        ) : null}
        {batch.problem ? (
          <p role="status" className="text-sm text-warning-foreground">
            {problems[batch.problem]}
          </p>
        ) : null}
        {batch.problem === "cleanup" ? <code className="break-all text-xs">{batch.id}</code> : null}
      </div>
      {batch.tasks.map((task) => {
        const run = runs.find((r) => r.threadId === task.threadId);
        const draftKey = JSON.stringify([batch.id, stage?.commit, task.threadId]);
        const failed =
          task.stagingFailure ||
          task.failedCheck ||
          task.conflicts.length ||
          task.status === "changed";
        return (
          <Collapsible
            key={task.threadId}
            defaultOpen={task === focus || (!view.taskId && !!failed)}
          >
            <CollapsibleTrigger className="group w-full p-4 text-start">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <h4 className="wrap-anywhere font-medium">
                    {task.key} ·{" "}
                    {asanaTaskDisplayTitle({ name: task.name, customId: task.key }, task.key)}
                  </h4>
                  <code className="break-all text-xs text-muted-foreground">{task.branch}</code>
                </div>
                {stage?.verifiedAt && stage.task === task.threadId && stage.status === "opening" ? (
                  <Badge variant="info">{deploymentLabels.opening}</Badge>
                ) : task.prNumber ? (
                  <Badge variant="success">
                    <T>PR</T> {"#"}
                    {task.prNumber}
                  </Badge>
                ) : stage && task.stagingFailure ? (
                  <Badge variant="warning">
                    <T>Staging</T> · {tasks.failed}
                  </Badge>
                ) : stage && !task.stagingEvidence ? (
                  <Badge variant="secondary">
                    {stage.status === "checking" && stage.task === task.threadId
                      ? deploymentLabels.checking
                      : active
                        ? tasks.pending
                        : gt`Local batch` + " · " + tasks.passed}
                  </Badge>
                ) : batch.mode === "test" ? (
                  <Badge
                    variant={
                      task.status === "passed"
                        ? "success"
                        : ["failed", "conflict", "changed"].includes(task.status)
                          ? "warning"
                          : "secondary"
                    }
                  >
                    {tasks[task.status]}
                  </Badge>
                ) : null}
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground group-data-panel-open:rotate-90" />
              </div>
            </CollapsibleTrigger>
            <CollapsiblePanel animate={false}>
              <div className="space-y-3 px-4 pb-4">
                {task.conflicts.length ? (
                  <ul className="divide-y rounded-md border border-warning/40 bg-warning/5 px-3">
                    {task.conflicts.map((file) => (
                      <li key={file} className="break-all py-2 font-mono text-xs">
                        {file}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <RunFiles run={task} />
                {failed ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {run ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => navigate({ tab: "local", id: task.threadId })}
                      >
                        <T>Review changes</T>
                      </Button>
                    ) : null}
                    {onExclude && run?.status === "approved" && run.site ? (
                      <Button variant="outline" size="sm" onClick={() => onExclude(task.threadId)}>
                        <T>Exclude from selection</T>
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                {task.stagingFailure ? (
                  <p className="text-xs text-warning-foreground">
                    <T>Staging</T> ·{" "}
                    {task.stagingFailure.device === "desktop" ? gt`Desktop` : gt`Mobile`} ·{" "}
                    {steps[task.stagingFailure.step]}
                  </p>
                ) : null}
                {task.failedCheck ? (
                  <p className="text-xs text-warning-foreground">
                    {task.failedCheck.device === "desktop" ? gt`Desktop` : gt`Mobile`} ·{" "}
                    {steps[task.failedCheck.step]}
                  </p>
                ) : null}
                {task.site && batch.mode === "test" && (!task.evidence || task.stagingFailure) ? (
                  <p className="wrap-anywhere text-xs text-muted-foreground">
                    {task.site.kind === "magento" ? gt`Magento cart` : gt`Craft CMS navigation`} · /
                    {task.site.path}
                    {task.site.expected ? " · “" + task.site.expected + "”" : ""}
                  </p>
                ) : null}
                {task.stagingEvidence ? (
                  <StagingComparison task={task} environmentId={environmentId} />
                ) : stage ? (
                  <details className="space-y-2 text-xs">
                    <summary className="cursor-pointer text-muted-foreground">
                      <T>Local batch</T> · {tasks.passed}
                    </summary>
                    <RunEvidence run={task} environmentId={environmentId} removed />
                  </details>
                ) : (
                  <RunEvidence
                    run={task}
                    environmentId={environmentId}
                    removed={!active && batch.problem !== "cleanup"}
                  />
                )}
                {delivery &&
                stage?.verifiedAt &&
                task.stagingEvidence?.revision === stage.commit ? (
                  <TaskDelivery
                    environmentId={environmentId}
                    task={task}
                    stage={stage}
                    disabled={active || disabled}
                    gid={run?.gid}
                    edits={drafts[draftKey]}
                    onEdit={(next) => onEdit(draftKey, next)}
                    onCreate={
                      action && onDeliver && sameStagingTarget(action.target, stage.target)
                        ? () => onDeliver({ ...action, action: "pr", threadId: task.threadId })
                        : undefined
                    }
                  />
                ) : null}
              </div>
            </CollapsiblePanel>
          </Collapsible>
        );
      })}
    </div>
  );
}
