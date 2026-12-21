import { useAtomValue } from "@effect/atom-react";
import {
  type AsanaAutoRunConfig,
  type EnvironmentId,
  type ModelSelection,
} from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { T, useGT } from "gt-react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import {
  NO_PROVIDER_MODEL_SELECTION,
  providerInstanceEntriesFor,
  isProviderInstancePickerReady,
} from "~/providerInstances";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Button } from "../ui/button";

type RunModels = NonNullable<AsanaAutoRunConfig["modelsByComplexity"]>;

export function AsanaRunModels({
  environmentId,
  models,
  onChange,
}: {
  environmentId: EnvironmentId;
  models: RunModels | undefined;
  onChange: (models: RunModels) => void;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const initial =
    entries.find(isProviderInstancePickerReady) ?? entries.find((item) => item.enabled);
  const options = getCustomModelOptionsByInstance(settings, providers);
  const levels = { low: gt`Low`, medium: gt`Medium`, unclear: gt`Unclear` };
  return (
    <section className="space-y-2 border-t pt-4">
      <h3 className="text-sm font-medium">
        <T>Model and effort by complexity</T>
      </h3>
      <div className="divide-y rounded-lg border px-3 text-sm">
        {(["low", "medium", "unclear"] as const).map((level) => {
          const selection = models?.[level];
          const entry = entries.find((item) => item.instanceId === selection?.instanceId);
          const available =
            entry &&
            isProviderInstancePickerReady(entry) &&
            options
              .get(entry.instanceId)
              ?.some((model) => model.slug === selection?.model && !model.isUnavailable);
          const update = (model: ModelSelection | undefined) =>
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
                    entry?.instanceId ??
                    initial?.instanceId ??
                    NO_PROVIDER_MODEL_SELECTION.instanceId
                  }
                  model={selection?.model ?? ""}
                  lockedProvider={null}
                  instanceEntries={entries}
                  modelOptionsByInstance={options}
                  isComposerOwned={false}
                  popupAlign="end"
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  {...(!selection
                    ? { triggerLabel: gt`Project default` }
                    : !available
                      ? { triggerLabel: gt`${{ model: selection.model }} (Unavailable)` }
                      : {})}
                  onInstanceModelChange={(instanceId, model) =>
                    update(pickModelSelection(selection, instanceId, model))
                  }
                />
                {selection && available ? (
                  <TraitsPicker
                    provider={entry.driverKind}
                    models={entry.models}
                    model={selection.model}
                    modelOptions={selection.options ?? []}
                    allowPromptInjectedEffort={false}
                    triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                    onModelOptionsChange={(next) =>
                      update(createModelSelection(selection.instanceId, selection.model, next))
                    }
                  />
                ) : null}
                {selection ? (
                  <Button size="sm" variant="ghost" onClick={() => update(undefined)}>
                    <T>Reset</T>
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })}
        <div className="flex min-h-11 items-center justify-between gap-2 text-muted-foreground">
          <span>{gt`High`}</span>
          <span className="text-xs">{gt`Manual only`}</span>
        </div>
      </div>
    </section>
  );
}
