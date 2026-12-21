import {
  isAsanaStaging,
  isDeploymentBranch,
  AsanaStaging,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useSecretSources } from "../settings/SecretSourceInput";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";

const validators = {
  repository: Schema.is(AsanaStaging.fields.repository),
  origin: Schema.is(AsanaStaging.fields.origin),
  revisionPath: Schema.is(AsanaStaging.fields.revisionPath),
  workflow: Schema.is(AsanaStaging.fields.workflow),
};
export function AsanaStagingOptions({
  environmentId,
  branch,
  value,
  onChange,
}: {
  environmentId: EnvironmentId;
  branch: string;
  value: AsanaStaging | undefined;
  onChange: (next: AsanaStaging | undefined) => void;
}) {
  const gt = useGT();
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
          checked={!!value}
          onCheckedChange={(enabled) =>
            onChange(
              enabled
                ? { repository: "", origin: "", revisionPath: "/revision.txt", workflow: "" }
                : undefined,
            )
          }
        />
      </label>
      {value ? (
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
                  aria-invalid={!validators[name](value[name])}
                  value={value[name]}
                  onChange={(event) =>
                    onChange({ ...value, [name]: event.currentTarget.value.trim() })
                  }
                  onBlur={() => {
                    if (
                      name === "origin" &&
                      URL.canParse(value.origin) &&
                      value.origin.endsWith("/")
                    )
                      onChange({ ...value, origin: value.origin.slice(0, -1) });
                  }}
                />
                {value[name] && !validators[name](value[name]) ? (
                  <span className="block text-warning-foreground">
                    {gt`Example`} · {placeholder}
                  </span>
                ) : null}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <T>HTTP Basic Auth</T>
            </span>
            <Select
              value={value.login?.provider ?? ""}
              onValueChange={(provider) => {
                const selected = sources.find((s) => s.id === provider);
                onChange({
                  ...value,
                  login: selected ? { provider: selected.id, reference: "" } : undefined,
                });
              }}
            >
              <SelectTrigger aria-label={gt`HTTP Basic Auth`} size="sm" className="w-full sm:w-56">
                <SelectValue>
                  {value.login
                    ? (sources.find((s) => s.id === value.login?.provider)?.label ??
                      value.login.provider)
                    : gt`Staging default`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="">{gt`Staging default`}</SelectItem>
                {sources.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          {value.login ? (
            <label className="block space-y-1">
              <T>1Password login item</T>
              <Input
                size="sm"
                autoComplete="off"
                value={value.login.reference}
                placeholder="op://vault/item"
                onBlur={(event) => {
                  if (value.login && value.login.reference !== event.currentTarget.value.trim())
                    onChange({
                      ...value,
                      login: { ...value.login, reference: event.currentTarget.value.trim() },
                    });
                }}
                onChange={(event) => {
                  if (value.login)
                    onChange({
                      ...value,
                      login: { ...value.login, reference: event.currentTarget.value },
                    });
                }}
              />
            </label>
          ) : null}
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
      ) : null}
    </div>
  );
}
