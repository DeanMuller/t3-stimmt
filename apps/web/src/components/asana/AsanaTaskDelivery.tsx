import type { AsanaBatchTask, AsanaDeployment, EnvironmentId } from "@t3tools/contracts";
import { asanaTaskDisplayTitle } from "@t3tools/client-runtime/asana-quick-run";
import { T, useGT } from "gt-react";
import { CopyIcon, DownloadIcon, CheckIcon } from "lucide-react";
import { useState } from "react";
import { useAssetUrlState } from "~/assets/assetUrls";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { downloadMedia } from "../media/mediaContent";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { PublishConfirmation } from "./AsanaDeployment";

type Language = "nl" | "en";
export interface DraftEdits {
  language: Language;
  nl?: string;
  en?: string;
}

function draftLanguage(name: string): Language {
  return /\b(de|het|een|voor|naar|met|van|op|aan|bij|niet|wordt|wijzigen|toevoegen|aanpassen|verbeteren|plaatsen|mobiel|winkelwagen|optimalisatie|overzicht|nieuws|verwijderen|aanpassing|fout|knop|pagina|maken|tonen|producten|wijziging|zoeken|oplossen|formulier|veranderen|vervangen)\b|pagina\b|overzicht\b/i.test(
    name,
  )
    ? "nl"
    : "en";
}

function draftText(task: AsanaBatchTask, language: Language, origin: string) {
  const title = asanaTaskDisplayTitle({ name: task.name, customId: task.key }, task.key);
  const cart = task.site?.kind === "magento";
  const check =
    language === "nl"
      ? cart
        ? "Ik heb op desktop en mobiel het aantal gewijzigd en de inhoud van de winkelwagen gecontroleerd."
        : "Ik heb op desktop en mobiel een interne link geopend en gecontroleerd of ik terug kon naar de oorspronkelijke pagina."
      : cart
        ? "I changed the quantity and checked the cart contents on desktop and mobile."
        : "I followed an internal link and checked that I could get back to the original page on desktop and mobile.";
  const intro =
    language === "nl"
      ? "De wijziging voor ‘" + title + "’ staat op staging."
      : "The change for “" + title + "” is ready on staging.";
  const url = origin + (task.stagingEvidence?.flow?.path ?? "/");
  const warning = task.stagingEvidence?.flow?.missingImages
    ? language === "nl"
      ? "Bij de controle zijn niet alle afbeeldingen geladen."
      : "Some images did not load during verification."
    : "";
  return [intro, check, warning, url].filter(Boolean).join("\n\n");
}

function ScreenshotDownload({
  environmentId,
  task,
  device,
  flow = false,
}: {
  environmentId: EnvironmentId;
  task: AsanaBatchTask;
  device: "desktop" | "mobile" | "unavailable";
  flow?: boolean;
}) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const label =
    device === "desktop" ? gt`Desktop` : device === "mobile" ? gt`Mobile` : gt`Out of stock`;
  const source = flow
    ? task.site?.kind === "magento"
      ? gt`Guest cart`
      : gt`Linked page`
    : gt`Staging`;
  const path =
    flow || device === "unavailable"
      ? task.stagingEvidence?.flow?.[device]
      : task.stagingEvidence?.[device];
  const asset = useAssetUrlState(
    environmentId,
    path ? { _tag: "media-file", threadId: task.threadId, path, hostOnly: true } : null,
  );
  return (
    <Button
      variant="outline"
      size="xs"
      aria-label={[
        gt`Download`,
        task.key,
        source,
        label,
        ...(failed || asset._tag === "Failure" ? [gt`Unavailable`] : []),
      ].join(" · ")}
      disabled={asset._tag !== "Success"}
      onClick={async () => {
        if (asset._tag !== "Success") return;
        setFailed(false);
        try {
          await downloadMedia(
            asset.url,
            task.key + (flow ? "-staging-flow-" : "-staging-") + device + ".png",
          );
        } catch {
          setFailed(true);
        }
      }}
    >
      <DownloadIcon />
      {label}
      {failed || asset._tag === "Failure" ? " · " + gt`Unavailable` : ""}
    </Button>
  );
}

export function TaskDelivery({
  gid,
  environmentId,
  task,
  stage,
  edits,
  onEdit,
  onCreate,
  disabled,
}: {
  environmentId: EnvironmentId;
  task: AsanaBatchTask;
  stage: AsanaDeployment;
  gid: string | undefined;
  disabled: boolean;
  edits: DraftEdits | undefined;
  onEdit: (draft: DraftEdits) => void;
  onCreate: (() => void) | undefined;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const language = edits?.language ?? draftLanguage(task.name);
  const text = edits?.[language] ?? draftText(task, language, stage.target.origin);
  return (
    <div className="divide-y rounded-lg border bg-card text-xs">
      <div className="space-y-2.5 p-3">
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
            onValueChange={([next]) => {
              if (next === "en" || next === "nl") onEdit({ ...edits, language: next });
            }}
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
          onChange={(event) =>
            onEdit({ ...edits, language, [language]: event.currentTarget.value })
          }
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="xs"
            disabled={!text.trim()}
            onClick={() => copyToClipboard(text, undefined)}
          >
            {isCopied ? (
              <>
                <CheckIcon />
                <T>Copied</T>
              </>
            ) : (
              <>
                <CopyIcon />
                <T>Copy text</T>
              </>
            )}
          </Button>
          {gid && task.projectGid ? (
            <InlineButton
              render={
                <a
                  href={`https://app.asana.com/0/${encodeURIComponent(task.projectGid)}/${encodeURIComponent(gid)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                />
              }
            >
              <T>Open in Asana</T>
            </InlineButton>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-24 basis-full text-muted-foreground @xl:basis-auto">
            <T>Staging</T>
          </span>
          <ScreenshotDownload environmentId={environmentId} task={task} device="desktop" />
          <ScreenshotDownload environmentId={environmentId} task={task} device="mobile" />
        </div>
        {task.stagingEvidence?.flow ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-24 basis-full text-muted-foreground @xl:basis-auto">
              {task.site?.kind === "magento" ? gt`Guest cart` : gt`Linked page`}
            </span>
            <ScreenshotDownload environmentId={environmentId} task={task} device="desktop" flow />
            <ScreenshotDownload environmentId={environmentId} task={task} device="mobile" flow />
            {task.stagingEvidence.flow.unavailable ? (
              <ScreenshotDownload
                environmentId={environmentId}
                task={task}
                device="unavailable"
                flow
              />
            ) : null}
          </div>
        ) : null}
        <p className="text-muted-foreground">
          <T>Attach the screenshots manually. Nothing is posted to Asana.</T>
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 p-3">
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
                href={"https://github.com/" + stage.target.repository + "/pull/" + task.prNumber}
                target="_blank"
                rel="noopener noreferrer"
              />
            }
          >
            <T>View PR</T> {"#"}
            {task.prNumber}
          </Button>
        ) : onCreate ? (
          <PublishConfirmation
            trigger={gt`Review pull request`}
            title={gt`Open PR to master`}
            disabled={disabled}
            description={gt`Publish this task branch and open a pull request to master. Nothing is merged or posted to Asana.`}
            details={[
              stage.target.repository,
              task.key + " · " + task.name,
              task.branch + " → master",
            ].join("\n")}
            onConfirm={onCreate}
          />
        ) : null}
      </div>
    </div>
  );
}
