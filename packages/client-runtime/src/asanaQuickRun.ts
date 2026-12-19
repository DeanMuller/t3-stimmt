import type { AsanaProjectRef, AsanaTaskSummary, ProjectId, ThreadId } from "@t3tools/contracts";

export type AsanaMergeTarget = "none" | "staging" | "master";

export type AsanaPromptMode = "new" | "continue" | "running_followup";

export interface AsanaQuickRunOptions {
  readonly writeAsanaResponse: boolean;
  readonly mergeTarget: AsanaMergeTarget;
  readonly extraInstructions?: string | undefined;
}

export const DEFAULT_ASANA_QUICK_RUN_OPTIONS: AsanaQuickRunOptions = {
  writeAsanaResponse: false,
  mergeTarget: "none",
  extraInstructions: "",
};

export function hasAsanaFollowUpActions(options: AsanaQuickRunOptions): boolean {
  return (
    options.writeAsanaResponse ||
    options.mergeTarget !== "none" ||
    Boolean(options.extraInstructions?.trim())
  );
}

export interface AsanaMatchableProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly repositoryIdentity?: { readonly name?: string | undefined } | null | undefined;
  readonly isScratch?: boolean | undefined;
}

export interface AsanaProjectMatch<P extends AsanaMatchableProject = AsanaMatchableProject> {
  readonly project: P;
  readonly source: "mapped" | "auto";
  readonly asanaProject: AsanaProjectRef | null;
}

export interface AsanaMatchableThread {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly settled: boolean;
  readonly running: boolean;
  readonly branch?: string | null | undefined;
}

export interface AsanaThreadMatch<T extends AsanaMatchableThread = AsanaMatchableThread> {
  readonly thread: T;
  readonly fingerprintId: string;
  readonly matchKind: "prefix" | "contains";
}

// Matches Stimmt / Asana task fingerprint prefixes like MI-567, GW-1274, SD-12029, OTTOSIMON-B58.
const TASK_KEY_PATTERN = /^([A-Z][A-Z0-9]{1,15}-[A-Z0-9]*\d+)\b/i;

export function asanaTaskDisplayKey(
  task: Pick<AsanaTaskSummary, "customId" | "name">,
): string | null {
  const custom = task.customId?.trim();
  if (custom) return custom.toUpperCase();
  const match = TASK_KEY_PATTERN.exec(task.name.trim());
  return match?.[1] ? match[1].toUpperCase() : null;
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function threadTitleMatchesFingerprint(
  title: string,
  fingerprintId: string,
): "prefix" | "contains" | null {
  const key = fingerprintId.trim();
  return key ? makeFingerprintMatcher(key)(title) : null;
}

// The overview checks every candidate thread for each open task on a status change.
function makeFingerprintMatcher(key: string) {
  const token = new RegExp(`(^|[^A-Z0-9])${escapeRegExp(key)}(?:$|[^A-Z0-9])`, "i");
  return (title: string): "prefix" | "contains" | null => {
    const match = token.exec(title.trim());
    if (!match) return null;
    return match[1] === "" ? "prefix" : "contains";
  };
}

/**
 * Finds the best existing non-archived thread whose title carries the Asana task's fingerprint ID.
 * Prefers prefix matches over mid-title matches, active/running threads over settled ones,
 * and most recently updated threads on ties.
 */
export function findMatchingAsanaThread<T extends AsanaMatchableThread>(input: {
  readonly task: Pick<AsanaTaskSummary, "customId" | "name">;
  readonly threads: ReadonlyArray<T>;
  readonly preferredProjectId?: ProjectId | null | undefined;
}): AsanaThreadMatch<T> | null {
  const fingerprintId = asanaTaskDisplayKey(input.task);
  if (!fingerprintId) return null;
  const matchTitle = makeFingerprintMatcher(fingerprintId);

  let best: {
    readonly thread: T;
    readonly matchKind: "prefix" | "contains";
    readonly score: number;
  } | null = null;

  for (const thread of input.threads) {
    if (thread.archivedAt !== null) continue;
    const matchKind = matchTitle(thread.title);
    if (matchKind === null) continue;

    let score = 0;
    if (matchKind === "prefix") score += 100;
    if (thread.running) {
      score += 40;
    } else if (!thread.settled) {
      score += 20;
    }
    if (input.preferredProjectId && thread.projectId === input.preferredProjectId) {
      score += 10;
    }

    if (
      best === null ||
      score > best.score ||
      (score === best.score && thread.updatedAt.localeCompare(best.thread.updatedAt) > 0)
    ) {
      best = { thread, matchKind, score };
    }
  }

  return best === null ? null : { thread: best.thread, fingerprintId, matchKind: best.matchKind };
}

/** Task title without a leading `<KEY>:` prefix when that key is shown beside it. */
export function asanaTaskDisplayTitle(task: Pick<AsanaTaskSummary, "customId" | "name">): string {
  const name = task.name.trim();
  const key = asanaTaskDisplayKey(task);
  if (!key) return name;
  const escaped = key.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = name
    .replace(new RegExp(`^${escaped}\\s*[:\\-\\u2013\\u2014]?\\s*`, "i"), "")
    .trim();
  return stripped.length > 0 ? stripped : name;
}

export function asanaThreadTitle(task: Pick<AsanaTaskSummary, "customId" | "name">): string {
  const name = task.name.trim() || "Asana task";
  const key = task.customId?.trim();
  if (key && !name.toUpperCase().startsWith(key.toUpperCase())) {
    return `${key}: ${name}`;
  }
  return name;
}

function normalizeIdentifier(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036f]/g, "")
    .replaceAll(/[^a-z0-9]+/g, "");
}

