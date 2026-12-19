import { ListIcon } from "lucide-react";
import { cn } from "~/lib/utils";

const colors: Readonly<Record<string, string>> = {
  red: "#ff8c90",
  pink: "#ffc7be",
  magenta: "#e99bed",
  purple: "#c5a6ff",
  violet: "#b9a2ff",
  indigo: "#a9afff",
  blue: "#8fcaff",
  sky: "#8cdcf8",
  "sky-blue": "#8cdcf8",
  "blue-green": "#94edda",
  teal: "#94edda",
  aqua: "#94edda",
  green: "#a4e7a6",
  "yellow-green": "#c8eb86",
  lime: "#c8eb86",
  yellow: "#fce27a",
  "yellow-orange": "#fac24f",
  orange: "#ff9e48",
  "red-orange": "#ffac91",
  "light-red": "#ffc7be",
  "light-orange": "#ffd49b",
  "light-yellow": "#fce99a",
};

export function asanaColor(value: string | null | undefined) {
  if (!value) return undefined;
  const name = value.replace(/^dark-/, "");
  return colors[name] ?? colors[name.replace(/^light-/, "")];
}

export function AsanaProjectIcon({ color }: { readonly color: string | undefined }) {
  const backgroundColor = asanaColor(color);
  return (
    <span
      aria-hidden
      className="inline-flex size-4.5 shrink-0 items-center justify-center rounded-sm bg-muted-foreground text-background"
      style={backgroundColor ? { backgroundColor, color: "#172125" } : undefined}
    >
      <ListIcon className="size-3.5 stroke-3" />
    </span>
  );
}

export function AsanaStatus({
  name,
  color,
}: {
  readonly name: string;
  readonly color: string | null;
}) {
  const tone = asanaColor(color);
  return (
    <span
      className={cn(
        "min-w-0 truncate rounded-md px-2 py-0.5 text-xs font-medium",
        !tone && "bg-accent text-muted-foreground",
      )}
      style={
        tone
          ? {
              backgroundColor: `color-mix(in srgb, ${tone} 16%, transparent)`,
              color: `light-dark(color-mix(in srgb, ${tone} 31%, black), color-mix(in srgb, ${tone} 76%, white))`,
            }
          : undefined
      }
    >
      {name}
    </span>
  );
}
