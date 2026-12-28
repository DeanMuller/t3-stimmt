import { useAtomValue } from "@effect/atom-react";
import { asanaTaskDisplayTitle } from "@t3tools/client-runtime/asana-quick-run";
import { asanaErrorMessage } from "@t3tools/client-runtime/state/asana";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AsanaStaging,
  asanaNeedsBrief,
  isAsanaSitePath,
  isAsanaStaging,
  isDeploymentBranch,
  type AsanaAutoRunConfig,
  type AsanaAutoRunTask,
  type AsanaBatch,
  type AsanaComplexity,
  type AsanaDeployment,
  type AsanaSiteCheck,
} from "@t3tools/contracts/asana";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, ChevronRightIcon, CopyIcon, XIcon } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import {
  NO_PROVIDER_MODEL_SELECTION,
  isProviderInstancePickerReady,
  providerInstanceEntriesFor,
  type ProviderInstanceEntry,
} from "~/providerInstances";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { useSecretSources } from "../settings/SecretSourceInput";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";

export function AutoRunGroup({
  label,
  count,
  children,
  collapsed = false,
  onOpenChange,
  color = "secondary",
}: {
  label: string;
  count: number;
  children: ReactNode;
  collapsed?: boolean;
  onOpenChange?: (open: boolean) => void;
  color?: "success" | "warning" | "secondary";
}) {
  if (!count) return null;
  const title = (
    <>
      {label}
      <Badge variant={color}>{count}</Badge>
    </>
  );
  if (!collapsed)
    return (
      <section className="space-y-2">
        <h4 className="flex items-center gap-2 text-sm font-medium">{title}</h4>
        {children}
      </section>
    );
  return (
    <div className="border-t">
      <Collapsible onOpenChange={onOpenChange}>
        <CollapsibleTrigger className="group flex min-h-11 w-full items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-ring">
          <ChevronRightIcon className="size-4 group-data-panel-open:rotate-90" />
          {title}
        </CollapsibleTrigger>
        <CollapsiblePanel animate={false} className="mb-3">
          {children}
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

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
export interface DraftEdits {
  language: "nl" | "en";
  nl?: string;
  en?: string;
}
export interface AutoRunEnv {
  readonly environmentId: EnvironmentId;
  readonly userGid: string;
  readonly workspaceGid: string;
  readonly navigate: NavigateAutoRun;
  readonly project: (id: string) => string;
}

export const AutoRunCtx = createContext<AutoRunEnv | null>(null);
export function useAutoRun(): AutoRunEnv {
  const ctx = useContext(AutoRunCtx);
  if (!ctx) throw new Error("Missing AutoRunCtx");
  return ctx;
}

export const COMPLEXITY_BADGE = {
  low: "success",
  medium: "warning",
  high: "error",
  unclear: "secondary",
} as const;
export const taskTitle = (t: { readonly name: string; readonly key: string | null }) =>
  asanaTaskDisplayTitle({ name: t.name, customId: t.key }, t.key ?? undefined);

export const hasAvailableModel = (
  entry: ProviderInstanceEntry | undefined,
  options:
    | ReadonlyArray<{ readonly slug: string; readonly isUnavailable?: boolean | undefined }>
    | undefined,
  slug: string | undefined,
) =>
  Boolean(
    entry &&
    slug &&
    isProviderInstancePickerReady(entry) &&
    options?.some((m) => m.slug === slug && !m.isUnavailable),
  );

export function AutoRunError({
  message,
  onDismiss,
  retry,
  disabled,
}: {
  message: string;
  onDismiss: () => void;
  retry?: () => void;
  disabled?: boolean;
}) {
  const gt = useGT();
  return (
    <div
      role="alert"
      className="flex items-center gap-2 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive"
    >
      <span className="min-w-0 flex-1 wrap-anywhere">{message}</span>
      {retry && (
        <Button variant="ghost" size="sm" disabled={disabled} onClick={retry}>
          <T>Retry</T>
        </Button>
      )}
      <Button variant="ghost" size="icon-sm" aria-label={gt`Dismiss`} onClick={onDismiss}>
        <XIcon />
      </Button>
    </div>
  );
}

export function useAsanaCommandError(view?: AsanaView) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [failure, setError] = useState<{ view: AsanaView | undefined; message: string } | null>(
    null,
  );
  const error = failure && failure.view === view ? failure.message : null;
  const run = async <A, E>(
    action: () => Promise<
      | { readonly _tag: "Success"; readonly value: A }
      | { readonly _tag: "Failure"; readonly cause: E }
    >,
  ) => {
    setBusy(true);
    setError(null);
    const result = await action();
    setBusy(false);
    if (result._tag === "Failure") {
      setError({
        view,
        message:
          asanaErrorMessage(squashAtomCommandFailure(result as never)) ?? gt`The request failed.`,
      });
      return false;
    }
    return true;
  };
  return { busy, error, setError, run };
}

export function useAutoRunLabels() {
  const gt = useGT();
  const page = gt`Local page`;
  const magento = gt`Magento cart`;
  const craft = gt`Craft CMS navigation`;
  return {
    complexity: {
      low: gt`Low`,
      medium: gt`Medium`,
      high: gt`High`,
      unclear: gt`Unclear`,
    } satisfies Record<AsanaComplexity, string>,
    site: {
      page,
      magento,
      craft,
      kind: (s: AsanaSiteCheck | undefined) => (s?.kind === "magento" ? magento : s ? craft : page),
      flow: (s: AsanaSiteCheck | undefined) =>
        s?.kind === "magento" ? gt`Guest cart` : gt`Linked page`,
    },
    deployment: {
      preparing: gt`Checking deployment`,
      pushing: gt`Pushing to staging`,
      waiting: gt`Waiting for deployment`,
      checking: gt`Testing on staging`,
      verified: gt`Staging verified`,
      opening: gt`Opening pull request`,
      blocked: gt`Check required`,
      stopped: gt`Stopped`,
    } satisfies Record<AsanaDeployment["status"], string>,
    problems: {
      workspace: gt`Could not verify the worktree and branch.`,
      ddev: gt`Check Docker, the stopped DDEV project, its local images and its MySQL volume.`,
      setup: gt`Could not prepare the isolated site. Check dependencies, the database and the page path.`,
      functional: gt`The site check failed. Check the page, expected text and local assets, then retry.`,
      changed: gt`Files or approvals changed. Verify the affected tasks again.`,
      cleanup: gt`Cleanup failed. Check the temporary worktree and Docker resources.`,
    },
  };
}

export function RetryAlert({
  error,
  onRetry,
  compact = false,
}: {
  error: string;
  onRetry: () => void;
  compact?: boolean;
}) {
  return (
    <div
      role="alert"
      className={
        compact
          ? "flex items-center gap-2 text-xs text-destructive"
          : "flex items-center gap-3 text-sm text-destructive"
      }
    >
      {error}
      <Button variant="outline" size={compact ? "xs" : "sm"} onClick={onRetry}>
        <T>Retry</T>
      </Button>
    </div>
  );
}

export function CopyTextButton({ text, disabled = false }: { text: string; disabled?: boolean }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <Button
      variant="outline"
      size="xs"
      disabled={disabled}
      onClick={() => copyToClipboard(text, undefined)}
    >
      {isCopied ? <CheckIcon /> : <CopyIcon />}
      {isCopied ? <T>Copied</T> : <T>Copy text</T>}
    </Button>
  );
}

