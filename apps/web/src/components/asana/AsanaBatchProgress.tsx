import { T, useGT } from "gt-react";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  CloudUploadIcon,
  GitBranchIcon,
  LayersIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { cn } from "~/lib/utils";
import { InlineButton } from "../ui/button";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

interface ProgressRow {
  id: string;
  key: string;
  title: string;
  branch: string;
  status: "passed" | "failed" | "pending" | "unverified";
  openWorktree: () => void;
  openCheck: () => void;
}

interface ProgressStep {
  label: string;
  done: boolean;
  open: () => void;
}

export function AsanaBatchProgress({
  project,
  rows,
  local,
  deployment,
  staging,
  openReport,
  reportOpen,
}: {
  project: string;
  rows: readonly ProgressRow[];
  local: ProgressStep;
  deployment: ProgressStep;
  staging: boolean;
  openReport: () => void;
  reportOpen?: boolean;
}) {
  const gt = useGT();
  const patternId = useId();
  const [map, setMap] = useState(true);
  const checks = rows.map((row) => {
    const success = row.status === "passed";
    const warning = row.status === "failed" || row.status === "unverified";
    const label = success
      ? gt`Passed`
      : row.status === "failed"
        ? gt`Failed`
        : warning
          ? gt`Not verified`
          : gt`Pending`;
    const Icon = success ? CircleCheckIcon : warning ? CircleAlertIcon : ClockIcon;
    const tone = success
      ? "text-success"
      : warning
        ? "text-warning-foreground"
        : "text-muted-foreground";
    return { ...row, success, warning, label, Icon, tone };
  });
  const passed = checks.filter((row) => row.success).length;
  const center = rows.length;
  const canMap = rows.length > 0 && rows.length <= 4;
  return (
    <section className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2 px-0.5">
        <h3 className="text-base font-semibold">
          <T>Batch progress</T>
        </h3>
        {canMap && (
          <ToggleGroup
            aria-label={gt`Batch progress`}
            value={[map ? "map" : "list"]}
            onValueChange={([v]) => v && setMap(v === "map")}
          >
            <ToggleGroupItem value="map">
              <T>Map</T>
            </ToggleGroupItem>
            <ToggleGroupItem value="list">
              <T>List</T>
            </ToggleGroupItem>
          </ToggleGroup>
        )}
        <span className="ms-auto truncate text-xs text-muted-foreground">{project}</span>
      </div>
      <div className="divide-y overflow-hidden rounded-xl border bg-card">
        {!map || !canMap ? (
          <div className="divide-y">
            {checks.map(({ id, key, title, label, Icon, tone, openCheck }) => (
              <button
                key={id}
                type="button"
                onClick={openCheck}
                className="flex w-full items-center gap-2 px-4 py-3 text-start text-sm hover:bg-muted focus-visible:outline-ring"
              >
                <code className="text-xs">{key}</code>
                <span className="min-w-0 flex-1 truncate">{title}</span>
                <Icon className={cn("size-4 shrink-0", tone)} />
                {label}
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
              </button>
            ))}
          </div>
        ) : (
          <div className="@container/map overflow-x-auto">
            <div className="relative min-w-80 px-1 py-3.5">
              <svg
                className="pointer-events-none absolute inset-0 size-full text-foreground/10"
                aria-hidden="true"
              >
                <defs>
                  <pattern id={patternId} width="16" height="16" patternUnits="userSpaceOnUse">
                    <circle cx="8" cy="8" r="1" fill="currentColor" />
                  </pattern>
                </defs>
                <rect width="100%" height="100%" fill={`url(#${patternId})`} />
              </svg>
              <div className="relative grid grid-cols-4 items-end text-center text-xs wrap-anywhere text-muted-foreground @max-md/map:text-2xs">
                <span>
                  <T>Worktrees</T>
                </span>
                <span>
                  <T>Local batch</T>
                </span>
                <span>
                  <T>Deployment</T>
                </span>
                <span>{staging ? gt`Site checks` : gt`Local checks`}</span>
              </div>
              <div className="relative mt-2 grid grid-cols-4 items-center justify-items-center">
                <svg
                  className="pointer-events-none absolute inset-0 size-full"
                  viewBox={`0 0 800 ${center * 2}`}
                  preserveAspectRatio="none"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  aria-hidden="true"
                >
                  {checks.map(({ id, success, tone }, i) => {
                    const y = i * 2 + 1;
                    return (
                      <g key={id}>
                        <path
                          d={`M100 ${y} H175 C210 ${y} 210 ${center} 250 ${center} H300`}
                          className={local.done ? "text-success" : "text-muted-foreground/60"}
                          vectorEffect="non-scaling-stroke"
                        />
                        <path
                          d={`M500 ${center} H550 C590 ${center} 590 ${y} 625 ${y} H700`}
                          strokeDasharray={success ? undefined : "4 4"}
                          className={tone}
                          vectorEffect="non-scaling-stroke"
                        />
                      </g>
                    );
                  })}
                  <path
                    d={`M300 ${center} H500`}
                    className={deployment.done ? "text-success" : "text-muted-foreground/60"}
                    strokeDasharray={deployment.done ? undefined : "4 4"}
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
                <div className="relative w-full">
                  {rows.map((row) => (
                    <div className="flex h-[68px] items-center justify-center" key={row.id}>
                      <button
                        type="button"
                        aria-label={`${row.key} · ${row.branch}`}
                        onClick={row.openWorktree}
                        className="flex min-h-8 w-32 max-w-[82%] items-center justify-center gap-1.5 rounded-lg border border-foreground/20 bg-card px-2 text-xs hover:border-muted-foreground focus-visible:outline-ring @max-lg/map:gap-1 @max-lg/map:px-0.5 @max-sm/map:text-2xs"
                      >
                        <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        <code className="truncate">{row.key}</code>
                      </button>
                    </div>
                  ))}
                </div>
                {(
                  [
                    ["local", local, LayersIcon],
                    ["deployment", deployment, CloudUploadIcon],
                  ] as const
                ).map(([id, step, Icon]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={step.open}
                    className="relative flex min-h-10.5 w-36 max-w-[84%] items-center justify-center gap-2 rounded-lg border border-foreground/20 bg-popover bg-linear-to-b from-foreground/5 to-foreground/5 px-2 py-1 text-sm hover:border-muted-foreground focus-visible:outline-ring @max-lg/map:flex-col @max-lg/map:gap-1 @max-lg/map:px-1 @max-lg/map:text-xs"
                  >
                    <Icon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 wrap-anywhere">{step.label}</span>
                    {step.done && (
                      <span className="absolute -bottom-0.5 right-2 size-2 rounded-full bg-success ring-2 ring-card" />
                    )}
                  </button>
                ))}
                <div className="relative w-full">
                  {checks.map(({ id, key, Icon, tone, label, warning, openCheck }) => (
                    <div className="flex h-[68px] items-center justify-center" key={id}>
                      <button
                        type="button"
                        aria-label={`${key} · ${label}`}
                        onClick={openCheck}
                        className={cn(
                          "flex min-h-8 w-32 max-w-[82%] items-center justify-center gap-1.5 rounded-lg border bg-card px-2 text-xs hover:border-muted-foreground focus-visible:outline-ring @max-lg/map:gap-1 @max-lg/map:px-0.5 @max-sm/map:text-2xs",
                          warning ? "border-warning/50" : "border-foreground/20",
                        )}
                      >
                        <Icon className={cn("size-3.5 shrink-0", tone)} />
                        <code className="truncate">{key}</code>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-success" />
            {gt`${{ count: rows.length }} approved`}
          </span>
          <span aria-live="polite" className="flex items-center gap-1.5">
            <span
              className={cn(
                "size-1.5 rounded-full",
                passed === rows.length ? "bg-success" : "bg-warning",
              )}
            />
            {staging
              ? gt`${{ passed }} of ${{ total: rows.length }} verified on staging`
              : gt`${{ passed }} of ${{ total: rows.length }} passed locally`}
          </span>
          <span className="ms-auto">
            <InlineButton
              tone="muted"
              touchTarget="padded"
              aria-expanded={reportOpen}
              onClick={openReport}
            >
              <T>View report</T>
              <ChevronRightIcon className={cn("size-3.5", reportOpen && "rotate-90")} />
            </InlineButton>
          </span>
        </div>
      </div>
    </section>
  );
}
