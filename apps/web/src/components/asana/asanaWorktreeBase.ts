import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { readRefExists } from "@t3tools/client-runtime/state/vcs";
import { GitRefName } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { vcsEnvironment } from "../../state/vcs";

const BasePreference = Schema.NullOr(
  Schema.Struct({
    branch: Schema.optionalKey(GitRefName),
    startFromOrigin: Schema.optionalKey(Schema.Boolean),
  }),
);

function preferenceKey(project: EnvironmentProject | null) {
  const key = project ? scopedProjectKey(scopeProjectRef(project.environmentId, project.id)) : "";
  return `t3code:asana:worktree-base:v1:${key}`;
}

export function useAsanaBasePreference(project: EnvironmentProject | null) {
  return useLocalStorage(preferenceKey(project), null, BasePreference);
}

export interface AsanaWorktreeBase {
  readonly branch: string | null;
  readonly startFromOrigin: boolean;
}

export async function resolveAsanaWorktreeBase(
  project: EnvironmentProject,
  selected: AsanaWorktreeBase | undefined,
) {
  const key = preferenceKey(project);
  const saved = readLocalStorageValue(key, null, BasePreference);
  // The task row can launch without mounting the picker. A panel launch keeps its displayed choice.
  const base = selected ?? saved;
  const branch = base?.branch ?? null;
  if (branch && branch === saved?.branch) {
    const exists = await readRefExists(appAtomRegistry, vcsEnvironment.readRefs, {
      environmentId: project.environmentId,
      cwd: project.workspaceRoot,
      name: branch,
    });
    // A failed lookup isn't evidence of deletion. Don't erase a newer choice made during the lookup.
    if (exists === false) {
      writeLocalStorageValue(
        key,
        (current) => (current?.branch === branch ? null : current),
        null,
        BasePreference,
      );
      return { missingBranch: branch } as const;
    }
  }
  return {
    branch,
    ...(base?.startFromOrigin === undefined ? {} : { startFromOrigin: base.startFromOrigin }),
  };
}
