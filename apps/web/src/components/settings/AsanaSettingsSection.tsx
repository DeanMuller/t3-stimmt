import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { asanaErrorMessage } from "@t3tools/client-runtime/state/asana";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, Var } from "gt-react";
import { ExternalLinkIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { asanaEnvironment, asanaEnvironmentProjectsAtom } from "../../state/asana";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { cn } from "~/lib/utils";
import { AsanaIcon } from "../Icons";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";
import { SecretInput } from "./SecretInput";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const ASANA_PAT_HELP_URL = "https://app.asana.com/0/my-apps";

export function AsanaSettingsSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const query = useEnvironmentQuery(asanaEnvironment.status({ environmentId, input: {} }));
  const canEdit = useAtomValue(asanaEnvironment.connect.permissionAtom(environmentId));
  const connect = useAtomCommand(asanaEnvironment.connect, { reportFailure: false });
  const setConfig = useAtomCommand(asanaEnvironment.setConfig, { reportFailure: false });
  const projects = useAtomValue(asanaEnvironmentProjectsAtom(environmentId));

  const [tokenDraft, setTokenDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const status = query.data;
  const inputId = `asana-pat-${environmentId}`;

  const submitToken = async (token: string | null) => {
    setBusy(true);
    setFailure(null);
    const result = await connect({
      environmentId,
      input: { token },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setTokenDraft("");
      return;
    }
    const error = squashAtomCommandFailure(result);
    setFailure(asanaErrorMessage(error) ?? gt`Could not update the Asana connection.`);
  };

  const selectWorkspace = async (workspaceGid: string | null) => {
    if (!workspaceGid) return;
    setBusy(true);
    setFailure(null);
    const result = await setConfig({
      environmentId,
      input: { workspaceGid },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setFailure(asanaErrorMessage(error) ?? gt`Could not save the Asana workspace.`);
    }
  };

  const removeMapping = async (asanaProjectGid: string) => {
    setBusy(true);
    setFailure(null);
    const result = await setConfig({
      environmentId,
      input: { projectMappings: { [asanaProjectGid]: null } },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setFailure(asanaErrorMessage(error) ?? gt`Could not remove the project mapping.`);
    }
  };

  if (status === null && query.isPending) {
    return (
      <SettingsSection id={searchableSetting("asana").id} title={gt`Asana`}>
        <div className="grid gap-3 px-4 py-3">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-8 w-full" />
        </div>
      </SettingsSection>
    );
  }

  if (status === null && query.error !== null) {
    return (
      <SettingsSection id={searchableSetting("asana").id} title={gt`Asana`}>
        <SettingsRow
          title={gt`Could not load Asana status`}
          description={query.error}
          control={
            <Button size="xs" variant="outline" onClick={query.refresh}>
              <T>Retry</T>
            </Button>
          }
        />
      </SettingsSection>
    );
  }

  const usable = status !== null && status.connected && status.user !== null;
  const mappings = status ? Object.entries(status.projectMappings) : [];
  const projectById =
    mappings.length > 0 ? new Map(projects.map((candidate) => [candidate.id, candidate])) : null;
  const selectedWorkspace = status?.workspaces.find(
    (workspace) => workspace.gid === status.selectedWorkspaceGid,
  );

  return (
    <SettingsSection id={searchableSetting("asana").id} title={gt`Asana`}>
      <div className="flex items-center justify-between gap-3 px-3 py-3 sm:px-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="relative inline-flex size-5 shrink-0 items-center justify-center">
              <AsanaIcon className="size-4 text-foreground/80" />
              <span
                aria-hidden
                className={cn(
                  "pointer-events-none absolute -left-0.5 -top-0.5 size-2 rounded-full ring-2 ring-background",
                  usable ? "bg-success" : "bg-muted-foreground/35",
                )}
              />
            </span>
            <span className="truncate text-sm font-medium text-foreground">
              {usable && status.user ? status.user.name : gt`Asana live connection`}
            </span>
            {usable && status.user?.email ? (
              <span className="truncate text-xs text-muted-foreground">{status.user.email}</span>
            ) : null}
            {status?.source === "env" ? (
              <Badge variant="secondary" size="sm">
                <T>From environment</T>
              </Badge>
            ) : null}
            {status?.connected && status.user === null ? (
              <Badge variant="destructive" size="sm">
                <T>Token rejected</T>
              </Badge>
            ) : null}
          </div>
          <p className="text-xs leading-normal text-muted-foreground/80">
            {usable ? (
              <T>Connected to Asana for live assigned tasks and quick-run threads.</T>
            ) : status?.detail ? (
              status.detail
            ) : (
              <T>
                Connect with an Asana Personal Access Token to view assigned tasks and launch
                threads from the Asana tab.
              </T>
            )}
          </p>
        </div>
        {usable ? (
          <Button
            size="xs"
            variant="outline"
            render={<Link to="/asana" search={{ autoRun: true, environmentId }} />}
          >
            <T>Auto-run</T>
          </Button>
        ) : null}
        {status?.source === "secret" ? (
          <Button
            size="xs"
            variant="outline"
            disabled={!canEdit || busy}
            onClick={() => void submitToken(null)}
          >
            <T>Disconnect</T>
          </Button>
        ) : null}
      </div>

      <SettingsRow
        title={<label htmlFor={inputId}>{gt`Personal Access Token`}</label>}
        description={
          <>
            <T>Stored securely on the server.</T>{" "}
            <InlineButton
              render={<a href={ASANA_PAT_HELP_URL} target="_blank" rel="noreferrer noopener" />}
            >
              <T>Create one in Asana</T>
              <ExternalLinkIcon aria-hidden className="size-3" />
            </InlineButton>
          </>
        }
        control={
          <div className="flex w-full items-center gap-2 sm:w-80">
            <SecretInput
              id={inputId}
              size="sm"
              configured={status?.source === "secret"}
              disabled={!canEdit || busy}
              value={tokenDraft}
              placeholder={gt`Paste Asana PAT`}
              onChange={(event) => setTokenDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && tokenDraft.trim().length > 0 && !busy) {
                  void submitToken(tokenDraft.trim());
                }
              }}
            />
            <Button
              size="sm"
              disabled={!canEdit || busy || tokenDraft.trim().length === 0}
              onClick={() => void submitToken(tokenDraft.trim())}
            >
              {status?.source === "secret" ? <T>Update</T> : <T>Connect</T>}
            </Button>
          </div>
        }
      />

      {failure ? (
        <p className="px-3 pb-3 text-xs text-destructive sm:px-4" role="alert">
          {failure}
        </p>
      ) : null}

      {usable && status.workspaces.length > 0 ? (
        <SettingsRow
          title={gt`Default workspace`}
          description={gt`Workspace used to list tasks assigned to you.`}
          control={
            <Select
              value={status.selectedWorkspaceGid ?? status.workspaces[0]?.gid ?? ""}
              disabled={!canEdit || busy}
              onValueChange={(value) => void selectWorkspace(value)}
            >
              <SelectTrigger
                aria-label={gt`Default Asana workspace`}
                className="w-full sm:w-56"
                size="sm"
              >
                <SelectValue>
                  {selectedWorkspace?.name ?? status.selectedWorkspaceGid ?? gt`Choose workspace`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {status.workspaces.map((workspace) => (
                  <SelectItem key={workspace.gid} value={workspace.gid}>
                    {workspace.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      ) : null}

      {mappings.length > 0 ? (
        <SettingsRow
          title={gt`Saved project mappings`}
          description={gt`Asana projects manually mapped to local T3 Code projects.`}
          control={
            <div className="flex flex-col gap-1.5">
              {mappings.map(([asanaProjectGid, projectId]) => {
                const project = projectById?.get(projectId);
                return (
                  <div
                    key={asanaProjectGid}
                    className="flex items-center justify-end gap-2 text-xs"
                  >
                    <span className="truncate text-muted-foreground">
                      <T>
                        <Var>{asanaProjectGid}</Var> → <Var>{project?.title ?? projectId}</Var>
                      </T>
                    </span>
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      disabled={!canEdit || busy}
                      aria-label={gt`Remove project mapping ${{ gid: asanaProjectGid }}`}
                      onClick={() => void removeMapping(asanaProjectGid)}
                    >
                      <Trash2Icon className="size-3.5" />
                    </Button>
                  </div>
                );
              })}
            </div>
          }
        />
      ) : null}
    </SettingsSection>
  );
}
