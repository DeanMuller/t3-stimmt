import { type CSSProperties, type ReactNode, useState } from "react";
import { RightPanelResizeHandle } from "~/components/preview/RightPanelResizeHandle";
import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "~/hooks/useResizableWidth";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

const PROJECTS_MIN = 160;
const TASKS_MIN = 256;
const DETAIL_MIN = 320;

export function useAsanaPaneWidths(scope: string, showProjects: boolean, showDetail: boolean) {
  const [available, setAvailable] = useState(0);
  const rowRef = (node: HTMLDivElement | null) => {
    if (!node) return;
    const measure = () => setAvailable(node.clientWidth);
    measure();
    return observeResize(node, measure);
  };
  const maxProjects = Math.max(
    PROJECTS_MIN,
    Math.min(560, available - TASKS_MIN - (showDetail ? DETAIL_MIN : 0)),
  );
  const projects = useResizableWidth({
    storageKey: `t3code:asana:projects-width:v1:${scope}`,
    defaultWidth: Math.min(280, Math.round(available * 0.21)),
    minWidth: PROJECTS_MIN,
    maxWidth: maxProjects,
    edge: "right",
  });
  const maxDetail = Math.max(
    DETAIL_MIN,
    available - TASKS_MIN - (showProjects ? projects.width : 0),
  );
  const detail = useResizableWidth({
    storageKey: `t3code:asana:detail-width:v1:${scope}`,
    defaultWidth: Math.min(528, Math.round(available * 0.38)),
    minWidth: DETAIL_MIN,
    maxWidth: maxDetail,
    edge: "left",
  });
  return {
    rowRef,
    projects: { ...projects, min: PROJECTS_MIN, max: maxProjects },
    detail: { ...detail, min: DETAIL_MIN, max: maxDetail },
  };
}

export function AsanaPane({
  side,
  label,
  size,
  visible,
  mobileVisible,
  expanded = false,
  children,
}: {
  readonly side: "left" | "right";
  readonly label: string;
  readonly size: ReturnType<typeof useAsanaPaneWidths>["projects"];
  readonly visible: boolean;
  readonly mobileVisible: boolean;
  readonly expanded?: boolean;
  readonly children: ReactNode;
}) {
  const { width, setWidth, handlers, min, max } = size;
  const left = side === "left";
  return (
    <div
      className={cn(
        "relative flex min-h-0 w-full min-w-0 bg-background",
        !mobileVisible && "@max-[46rem]/asana:hidden",
        !visible && "@min-[46rem]/asana:hidden",
        expanded ? "mx-auto max-w-[46rem]" : "@min-[46rem]/asana:w-(--resizable-width)",
        left
          ? "shrink-0 @min-[46rem]/asana:border-r"
          : !expanded && "@min-[46rem]/asana:min-w-80 @min-[46rem]/asana:border-l",
      )}
      style={{ [RESIZABLE_WIDTH_PROPERTY]: `${width}px` } as CSSProperties}
    >
      {children}
      {visible && !expanded ? (
        <RightPanelResizeHandle
          className={cn("w-1.5 @max-[46rem]/asana:hidden", left && "right-0 left-auto rotate-180")}
          label={label}
          handlers={handlers}
          tabIndex={0}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={width}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey) return;
            const step = left ? 16 : -16;
            switch (event.key) {
              case "ArrowLeft":
                setWidth(width - step);
                break;
              case "ArrowRight":
                setWidth(width + step);
                break;
              case "Home":
                setWidth(min);
                break;
              case "End":
                setWidth(max);
                break;
              default:
                return;
            }
            event.preventDefault();
            event.stopPropagation();
          }}
        />
      ) : null}
    </div>
  );
}
