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
const SIMPLE_HYPHEN_KEY_PATTERN = /^[A-Z0-9]+-[A-Z0-9]+$/;
const FIRST_ALNUM_RUN_PATTERN = /[A-Z0-9]+/;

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

function isAsciiAlnum(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) // a-z
  );
}

function isWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 160;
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

function scoreThreadMatch<T extends AsanaMatchableThread>(
  thread: T,
  matchKind: "prefix" | "contains",
  preferredProjectId: ProjectId | null | undefined,
): number {
  let score = 0;
  if (matchKind === "prefix") score += 100;
  if (thread.running) {
    score += 40;
  } else if (!thread.settled) {
    score += 20;
  }
  if (preferredProjectId && thread.projectId === preferredProjectId) {
    score += 10;
  }
  return score;
}

export interface AsanaThreadIndex<T extends AsanaMatchableThread = AsanaMatchableThread> {
  readonly findMatch: (input: {
    readonly task: Pick<AsanaTaskSummary, "customId" | "name">;
    readonly fingerprintId?: string | null | undefined;
    readonly preferredProjectId?: ProjectId | null | undefined;
  }) => AsanaThreadMatch<T> | null;
}

interface IndexedHyphenEntry<T extends AsanaMatchableThread> {
  readonly thread: T;
  isPrefix: boolean;
}

/**
 * Pre-indexes non-archived threads once per thread-list change so matching every Asana task
 * runs in O(1) per task instead of scanning O(tasks × threads) with regexes on every render.
 */
