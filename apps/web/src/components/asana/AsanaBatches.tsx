import { useAtomValue } from "@effect/atom-react";
import { asanaErrorMessage } from "@t3tools/client-runtime/state/asana";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  ASANA_BATCH_LIMIT,
  ASANA_BATCH_HISTORY_LIMIT,
  asanaStagingTarget,
  isAsanaBatchActive,
  sameStagingTarget,
  type AsanaAutoRunConfig,
  type AsanaBatch,
  type AsanaBatchAction,
  type AsanaBatchTask,
  type AsanaDeployment,
  type AsanaLocalRun,
  type AsanaStaging,
} from "@t3tools/contracts/asana";
import { T, useGT } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronRightIcon,
  ArrowUpRightIcon,
  CircleCheckIcon,
  XIcon,
  CloudUploadIcon,
  DownloadIcon,
  GitBranchIcon,
  LayersIcon,
  PlayIcon,
  SquareIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { useClientSettings } from "~/hooks/useSettings";
import { asanaEnvironment } from "~/state/asana";
import { useEnvironmentQuery, type EnvironmentQueryView } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatShortTimestamp, formatDateTimeTimestamp } from "~/timestampFormat";
import { downloadMedia } from "../media/mediaContent";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { Capture, LocalRunHistory, RunEvidence, RunFiles } from "./AsanaLocalRuns";
import {
  AsanaTaskLink,
  RetryAlert,
  AutoRunError,
  AutoRunGroup,
  CopyTextButton,
  taskTitle,
  useAutoRun,
  useAutoRunLabels,
  type AsanaView,
  type DraftEdits,
} from "./asanaAutoRunUi";

const DUTCH_TASK_RE =
  /\b(de|het|een|voor|naar|met|van|op|aan|bij|niet|wordt|wijzigen|toevoegen|aanpassen|verbeteren|plaatsen|mobiel|winkelwagen|optimalisatie|overzicht|nieuws|verwijderen|aanpassing|fout|knop|pagina|maken|tonen|producten|wijziging|zoeken|oplossen|formulier|veranderen|vervangen)\b|pagina\b|overzicht\b/i;

type DraftProps = {
  drafts: Readonly<Record<string, DraftEdits>>;
  onEdit: (key: string, edits: DraftEdits) => void;
};
type ActivityProps = DraftProps & {
  olderArchivedTasks: number;
  onEmptyDelivery: () => void;
  picked: Record<string, readonly string[]>;
  setPicked: (next: Record<string, readonly string[]>) => void;
  view: AsanaView;
  batches: readonly AsanaBatch[];
  unavailable: boolean;
  onConfigure: (() => void) | undefined;
  config: AsanaAutoRunConfig | null;
  runs: readonly AsanaLocalRun[];
};

const batchWarning = (batch: AsanaBatch) =>
  batch.tasks.some(
    (t) =>
      t.evidence?.flow?.differentLock ||
      t.evidence?.flow?.missingImages ||
      t.stagingEvidence?.flow?.missingImages,
  );

