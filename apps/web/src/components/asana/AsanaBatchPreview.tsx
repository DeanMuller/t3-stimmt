import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CloudUploadIcon,
  CodeXmlIcon,
  FileTextIcon,
  GitBranchIcon,
  ImagesIcon,
  LayersIcon,
  Maximize2Icon,
  Minimize2Icon,
  MonitorCheckIcon,
  RotateCcwIcon,
  ScanEyeIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { asanaPreviewStages, type AsanaPreviewStage } from "~/state/asana";
import { AsanaIcon } from "../Icons";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { CopyTextButton } from "./asanaAutoRunUi";

type Example = readonly [key: string, project: string, name: string, pr: number, draft: string];
const SAMPLE_BATCH: readonly Example[] = [
  [
    "MI-315",
    "Mira Store",
    "Fix mobile filter spacing",
    513,
    "The mobile filters now have more space between controls. I checked the collection page on desktop and mobile, locally and on staging.",
  ],
  [
    "MI-318",
    "Mira Store",
    "Align sale badges",
    514,
    "The sale badges now align across the product grid. I checked both layouts locally and on staging. The screenshots show the updated collection page.",
  ],
  [
    "MI-320",
    "Mira Store",
    "Show the selected size",
    515,
    "The product page now shows the selected size next to the colour. I checked the label on desktop and mobile, locally and on staging.",
  ],
];
const SAMPLE_PREVIOUS: readonly Example[] = [
  [
    "FO-119",
    "Forma",
    "Show delivery time in cart",
    284,
    "The cart now shows the estimated delivery time below the product name. I checked the cart locally and on staging at desktop and mobile widths.",
  ],
  [
    "MI-309",
    "Mira Store",
    "Clarify the stock label",
    512,
    "The product page now shows the current stock status beside the selected size. I checked the label locally and on staging at both widths.",
  ],
];
const MOCK_CARD = {
  "FO-119": [
    "forma.",
    "CART (1)",
    "Sola table lamp",
    "Clay / Ø 24 cm · Delivery in 2–3 days",
    "Continue to checkout",
    true,
  ],
  "MI-315": [
    "mira.",
    "SHOP / BAG",
    "Essentials",
    "Filters + · SALE · € 29.00",
    "Terra tee · Forest tee",
    false,
  ],
  "MI-318": [
    "mira.",
    "SHOP / BAG",
    "Essentials",
    "Filters + · SALE · € 29.00",
    "Terra tee · Forest tee",
    false,
  ],
  default: ["mira.", "SHOP / BAG", "Terra tee", "Rust / M · In stock", "Add to bag", false],
} as const;

const Mark = ({ project }: { project: string }) => (
  <span
    aria-hidden
    className={cn(
      "grid size-5 shrink-0 place-items-center rounded text-xs font-bold",
      project === "Forma" ? "bg-warning/20 text-warning-foreground" : "bg-success/20 text-success",
    )}
  >
    {project[0]}
  </span>
);

const PreviewTask = ({
  project,
  name,
  taskKey,
}: {
  project: string;
  name: string;
  taskKey: string;
}) => (
  <>
    <Mark project={project} />
    <span className="min-w-0 flex-1 text-left">
      <span className="block text-sm font-medium">{name}</span>
      <span className="block text-xs text-muted-foreground">
        <code>{taskKey}</code> · {project}
      </span>
    </span>
  </>
);

