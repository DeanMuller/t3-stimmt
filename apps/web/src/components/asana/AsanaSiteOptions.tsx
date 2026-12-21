import { isAsanaSitePath, type AsanaSiteCheck } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function AsanaSiteOptions({
  site,
  onChange,
}: {
  site: AsanaSiteCheck | undefined;
  onChange: (site: AsanaSiteCheck | undefined) => void;
}) {
  const gt = useGT();
  const labels = {
    page: gt`Local page`,
    craft: gt`Craft CMS navigation`,
    magento: gt`Magento cart`,
  };
  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground">
          <T>Verification</T>
        </span>
        <Select<keyof typeof labels>
          value={site?.kind ?? "page"}
          onValueChange={(kind) => {
            if (kind) onChange(kind === "page" ? undefined : { kind, path: "", expected: "" });
          }}
        >
          <SelectTrigger aria-label={gt`Verification`} size="sm" className="w-full sm:w-56">
            <SelectValue>{labels[site?.kind ?? "page"]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="page">{labels.page}</SelectItem>
            <SelectItem value="magento">{labels.magento}</SelectItem>
            <SelectItem value="craft">{labels.craft}</SelectItem>
          </SelectPopup>
        </Select>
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
                onChange={(event) =>
                  onChange({ ...site, path: event.currentTarget.value.replace(/^\/(?!\/)/, "") })
                }
              />
            </label>
            <label className="space-y-1">
              <T>Expected text (optional)</T>
              <Input
                size="sm"
                maxLength={300}
                value={site.expected}
                onChange={(event) => onChange({ ...site, expected: event.currentTarget.value })}
              />
            </label>
          </div>
          {!isAsanaSitePath(site.path) ? (
            <p role="alert" className="text-destructive">
              <T>Use a relative path without a domain, query or fragment.</T>
            </p>
          ) : null}
        </>
      ) : (
        <p className="text-muted-foreground">
          <T>Local review only. Choose Magento or Craft CMS to include this task in a batch.</T>
        </p>
      )}
    </div>
  );
}
