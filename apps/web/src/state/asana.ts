import {
  createAsanaThreadIndex,
  type AsanaMatchableThread,
  type AsanaThreadIndex,
} from "@t3tools/client-runtime/asana-quick-run";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { createAsanaEnvironmentAtoms } from "@t3tools/client-runtime/state/asana";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import {
  resolveThreadWorkingStartedAt,
  threadRuntimeIsActive,
} from "@t3tools/client-runtime/state/models";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { useSyncExternalStore } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentProjects } from "./projects";
import { environmentThreadShells, olderSettledThreads } from "./threads";

export const asanaEnvironment = createAsanaEnvironmentAtoms(connectionAtomRuntime);

export const asanaPreviewStages = [
  "code",
  "local",
  "deploy",
  "staging",
  "draft",
  "pr",
  "complete",
] as const;
export type AsanaPreviewStage = (typeof asanaPreviewStages)[number];

export const asanaPreviewStageAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make<AsanaPreviewStage | null>(null).pipe(
    Atom.withLabel(`web-asana-preview:${environmentId}`),
  ),
);

export interface AsanaOverviewThread extends AsanaMatchableThread {
  readonly working: { readonly startedAt: string | null } | null;
}

function toAsanaMatchableThread(shell: EnvironmentThreadShell): AsanaOverviewThread {
  const status = resolveThreadListStatus(shell);
  const working = status === "working" || status === "preparing";
  return {
    id: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    updatedAt: shell.updatedAt,
    archivedAt: shell.archivedAt,
    settled: shell.settledOverride === "settled",
    running: working || threadRuntimeIsActive(shell.runtime),
    working: working ? { startedAt: resolveThreadWorkingStartedAt(shell) } : null,
    branch: shell.branch,
  };
}

function sameAsanaOverviewThread(a: AsanaOverviewThread, b: AsanaOverviewThread): boolean {
  return (
    a.id === b.id &&
    a.projectId === b.projectId &&
    a.title === b.title &&
    a.updatedAt === b.updatedAt &&
    a.archivedAt === b.archivedAt &&
    a.settled === b.settled &&
    a.running === b.running &&
    a.branch === b.branch &&
    (a.working === b.working ||
      (a.working !== null && b.working !== null && a.working.startedAt === b.working.startedAt))
  );
}

const EMPTY_PROJECTS: ReadonlyArray<EnvironmentProject> = Object.freeze([]);
const EMPTY_THREADS: ReadonlyArray<AsanaOverviewThread> = Object.freeze([]);
const EMPTY_THREAD_INDEX: AsanaThreadIndex<AsanaOverviewThread> =
  createAsanaThreadIndex(EMPTY_THREADS);

const EMPTY_PROJECTS_ATOM = Atom.make(EMPTY_PROJECTS).pipe(
  Atom.withLabel("web-asana-projects:empty"),
);
const EMPTY_THREAD_INDEX_ATOM = Atom.make(EMPTY_THREAD_INDEX).pipe(
  Atom.withLabel("web-asana-thread-index:empty"),
);
const FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("web-asana-older-settled:false"));

const projectsByEnvironmentFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<EnvironmentProject> =>
    get(environmentProjects.projectsAtom).filter(
      (project) => project.environmentId === environmentId && project.isScratch !== true,
    ),
  ).pipe(
    Atom.withEquality(arrayElementsEqual<EnvironmentProject>),
    Atom.withLabel(`web-asana-projects:${environmentId}`),
  ),
);

export function asanaEnvironmentProjectsAtom(
  environmentId: EnvironmentId | null,
): Atom.Atom<ReadonlyArray<EnvironmentProject>> {
  return environmentId === null ? EMPTY_PROJECTS_ATOM : projectsByEnvironmentFamily(environmentId);
}

const threadsByEnvironmentFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<AsanaOverviewThread> => {
    const previous = Option.getOrElse(
      get.self<ReadonlyArray<AsanaOverviewThread>>(),
      () => EMPTY_THREADS,
    );
    let prevById: Map<ThreadId, AsanaOverviewThread> | undefined;
    if (previous.length > 0) {
      prevById = new Map();
      for (const item of previous) prevById.set(item.id, item);
    }

    const next: Array<AsanaOverviewThread> = [];
    for (const thread of get(environmentThreadShells.quietThreadShellsAtom)) {
      if (
        thread.environmentId !== environmentId ||
        thread.archivedAt !== null ||
        !isListedThreadLineage(thread.lineage)
      ) {
        continue;
      }
      const projected = toAsanaMatchableThread(thread);
      const prev = prevById?.get(projected.id);
      next.push(prev !== undefined && sameAsanaOverviewThread(prev, projected) ? prev : projected);
    }
    return next.length === 0 ? EMPTY_THREADS : next;
  }).pipe(
    Atom.withEquality(arrayElementsEqual<AsanaOverviewThread>),
    Atom.withLabel(`web-asana-threads:${environmentId}`),
  ),
);

const threadIndexByEnvironmentFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): AsanaThreadIndex<AsanaOverviewThread> =>
    createAsanaThreadIndex(get(threadsByEnvironmentFamily(environmentId))),
  ).pipe(Atom.withLabel(`web-asana-thread-index:${environmentId}`)),
);

export function asanaThreadIndexAtom(
  environmentId: EnvironmentId | null,
): Atom.Atom<AsanaThreadIndex<AsanaOverviewThread>> {
  return environmentId === null
    ? EMPTY_THREAD_INDEX_ATOM
    : threadIndexByEnvironmentFamily(environmentId);
}

const hasOlderSettledByEnvironmentFamily = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => get(olderSettledThreads.olderSettledAtom(environmentId)) !== null).pipe(
    Atom.withLabel(`web-asana-has-older-settled:${environmentId}`),
  ),
);

export function asanaHasOlderSettledAtom(environmentId: EnvironmentId | null): Atom.Atom<boolean> {
  return environmentId === null ? FALSE_ATOM : hasOlderSettledByEnvironmentFamily(environmentId);
}

const readTodayIso = () => minuteTick.getSnapshot().slice(0, 10);

/** Calendar day (`YYYY-MM-DD`) derived from `minuteTick`; re-renders only when the date rolls over. */
export function useTodayIso(): string {
  return useSyncExternalStore(minuteTick.subscribe, readTodayIso, readTodayIso);
}
