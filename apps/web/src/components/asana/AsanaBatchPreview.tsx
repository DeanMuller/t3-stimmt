import { T, useGT } from "gt-react";
import { useId, useState } from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  ChevronRightIcon,
  ChevronLeftIcon,
  CircleCheckIcon,
  CloudUploadIcon,
  CodeXmlIcon,
  CopyIcon,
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
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { asanaPreviewStages, type AsanaPreviewStage } from "~/state/asana";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { AsanaIcon } from "../Icons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogTrigger,
} from "../ui/dialog";

const batch = [
  {
    key: "MI-315",
    project: "Mira Store",
    name: "Fix mobile filter spacing",
    pr: 513,
    draft:
      "The mobile filters now have more space between controls. I checked the collection page on desktop and mobile, locally and on staging.",
  },
  {
    key: "MI-318",
    project: "Mira Store",
    name: "Align sale badges",
    pr: 514,
    draft:
      "The sale badges now align across the product grid. I checked both layouts locally and on staging. The screenshots show the updated collection page.",
  },
  {
    key: "MI-320",
    project: "Mira Store",
    name: "Show the selected size",
    pr: 515,
    draft:
      "The product page now shows the selected size next to the colour. I checked the label on desktop and mobile, locally and on staging.",
  },
];
const previous = [
  {
    key: "FO-119",
    project: "Forma",
    name: "Show delivery time in cart",
    pr: 284,
    draft:
      "The cart now shows the estimated delivery time below the product name. I checked the cart locally and on staging at desktop and mobile widths.",
  },
  {
    key: "MI-309",
    project: "Mira Store",
    name: "Clarify the stock label",
    pr: 512,
    draft:
      "The product page now shows the current stock status beside the selected size. I checked the label locally and on staging at both widths.",
  },
];
type Example = (typeof batch)[number];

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
  const completed = complete ? [...batch, ...previous] : previous;
  const stepLabels = [
    gt`Creating worktrees and applying changes`,
    gt`Checking each branch locally`,
    gt`Deploying to staging`,
    gt`Checking each task on staging`,
    gt`Preparing Asana drafts`,
    gt`Opening pull requests to master`,
    gt`Ready for review`,
  ];
  const branch = (item: Example) => prefix + item.key + suffix;
  const move = (next: AsanaPreviewStage) => onChange(next);
  const decision =
    stage === "local"
      ? gt`Simulate approval and staging push`
      : stage === "draft"
        ? gt`Simulate PR confirmations`
        : null;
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
            <Badge variant={complete ? "success" : "info"}>{batch.length}</Badge>
          </h3>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Restart preview`}
              onClick={() => move("code")}
            >
              <RotateCcwIcon />
            </Button>
            <Button
              size="icon-sm"
              variant="outline"
              aria-label={gt`Previous step`}
              disabled={index === 0}
              onClick={() => move(asanaPreviewStages[index - 1]!)}
            >
              <ChevronLeftIcon />
            </Button>
            <Button
              size="sm"
              disabled={complete}
              onClick={() => move(asanaPreviewStages[index + 1]!)}
            >
              <span className="hidden @2xl/preview:inline">{decision ?? gt`Next step`}</span>
              <span className="@2xl/preview:hidden">{gt`Next step`}</span>
              <ArrowRightIcon />
            </Button>
          </div>
        </div>
        {decision ? (
          <p role="status" className="text-xs text-muted-foreground @2xl/preview:hidden">
            {decision}
          </p>
        ) : null}
        <div className="overflow-hidden rounded-xl border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-3 text-xs">
            <div className="flex items-center gap-2">
              <LayersIcon className="size-4" />
              <strong className="font-medium">{gt`Batch #${{ number: 18 }}`}</strong>
              <span className="mx-1 h-3 border-l" />
              <ProjectMark project={batch[0]!.project} />
              {batch[0]!.project}
            </div>
            <div
              aria-live="polite"
              className={cn(
                "flex items-center gap-1.5 font-medium",
                complete ? "text-success" : "text-info-foreground",
              )}
            >
              {complete ? <CircleCheckIcon className="size-4" /> : null}
              {stepLabels[index]}
            </div>
          </div>
          <div className="grid gap-3 px-4 py-4 @min-[36rem]/preview:grid-cols-[minmax(0,0.8fr)_minmax(0,1.8fr)]">
            <div className="flex flex-col gap-3 @min-[36rem]/preview:grid @min-[36rem]/preview:auto-rows-fr @min-[36rem]/preview:items-center @min-[36rem]/preview:gap-0 @min-[36rem]/preview:pt-6">
              {batch.map((item) => (
                <div key={item.key} className="space-y-1">
                  <div className="text-sm font-medium">{item.name}</div>
                  <div className="flex items-center gap-2 text-xs">
                    <code className="text-muted-foreground">{item.key}</code>
                    <Badge size="sm" variant="success">
                      <T>Low</T>
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
            <BatchGraph index={index} onChange={move} />
          </div>
          <details className="group border-t text-xs">
            <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-accent/40 [&::-webkit-details-marker]:hidden">
              <span className="flex items-center gap-2 text-muted-foreground">
                <PullRequestGlyph.merged className="size-4" />
                {gt`${{ branches: batch.length }} branches · 1 deployment · ${{ prs: batch.length }} PRs`}
              </span>
              <span className="flex items-center gap-2 font-medium">
                <T>View batch</T>
                <ChevronRightIcon className="size-3.5 group-open:rotate-90" />
              </span>
            </summary>
            <div className="space-y-2 border-t px-4 py-3">
              {batch.map((item) => (
                <div key={item.key} className="flex flex-wrap items-center gap-2">
                  <GitBranchIcon className="size-3.5" />
                  <code className="break-all">{branch(item)}</code>
                  <ArrowRightIcon className="size-3.5" />
                  <code>staging</code>
                  <span className="ml-auto flex items-center gap-1.5 text-muted-foreground">
                    <PullRequestGlyph.pullRequest className="size-3.5" />
                    {complete ? "#" + item.pr : "PR"}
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
          {[
            {
              key: "FO-122",
              project: "Forma",
              name: "Remember the selected size",
              risk: gt`Medium`,
              reason: gt`Scope needs clarification`,
              note: "Should the size persist across visits or just on this page?",
            },
            {
              key: "MI-322",
              project: "Mira Store",
              name: "Change VAT rounding",
              risk: gt`High`,
              reason: gt`Manual only`,
              note: "A change in tax calculation needs a manual review before implementation.",
            },
          ].map((item, i) => (
            <details key={item.key} className="group">
              <summary className="flex cursor-pointer list-none items-center gap-3 py-3 pr-1 hover:bg-accent/40 [&::-webkit-details-marker]:hidden">
                <TaskLabel item={item} />
                <Badge variant={i === 0 ? "warning" : "error"}>{item.risk}</Badge>
                <span className="hidden min-w-32 text-right text-xs text-muted-foreground @min-[36rem]/preview:block">
                  {item.reason}
                </span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground group-open:rotate-90" />
              </summary>
              <p className="pb-3 pl-9 text-xs text-muted-foreground">{item.note}</p>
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
            <CompletedExample key={item.key} item={item} branch={branch(item)} />
          ))}
        </div>
      </section>
    </section>
  );
}

function ProjectMark({ project }: { project: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-5 shrink-0 place-items-center rounded text-xs font-bold",
        project === "Forma"
          ? "bg-warning/20 text-warning-foreground"
          : "bg-success/20 text-success",
      )}
    >
      {project[0]}
    </span>
  );
}

function TaskLabel({ item }: { item: Pick<Example, "name" | "key" | "project"> }) {
  return (
    <>
      <ProjectMark project={item.project} />
      <span className="min-w-0 flex-1 space-y-0.5 text-left">
        <span className="block text-sm font-medium">{item.name}</span>
        <span className="block text-xs text-muted-foreground">
          <code>{item.key}</code> · {item.project}
        </span>
      </span>
    </>
  );
}

function BatchGraph({
  index,
  onChange,
}: {
  index: number;
  onChange: (stage: AsanaPreviewStage) => void;
}) {
  const gt = useGT();
  const steps = [
    { label: gt`Code`, icon: CodeXmlIcon },
    { label: gt`Local`, icon: MonitorCheckIcon },
    { label: gt`Deploy`, icon: CloudUploadIcon },
    { label: gt`Staging`, icon: ScanEyeIcon },
    { label: gt`Draft`, icon: FileTextIcon },
    { label: gt`PR`, icon: PullRequestGlyph.pullRequest },
  ];
  const patternId = useId();
  const height = batch.length * 64;
  const center = height / 2;
  const rows = batch.map((_, i) => i * 64 + 32);
  const paths = [
    rows.map((y) => `M50 ${y}H150`),
    rows.map((y) => `M150 ${y}H162C204 ${y} 196 ${center} 238 ${center}H250`),
    rows.map((y) => `M250 ${center}H262C304 ${center} 296 ${y} 338 ${y}H350`),
    rows.map((y) => `M350 ${y}H450`),
    rows.map((y) => `M450 ${y}H550`),
  ].map((segments) => segments.join(" "));
  return (
    <div className="relative min-w-0">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-6 bottom-0">
        <svg
          viewBox={`0 0 600 ${height}`}
          preserveAspectRatio="none"
          fill="none"
          className="size-full"
        >
          <defs>
            <pattern id={patternId} width="14" height="12" patternUnits="userSpaceOnUse">
              <circle cx="7" cy="6" r="1" fill="var(--border)" />
            </pattern>
          </defs>
          <rect width="600" height={height} fill={`url(#${patternId})`} />
          {paths.map((path, i) => (
            <path
              key={path}
              d={path}
              vectorEffect="non-scaling-stroke"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeDasharray={index <= i ? "3 5" : undefined}
              className={
                index <= i
                  ? "text-muted-foreground/50"
                  : index === i + 1
                    ? "text-info"
                    : "text-success"
              }
            />
          ))}
        </svg>
      </div>
      <div className="relative grid h-full grid-cols-6">
        {steps.map(({ label, icon: Icon }, i) => {
          const done = i < index;
          const active = i === index;
          const NodeIcon = done ? CheckIcon : Icon;
          return (
            <button
              key={label}
              type="button"
              onClick={() => onChange(asanaPreviewStages[i]!)}
              aria-current={active ? "step" : undefined}
              className="group flex min-w-0 cursor-pointer flex-col rounded-md hover:bg-accent/30 focus-visible:outline-ring"
            >
              <span
                className={cn(
                  "flex h-6 items-center justify-center wrap-anywhere text-center text-2xs leading-3 @min-[36rem]/preview:text-xs",
                  active ? "font-semibold text-info-foreground" : "text-muted-foreground",
                )}
              >
                {label}
              </span>
              <span className="flex flex-1 flex-col items-center justify-around">
                {(asanaPreviewStages[i] === "deploy" ? [center] : rows).map((row) => (
                  <span key={row} className="grid min-h-16 place-items-center">
                    <span
                      className={cn(
                        "grid place-items-center rounded-full border bg-background ring-background",
                        active
                          ? "size-8 border-info bg-info text-background ring-4 ring-info/20"
                          : done
                            ? "size-5 border-success/60 text-success ring-2"
                            : "size-5 text-muted-foreground ring-2",
                      )}
                    >
                      <NodeIcon className={active ? "size-4" : "size-3"} />
                    </span>
                  </span>
                ))}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function CompletedExample({ item, branch }: { item: Example; branch: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [large, setLarge] = useState<"desktop" | "mobile" | null>(null);
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) setLarge(null);
      }}
    >
      <DialogTrigger
        render={
          <button
            type="button"
            className="flex w-full cursor-pointer items-center gap-3 py-3 pr-1 hover:bg-accent/40"
          />
        }
      >
        <TaskLabel item={item} />
        <span className="hidden items-center gap-1.5 text-xs text-muted-foreground @min-[32rem]/preview:flex">
          <FileTextIcon className="size-3.5" />
          <T>Draft</T>
          <span className="mx-1 h-3 border-l" />
          <ImagesIcon className="size-3.5" />2
        </span>
        <span className="flex items-center gap-1.5 text-xs font-medium text-success">
          <PullRequestGlyph.pullRequest className="size-3.5" />#{item.pr}
        </span>
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
      </DialogTrigger>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{item.name}</DialogTitle>
          <DialogDescription>
            <T>Sample batch</T> · {item.project} · {item.key}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-5">
            <div className="space-y-2 border-b pb-4">
              <div className="flex items-center justify-between gap-2 text-sm font-medium">
                <span className="flex items-center gap-1.5">
                  <PullRequestGlyph.pullRequest className="size-4 text-success" />
                  {gt`PR #${{ number: item.pr }}`}
                </span>
                <Badge variant="success">
                  <T>Open for review</T>
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <GitBranchIcon className="size-3.5" />
                <code className="break-all">{branch}</code>
                <ArrowRightIcon className="size-3.5" />
                <code>master</code>
              </div>
            </div>
            <section className="space-y-2.5">
              <h4 className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium">
                <T>Playwright checks</T>
                <span className="flex items-center gap-1 text-xs text-success">
                  <CheckIcon className="size-3.5" />
                  <T>Local and staging</T>
                </span>
              </h4>
              <div className={cn("grid gap-3", large === null && "grid-cols-2")}>
                {(["desktop", "mobile"] as const).map((size) =>
                  large && size !== large ? null : (
                    <button
                      type="button"
                      key={size}
                      aria-expanded={large === size}
                      className={cn(
                        "overflow-hidden rounded-lg border text-left -outline-offset-2 focus-visible:outline-ring",
                        large ? "cursor-zoom-out" : "cursor-zoom-in",
                      )}
                      onClick={() => setLarge(large === size ? null : size)}
                    >
                      <SampleScreen task={item.key} mobile={size === "mobile"} />
                      <span className="flex items-center justify-between gap-1 px-2.5 py-2 text-xs">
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
            </section>
            <section className="space-y-2.5">
              <h4 className="flex items-center gap-2 text-sm font-medium">
                <AsanaIcon className="size-4" />
                <T>Asana draft</T>
                <span className="ml-auto">
                  <Badge variant="secondary">
                    <T>Unposted</T>
                  </Badge>
                </span>
              </h4>
              <div className="rounded-lg border">
                <p className="p-3 text-sm leading-relaxed">{item.draft}</p>
                <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <ImagesIcon className="size-3.5" />
                    <T>2 screenshots</T>
                  </span>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => copyToClipboard(item.draft, undefined)}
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
                </div>
              </div>
            </section>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

const shops = {
  forma: {
    brand: "forma.",
    nav: "CART (1)",
    item: "Sola table lamp",
    variant: "Clay / Ø 24 cm",
    availability: "Delivery in 2–3 days",
    action: "Continue to checkout",
  },
  mira: {
    brand: "mira.",
    nav: "SHOP  /  BAG",
    item: "Terra tee",
    variant: "Rust / M",
    availability: "In stock",
    action: "Add to bag",
    collection: "Essentials",
    filter: "Filters +",
    products: ["Terra tee", "Forest tee"],
  },
};

function SampleScreen({ task, mobile }: { task: string; mobile: boolean }) {
  const lamp = task === "FO-119";
  const shop = lamp ? shops.forma : shops.mira;
  const grid = task === "MI-315" || task === "MI-318";
  const width = mobile ? 180 : 324;
  const left = mobile ? 90 : 139;
  const itemWidth = mobile ? 62 : 112;
  return (
    <svg
      viewBox="0 0 360 224"
      aria-hidden="true"
      className="block w-full"
      fill="var(--color-stone-800)"
      fontFamily="Arial,sans-serif"
    >
      <rect width="360" height="224" fill="var(--color-stone-200)" />
      <g transform={mobile ? "translate(90,12)" : "translate(18,12)"}>
        <rect width={width} height="200" rx="7" fill="var(--color-stone-50)" />
        <text x="12" y="23" fontFamily="Georgia,serif" fontSize="17" fontWeight="bold">
          {shop.brand}
        </text>
        <text x={width - 12} y="22" textAnchor="end" fontSize="8" fontWeight="bold">
          {shop.nav}
        </text>
        <path d={`M0 33H${width}`} stroke="var(--color-stone-200)" />
        {grid ? (
          <>
            <text x="12" y="53" fontSize="11" fontWeight="bold">
              {shops.mira.collection}
            </text>
            <rect
              x={width - 63}
              y="40"
              width="51"
              height="19"
              rx="4"
              fill="none"
              stroke="var(--color-stone-300)"
            />
            <text x={width - 56} y="53" fontSize="9">
              {shops.mira.filter}
            </text>
            {[0, 1].map((i) => (
              <g key={i} transform={`translate(${12 + i * (width / 2 - 6)},67)`}>
                <rect width={width / 2 - 18} height="91" rx="4" fill="var(--color-stone-100)" />
                <g transform={`translate(${width / 4 - 41},18) scale(.74)`}>
                  <Shirt dark={i === 1} />
                </g>
                <rect x="4" y="4" width="30" height="12" rx="2" fill="var(--color-orange-800)" />
                <text x="10" y="13" fill="var(--color-white)" fontSize="7" fontWeight="bold">
                  SALE
                </text>
                <text y="105" fontSize="9" fontWeight="bold">
                  {shops.mira.products[i]}
                </text>
                <text y="118" fontSize="8">
                  € 29.00
                </text>
              </g>
            ))}
          </>
        ) : (
          <>
            <g transform="translate(12,46)">
              <rect
                width={itemWidth}
                height={mobile ? 65 : 94}
                rx="4"
                fill="var(--color-stone-100)"
              />
              <g transform={mobile ? "translate(1,5) scale(.6)" : "translate(7,1)"}>
                {lamp ? (
                  <>
                    <ellipse cx="49" cy="80" rx="32" ry="5" fill="var(--color-stone-300)" />
                    <path d="M47 29h5v24h-5z" fill="var(--color-orange-900)" />
                    <path d="M34 79 24 52H74L63 79Z" fill="var(--color-orange-800)" />
                    <path d="M12 46a37 37 0 0 1 74 0Z" fill="var(--color-orange-600)" />
                    <path d="M14 46H84" stroke="var(--color-orange-300)" strokeWidth="3" />
                  </>
                ) : (
                  <Shirt dark={false} />
                )}
              </g>
            </g>
            <text x={left} y="65" fontSize={mobile ? 10 : 14} fontWeight="bold">
              {shop.item}
            </text>
            <text x={left} y="84" fontSize="10" fill="var(--color-stone-500)">
              {shop.variant}
            </text>
            <g
              transform={mobile ? "translate(13,131)" : "translate(139,113)"}
              fill="var(--color-emerald-700)"
            >
              <circle cx="3" cy="-4" r="3" />
              <text x="12" fontSize="11">
                {shop.availability}
              </text>
            </g>
            <rect
              x="12"
              y="153"
              width={width - 24}
              height="34"
              rx="4"
              fill="var(--color-stone-800)"
            />
            <text x={width / 2} y="174" textAnchor="middle" fill="var(--color-white)" fontSize="10">
              {shop.action}
            </text>
          </>
        )}
      </g>
    </svg>
  );
}

function Shirt({ dark }: { dark: boolean }) {
  return (
    <g fill={dark ? "var(--color-teal-800)" : "var(--color-orange-700)"}>
      <path d="M35 10Q50 22 65 10L82 17 96 39 78 49 72 38 73 84Q50 88 27 84L28 38 22 49 4 39 18 17Z" />
      <path
        d="M35 10Q50 31 65 10M28 34 31 71M72 34 69 71M28 80Q50 83 72 80"
        fill="none"
        stroke="var(--color-stone-900)"
        strokeOpacity=".22"
        strokeWidth="2"
      />
    </g>
  );
}
