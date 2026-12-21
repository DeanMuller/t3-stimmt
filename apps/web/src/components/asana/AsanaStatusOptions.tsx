import type { ReactNode } from "react";
import { MenuCheckboxItem, MenuGroup, MenuGroupLabel } from "../ui/menu";

const collator = new Intl.Collator(undefined, { sensitivity: "base" });

export function AsanaStatusOptions({
  label,
  statuses,
  selected,
  onChange,
}: {
  label: ReactNode;
  statuses: ReadonlySet<string>;
  selected: readonly string[];
  onChange: (values: string[], changed: string) => void;
}) {
  return (
    <MenuGroup>
      <MenuGroupLabel>{label}</MenuGroupLabel>
      {[...statuses].toSorted(collator.compare).map((status) => (
        <MenuCheckboxItem
          key={status}
          variant="switch"
          closeOnClick={false}
          checked={selected.includes(status)}
          onCheckedChange={(checked) =>
            onChange(
              checked ? [...selected, status] : selected.filter((value) => value !== status),
              status,
            )
          }
        >
          {status}
        </MenuCheckboxItem>
      ))}
    </MenuGroup>
  );
}
