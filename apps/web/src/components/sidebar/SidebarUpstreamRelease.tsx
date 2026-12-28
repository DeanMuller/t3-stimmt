import {
  upstreamReleaseUrl,
  upstreamReleaseVersion,
} from "@t3tools/client-runtime/upstream-release";
import { managedUpdatesDenial } from "@t3tools/contracts/managedPolicy";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon, GitForkIcon, XIcon } from "lucide-react";

import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { usePrimaryManagedPolicy } from "../../state/managedPolicy";
import { openDesktopUpdateReleaseNotes } from "../desktopUpdate.toast";
import { Button } from "../ui/button";

const ReleaseCheck = Schema.Struct({ checkedAt: Schema.Number, version: Schema.String });
const HOUR = 60 * 60 * 1000;

async function latestVersion() {
  const response = await fetch("https://api.github.com/repos/pingdotgg/t3code/releases/latest", {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(10_000),
  });
  return response.ok ? upstreamReleaseVersion(await response.json()) : null;
}

export function SidebarUpstreamRelease() {
  const gt = useGT();
  const allowed = managedUpdatesDenial(usePrimaryManagedPolicy()) === undefined;
  const [check, save] = useLocalStorage(
    "stimmt:upstream-release",
    { checkedAt: 0, version: "" },
    ReleaseCheck,
  );
  const [dismissed, dismiss] = useLocalStorage(
    "stimmt:dismissed-upstream-release",
    "",
    Schema.String,
  );
  useLiveRefresh(
    () => {
      const now = Date.now();
      if (now >= check.checkedAt && now - check.checkedAt < HOUR) return false;
      save({ ...check, checkedAt: now });
      void latestVersion()
        .then((version) => {
          if (version) save({ checkedAt: now, version });
        })
        .catch(() => {
          // Keep the last known release while offline and retry on the next hourly check.
        });
    },
    { enabled: allowed, key: "stimmt:upstream-release", intervalMs: HOUR, refreshOnShow: true },
  );

  const url = upstreamReleaseUrl(check.version, dismissed);
  if (!allowed || !url) return null;
  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-lg bg-sidebar-control-surface px-2 py-1.5 text-xs"
    >
      <GitForkIcon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="font-medium">T3 Code v{check.version}</div>
        <a
          className="inline-flex items-center gap-1 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => {
            if (!window.desktopBridge) return;
            event.preventDefault();
            void openDesktopUpdateReleaseNotes(window.desktopBridge, url);
          }}
        >
          <T>Upstream release notes</T>
          <ExternalLinkIcon className="size-3" />
        </a>
      </div>
      <Button
        variant="ghost-muted"
        size="icon-xs"
        aria-label={gt`Dismiss`}
        onClick={() => dismiss(check.version)}
      >
        <XIcon />
      </Button>
    </div>
  );
}