export function createAsanaThreadIndex<T extends AsanaMatchableThread>(
  threads: ReadonlyArray<T>,
): AsanaThreadIndex<T> {
  const eligible: Array<T> = [];
  const byHyphenKey = new Map<string, Array<IndexedHyphenEntry<T>>>();
  const byWord = new Map<string, Array<T>>();

  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    eligible.push(thread);

    const upper = thread.title.trim().toUpperCase();
    const len = upper.length;
    let prevStart = -1;
    let prevEnd = -1;
    let prevWord = "";
    const seenWords = new Set<string>();
    const seenHyphenKeys = new Map<string, IndexedHyphenEntry<T>>();

    let i = 0;
    while (i < len) {
      while (i < len && !isAsciiAlnum(upper.charCodeAt(i))) i += 1;
      if (i >= len) break;
      const start = i;
      while (i < len && isAsciiAlnum(upper.charCodeAt(i))) i += 1;
      const end = i;
      const word = upper.slice(start, end);

      if (!seenWords.has(word)) {
        seenWords.add(word);
        let wordList = byWord.get(word);
        if (wordList === undefined) {
          wordList = [thread];
          byWord.set(word, wordList);
        } else {
          wordList.push(thread);
        }
      }

      if (prevEnd !== -1 && prevEnd + 1 === start && upper.charCodeAt(prevEnd) === 45) {
        const key = `${prevWord}-${word}`;
        const isPrefix = prevStart === 0;
        const existing = seenHyphenKeys.get(key);
        if (existing === undefined) {
          const entry: IndexedHyphenEntry<T> = { thread, isPrefix };
          seenHyphenKeys.set(key, entry);
          let keyList = byHyphenKey.get(key);
          if (keyList === undefined) {
            keyList = [entry];
            byHyphenKey.set(key, keyList);
          } else {
            keyList.push(entry);
          }
        } else if (isPrefix) {
          existing.isPrefix = true;
        }
      }

      prevStart = start;
      prevEnd = end;
      prevWord = word;
    }
  }

  const resultCache = new Map<string, AsanaThreadMatch<T> | null>();

  return {
    findMatch: (input) => {
      const fingerprintId =
        input.fingerprintId !== undefined ? input.fingerprintId : asanaTaskDisplayKey(input.task);
      if (!fingerprintId) return null;

      const cacheKey = `${fingerprintId}\0${input.preferredProjectId ?? ""}`;
      const cached = resultCache.get(cacheKey);
      if (cached !== undefined) return cached;

      let result: AsanaThreadMatch<T> | null = null;
      if (SIMPLE_HYPHEN_KEY_PATTERN.test(fingerprintId)) {
        const candidates = byHyphenKey.get(fingerprintId);
        if (candidates !== undefined) {
          let best: {
            readonly thread: T;
            readonly matchKind: "prefix" | "contains";
            readonly score: number;
          } | null = null;
          for (const entry of candidates) {
            const matchKind = entry.isPrefix ? "prefix" : "contains";
            const score = scoreThreadMatch(entry.thread, matchKind, input.preferredProjectId);
            if (
              best === null ||
              score > best.score ||
              (score === best.score &&
                entry.thread.updatedAt.localeCompare(best.thread.updatedAt) > 0)
            ) {
              best = { thread: entry.thread, matchKind, score };
            }
          }
          if (best !== null) {
            result = { thread: best.thread, fingerprintId, matchKind: best.matchKind };
          }
        }
      } else {
        // Non-standard key shape (e.g. multiple hyphens or no hyphen): narrow by first alphanumeric token.
        const firstToken = FIRST_ALNUM_RUN_PATTERN.exec(fingerprintId)?.[0];
        const candidates = firstToken ? (byWord.get(firstToken) ?? []) : eligible;
        if (candidates.length > 0) {
          const matchTitle = makeFingerprintMatcher(fingerprintId);
          let best: {
            readonly thread: T;
            readonly matchKind: "prefix" | "contains";
            readonly score: number;
          } | null = null;
          for (const thread of candidates) {
            const matchKind = matchTitle(thread.title);
            if (matchKind === null) continue;
            const score = scoreThreadMatch(thread, matchKind, input.preferredProjectId);
            if (
              best === null ||
              score > best.score ||
              (score === best.score && thread.updatedAt.localeCompare(best.thread.updatedAt) > 0)
            ) {
              best = { thread, matchKind, score };
            }
          }
          if (best !== null) {
            result = { thread: best.thread, fingerprintId, matchKind: best.matchKind };
          }
        }
      }

      resultCache.set(cacheKey, result);
      return result;
    },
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

    const score = scoreThreadMatch(thread, matchKind, input.preferredProjectId);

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
export function asanaTaskDisplayTitle(
  task: Pick<AsanaTaskSummary, "customId" | "name">,
  precomputedKey?: string | null,
): string {
  const name = task.name.trim();
  const key = precomputedKey !== undefined ? precomputedKey : asanaTaskDisplayKey(task);
  if (!key || name.length < key.length) return name;
  if (name.slice(0, key.length).toUpperCase() !== key) return name;

  let index = key.length;
  const len = name.length;
  while (index < len && isWhitespaceCode(name.charCodeAt(index))) index += 1;
  if (index < len) {
    const ch = name.charCodeAt(index);
    // Optional separator: ':', '-', '–' (0x2013), '—' (0x2014)
    if (ch === 58 || ch === 45 || ch === 0x2013 || ch === 0x2014) {
      index += 1;
      while (index < len && isWhitespaceCode(name.charCodeAt(index))) index += 1;
    }
  }
  const stripped = name.slice(index).trim();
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

export interface AsanaProjectMatcher<P extends AsanaMatchableProject = AsanaMatchableProject> {
  readonly match: (task: Pick<AsanaTaskSummary, "projects">) => AsanaProjectMatch<P> | null;
}

interface IndexedMatchableProject<P extends AsanaMatchableProject> {
  readonly project: P;
  readonly candidates: ReadonlyArray<string>;
  tokenSet: ReadonlySet<string> | undefined;
}

function getProjectTokenSet<P extends AsanaMatchableProject>(
  entry: IndexedMatchableProject<P>,
): ReadonlySet<string> {
  if (entry.tokenSet === undefined) {
    entry.tokenSet = new Set([
      ...normalizeTokens(entry.project.title),
      ...normalizeTokens(basenameOf(entry.project.workspaceRoot)),
    ]);
  }
  return entry.tokenSet;
}

/**
 * Pre-computes normalized T3 project identifiers and caches fuzzy matches per Asana project name
 * so matching 100+ tasks avoids repeating Unicode NFKD normalization per task × project.
 */
export function createAsanaProjectMatcher<P extends AsanaMatchableProject>(
  projects: ReadonlyArray<P>,
  projectMappings: Readonly<Record<string, ProjectId>>,
): AsanaProjectMatcher<P> {
  const indexed: Array<IndexedMatchableProject<P>> = [];
  const eligibleById = new Map<ProjectId, P>();
  for (const project of projects) {
    if (project.isScratch === true) continue;
    eligibleById.set(project.id, project);
    indexed.push({
      project,
      candidates: projectCandidates(project),
      tokenSet: undefined,
    });
  }

  if (indexed.length === 0) {
    return { match: () => null };
  }

  const fuzzyByAsanaName = new Map<
    string,
    { readonly score: number; readonly project: P } | null
  >();

  const matchAsanaProjectName = (
    asanaProjectName: string,
  ): { readonly score: number; readonly project: P } | null => {
    const cached = fuzzyByAsanaName.get(asanaProjectName);
    if (cached !== undefined) return cached;

    // Strip trailing suffixes like " - In progress (30)" or " - Backlog"
    const primarySegment = asanaProjectName.split(/\s+[-–—]\s+/)[0] ?? asanaProjectName;
    const asanaCompact = normalizeIdentifier(primarySegment);
    if (asanaCompact.length < 3) {
      fuzzyByAsanaName.set(asanaProjectName, null);
      return null;
    }
    const asanaFullCompact = normalizeIdentifier(asanaProjectName);
    let asanaTokens: ReadonlySet<string> | undefined;
    let best: { readonly score: number; readonly project: P } | null = null;

    for (const entry of indexed) {
      let score = 0;
      for (const candidate of entry.candidates) {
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
      if (score === 0) {
        if (asanaTokens === undefined) {
          asanaTokens = new Set(normalizeTokens(primarySegment));
        }
        if (asanaTokens.size > 0) {
          const projectTokenSet = getProjectTokenSet(entry);
          let shared = 0;
          for (const token of asanaTokens) {
            if (token.length >= 4 && projectTokenSet.has(token)) shared += 1;
          }
          if (shared > 0) {
            score = Math.min(60, shared * 30);
          }
        }
      }
      if (score >= 60 && (best === null || score > best.score)) {
        best = { score, project: entry.project };
      }
    }

    fuzzyByAsanaName.set(asanaProjectName, best);
    return best;
  };

  return {
    match: (task) => {
      for (const asanaProject of task.projects) {
        const mappedId = projectMappings[asanaProject.gid];
        if (!mappedId) continue;
        const found = eligibleById.get(mappedId);
        if (found) {
          return { project: found, source: "mapped", asanaProject };
        }
      }

      let best: {
        readonly score: number;
        readonly project: P;
        readonly asanaProject: AsanaProjectRef;
      } | null = null;
      for (const asanaProject of task.projects) {
        const candidate = matchAsanaProjectName(asanaProject.name);
        if (candidate !== null && (best === null || candidate.score > best.score)) {
          best = { score: candidate.score, project: candidate.project, asanaProject };
        }
      }

      return best === null
        ? null
        : { project: best.project, source: "auto", asanaProject: best.asanaProject };
    },
  };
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
  return createAsanaProjectMatcher(projects, projectMappings).match(task);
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