function normalizeTokens(value: string): ReadonlyArray<string> {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2);
}

function basenameOf(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/").replace(/\/+$/, "");
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(index + 1) : normalized;
}

function projectCandidates(project: AsanaMatchableProject): ReadonlyArray<string> {
  const values = [project.title, basenameOf(project.workspaceRoot)];
  if (project.repositoryIdentity?.name) {
    values.push(project.repositoryIdentity.name);
  }
  return values.map(normalizeIdentifier).filter((value) => value.length >= 3);
}

/**
 * Resolves the best T3 Code project for an Asana task:
 * 1. Explicit user-saved mapping (Asana project GID -> T3 ProjectId)
 * 2. Fuzzy match between the task's Asana project name(s) and T3 project titles / folder / repo names.
 */
export function matchAsanaTaskProject<P extends AsanaMatchableProject>(
  task: Pick<AsanaTaskSummary, "projects">,
  projects: ReadonlyArray<P>,
  projectMappings: Readonly<Record<string, ProjectId>>,
): AsanaProjectMatch<P> | null {
  const eligible = projects.filter((project) => project.isScratch !== true);
  if (eligible.length === 0) return null;

  for (const asanaProject of task.projects) {
    const mappedId = projectMappings[asanaProject.gid];
    if (!mappedId) continue;
    const found = eligible.find((project) => project.id === mappedId);
    if (found) {
      return { project: found, source: "mapped", asanaProject };
    }
  }

  let best: { score: number; project: P; asanaProject: AsanaProjectRef } | null = null;
  for (const asanaProject of task.projects) {
    // Strip trailing suffixes like " - In progress (30)" or " - Backlog"
    const primarySegment = asanaProject.name.split(/\s+[-–—]\s+/)[0] ?? asanaProject.name;
    const asanaCompact = normalizeIdentifier(primarySegment);
    const asanaFullCompact = normalizeIdentifier(asanaProject.name);
    const asanaTokens = new Set(normalizeTokens(primarySegment));

    if (asanaCompact.length < 3) continue;

    for (const project of eligible) {
      let score = 0;
      for (const candidate of projectCandidates(project)) {
        if (candidate === asanaCompact) {
          score = Math.max(score, 100);
        } else if (
          asanaCompact.length >= 4 &&
          (asanaCompact.startsWith(candidate) || candidate.startsWith(asanaCompact))
        ) {
          const ratio =
            Math.min(candidate.length, asanaCompact.length) /
            Math.max(candidate.length, asanaCompact.length);
          score = Math.max(score, Math.round(70 + ratio * 25));
        } else if (
          candidate.length >= 5 &&
          (asanaFullCompact.includes(candidate) || candidate.includes(asanaCompact))
        ) {
          score = Math.max(score, 65);
        }
      }
      if (score === 0 && asanaTokens.size > 0) {
        const projectTokenSet = new Set([
          ...normalizeTokens(project.title),
          ...normalizeTokens(basenameOf(project.workspaceRoot)),
        ]);
        let shared = 0;
        for (const token of asanaTokens) {
          if (projectTokenSet.has(token) && token.length >= 4) shared += 1;
        }
        if (shared > 0) {
          score = Math.min(60, shared * 30);
        }
      }
      if (score >= 60 && (best === null || score > best.score)) {
        best = { score, project, asanaProject };
      }
    }
  }

  return best === null
    ? null
    : { project: best.project, source: "auto", asanaProject: best.asanaProject };
}

function optionInstructionLines(options: AsanaQuickRunOptions): Array<string> {
  const lines: Array<string> = [];
  if (options.writeAsanaResponse) {
    lines.push(
      `- Draft a clear, concise status update ready to post on the Asana task (matching the language of the task). Do NOT post it to Asana automatically; include the drafted response in a clearly marked section at the end of your reply so I can review and post it.`,
    );
  }

  if (options.mergeTarget === "staging") {
    lines.push(
      `- Commit your changes cleanly and merge them into the \`staging\` branch (push \`staging\` if remote tracking is set up, and report the merge commit and branch status).`,
    );
  } else if (options.mergeTarget === "master") {
    lines.push(
      `- Commit your changes cleanly, merge them into \`master\`, and clean up the source branch locally and on the remote after confirming the merge.`,
    );
  }
  return lines;
}

export function buildAsanaQuickRunPrompt(input: {
  readonly task: Pick<AsanaTaskSummary, "gid" | "name" | "permalinkUrl">;
  readonly options: AsanaQuickRunOptions;
  readonly mode?: AsanaPromptMode | undefined;
}): string {
  const mode: AsanaPromptMode = input.mode ?? "new";
  const taskRef =
    input.task.permalinkUrl.trim() || input.task.name.trim() || `Asana task ${input.task.gid}`;
  const actionLines = optionInstructionLines(input.options);
  const extra = input.options.extraInstructions?.trim();

  const header =
    mode === "running_followup"
      ? `Once your current work is finished and verified, complete these follow-up steps for ${taskRef}:`
      : mode === "continue"
        ? actionLines.length > 0
          ? `Revisit this Asana task in this thread (check Asana for any new comments or updates, verify the existing work, and complete the steps below): ${taskRef}`
          : `Continue working on this Asana task (check Asana for any new comments or updates first, and build on the existing work in this thread): ${taskRef}`
        : `Work on this Asana task: ${taskRef}`;

  const sections: Array<string> = [header];
  if (actionLines.length > 0) {
    sections.push(actionLines.join("\n"));
  }
  if (extra) {
    sections.push(`Additional instructions:\n${extra}`);
  }
  return sections.join("\n\n");
}
