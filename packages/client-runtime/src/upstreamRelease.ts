import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Schema from "effect/Schema";

// Advance only when the corresponding stable T3 Code release has been merged into Stimmt.
const MERGED_UPSTREAM = "0.1.18";

const isStableRelease = Schema.is(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.Literal(false),
    prerelease: Schema.Literal(false),
  }),
);

export function upstreamReleaseVersion(release: unknown): string | null {
  if (!isStableRelease(release)) return null;
  return /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1] ?? null;
}

export function upstreamReleaseUrl(version: string, dismissed: string): string | null {
  if (
    !/^\d+\.\d+\.\d+$/.test(version) ||
    compareSemverVersions(version, MERGED_UPSTREAM) <= 0 ||
    version === dismissed
  )
    return null;
  return `https://github.com/pingdotgg/t3code/releases/tag/v${version}`;
}