export function AsanaTaskLink({
  projectGid,
  gid,
  withIcon = false,
}: {
  projectGid: string;
  gid: string;
  withIcon?: boolean;
}) {
  return (
    <InlineButton
      render={
        <a
          href={`https://app.asana.com/0/${encodeURIComponent(projectGid)}/${encodeURIComponent(gid)}`}
          target="_blank"
          rel="noopener noreferrer"
        />
      }
    >
      <T>Open in Asana</T>
      {withIcon && <ArrowUpRightIcon className="size-3.5" />}
    </InlineButton>
  );
}

export function BriefField({
  task,
  value,
  onChange,
  className = "block space-y-1 text-xs",
}: {
  task: AsanaAutoRunTask;
  value: string;
  onChange: (next: string) => void;
  className?: string;
}) {
  const gt = useGT();
  const required = asanaNeedsBrief(task);
  return (
    <label className={className}>
      {task.feedback
        ? gt`Describe only the remaining change`
        : required
          ? gt`Clarify the scope to continue`
          : gt`Instructions (optional)`}
      <Textarea
        size="sm"
        rows={2}
        maxLength={2000}
        required={required}
        placeholder={gt`Describe the change and how to verify it.`}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
      />
    </label>
  );
}

export function OptionSelect<V extends string | number>({
  value,
  display,
  label,
  options,
  disabled,
  wrap = "max-w-56",
  onChange,
}: {
  value: V;
  display: ReactNode;
  label: string;
  options: ReadonlyArray<readonly [V, ReactNode]>;
  disabled?: boolean;
  wrap?: string;
  onChange: (value: V) => void;
}) {
  return (
    <div className={wrap}>
      <Select<V>
        value={value}
        disabled={disabled}
        onValueChange={(next) => next !== null && onChange(next)}
      >
        <SelectTrigger aria-label={label} size="sm" className="w-full">
          <SelectValue>{display}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {options.map(([optValue, optLabel]) => (
            <SelectItem key={String(optValue)} value={optValue}>
              {optLabel}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

type RunModels = NonNullable<AsanaAutoRunConfig["modelsByComplexity"]>;
const stagingChecks = {
  repository: Schema.is(AsanaStaging.fields.repository),
  origin: Schema.is(AsanaStaging.fields.origin),
  revisionPath: Schema.is(AsanaStaging.fields.revisionPath),
  workflow: Schema.is(AsanaStaging.fields.workflow),
};

export function AsanaRunModels({
  models,
  onChange,
}: {
  models: RunModels | undefined;
  onChange: (m: RunModels) => void;
}) {
  const gt = useGT();
  const { environmentId } = useAutoRun();
  const { complexity: levels } = useAutoRunLabels();
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const byId = new Map(entries.map((item) => [item.instanceId, item]));
  const fallbackId = (
    entries.find(isProviderInstancePickerReady) ?? entries.find((item) => item.enabled)
  )?.instanceId;
  const options = getCustomModelOptionsByInstance(settings, providers);
  return (
    <section className="space-y-2 border-t pt-4">
      <h3 className="text-sm font-medium">
        <T>Model and effort by complexity</T>
      </h3>
      <div className="divide-y rounded-lg border px-3 text-sm">
        {(["low", "medium", "unclear"] as const).map((level) => {
          const sel = models?.[level];
          const entry = sel ? byId.get(sel.instanceId) : undefined;
          const ok = hasAvailableModel(
            entry,
            entry ? options.get(entry.instanceId) : undefined,
            sel?.model,
          );
          const set = (model: ModelSelection | undefined) =>
            onChange({ ...models, [level]: model });
          return (
            <div
              key={level}
              role="group"
              aria-label={levels[level]}
              className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-1.5"
            >
              <span>{levels[level]}</span>
              <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                <ProviderModelPicker
                  environmentId={environmentId}
                  activeInstanceId={
                    entry?.instanceId ?? fallbackId ?? NO_PROVIDER_MODEL_SELECTION.instanceId
                  }
                  model={sel?.model ?? ""}
                  lockedProvider={null}
                  instanceEntries={entries}
                  modelOptionsByInstance={options}
                  isComposerOwned={false}
                  popupAlign="end"
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  {...(!sel
                    ? { triggerLabel: gt`Project default` }
                    : !ok
                      ? { triggerLabel: gt`${{ model: sel.model }} (Unavailable)` }
                      : {})}
                  onInstanceModelChange={(instanceId, model) =>
                    set(pickModelSelection(sel, instanceId, model))
                  }
                />
                {sel && ok && entry && (
                  <TraitsPicker
                    provider={entry.driverKind}
                    models={entry.models}
                    model={sel.model}
                    modelOptions={sel.options ?? []}
                    allowPromptInjectedEffort={false}
                    triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                    onModelOptionsChange={(next) =>
                      set(createModelSelection(sel.instanceId, sel.model, next))
                    }
                  />
                )}
                {sel && (
                  <Button size="sm" variant="ghost" onClick={() => set(undefined)}>
                    <T>Reset</T>
                  </Button>
                )}
              </div>
            </div>
          );
        })}
        <div className="flex min-h-11 items-center justify-between gap-2 text-muted-foreground">
          <span>{levels.high}</span>
          <span className="text-xs">{gt`Manual only`}</span>
        </div>
      </div>
    </section>
  );
}

export function AsanaSiteOptions({
  site,
  onChange,
}: {
  site: AsanaSiteCheck | undefined;
  onChange: (site: AsanaSiteCheck | undefined) => void;
}) {
  const gt = useGT();
  const { site: labels } = useAutoRunLabels();
  const kind = site?.kind ?? "page";
  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground">
          <T>Verification</T>
        </span>
        <OptionSelect
          value={kind}
          display={labels[kind]}
          label={gt`Verification`}
          wrap="w-full sm:w-56"
          options={[
            ["page", labels.page],
            ["magento", labels.magento],
            ["craft", labels.craft],
          ]}
          onChange={(next) =>
            onChange(next === "page" ? undefined : { kind: next, path: "", expected: "" })
          }
        />
      </div>
      {site ? (
        <>
          <p className="text-muted-foreground">
            {site.kind === "magento"
              ? gt`Copy a stopped DDEV site, test quantity and the guest cart on both screens, then remove the copy.`
              : gt`Copy a stopped DDEV site, follow an internal link and go back on both screens, then remove the copy.`}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <T>Page path (optional)</T>
              <Input
                size="sm"
                maxLength={300}
                value={site.path}
                aria-invalid={!isAsanaSitePath(site.path)}
                placeholder={
                  site.kind === "magento"
                    ? gt`Pick an in-stock product automatically`
                    : gt`Home page`
                }
                onChange={(e) =>
                  onChange({ ...site, path: e.currentTarget.value.replace(/^\/(?!\/)/, "") })
                }
              />
            </label>
            <label className="space-y-1">
              <T>Expected text (optional)</T>
              <Input
                size="sm"
                maxLength={300}
                value={site.expected}
                onChange={(e) => onChange({ ...site, expected: e.currentTarget.value })}
              />
            </label>
          </div>
          {!isAsanaSitePath(site.path) && (
            <p role="alert" className="text-destructive">
              <T>Use a relative path without a domain, query or fragment.</T>
            </p>
          )}
        </>
      ) : (
        <p className="text-muted-foreground">
          <T>Local review only. Choose Magento or Craft CMS to include this task in a batch.</T>
        </p>
      )}
    </div>
  );
}

export function AsanaStagingOptions({
  branch,
  value,
  onChange,
}: {
  branch: string;
  value: AsanaStaging | undefined;
  onChange: (next: AsanaStaging | undefined) => void;
}) {
  const gt = useGT();
  const { environmentId } = useAutoRun();
  const sources = useSecretSources(environmentId);
  const fields = [
    ["repository", gt`GitHub repository`, "owner/repository"],
    ["origin", gt`Staging origin`, "https://staging.example.com"],
    ["revisionPath", gt`Deployed revision path`, "/revision.txt"],
    ["workflow", gt`Deployment workflow (optional)`, "build-and-push.yaml"],
  ] as const;
  return (
    <div className="space-y-3 border-t py-2 text-xs">
      <label className="flex items-center justify-between gap-2">
        <span>
          <T>Allow staging deployments</T>
        </span>
        <Switch
          checked={Boolean(value)}
          onCheckedChange={(on) =>
            onChange(
              on
                ? { repository: "", origin: "", revisionPath: "/revision.txt", workflow: "" }
                : undefined,
            )
          }
        />
      </label>
      {value && (
        <>
          <p className="text-muted-foreground">
            <T>
              Each deployment needs confirmation. Serve the full Git commit ID as plain text at the
              revision path.
            </T>
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {fields.map(([name, label, placeholder]) => (
              <label key={name} className="space-y-1">
                {label}
                <Input
                  size="sm"
                  autoComplete="off"
                  placeholder={placeholder}
                  aria-invalid={!stagingChecks[name](value[name])}
                  value={value[name]}
                  onChange={(e) => onChange({ ...value, [name]: e.currentTarget.value.trim() })}
                  onBlur={() => {
                    if (
                      name === "origin" &&
                      URL.canParse(value.origin) &&
                      value.origin.endsWith("/")
                    )
                      onChange({ ...value, origin: value.origin.slice(0, -1) });
                  }}
                />
                {value[name] && !stagingChecks[name](value[name]) && (
                  <span className="block text-warning-foreground">
                    {gt`Example`} · {placeholder}
                  </span>
                )}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <T>HTTP Basic Auth</T>
            </span>
            <OptionSelect
              value={value.login?.provider ?? ""}
              display={
                value.login
                  ? (sources.find((s) => s.id === value.login?.provider)?.label ??
                    value.login.provider)
                  : gt`Staging default`
              }
              label={gt`HTTP Basic Auth`}
              wrap="w-full sm:w-56"
              options={[["", gt`Staging default`], ...sources.map((s) => [s.id, s.label] as const)]}
              onChange={(provider) => {
                const s = sources.find((item) => item.id === provider);
                onChange({ ...value, login: s ? { provider: s.id, reference: "" } : undefined });
              }}
            />
          </div>
          {value.login && (
            <label className="block space-y-1">
              <T>1Password login item</T>
              <Input
                size="sm"
                autoComplete="off"
                value={value.login.reference}
                placeholder="op://vault/item"
                onBlur={(e) => {
                  const reference = e.currentTarget.value.trim();
                  if (value.login && value.login.reference !== reference)
                    onChange({ ...value, login: { ...value.login, reference } });
                }}
                onChange={(e) =>
                  value.login &&
                  onChange({
                    ...value,
                    login: { ...value.login, reference: e.currentTarget.value },
                  })
                }
              />
            </label>
          )}
          <p className="text-muted-foreground">
            <T>
              Only the configured staging site can request credentials. If the default fails, T3 can
              use a login item from Settings → Secrets.
            </T>
          </p>
          {!isDeploymentBranch(branch) ? (
            <p role="alert" className="text-warning-foreground">
              <T>Choose a staging branch such as staging or staging/eu.</T>
            </p>
          ) : !isAsanaStaging(value) ? (
            <p role="alert" className="text-warning-foreground">
              <T>
                Use an owner/repository, an HTTPS staging host and a revision path. Check the
                workflow filename and login reference.
              </T>
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