function draftText(task: AsanaBatchTask, language: "nl" | "en", origin: string) {
  const title = taskTitle(task);
  const cart = task.site?.kind === "magento";
  const nl = language === "nl";
  return [
    nl
      ? `De wijziging voor ‘${title}’ staat op staging.`
      : `The change for “${title}” is ready on staging.`,
    nl
      ? cart
        ? "Ik heb op desktop en mobiel het aantal gewijzigd en de inhoud van de winkelwagen gecontroleerd."
        : "Ik heb op desktop en mobiel een interne link geopend en gecontroleerd of ik terug kon naar de oorspronkelijke pagina."
      : cart
        ? "I changed the quantity and checked the cart contents on desktop and mobile."
        : "I followed an internal link and checked that I could get back to the original page on desktop and mobile.",
    task.stagingEvidence?.flow?.missingImages
      ? nl
        ? "Bij de controle zijn niet alle afbeeldingen geladen."
        : "Some images did not load during verification."
      : "",
    origin + (task.stagingEvidence?.flow?.path ?? "/"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

function PublishConfirmation(p: {
  title: string;
  trigger?: string;
  description: string;
  details: string;
  disabled: boolean;
  onConfirm: () => void;
}) {
  return (
    <Dialog>
      <DialogTrigger render={<Button size="sm" disabled={p.disabled} />}>
        {p.trigger ?? p.title}
      </DialogTrigger>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{p.title}</DialogTitle>
          <DialogDescription>{p.description}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <pre className="whitespace-pre-wrap break-all rounded-lg border bg-muted/40 p-3 text-xs">
            {p.details}
          </pre>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </DialogClose>
          <DialogClose render={<Button disabled={p.disabled} onClick={p.onConfirm} />}>
            {p.title}
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function PullRequestLink({ stage, number }: { stage: AsanaDeployment; number: number }) {
  return (
    <InlineButton
      render={
        <a
          href={`https://github.com/${stage.target.repository}/pull/${number}`}
          target="_blank"
          rel="noopener noreferrer"
        />
      }
    >
      <T>PR</T> {"#"}
      {number}
      <ArrowUpRightIcon className="size-3" />
    </InlineButton>
  );
}

type ArchiveChange = { batchId: string; threadId: string; action: "archive" | "restore" };

function OlderArchive({
  rows,
  page,
  offset,
  setOffset,
}: {
  rows: (b: AsanaBatch, t: AsanaBatchTask) => ReactNode;
  page: EnvironmentQueryView<readonly AsanaBatch[]>;
  offset: number | null;
  setOffset: (value: number | null) => void;
}) {
  if (offset === null)
    return (
      <InlineButton onClick={() => setOffset(0)}>
        <T>Show older deliveries</T>
      </InlineButton>
    );
  if (page.error) return <RetryAlert error={page.error} onRetry={page.refresh} />;
  const size = ASANA_BATCH_HISTORY_LIMIT;
  return (
    <div className="space-y-2">
      <div className="flex gap-3">
        <InlineButton onClick={() => setOffset(offset === 0 ? null : offset - size)}>
          {offset === 0 ? <T>Show less</T> : <T>Previous</T>}
        </InlineButton>
        {page.data && page.data.length > size && (
          <InlineButton onClick={() => setOffset(offset + size)}>
            <T>Next</T>
          </InlineButton>
        )}
      </div>
      {!page.data ? (
        <T>Loading…</T>
      ) : page.data.length > 0 ? (
        <div className="divide-y rounded-xl border bg-card px-3">
          {page.data.slice(0, size).flatMap((b) => b.tasks.map((t) => rows(b, t)))}
        </div>
      ) : null}
    </div>
  );
}

export function AsanaLocalActivity(p: ActivityProps) {
  const gt = useGT();
  const { environmentId, userGid, workspaceGid, navigate, project } = useAutoRun();
  const { site: siteLabels } = useAutoRunLabels();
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
  const canArchive = useAtomValue(
    asanaEnvironment.batchAction.permissionAtom(environmentId, { action: "archive" }),
  );
  const canRestore = useAtomValue(
    asanaEnvironment.batchAction.permissionAtom(environmentId, { action: "restore" }),
  );
  const format = useClientSettings((s) => s.timestampFormat);
  const [notice, setNotice] = useState<ArchiveChange | null>(null);
  const canDeploy = useAtomValue(
    asanaEnvironment.batchAction.permissionAtom(environmentId, { action: "deploy" }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{
    batchId?: string;
    message: string;
    change?: ArchiveChange;
  } | null>(null);
  const [all, setAll] = useState(false);

  const active: AsanaBatch[] = [];
  const activeProjects = new Set<string>();
  const verifiedApprovals = new Set<string>();
  for (const b of p.batches) {
    if (isAsanaBatchActive(b)) {
      active.push(b);
      activeProjects.add(b.projectId);
    }
    if (b.deployment?.verifiedAt)
      for (const t of b.tasks)
        if (t.approvedAt !== undefined) verifiedApprovals.add(`${t.threadId}\0${t.approvedAt}`);
  }
  const groups = new Map<string, AsanaLocalRun[]>();
  for (const r of p.runs) {
    if (
      r.status !== "approved" ||
      r.stagingVerified ||
      verifiedApprovals.has(`${r.threadId}\0${r.updatedAt}`)
    )
      continue;
    const key = `${r.projectId}\0${r.stagingBranch ?? "staging"}\0${r.site?.kind ?? ""}`;
    const list = groups.get(key) ?? [];
    list.push(r);
    groups.set(key, list);
  }

  const { view } = p;
  const builder = view.tab === "batches";
  const staging = view.tab === "staging";
  const delivery = view.tab === "delivery";
  const visible = p.batches.filter(
    (b) =>
      builder ||
      (staging ? b.mode === "test" && b.status === "passed" : Boolean(b.deployment?.verifiedAt)),
  );
  const sub = view.submitted;
  const selected = sub
    ? visible.find(
        (b) =>
          b.mode === sub.mode &&
          !sub.previous.includes(b.id) &&
          b.tasks.length === sub.threadIds.length &&
          b.tasks.every((t) => sub.threadIds.includes(t.threadId)),
      )
    : visible.find((b) => b.id === view.id);
  const older = selected || !delivery ? 0 : p.olderArchivedTasks;
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [offset, setOffset] = useState<number | null>(null);
  const page = useEnvironmentQuery(
    archiveOpen && older > 0 && offset !== null
      ? asanaEnvironment.batches({ environmentId, input: { archiveOffset: offset } })
      : null,
  );
  const ordered = visible.toSorted(
    (a, b) => Number(isAsanaBatchActive(b)) - Number(isAsanaBatchActive(a)),
  );
  const count = Math.max(5, active.length);

  const send = async (input: AsanaBatchAction, undo = false) => {
    setError(null);
    setNotice(null);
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
          previous: p.batches.map((b) => b.id),
        },
      });
    }
    if (input.action === "restore" || input.action === "archive") {
      const change = { batchId: input.id, threadId: input.threadId, action: input.action };
      if (result._tag === "Failure")
        setError({
          ...(undo ? {} : { change }),
          message: asanaErrorMessage(squashAtomCommandFailure(result)) ?? gt`The request failed.`,
        });
      else {
        setNotice(change);
        if (
          input.action === "archive" &&
          selected?.id === input.id &&
          selected.tasks.every((t) => t.archivedAt !== undefined || t.threadId === input.threadId)
        )
          p.onEmptyDelivery();
      }
    } else if (result._tag === "Failure")
      setError({
        ...("id" in input ? { batchId: input.id } : {}),
        message: asanaErrorMessage(squashAtomCommandFailure(result)) ?? gt`The request failed.`,
      });
  };
  const submit = (action: "check" | "test", items: readonly AsanaLocalRun[]) =>
    void send({
      userGid,
      workspaceGid,
      action,
      tasks: items.map(({ threadId, updatedAt }) => ({ threadId, updatedAt })),
    });
  const pending = busy || p.unavailable;
  const dismissError = () => setError(null);
  const problem = error && <AutoRunError message={error.message} onDismiss={dismissError} />;

  if (view.tab === "local")
    return (
      <>
        {problem}
        {p.runs.length ? (
          <LocalRunHistory
            verifiedApprovals={verifiedApprovals}
            runs={p.runs}
            selected={view.id}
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

  const choices = Array.from(groups, ([key, items]) => ({ key, items, first: items[0]! }));
  const current =
    choices.find(({ items }) => items.some((task) => task.threadId === view.taskId)) ?? choices[0];
  const heading = builder ? gt`Batches` : staging ? gt`Staging` : gt`Delivery`;
  const archived: Array<{ batch: AsanaBatch; task: AsanaBatchTask }> = [];
  const history: AsanaBatch[] = [];
  const queue: AsanaBatch[] = [];
  for (const batch of ordered) {
    if (delivery) {
      for (const task of batch.tasks) {
        if (task.archivedAt !== undefined && (!selected || selected === batch))
          archived.push({ batch, task });
      }
      if (batch.tasks.every((t) => t.archivedAt !== undefined)) continue;
    }
    if (
      !builder &&
      (staging
        ? batch.deployment?.verifiedAt
        : batch.tasks.every((t) => t.prNumber || t.archivedAt !== undefined))
    )
      history.push(batch);
    else queue.push(batch);
  }
  const changeArchive = (
    batch: AsanaBatch,
    task: AsanaBatchTask,
    action: "archive" | "restore",
    undo = false,
  ) => {
    if (!batch.deployment) return;
    void send(
      {
        action,
        userGid,
        workspaceGid,
        id: batch.id,
        threadId: task.threadId,
        version: batch.deployment.version,
      },
      undo,
    );
  };
  const archiveOnly = delivery && selected?.tasks.every((t) => t.archivedAt !== undefined);
  const featured = builder ? undefined : queue[0];
  const rendered = archiveOnly ? undefined : (selected ?? featured);
  const change = error?.change;
  const matchesChange = (batch: AsanaBatch, task: AsanaBatchTask) =>
    batch.id === change?.batchId && task.threadId === change.threadId;
  const inlineArchive =
    change?.action === "archive" &&
    canArchive &&
    rendered?.tasks.some((t) => t.archivedAt === undefined && matchesChange(rendered, t));
  const inlineRestore =
    change?.action === "restore" &&
    canRestore &&
    (archiveOpen || archiveOnly) &&
    (archived.some(({ batch, task }) => matchesChange(batch, task)) ||
      (!page.error &&
        page.data
          ?.slice(0, ASANA_BATCH_HISTORY_LIMIT)
          .some((b) => b.tasks.some((t) => matchesChange(b, t)))));
  const inlineError =
    inlineArchive ||
    inlineRestore ||
    (error?.batchId !== undefined && error.batchId === rendered?.id);
  const noticeBatch = notice && visible.find((b) => b.id === notice.batchId);
  const noticeTask = noticeBatch?.tasks.find((t) => t.threadId === notice?.threadId);
  const restored = notice?.action === "restore";
  const destination =
    noticeBatch && history.includes(noticeBatch)
      ? gt`All PRs created`
      : noticeBatch === featured
        ? gt`Delivery`
        : gt`Other batches`;
  const feedback = noticeBatch &&
    noticeTask &&
    (!selected || selected === noticeBatch) &&
    restored === (noticeTask.archivedAt === undefined) && (
      <div
        role="status"
        className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2 text-xs shadow-sm"
      >
        <CircleCheckIcon className="size-4 text-success" />
        <span className="min-w-24 flex-1">
          {restored
            ? gt`${{ key: noticeTask.key }} restored to ${{ destination }}`
            : gt`${{ key: noticeTask.key }} archived`}
        </span>
        {restored ? (
          <InlineButton
            onClick={() => {
              setNotice(null);
              navigate({ tab: "delivery", id: noticeBatch.id, taskId: noticeTask.threadId });
            }}
          >
            <T>View task</T>
          </InlineButton>
        ) : (
          canRestore && (
            <InlineButton
              disabled={pending || isAsanaBatchActive(noticeBatch)}
              onClick={() => changeArchive(noticeBatch, noticeTask, "restore", true)}
            >
              <T>Undo</T>
            </InlineButton>
          )
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Dismiss`}
          onClick={() => setNotice(null)}
        >
          <XIcon />
        </Button>
      </div>
    );
  const archiveRow = (batch: AsanaBatch, task: AsanaBatchTask) => {
    const failed = error?.change?.action === "restore" && matchesChange(batch, task);
    const disabled = pending || isAsanaBatchActive(batch);
    const gid = task.gid ?? p.runs.find((run) => run.threadId === task.threadId)?.gid;
    const restore = () => changeArchive(batch, task, "restore");
    return (
      <div key={batch.id + ":" + task.threadId} className="space-y-2 py-3">
        <div className="flex items-center gap-3">
          <ArchiveIcon className="hidden size-4 shrink-0 text-muted-foreground @xl:block" />
          <div className="min-w-0 flex-1">
            <div className="wrap-anywhere text-sm font-medium">{taskTitle(task)}</div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <code>{task.key}</code>
              <span className="max-w-full truncate">{project(batch.projectId)}</span>
              <code className="max-w-full truncate">{batch.stagingBranch}</code>
              {task.archivedAt !== undefined && (
                <span>
                  {formatDateTimeTimestamp(new Date(task.archivedAt).toISOString(), format)}
                </span>
              )}
              {gid && task.projectGid && (
                <AsanaTaskLink projectGid={task.projectGid} gid={gid} withIcon />
              )}
              {task.prNumber && batch.deployment && (
                <PullRequestLink stage={batch.deployment} number={task.prNumber} />
              )}
            </div>
          </div>
          {canRestore && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={gt`Restore ${{ task: task.key }}`}
              disabled={disabled}
              onClick={restore}
            >
              <ArchiveRestoreIcon />
              <T>Restore</T>
            </Button>
          )}
        </div>
        {failed && canRestore && (
          <AutoRunError
            onDismiss={dismissError}
            message={error.message}
            retry={restore}
            disabled={disabled}
          />
        )}
      </div>
    );
  };
  const archive = archived.length > 0 && (
    <AutoRunGroup
      label={gt`Archived`}
      count={archived.length + older}
      collapsed={!archiveOnly}
      onOpenChange={(open) => {
        setArchiveOpen(open);
        if (!open) setOffset(null);
      }}
    >
      <div className="space-y-3">
        <div className="divide-y rounded-xl border bg-card px-3">
          {archived
            .toSorted((a, b) => b.task.archivedAt! - a.task.archivedAt!)
            .map(({ batch, task }) => archiveRow(batch, task))}
        </div>
        {older > 0 && (
          <OlderArchive rows={archiveRow} page={page} offset={offset} setOffset={setOffset} />
        )}
      </div>
    </AutoRunGroup>
  );
  const remaining = featured ? queue.slice(1) : queue;
  const report = (selected: AsanaBatch) => {
    const selectedThreads = new Set(selected.tasks.map((t) => t.threadId));
    const group = choices.find(({ items }) =>
      items.some((item) => selectedThreads.has(item.threadId)),
    );
    return (
      <BatchReport
        key={selected.id + ":" + (view.taskId ?? "")}
        title={project(selected.projectId)}
        batch={selected}
        target={asanaStagingTarget(p.config, selected)}
        view={view}
        drafts={p.drafts}
        onEdit={p.onEdit}
        onConfigure={p.onConfigure}
        runs={p.runs}
        disabled={
          pending ||
          active.some((row) => row.projectId === selected.projectId && row.id !== selected.id)
        }
        archiveError={
          error?.change?.action === "archive" && error.change.batchId === selected.id
            ? { threadId: error.change.threadId, message: error.message }
            : null
        }
        archiveDisabled={pending || isAsanaBatchActive(selected)}
        onArchive={
          delivery && canArchive ? (task) => changeArchive(selected, task, "archive") : undefined
        }
        onDeliver={canDeploy ? (input) => void send(input) : undefined}
        onDismissError={dismissError}
        error={error?.batchId === selected.id ? error.message : null}
        onExclude={
          group && canTest && !pending && !selected.deployment
            ? (id) => {
                const { key, items } = group;
                const previous =
                  selected.mode === "check"
                    ? (p.picked[key] ?? items.slice(0, ASANA_BATCH_LIMIT).map((t) => t.threadId))
                    : selected.tasks.map((t) => t.threadId);
                p.setPicked({ ...p.picked, [key]: previous.filter((thread) => thread !== id) });
                navigate({ tab: "batches", taskId: id });
              }
            : undefined
        }
        onStop={
          canStop
            ? () => void send({ action: "stop", id: selected.id, userGid, workspaceGid })
            : undefined
        }
      />
    );
  };
  if (selected)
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
        {!inlineError && problem}
        {feedback}
        {archiveOnly ? (
          <h3 className="text-xl font-semibold tracking-tight">{project(selected.projectId)}</h3>
        ) : (
          report(selected)
        )}
        {archive}
      </section>
    );
  const rows = (items: readonly AsanaBatch[]) => (
    <div className="divide-y overflow-hidden rounded-xl border bg-card">
      {items.map((batch) => (
        <ReportRow
          key={batch.id}
          title={project(batch.projectId)}
          batch={
            delivery
              ? { ...batch, tasks: batch.tasks.filter((t) => t.archivedAt === undefined) }
              : batch
          }
          open={() => {
            setError(null);
            navigate({ tab: view.tab, id: batch.id });
          }}
        />
      ))}
    </div>
  );
  return (
    <section className="space-y-5">
      <div className="space-y-1">
        <h3 className="text-xl font-semibold tracking-tight">{heading}</h3>
        {builder && groups.size > 0 && (
          <p className="text-xs text-muted-foreground">
            <T>Test approved tasks together on a local copy of staging.</T>
          </p>
        )}
      </div>
      {feedback}
      {!inlineError && problem}
      {!builder && visible.length > 0 && !featured && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <CircleCheckIcon className="size-4 text-success" />
          {staging ? gt`No staging deployments pending` : gt`No pull requests pending`}
        </p>
      )}
      {featured && report(featured)}
      {builder && current && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-medium">
              <T>Build a batch</T>
            </h4>
            {choices.length > 1 && (
              <div className="min-w-0 overflow-x-auto">
                <ToggleGroup
                  aria-label={gt`Batches`}
                  value={[current.first.threadId]}
                  onValueChange={([taskId]) => {
                    if (taskId) navigate({ tab: "batches", taskId });
                  }}
                >
                  {choices.map(({ key, first, items }) => (
                    <ToggleGroupItem key={key} value={first.threadId}>
                      {project(first.projectId)}
                      {choices.some(
                        (other) => other.key !== key && other.first.projectId === first.projectId,
                      ) && (
                        <>
                          {" "}
                          · {first.stagingBranch ?? "staging"} ·{" "}
                          {first.site ? siteLabels.kind(first.site) : gt`Local runs`}
                        </>
                      )}
                      <Badge variant="secondary">{items.length}</Badge>
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
            )}
          </div>
          <BatchSelection
            key={current.key}
            items={current.items}
            title={project(current.first.projectId)}
            disabled={pending || activeProjects.has(current.first.projectId)}
            onStart={canTest ? (selection) => submit("test", selection) : undefined}
            picked={p.picked[current.key]}
            setPicked={(ids) => p.setPicked({ ...p.picked, [current.key]: ids })}
          />
        </section>
      )}
      {!visible.length && (!builder || !groups.size) && (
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
      )}
      {remaining.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="flex items-center gap-2 text-sm font-medium">
              {builder ? gt`Recent reports` : gt`Other batches`}
              <Badge variant="secondary">{remaining.length}</Badge>
            </h4>
            {remaining.length > count && (
              <InlineButton tone="muted" onClick={() => setAll(!all)}>
                {all ? gt`Show less` : gt`Show all`}
              </InlineButton>
            )}
          </div>
          {rows(remaining.slice(0, all ? undefined : count))}
        </section>
      )}
      {(history.length > 0 || archive) && (
        <div className="[&>section]:mb-5">
          <AutoRunGroup
            label={staging ? gt`Verified on staging` : gt`All PRs created`}
            count={history.length}
            collapsed={!staging || history.length > 5}
          >
            {rows(history)}
          </AutoRunGroup>
          {archive}
        </div>
      )}
    </section>
  );
}

function BatchSelection(p: {
  items: readonly AsanaLocalRun[];
  picked: readonly string[] | undefined;
  setPicked: (ids: readonly string[]) => void;
  title: string;
  disabled: boolean;
  onStart: ((runs: readonly AsanaLocalRun[]) => void) | undefined;
}) {
  const gt = useGT();
  const { navigate } = useAutoRun();
  const { site: siteLabels } = useAutoRunLabels();
  const first = p.items[0]!;
  const pickedSet = p.picked ? new Set(p.picked) : null;
  const selected = pickedSet
    ? p.items.filter((item) => pickedSet.has(item.threadId))
    : p.items.slice(0, ASANA_BATCH_LIMIT);
  const selectedSet = new Set(selected);
  return (
    <div className="divide-y rounded-xl border bg-card px-4">
      <div className="flex flex-wrap items-center justify-between gap-2 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
          <LayersIcon className="size-4 text-muted-foreground" />
          <span className="truncate">{p.title}</span>
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <GitBranchIcon className="size-3.5" />
            <code className="break-all">{first.stagingBranch ?? "staging"}</code>
          </span>
          {first.site && <Badge variant="secondary">{siteLabels.kind(first.site)}</Badge>}
        </div>
      </div>
      {p.items.map((item) => {
        const checked = selectedSet.has(item);
        return (
          <div key={item.threadId} className="flex min-w-0 items-center gap-3 py-3 text-sm">
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
              {first.site && p.onStart && (
                <Checkbox
                  aria-label={gt`Select ${{ task: item.key }}`}
                  variant="contrast"
                  checked={checked}
                  disabled={p.disabled || (!checked && selected.length === ASANA_BATCH_LIMIT)}
                  onCheckedChange={(next) =>
                    p.setPicked(
                      (next ? [...selected, item] : selected.filter((r) => r !== item)).map(
                        (r) => r.threadId,
                      ),
                    )
                  }
                />
              )}
              <span className="min-w-0">
                <span className="block wrap-anywhere font-medium @xl:truncate">
                  {taskTitle(item)}
                </span>
                <code className="mt-1 block truncate text-xs text-muted-foreground">
                  {item.key} · {item.branch}
                </code>
              </span>
            </label>
            <InlineButton
              tone="muted"
              touchTarget="padded"
              onClick={() => navigate({ tab: "local", id: item.threadId })}
            >
              <T>Review</T>
            </InlineButton>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center justify-between gap-3 py-3">
        <div className="space-y-1 text-xs text-muted-foreground">
          {first.site && p.onStart && (
            <p>{gt`${{ count: selected.length }} of ${{ limit: p.items.length }} selected`}</p>
          )}
          <p>
            {first.site
              ? gt`One temporary site for all selected tasks. No push or deployment.`
              : gt`Undo approval and verify with Magento or Craft CMS to test this task in a batch.`}
          </p>
        </div>
        {first.site && p.onStart && (
          <Button
            size="sm"
            disabled={p.disabled || !selected.length}
            onClick={() => p.onStart?.(selected)}
          >
            <PlayIcon />
            <T>Test batch locally</T>
          </Button>
        )}
      </div>
    </div>
  );
}

function useReportMeta(batch: AsanaBatch) {
  const gt = useGT();
  const format = useClientSettings((s) => s.timestampFormat);
  const { deployment: deploymentLabels, problems: shared } = useAutoRunLabels();
  const active = isAsanaBatchActive(batch);
  const stage = batch.deployment;
  const labels = {
    preparing: gt`Combining changes`,
    building: gt`Preparing site`,
    checking: gt`Testing locally`,
    passed: batch.mode === "check" ? gt`No conflicts` : gt`Batch passed`,
    blocked: batch.tasks.some((t) => t.conflicts.length > 0) ? gt`Conflicts` : gt`Check required`,
    stopped: gt`Stopped`,
  };
  const expired =
    batch.evidenceExpired && batch.tasks.some((t) => t.archivedAt === undefined && !t.prNumber);
  const variant = active
    ? "info"
    : expired ||
        stage?.status === "blocked" ||
        stage?.status === "stopped" ||
        batch.status === "blocked"
      ? "warning"
      : batch.status === "passed"
        ? "success"
        : "secondary";
  return {
    active,
    stage,
    deploymentLabels,
    heading: stage?.verifiedAt
      ? gt`Delivery`
      : stage
        ? gt`Staging`
        : batch.mode === "check"
          ? gt`Conflict check`
          : gt`Local batch`,
    base: batch.baseRef ?? batch.stagingBranch,
    when: formatShortTimestamp(new Date(batch.startedAt).toISOString(), format),
    badge: (
      <Badge variant={variant}>
        {expired
          ? gt`Check required`
          : stage
            ? deploymentLabels[stage.status]
            : labels[batch.status]}
      </Badge>
    ),
    tasks: {
      pending: active ? gt`Pending` : gt`Skipped`,
      applied: gt`Applied locally`,
      checking: active ? gt`Testing locally` : gt`Stopped`,
      passed: gt`Passed`,
      failed: gt`Failed`,
      conflict: gt`Conflicts`,
      changed: gt`Changed`,
    },
    steps: {
      page: gt`Page load`,
      text: gt`Expected text`,
      quantity: gt`Quantity controls`,
      cart: gt`Guest cart`,
      stock: gt`Out of stock`,
      link: gt`Internal link`,
      back: gt`Back navigation`,
    },
    problems: {
      ...shared,
      target: gt`Staging branch unavailable. Check your local Git references.`,
      moved: gt`The staging branch moved during testing. Run the batch again.`,
      conflict: gt`Resolve the conflicts and verify again, or exclude this task from the batch.`,
      integrate: gt`Could not apply the changes. Check for duplicate or incompatible changes.`,
      interrupted: gt`The server restarted. Run the batch again.`,
    },
  };
}

function ReportRow({ batch, title, open }: { batch: AsanaBatch; title: string; open: () => void }) {
  const gt = useGT();
  const { heading, base, when, badge, stage } = useReportMeta(batch);
  const done = batch.tasks.filter((t) =>
    stage ? Boolean(t.stagingEvidence) : t.status === "passed" || t.status === "failed",
  ).length;
  return (
    <button type="button" onClick={open} className="w-full text-start focus-visible:outline-ring">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-3 hover:bg-accent/50">
        <LayersIcon className="hidden size-4 shrink-0 text-muted-foreground @xl:block" />
        <div className="min-w-0 basis-full @xl:flex-1">
          <div className="truncate text-sm font-medium">
            {title} · {heading}
          </div>
          <div className="mt-1 truncate font-mono text-xs text-muted-foreground">
            {base} · {batch.tasks.map((t) => t.key).join(", ")}
          </div>
        </div>
        {stage?.verifiedAt ? (
          batch.tasks.every((t) => t.archivedAt !== undefined) ? (
            <Badge variant="secondary">
              <T>Archived</T>
            </Badge>
          ) : (
            <span className="text-xs text-muted-foreground">{gt`${{ open: batch.tasks.filter((t) => t.prNumber).length }} of ${{ total: batch.tasks.length }} PRs created`}</span>
          )
        ) : batch.status === "checking" || stage?.status === "checking" ? (
          <span className="text-xs text-muted-foreground">
            {done}/{batch.tasks.length}
          </span>
        ) : null}
        <span className="hidden text-xs text-muted-foreground @2xl:inline">{when}</span>
        {badge}
        <ChevronRightIcon className="ml-auto size-4 shrink-0 text-muted-foreground" />
      </div>
    </button>
  );
}

function BatchReport(
  p: DraftProps & {
    batch: AsanaBatch;
    target: AsanaStaging | undefined;
    archiveError: { threadId: string; message: string } | null;
    archiveDisabled: boolean;
    onArchive: ((task: AsanaBatchTask) => void) | undefined;
    onDeliver: ((input: AsanaBatchAction) => void) | undefined;
    error: string | null;
    onDismissError: () => void;
    title: string;
    disabled: boolean;
    onStop: (() => void) | undefined;
    view: AsanaView;
    runs: readonly AsanaLocalRun[];
    onExclude: ((id: string) => void) | undefined;
    onConfigure: (() => void) | undefined;
  },
) {
  const gt = useGT();
  const { navigate } = useAutoRun();
  const { site: siteLabels } = useAutoRunLabels();
  const { batch, target, view } = p;
  const { active, stage, deploymentLabels, heading, base, when, badge, tasks, steps, problems } =
    useReportMeta(batch);
  const runsByThread = new Map(p.runs.map((r) => [r.threadId, r]));
  const stale =
    batch.evidenceExpired ||
    (batch.mode === "test" &&
      batch.status === "passed" &&
      batch.tasks.some((t) => {
        const r = runsByThread.get(t.threadId);
        return (
          !r ||
          r.status !== "approved" ||
          r.updatedAt !== t.approvedAt ||
          r.evidence?.revision !== t.revision
        );
      }));
  const expired =
    batch.evidenceExpired || (stale && batch.tasks.some((t) => !runsByThread.has(t.threadId)));
  const action =
    target && p.onDeliver && !stale
      ? {
          id: batch.id,
          target,
          version: stage?.version ?? 0,
          userGid: batch.userGid,
          workspaceGid: batch.workspaceGid,
        }
      : undefined;
  const delivery = view.tab === "delivery";
  const deployment = (!delivery || stage?.problem || stage?.status !== "verified") &&
    (view.tab !== "batches" || stage) && (
      <DeploymentPanel
        batch={batch}
        target={target}
        expired={expired}
        disabled={p.disabled || stale}
        onDeploy={
          action && p.onDeliver ? (kind) => p.onDeliver?.({ ...action, action: kind }) : undefined
        }
      />
    );
  const shownTasks = delivery ? batch.tasks.filter((t) => t.archivedAt === undefined) : batch.tasks;
  const pendingPRs = shownTasks.some((t) => !t.prNumber);
  const focus =
    shownTasks.find((t) => t.threadId === view.taskId) ??
    shownTasks.find(
      (t) => t.stagingFailure || ["failed", "conflict", "changed"].includes(t.status),
    ) ??
    shownTasks.find((t) => stage?.verifiedAt && !t.prNumber) ??
    shownTasks[0];
  return (
    <div className="divide-y rounded-xl border bg-card text-sm">
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="wrap-anywhere text-base font-semibold">
              {p.title}
              {view.tab === "batches" && <> · {heading}</>}
            </h3>
            <div className="mt-1 break-all text-xs text-muted-foreground">
              {delivery ? (
                <span className="flex flex-wrap items-center gap-1.5">
                  <GitBranchIcon className="size-3.5" />
                  <code>{batch.stagingBranch}</code> ·{" "}
                  {gt`${{ open: shownTasks.filter((t) => t.prNumber).length }} of ${{ total: shownTasks.length }} PRs created`}
                </span>
              ) : view.tab === "staging" && !stage && target ? (
                <span className="flex items-center gap-1.5">
                  <CloudUploadIcon className="size-3.5" />
                  {target.origin}
                </span>
              ) : (
                <>
                  <code>
                    {base}
                    {batch.baseSha ? ` · ${batch.baseSha.slice(0, 10)}` : ""}
                  </code>{" "}
                  · {when}
                </>
              )}
            </div>
          </div>
          {delivery &&
            (stale && pendingPRs ? (
              <Badge variant="warning">
                <T>Check required</T>
              </Badge>
            ) : (
              badge
            ))}
          {active && p.onStop && (
            <Button size="sm" variant="destructive" disabled={p.disabled} onClick={p.onStop}>
              <SquareIcon />
              {stage?.status === "opening"
                ? gt`Stop`
                : stage
                  ? gt`Stop verification`
                  : gt`Stop batch`}
            </Button>
          )}
          {stage?.verifiedAt && !delivery ? (
            <Button size="sm" onClick={() => navigate({ tab: "delivery", id: batch.id })}>
              {batch.tasks.every((t) => t.archivedAt !== undefined) ? (
                <T>View archived tasks</T>
              ) : (
                <T>Review delivery</T>
              )}
              <ChevronRightIcon />
            </Button>
          ) : batch.mode === "test" &&
            batch.status === "passed" &&
            !stage &&
            view.tab === "batches" ? (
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
        {!delivery && !stage && view.tab !== "staging" ? (
          <div className="flex flex-wrap items-center gap-2">
            {badge}
            <span className="text-xs text-muted-foreground">
              <T>Local only. Nothing was pushed or deployed.</T>
            </span>
          </div>
        ) : null}
        {p.error && <AutoRunError message={p.error} onDismiss={p.onDismissError} />}
        {stale && !active && (!delivery || pendingPRs) && (
          <p role="status" className="text-xs text-warning-foreground">
            {expired ? (
              <T>Verification expired. Run the task again before opening a pull request.</T>
            ) : (
              problems.changed
            )}
          </p>
        )}
        {delivery &&
          !active &&
          !stale &&
          stage &&
          pendingPRs &&
          (!target || !sameStagingTarget(target, stage.target)) && (
            <p role="status" className="text-xs text-warning-foreground">
              <T>Check the staging settings and task approvals before continuing.</T>
            </p>
          )}
        {stage && deployment}
        {((stale &&
          !batch.evidenceExpired &&
          batch.tasks.every((t) => runsByThread.has(t.threadId))) ||
          stage?.problem === "moved" ||
          stage?.problem === "changed" ||
          (batch.mode === "check" && !active && batch.status === "passed")) && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => navigate({ tab: "batches", ...(focus && { taskId: focus.threadId }) })}
          >
            <T>Review batch</T>
          </Button>
        )}
        {view.tab === "staging" &&
          ((!stage && !target) ||
            stage?.problem === "configuration" ||
            stage?.problem === "auth") && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {!stage && <T>Check the staging settings and task approvals before continuing.</T>}
              {p.onConfigure && (
                <Button variant="outline" size="sm" onClick={p.onConfigure}>
                  <T>Configure</T>
                </Button>
              )}
            </div>
          )}
        {batchWarning(batch) && (
          <p className="text-xs text-warning-foreground">
            <T>Review the screenshots and local environment warnings before continuing.</T>
          </p>
        )}
        {active && !stage && (
          <p
            className="text-xs text-muted-foreground"
            role="status"
          >{gt`${{ passed: shownTasks.filter((t) => t.status === "passed").length }} of ${{ total: shownTasks.length }} passed locally`}</p>
        )}
        {batch.problem && (
          <p role="status" className="text-sm text-warning-foreground">
            {problems[batch.problem]}
          </p>
        )}
        {batch.problem === "cleanup" && <code className="break-all text-xs">{batch.id}</code>}
      </div>
      {shownTasks.map((task) => {
        const run = runsByThread.get(task.threadId);
        const gid = task.gid ?? run?.gid;
        const expiredLink = batch.evidenceExpired && gid && task.projectGid && (
          <AsanaTaskLink projectGid={task.projectGid} gid={gid} withIcon />
        );
        const recheck = delivery && !task.prNumber && stale && (batch.evidenceExpired || !run);
        const draftKey = `${batch.id}\0${stage?.commit ?? ""}\0${task.threadId}`;
        const failed = Boolean(
          task.stagingFailure ||
          task.failedCheck ||
          task.conflicts.length ||
          task.status === "changed",
        );
        const status =
          (batch.evidenceExpired || (delivery && stale)) && !task.prNumber ? (
            <Badge variant="warning">
              <T>Check required</T>
            </Badge>
          ) : stage?.verifiedAt && stage.task === task.threadId && stage.status === "opening" ? (
            <Badge variant="info">{deploymentLabels.opening}</Badge>
          ) : task.prNumber ? (
            <Badge variant="success">
              <T>PR</T> {"#"}
              {task.prNumber}
            </Badge>
          ) : delivery &&
            stage?.status === "verified" &&
            task.stagingEvidence?.revision === stage.commit &&
            action &&
            sameStagingTarget(action.target, stage.target) ? (
            <Badge variant="info">
              <T>Ready for PR</T>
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
                  : `${gt`Local batch`} · ${tasks.passed}`}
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
          ) : null;
        return (
          <Collapsible
            key={task.threadId}
            defaultOpen={
              (task === focus && (Boolean(view.id) || Boolean(view.submitted))) ||
              (!view.taskId && failed)
            }
          >
            <div
              className={
                delivery ? "flex items-center gap-2 px-3 py-3 @xl:px-4" : "flex items-center"
              }
            >
              <div className="min-w-0 flex-1">
                <CollapsibleTrigger
                  className={
                    delivery
                      ? "group flex w-full items-center gap-2 text-start"
                      : "group flex w-full items-center gap-3 p-4 text-start"
                  }
                >
                  {delivery && (
                    <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground group-data-panel-open:rotate-90" />
                  )}
                  <div className="min-w-0 flex-1 space-y-1">
                    <h4 className="wrap-anywhere font-medium">{taskTitle(task)}</h4>
                    {!delivery && (
                      <code className="block truncate text-xs text-muted-foreground group-data-panel-open:whitespace-normal group-data-panel-open:break-all">
                        {task.key} · {task.branch}
                      </code>
                    )}
                  </div>
                  {!delivery && (
                    <>
                      {status}
                      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground group-data-panel-open:rotate-90" />
                    </>
                  )}
                </CollapsibleTrigger>
                {delivery && (
                  <div className="ms-6 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <code className="text-muted-foreground">{task.key}</code>
                    {stage && task.prNumber ? (
                      <PullRequestLink stage={stage} number={task.prNumber} />
                    ) : (
                      status
                    )}
                  </div>
                )}
              </div>
              {p.onArchive && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={gt`Archive ${{ task: task.key }}`}
                  disabled={p.archiveDisabled}
                  onClick={() => p.onArchive?.(task)}
                >
                  <ArchiveIcon />
                  <T>Archive</T>
                </Button>
              )}
            </div>
            {p.archiveError?.threadId === task.threadId && p.onArchive && (
              <div className="px-3 pb-3">
                <AutoRunError
                  onDismiss={p.onDismissError}
                  message={p.archiveError.message}
                  retry={() => p.onArchive?.(task)}
                  disabled={p.archiveDisabled}
                />
              </div>
            )}
            <CollapsiblePanel animate={false}>
              <div className="space-y-3 px-4 pb-4">
                {task.conflicts.length > 0 && (
                  <ul className="divide-y rounded-md border border-warning/40 bg-warning/5 px-3">
                    {task.conflicts.map((file) => (
                      <li key={file} className="break-all py-2 font-mono text-xs">
                        {file}
                      </li>
                    ))}
                  </ul>
                )}
                {delivery &&
                  stage?.verifiedAt &&
                  task.stagingEvidence?.revision === stage.commit && (
                    <TaskDelivery
                      task={task}
                      stage={stage}
                      disabled={active || p.disabled}
                      gid={gid}
                      edits={p.drafts[draftKey]}
                      onEdit={(next) => p.onEdit(draftKey, next)}
                      onCreate={
                        action && p.onDeliver && sameStagingTarget(action.target, stage.target)
                          ? () =>
                              p.onDeliver?.({ ...action, action: "pr", threadId: task.threadId })
                          : undefined
                      }
                    />
                  )}
                {(expiredLink || recheck) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {expiredLink}
                    {recheck && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          navigate(
                            run
                              ? { tab: "local", id: run.threadId }
                              : { tab: "triage", taskId: task.key },
                          )
                        }
                      >
                        {run ? gt`Review changes` : gt`Review tasks`}
                        <ChevronRightIcon />
                      </Button>
                    )}
                  </div>
                )}
                {!batch.evidenceExpired && <RunFiles run={task} />}
                {failed && (
                  <div className="flex flex-wrap items-center gap-2">
                    {run && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => navigate({ tab: "local", id: task.threadId })}
                      >
                        <T>Review changes</T>
                      </Button>
                    )}
                    {p.onExclude && run?.status === "approved" && run.site && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => p.onExclude?.(task.threadId)}
                      >
                        <T>Exclude from selection</T>
                      </Button>
                    )}
                  </div>
                )}
                {task.stagingFailure && (
                  <p className="text-xs text-warning-foreground">
                    <T>Staging</T> ·{" "}
                    {task.stagingFailure.device === "desktop" ? gt`Desktop` : gt`Mobile`} ·{" "}
                    {steps[task.stagingFailure.step]}
                  </p>
                )}
                {task.failedCheck && (
                  <p className="text-xs text-warning-foreground">
                    {task.failedCheck.device === "desktop" ? gt`Desktop` : gt`Mobile`} ·{" "}
                    {steps[task.failedCheck.step]}
                  </p>
                )}
                {task.site && batch.mode === "test" && (!task.evidence || task.stagingFailure) && (
                  <p className="wrap-anywhere text-xs text-muted-foreground">
                    {siteLabels.kind(task.site)} · /{task.site.path}
                    {task.site.expected ? ` · “${task.site.expected}”` : ""}
                  </p>
                )}
                {batch.evidenceExpired ? null : task.stagingEvidence ? (
                  delivery ? (
                    <Collapsible>
                      <CollapsibleTrigger className="group flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
                        <ChevronRightIcon className="size-3 group-data-panel-open:rotate-90" />
                        <T>Visual comparison</T>
                      </CollapsibleTrigger>
                      <CollapsiblePanel animate={false}>
                        <StagingComparison task={task} />
                      </CollapsiblePanel>
                    </Collapsible>
                  ) : (
                    <StagingComparison task={task} />
                  )
                ) : stage ? (
                  <details className="space-y-2 text-xs">
                    <summary className="cursor-pointer text-muted-foreground">
                      <T>Local batch</T> · {tasks.passed}
                    </summary>
                    <RunEvidence run={task} removed />
                  </details>
                ) : (
                  <RunEvidence run={task} removed={!active && batch.problem !== "cleanup"} />
                )}
              </div>
            </CollapsiblePanel>
          </Collapsible>
        );
      })}
      {!stage && deployment}
    </div>
  );
}

function DeploymentPanel({
  batch,
  target,
  expired,
  disabled,
  onDeploy,
}: {
  batch: AsanaBatch;
  target: AsanaStaging | undefined;
  expired: boolean;
  disabled: boolean;
  onDeploy: ((action: "deploy" | "retry") => void) | undefined;
}) {
  const gt = useGT();
  const { deployment: labels, problems: shared } = useAutoRunLabels();
  const last = batch.deployment;
  const shown = last?.commit ? last.target : (target ?? last?.target);
  if (!shown) return null;
  const matches = Boolean(target && sameStagingTarget(target, shown));
  const running = isAsanaBatchActive(batch);
  const needsBatch = last?.problem === "moved" || last?.problem === "changed";
  const problems: Record<NonNullable<AsanaDeployment["problem"]>, string> = {
    configuration: gt`The project settings changed. Review the staging settings.`,
    changed: shared.changed,
    repository: gt`Check the project’s GitHub origin and Git access.`,
    revision: gt`The site did not report the expected commit. Check the revision path and deployment.`,
    moved: gt`The remote branch changed. Refresh Git references and test a new batch.`,
    auth: gt`Staging rejected Basic Auth. Check the 1Password login in Configure.`,
    commit: gt`Could not create the commit. Check your Git identity and the project history.`,
    push: gt`Could not confirm the push. Check the remote branch before retrying.`,
    workflow: gt`Check the deployment workflow in GitHub Actions and confirm GitHub CLI access.`,
    timeout: gt`Staging did not report the commit within 15 minutes. Check the deployment and retry verification.`,
    functional: gt`A staging check failed. Review the affected task before retrying.`,
    interrupted: gt`Verification was interrupted. Check the remote state before continuing.`,
    branch: gt`The task branch is unavailable or has other changes. Check the remote branch.`,
    pullRequest: gt`Could not confirm the pull request. Check GitHub access and the target branch.`,
    cleanup: shared.cleanup,
  };
  const verifiedCount = last
    ? batch.tasks.filter((t) => t.stagingEvidence?.revision === last.commit).length
    : 0;
  return (
    <div className={last ? "space-y-2 border-t pt-3 text-xs" : "space-y-2 p-4 text-xs"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-sm font-medium">
          <GitBranchIcon className="size-4" />
          {expired && last?.verifiedAt
            ? gt`Staging`
            : last
              ? labels[last.status]
              : gt`Deploy to staging`}
        </h4>
        <code className="break-all text-muted-foreground">
          {shown.repository} · {batch.stagingBranch}
        </code>
      </div>
      {last && (
        <p className="break-all">
          {shown.origin}
          {last.commit ? " · " + last.commit.slice(0, 10) : ""}
        </p>
      )}
      {shown.workflow && (
        <code className="block break-all text-muted-foreground">{shown.workflow}</code>
      )}
      {last && !last.verifiedAt && (
        <div role="status" className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
          <code>{shown.revisionPath}</code>
          <span>{gt`${{ passed: verifiedCount }} of ${{ total: batch.tasks.length }} verified on staging`}</span>
        </div>
      )}
      {last?.problem && (
        <p role="alert" className="text-warning-foreground">
          {problems[last.problem]}
        </p>
      )}
      {(running || last?.status === "stopped") && !last?.verifiedAt && (
        <p className="text-muted-foreground">
          <T>Stopping here cannot undo a push or cancel a remote deployment.</T>
        </p>
      )}
      {!matches && !expired && (
        <p className="text-warning-foreground">
          <T>Check the staging settings and task approvals before continuing.</T>
        </p>
      )}
      {!running && matches && !onDeploy && !disabled && !last?.verifiedAt && (
        <p className="text-muted-foreground">
          <T>Deploying to staging requires permission.</T>
        </p>
      )}
      {!running && matches && onDeploy && !last?.verifiedAt && !needsBatch && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {last?.commit ? (
            <>
              <span className="text-muted-foreground">
                <T>Check the existing commit without pushing again.</T>
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => onDeploy("retry")}
              >
                <T>Retry verification</T>
              </Button>
            </>
          ) : (
            <>
              <span className="text-muted-foreground">
                <T>One commit for this batch. Master stays unchanged.</T>
              </span>
              <PublishConfirmation
                trigger={gt`Review deployment`}
                title={gt`Push once to staging`}
                description={gt`Push one commit to staging, wait for the deployed revision and check each task on desktop and mobile. Master stays unchanged.`}
                details={[
                  `${shown.repository} → ${batch.stagingBranch}`,
                  shown.origin,
                  `${gt`Tested base`} · ${batch.baseSha}`,
                  shown.revisionPath,
                  ...(shown.workflow ? [shown.workflow] : []),
                  ...(batch.tasks.some((t) => t.site?.kind === "magento")
                    ? [`${gt`Magento cart`} · ${gt`Guest cart`}`]
                    : []),
                  "",
                  ...batch.tasks.map((t) => `${t.key} · ${t.name}\n${t.branch}`),
                ].join("\n")}
                disabled={disabled}
                onConfirm={() => onDeploy("deploy")}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function StagingComparison({ task }: { task: AsanaBatchTask }) {
  const gt = useGT();
  const { site: siteLabels } = useAutoRunLabels();
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const local = task.evidence;
  const remote = task.stagingEvidence;
  if (!local || !remote) return null;
  const pair = (left: string, right: string) => (
    <div className="grid gap-3 @xl:grid-cols-2">
      <Capture run={task} path={left} label={gt`Local batch`} />
      <Capture run={task} path={right} label={gt`Staging`} />
    </div>
  );
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h4 className="text-sm font-medium">
            <T>Visual comparison</T>
          </h4>
          <code className="break-all text-xs text-muted-foreground">{remote.flow?.path}</code>
        </div>
        <ToggleGroup
          value={[device]}
          onValueChange={([next]) => (next === "desktop" || next === "mobile") && setDevice(next)}
          aria-label={gt`Compare screenshots`}
        >
          <ToggleGroupItem value="desktop">
            <T>Desktop</T>
          </ToggleGroupItem>
          <ToggleGroupItem value="mobile">
            <T>Mobile</T>
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <p className="text-xs text-muted-foreground">
        <T>Automated checks passed. Compare the screenshots for visual changes.</T>
        {task.site?.expected ? ` · “${task.site.expected}”` : null}
      </p>
      {local.flow?.differentLock && (
        <p className="text-xs text-warning-foreground">
          <T>The local check used different Composer dependencies.</T>
        </p>
      )}
      {(local.flow?.missingImages || remote.flow?.missingImages) && (
        <p className="text-xs text-warning-foreground">
          <T>Some images failed to load. Review the screenshots.</T>
        </p>
      )}
      {pair(local[device], remote[device])}
      {local.flow && remote.flow && (
        <details className="space-y-2 text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            {siteLabels.flow(task.site)}
          </summary>
          {pair(local.flow[device], remote.flow[device])}
          {device === "desktop" && local.flow.unavailable && remote.flow.unavailable && (
            <>
              <p>
                <T>Out of stock</T>
              </p>
              {pair(local.flow.unavailable, remote.flow.unavailable)}
            </>
          )}
        </details>
      )}
    </div>
  );
}

function ScreenshotDownload({
  task,
  device,
  flow = false,
}: {
  task: AsanaBatchTask;
  device: "desktop" | "mobile" | "unavailable";
  flow?: boolean;
}) {
  const gt = useGT();
  const { environmentId } = useAutoRun();
  const { site: siteLabels } = useAutoRunLabels();
  const [failed, setFailed] = useState(false);
  const label =
    device === "desktop" ? gt`Desktop` : device === "mobile" ? gt`Mobile` : gt`Out of stock`;
  const source = flow ? siteLabels.flow(task.site) : gt`Staging`;
  const path =
    flow || device === "unavailable"
      ? task.stagingEvidence?.flow?.[device]
      : task.stagingEvidence?.[device];
  const asset = useAssetUrlState(
    environmentId,
    path ? { _tag: "media-file", threadId: task.threadId, path, hostOnly: true } : null,
  );
  const unavailable = failed || asset._tag === "Failure";
  return (
    <Button
      variant="outline"
      size="xs"
      aria-label={[
        gt`Download`,
        task.key,
        source,
        label,
        ...(unavailable ? [gt`Unavailable`] : []),
      ].join(" · ")}
      disabled={asset._tag !== "Success"}
      onClick={() => {
        if (asset._tag !== "Success") return;
        setFailed(false);
        void downloadMedia(
          asset.url,
          `${task.key}${flow ? "-staging-flow-" : "-staging-"}${device}.png`,
        ).catch(() => setFailed(true));
      }}
    >
      <DownloadIcon />
      {label}
      {unavailable ? ` · ${gt`Unavailable`}` : ""}
    </Button>
  );
}

function TaskDelivery(p: {
  task: AsanaBatchTask;
  stage: AsanaDeployment;
  gid: string | undefined;
  disabled: boolean;
  edits: DraftEdits | undefined;
  onEdit: (draft: DraftEdits) => void;
  onCreate: (() => void) | undefined;
}) {
  const gt = useGT();
  const { site: siteLabels } = useAutoRunLabels();
  const { task, stage } = p;
  const language = p.edits?.language ?? (DUTCH_TASK_RE.test(task.name) ? "nl" : "en");
  const text = p.edits?.[language] ?? draftText(task, language, stage.target.origin);
  return (
    <div className="divide-y border-y text-xs">
      <div className="space-y-2.5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="flex items-center gap-2 text-sm font-medium">
            <T>Asana draft</T>
            <Badge variant="secondary">
              <T>Unposted</T>
            </Badge>
          </h4>
          <ToggleGroup
            aria-label={gt`Draft language`}
            value={[language]}
            onValueChange={([next]) =>
              (next === "en" || next === "nl") && p.onEdit({ ...p.edits, language: next })
            }
          >
            <ToggleGroupItem value="nl">NL</ToggleGroupItem>
            <ToggleGroupItem value="en">EN</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <Textarea
          aria-label={gt`Asana draft`}
          size="sm"
          rows={6}
          value={text}
          onChange={(e) => p.onEdit({ ...p.edits, language, [language]: e.currentTarget.value })}
        />
        <div className="flex flex-wrap items-center gap-2">
          <CopyTextButton text={text} disabled={!text.trim()} />
          {p.gid && task.projectGid && <AsanaTaskLink projectGid={task.projectGid} gid={p.gid} />}
        </div>
        {(
          [
            [false, <T key="s">Staging</T>, ["desktop", "mobile"] as const],
            ...(task.stagingEvidence?.flow
              ? [
                  [
                    true,
                    siteLabels.flow(task.site),
                    task.stagingEvidence.flow.unavailable
                      ? (["desktop", "mobile", "unavailable"] as const)
                      : (["desktop", "mobile"] as const),
                  ] as const,
                ]
              : []),
          ] as const
        ).map(([flow, heading, devices]) => (
          <div key={String(flow)} className="flex flex-wrap items-center gap-2">
            <span className="min-w-24 basis-full text-muted-foreground @xl:basis-auto">
              {heading}
            </span>
            {devices.map((device) => (
              <ScreenshotDownload key={device} task={task} device={device} flow={flow} />
            ))}
          </div>
        ))}
        <p className="text-muted-foreground">
          <T>Attach the screenshots manually. Nothing is posted to Asana.</T>
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <PullRequestGlyph.pullRequest className="size-4 shrink-0" />
          <code className="break-all">{task.branch} → master</code>
        </div>
        {task.prNumber ? (
          <Button
            size="sm"
            variant="outline"
            render={
              <a
                href={`https://github.com/${stage.target.repository}/pull/${task.prNumber}`}
                target="_blank"
                rel="noopener noreferrer"
              />
            }
          >
            <T>View PR</T> {"#"}
            {task.prNumber}
          </Button>
        ) : p.onCreate ? (
          <PublishConfirmation
            trigger={gt`Review pull request`}
            title={gt`Open PR to master`}
            disabled={p.disabled}
            description={gt`Publish this task branch and open a pull request to master. Nothing is merged or posted to Asana.`}
            details={[
              stage.target.repository,
              `${task.key} · ${task.name}`,
              `${task.branch} → master`,
            ].join("\n")}
            onConfirm={p.onCreate}
          />
        ) : null}
      </div>
    </div>
  );
}
