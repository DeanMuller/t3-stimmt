import { asanaErrorMessage } from "@t3tools/client-runtime/state/asana";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, type ProjectId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon, SettingsIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { asanaEnvironment } from "~/state/asana";
import { useProjects } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { AsanaIcon } from "../Icons";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { SecretInput } from "../settings/SecretInput";
import { Button, InlineButton } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { RefreshIcon } from "../ui/refresh-icon";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { AsanaOverview } from "./AsanaOverview";

const StoredEnvironmentId = Schema.NullOr(EnvironmentId);
const ASANA_PAT_HELP_URL = "https://app.asana.com/0/my-apps";
const LIVE_POLL_INTERVAL_MS = 60_000;

export function AsanaPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const allProjects = useProjects();

  const [selectedEnvironmentOverride, setSelectedEnvironmentOverride] = useLocalStorage(
    "t3code:asana:environment:v1",
    null,
    StoredEnvironmentId,
  );
  const environmentId =
    (selectedEnvironmentOverride !== null &&
    environments.some((env) => env.environmentId === selectedEnvironmentOverride)
      ? selectedEnvironmentOverride
      : null) ??
    primaryEnvironmentId ??
    environments[0]?.environmentId ??
    null;

  const [workspaceOverride, setWorkspaceOverride] = useState<string | null>(null);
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
  const workspaceGid = workspaceOverride ?? connection?.selectedWorkspaceGid;
  const workspace = connection?.workspaces.find((item) => item.gid === workspaceGid);

  return (
    <SidebarInset
      {...workspaceAreaProps("asana", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} className="relative border-b bg-background">
        <WorkspaceBreadcrumb ariaLabel={gt`Asana breadcrumb`}>
          <WorkspaceBreadcrumbItem current>
            <h1 className="flex items-center gap-1.5 font-semibold">
              <AsanaIcon className="size-5 text-destructive-foreground" />
              <T>Asana</T>
            </h1>
          </WorkspaceBreadcrumbItem>
          {isConnected && workspace && connection.workspaces.length === 1 ? (
            <>
              <WorkspaceBreadcrumbSeparator />
              <WorkspaceBreadcrumbItem className="min-w-0 shrink">
                <span className="truncate">{workspace.name}</span>
              </WorkspaceBreadcrumbItem>
            </>
          ) : null}
        </WorkspaceBreadcrumb>

        <div className="min-w-0 flex-1" />

        <div
          className="flex items-center gap-1.5 [-webkit-app-region:no-drag]"
          data-workspace-titlebar-controls
        >
          {isConnected && connection.workspaces.length > 1 ? (
            <Select
              value={workspaceGid ?? ""}
              onValueChange={(value) => void handleWorkspaceChange(value)}
            >
              <SelectTrigger aria-label={gt`Workspace`} size="sm" className="max-w-[23vw] min-w-0">
                <SelectValue>{workspace?.name ?? gt`Workspace`}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {connection.workspaces.map((item) => (
                  <SelectItem key={item.gid} value={item.gid}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          {environments.length > 1 && environmentId !== null ? (
            <Select
              value={environmentId}
              onValueChange={(value) => {
                if (value) {
                  setSelectedEnvironmentOverride(value as EnvironmentId);
                  setWorkspaceOverride(null);
                }
              }}
            >
              <SelectTrigger
                aria-label={gt`Environment`}
                size="sm"
                className="w-36 max-w-[23vw] min-w-0"
              >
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

          {isConnected ? (
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`Refresh Asana tasks`}
              disabled={tasksQuery.isPending}
              onClick={tasksQuery.refresh}
            >
              <RefreshIcon size="md" refreshing={tasksQuery.isPending} />
            </Button>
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

      {isConnected && environmentId !== null ? (
        <AsanaOverview
          key={JSON.stringify([environmentId, connection.user?.gid, workspaceGid])}
          environmentId={environmentId}
          connection={connection}
          allTasks={allTasks}
          environmentProjects={environmentProjects}
          savingMapping={savingMapping}
          onSaveMapping={handleSaveMapping}
        />
      ) : (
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
            ) : (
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
                        Paste an Asana Personal Access Token to load tasks assigned to you live and
                        quick-run T3 threads with response drafting or staging/master merges.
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
                      <T>You can also set ASANA_ACCESS_TOKEN on the server or create a token in</T>{" "}
                      <InlineButton
                        render={
                          <a href={ASANA_PAT_HELP_URL} target="_blank" rel="noreferrer noopener" />
                        }
                      >
                        <T>Asana Developer Console</T>
                        <ExternalLinkIcon aria-hidden className="size-3" />
                      </InlineButton>
                    </p>
                  </div>
                </EmptyContent>
              </Empty>
            )}
          </WorkspacePageContainer>
        </div>
      )}
    </SidebarInset>
  );
}