export default function AsanaBatchPreview({
  prefix,
  suffix,
  stage,
  onChange,
}: {
  prefix: string;
  suffix: string;
  stage: AsanaPreviewStage;
  onChange: (next: AsanaPreviewStage | null) => void;
}) {
  const gt = useGT();
  const index = asanaPreviewStages.indexOf(stage);
  const complete = stage === "complete";
  const completed = complete ? [...SAMPLE_BATCH, ...SAMPLE_PREVIOUS] : SAMPLE_PREVIOUS;
  const branch = (key: string) => prefix + key + suffix;
  const stepLabels = [
    gt`Creating worktrees and applying changes`,
    gt`Checking each branch locally`,
    gt`Deploying to staging`,
    gt`Checking each task on staging`,
    gt`Preparing Asana drafts`,
    gt`Opening pull requests to master`,
    gt`Ready for review`,
  ];
  const decision =
    stage === "local"
      ? gt`Simulate approval and staging push`
      : stage === "draft"
        ? gt`Simulate PR confirmations`
        : null;
  const reviewItems = [
    [
      "FO-122",
      "Forma",
      "Remember the selected size",
      gt`Medium`,
      gt`Scope needs clarification`,
      "Should the size persist across visits or just on this page?",
    ],
    [
      "MI-322",
      "Mira Store",
      "Change VAT rounding",
      gt`High`,
      gt`Manual only`,
      "A change in tax calculation needs a manual review before implementation.",
    ],
  ] as const;
  const steps = [
    [gt`Code`, CodeXmlIcon],
    [gt`Local`, MonitorCheckIcon],
    [gt`Deploy`, CloudUploadIcon],
    [gt`Staging`, ScanEyeIcon],
    [gt`Draft`, FileTextIcon],
    [gt`PR`, PullRequestGlyph.pullRequest],
  ] as const;

  return (
    <section className="@container/preview mx-auto flex w-full max-w-4xl flex-col gap-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h2 className="text-xl font-semibold tracking-tight">
            <T>Auto-run</T>
          </h2>
          <Badge variant="info">
            <T>Sample batch</T>
          </Badge>
        </div>
        <Button size="sm" variant="outline" onClick={() => onChange(null)}>
          <ArrowLeftIcon />
          <T>Exit example</T>
        </Button>
      </header>
      <p className="text-sm text-muted-foreground">
        <T>
          All tasks, checks and screenshots here are examples. No code, deployments or pull requests
          are created.
        </T>
      </p>
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            {complete ? gt`Completed` : gt`Running`}
            <Badge variant={complete ? "success" : "info"}>{SAMPLE_BATCH.length}</Badge>
          </h3>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Restart preview`}
              onClick={() => onChange("code")}
            >
              <RotateCcwIcon />
            </Button>
            <Button
              size="icon-sm"
              variant="outline"
              aria-label={gt`Previous step`}
              disabled={index === 0}
              onClick={() => onChange(asanaPreviewStages[index - 1]!)}
            >
              <ChevronLeftIcon />
            </Button>
            <Button
              size="sm"
              disabled={complete}
              onClick={() => onChange(asanaPreviewStages[index + 1]!)}
            >
              <span className="hidden @2xl/preview:inline">{decision ?? gt`Next step`}</span>
              <span className="@2xl/preview:hidden">{gt`Next step`}</span>
              <ArrowRightIcon />
            </Button>
          </div>
        </div>
        {decision && (
          <p role="status" className="text-xs text-muted-foreground @2xl/preview:hidden">
            {decision}
          </p>
        )}
        <div className="overflow-hidden rounded-xl border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-3 text-xs">
            <div className="flex items-center gap-2">
              <LayersIcon className="size-4" />
              <strong className="font-medium">{gt`Batch #${{ number: 18 }}`}</strong>
              <span className="mx-1 h-3 border-l" />
              <Mark project={SAMPLE_BATCH[0]![1]} />
              {SAMPLE_BATCH[0]![1]}
            </div>
            <div
              aria-live="polite"
              className={cn(
                "flex items-center gap-1.5 font-medium",
                complete ? "text-success" : "text-info-foreground",
              )}
            >
              {complete && <CircleCheckIcon className="size-4" />}
              {stepLabels[index]}
            </div>
          </div>
          <div className="grid gap-4 p-4 @min-[36rem]/preview:grid-cols-[minmax(0,0.85fr)_minmax(0,1.6fr)]">
            <div className="flex flex-col justify-between gap-2.5">
              {SAMPLE_BATCH.map(([key, , name]) => (
                <div key={key} className="space-y-0.5">
                  <div className="text-sm font-medium">{name}</div>
                  <div className="flex items-center gap-2 text-xs">
                    <code className="text-muted-foreground">{key}</code>
                    <Badge size="sm" variant="success">
                      <T>Low</T>
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-6 items-center gap-1 rounded-lg bg-muted/30 p-2">
              {steps.map(([label, Icon], i) => {
                const done = i < index;
                const active = i === index;
                const NodeIcon = done ? CheckIcon : Icon;
                return (
                  <button
                    key={label}
                    type="button"
                    onClick={() => onChange(asanaPreviewStages[i]!)}
                    aria-current={active ? "step" : undefined}
                    className="flex min-w-0 cursor-pointer flex-col items-center gap-2 rounded-md py-2 hover:bg-accent/40 focus-visible:outline-ring"
                  >
                    <span
                      className={cn(
                        "wrap-anywhere text-center text-2xs @min-[36rem]/preview:text-xs",
                        active ? "font-semibold text-info-foreground" : "text-muted-foreground",
                      )}
                    >
                      {label}
                    </span>
                    <span
                      className={cn(
                        "grid place-items-center rounded-full border bg-background",
                        active
                          ? "size-8 border-info bg-info text-background ring-4 ring-info/20"
                          : done
                            ? "size-6 border-success/60 text-success"
                            : "size-6 text-muted-foreground",
                      )}
                    >
                      <NodeIcon className={active ? "size-4" : "size-3.5"} />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <details className="group border-t text-xs">
            <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-accent/40 [&::-webkit-details-marker]:hidden">
              <span className="flex items-center gap-2 text-muted-foreground">
                <PullRequestGlyph.merged className="size-4" />
                {gt`${{ branches: SAMPLE_BATCH.length }} branches · 1 deployment · ${{ prs: SAMPLE_BATCH.length }} PRs`}
              </span>
              <span className="flex items-center gap-2 font-medium">
                <T>View batch</T>
                <ChevronRightIcon className="size-3.5 group-open:rotate-90" />
              </span>
            </summary>
            <div className="space-y-2 border-t px-4 py-3">
              {SAMPLE_BATCH.map(([key, , , pr]) => (
                <div key={key} className="flex flex-wrap items-center gap-2">
                  <GitBranchIcon className="size-3.5" />
                  <code className="break-all">{branch(key)}</code>
                  <ArrowRightIcon className="size-3.5" />
                  <code>staging</code>
                  <span className="ml-auto flex items-center gap-1.5 text-muted-foreground">
                    <PullRequestGlyph.pullRequest className="size-3.5" />
                    {complete ? `#${pr}` : "PR"}
                    <ArrowRightIcon className="size-3.5" />
                    <code>master</code>
                  </span>
                </div>
              ))}
              <p className="pt-1 text-muted-foreground">
                <T>
                  Each branch gets its own Playwright checks and PR. The batch shares one staging
                  deployment. Drafts stay in T3 and master stays unmerged.
                </T>
              </p>
            </div>
          </details>
        </div>
      </section>
      <section className={complete ? "order-last" : undefined}>
        <h3 className="mb-2 flex items-center gap-2 text-sm font-medium">
          <T>Needs review</T>
          <Badge variant="warning">2</Badge>
        </h3>
        <div className="divide-y border-y">
          {reviewItems.map(([key, project, name, risk, reason, note], i) => (
            <details key={key} className="group">
              <summary className="flex cursor-pointer list-none items-center gap-3 py-3 pr-1 hover:bg-accent/40 [&::-webkit-details-marker]:hidden">
                <PreviewTask project={project} name={name} taskKey={key} />
                <Badge variant={i === 0 ? "warning" : "error"}>{risk}</Badge>
                <span className="hidden min-w-32 text-right text-xs text-muted-foreground @min-[36rem]/preview:block">
                  {reason}
                </span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-90" />
              </summary>
              <p className="pb-3 pl-9 text-xs text-muted-foreground">{note}</p>
            </details>
          ))}
        </div>
      </section>
      <section>
        <h3 className="mb-2 flex items-center gap-2 text-sm font-medium">
          <T>Completed today</T>
          <Badge variant="secondary">{completed.length}</Badge>
        </h3>
        <div className="divide-y border-y">
          {completed.map((item) => (
            <CompletedExample key={item[0]} item={item} branch={branch(item[0])} />
          ))}
        </div>
      </section>
    </section>
  );
}

function CompletedExample({
  item: [key, project, name, pr, draft],
  branch,
}: {
  item: Example;
  branch: string;
}) {
  const gt = useGT();
  const [large, setLarge] = useState<"desktop" | "mobile" | null>(null);
  const [brand, nav, title, meta, footer, warm] =
    MOCK_CARD[key as keyof typeof MOCK_CARD] ?? MOCK_CARD.default;
  return (
    <Dialog onOpenChange={(open) => !open && setLarge(null)}>
      <DialogTrigger
        render={
          <button
            type="button"
            className="flex w-full cursor-pointer items-center gap-3 py-3 pr-1 hover:bg-accent/40"
          />
        }
      >
        <PreviewTask project={project} name={name} taskKey={key} />
        <span className="hidden items-center gap-1.5 text-xs text-muted-foreground @min-[32rem]/preview:flex">
          <FileTextIcon className="size-3.5" />
          <T>Draft</T>
          <span className="mx-1 h-3 border-l" />
          <ImagesIcon className="size-3.5" />2
        </span>
        <span className="flex items-center gap-1.5 text-xs font-medium text-success">
          <PullRequestGlyph.pullRequest className="size-3.5" />#{pr}
        </span>
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
      </DialogTrigger>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription>
            <T>Sample batch</T> · {project} · {key}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            <div className="space-y-1.5 border-b pb-3 text-xs text-muted-foreground">
              <div className="flex items-center justify-between gap-2 text-sm font-medium text-foreground">
                <span className="flex items-center gap-1.5">
                  <PullRequestGlyph.pullRequest className="size-4 text-success" />
                  {gt`PR #${{ number: pr }}`}
                </span>
                <Badge variant="success">
                  <T>Open for review</T>
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <GitBranchIcon className="size-3.5" />
                <code className="break-all">{branch}</code>
                <ArrowRightIcon className="size-3.5" />
                <code>master</code>
              </div>
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm font-medium">
                <T>Playwright checks</T>
                <span className="flex items-center gap-1 text-xs text-success">
                  <CheckIcon className="size-3.5" />
                  <T>Local and staging</T>
                </span>
              </div>
              <div className={cn("grid gap-3", large === null && "grid-cols-2")}>
                {(["desktop", "mobile"] as const).map((size) =>
                  large && size !== large ? null : (
                    <button
                      key={size}
                      type="button"
                      aria-expanded={large === size}
                      className={cn(
                        "overflow-hidden rounded-lg border text-left focus-visible:outline-ring",
                        large ? "cursor-zoom-out" : "cursor-zoom-in",
                      )}
                      onClick={() => setLarge(large === size ? null : size)}
                    >
                      <div
                        aria-hidden="true"
                        className="flex h-32 items-center justify-center bg-muted p-2 text-foreground"
                      >
                        <div
                          className={cn(
                            "flex h-full flex-col justify-between rounded-md border bg-card p-2 shadow-xs",
                            size === "mobile" ? "w-28" : "w-full",
                          )}
                        >
                          <div className="flex items-center justify-between border-b pb-1 text-4xs font-bold">
                            <span className="font-serif text-2xs">{brand}</span>
                            <span className="text-5xs text-muted-foreground">{nav}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <div
                              className={cn(
                                "size-7 shrink-0 rounded-sm",
                                warm ? "bg-warning/70" : "bg-info/60",
                              )}
                            />
                            <div className="min-w-0 text-4xs">
                              <div className="truncate font-semibold">{title}</div>
                              <div className="truncate text-5xs text-muted-foreground">{meta}</div>
                            </div>
                          </div>
                          <div className="truncate rounded bg-foreground px-1 py-0.5 text-center text-5xs font-medium text-background">
                            {footer}
                          </div>
                        </div>
                      </div>
                      <span className="flex items-center justify-between px-2.5 py-1.5 text-xs">
                        {size === "desktop" ? gt`Desktop` : gt`Mobile`}
                        {large ? (
                          <Minimize2Icon className="size-3.5" />
                        ) : (
                          <Maximize2Icon className="size-3.5" />
                        )}
                      </span>
                    </button>
                  ),
                )}
              </div>
            </div>
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-sm font-medium">
                <AsanaIcon className="size-4" />
                <T>Asana draft</T>
                <span className="ml-auto">
                  <Badge variant="secondary">
                    <T>Unposted</T>
                  </Badge>
                </span>
              </div>
              <div className="rounded-lg border">
                <p className="p-3 text-sm leading-relaxed">{draft}</p>
                <div className="flex items-center justify-between border-t px-3 py-2 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1.5">
                    <ImagesIcon className="size-3.5" />
                    <T>2 screenshots</T>
                  </span>
                  <CopyTextButton text={draft} />
                </div>
              </div>
            </div>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
