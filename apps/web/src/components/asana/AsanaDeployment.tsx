import {
  type AsanaBatch,
  type AsanaBatchTask,
  type AsanaStaging,
  type AsanaDeployment,
  type EnvironmentId,
  sameStagingTarget,
  isAsanaBatchActive,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { GitBranchIcon } from "lucide-react";
import { Button } from "../ui/button";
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
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { Capture } from "./AsanaLocalRuns";

export function useDeploymentLabels() {
  const gt = useGT();
  return {
    preparing: gt`Checking deployment`,
    pushing: gt`Pushing to staging`,
    waiting: gt`Waiting for deployment`,
    checking: gt`Testing on staging`,
    verified: gt`Staging verified`,
    opening: gt`Opening pull request`,
    blocked: gt`Check required`,
    stopped: gt`Stopped`,
  } satisfies Record<AsanaDeployment["status"], string>;
}

export function PublishConfirmation({
  title,
  trigger,
  description,
  details,
  disabled,
  onConfirm,
}: {
  title: string;
  trigger?: string;
  description: string;
  details: string;
  disabled: boolean;
  onConfirm: () => void;
}) {
  return (
    <Dialog>
      <DialogTrigger render={<Button size="sm" disabled={disabled} />}>
        {trigger ?? title}
      </DialogTrigger>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <pre className="whitespace-pre-wrap break-all rounded-lg border bg-muted/40 p-3 text-xs">
            {details}
          </pre>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </DialogClose>
          <DialogClose render={<Button disabled={disabled} onClick={onConfirm} />}>
            {title}
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function DeploymentPanel({
  batch,
  target,
  disabled,
  onDeploy,
}: {
  batch: AsanaBatch;
  target: AsanaStaging | undefined;
  disabled: boolean;
  onDeploy: ((action: "deploy" | "retry") => void) | undefined;
}) {
  const gt = useGT();
  const labels = useDeploymentLabels();
  const last = batch.deployment;
  const shown = last?.commit ? last.target : (target ?? last?.target);
  if (!shown) return null;
  const matches = target && sameStagingTarget(target, shown);
  const running = isAsanaBatchActive(batch);
  const needsBatch = last?.problem === "moved" || last?.problem === "changed";
  const problems = {
    configuration: gt`The project settings changed. Review the staging settings.`,
    changed: gt`Files or approvals changed. Verify the affected tasks again.`,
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
    cleanup: gt`Cleanup failed. Check the temporary worktree and Docker resources.`,
  };
  return (
    <div className="space-y-2 rounded-lg border bg-card px-3 py-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-sm font-medium">
          <GitBranchIcon className="size-4" />
          {last ? labels[last.status] : gt`Deploy to staging`}
        </h4>
        <code className="break-all text-muted-foreground">
          {shown.repository} · {batch.stagingBranch}
        </code>
      </div>
      <p className="break-all">
        {shown.origin}
        {last?.commit ? " · " + last.commit.slice(0, 10) : ""}
      </p>
      {shown.workflow ? (
        <code className="block break-all text-muted-foreground">{shown.workflow}</code>
      ) : null}
      {last && !last.verifiedAt ? (
        <div role="status" className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
          <code>{shown.revisionPath}</code>
          <span>{gt`${{ passed: batch.tasks.filter((t) => t.stagingEvidence && t.stagingEvidence.revision === last.commit).length }} of ${{ total: batch.tasks.length }} verified on staging`}</span>
        </div>
      ) : null}
      {last?.problem ? (
        <p role="alert" className="text-warning-foreground">
          {problems[last.problem]}
        </p>
      ) : null}
      {(running || last?.status === "stopped") && !last?.verifiedAt ? (
        <p className="text-muted-foreground">
          <T>Stopping here cannot undo a push or cancel a remote deployment.</T>
        </p>
      ) : null}
      {!matches ? (
        <p className="text-warning-foreground">
          <T>Check the staging settings and task approvals before continuing.</T>
        </p>
      ) : null}
      {!running && matches && !onDeploy && !disabled && !last?.verifiedAt ? (
        <p className="text-muted-foreground">
          <T>Deploying to staging requires permission.</T>
        </p>
      ) : null}
      {!running && matches && onDeploy && !last?.verifiedAt && !needsBatch ? (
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
                  shown.repository + " → " + batch.stagingBranch,
                  shown.origin,
                  gt`Tested base` + " · " + batch.baseSha,
                  shown.revisionPath,
                  ...(shown.workflow ? [shown.workflow] : []),
                  ...(batch.tasks.some((t) => t.site?.kind === "magento")
                    ? [gt`Magento cart` + " · " + gt`Guest cart`]
                    : []),
                  "",
                  ...batch.tasks.map((t) => t.key + " · " + t.name + "\n" + t.branch),
                ].join("\n")}
                disabled={disabled}
                onConfirm={() => onDeploy("deploy")}
              />
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function StagingComparison({
  task,
  environmentId,
}: {
  task: AsanaBatchTask;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const local = task.evidence,
    remote = task.stagingEvidence;
  if (!local || !remote) return null;
  const pair = (left: string, right: string) => (
    <div className="grid gap-3 @xl:grid-cols-2">
      <Capture environmentId={environmentId} run={task} path={left} label={gt`Local batch`} />
      <Capture environmentId={environmentId} run={task} path={right} label={gt`Staging`} />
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
          onValueChange={([next]) => {
            if (next === "desktop" || next === "mobile") setDevice(next);
          }}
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
        {task.site?.expected ? " · “" + task.site.expected + "”" : null}
      </p>
      {local.flow?.differentLock ? (
        <p className="text-xs text-warning-foreground">
          <T>The local check used different Composer dependencies.</T>
        </p>
      ) : null}
      {local.flow?.missingImages || remote.flow?.missingImages ? (
        <p className="text-xs text-warning-foreground">
          <T>Some images failed to load. Review the screenshots.</T>
        </p>
      ) : null}
      {pair(local[device], remote[device])}
      {local.flow && remote.flow ? (
        <details className="space-y-2 text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            {task.site?.kind === "magento" ? gt`Guest cart` : gt`Linked page`}
          </summary>
          {pair(local.flow[device], remote.flow[device])}
          {device === "desktop" && local.flow.unavailable && remote.flow.unavailable ? (
            <>
              <p>
                <T>Out of stock</T>
              </p>
              {pair(local.flow.unavailable, remote.flow.unavailable)}
            </>
          ) : null}
        </details>
      ) : null}
    </div>
  );
}
