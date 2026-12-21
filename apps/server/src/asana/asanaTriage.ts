import {
  asanaTaskDisplayKey,
  isAsanaBranchName,
  type AsanaAssessment,
  type AsanaAutoRunConfig,
  type AsanaAutoRunTask,
  type AsanaComplexity,
  type AsanaTaskDetail,
  type AsanaTaskSummary,
  type AsanaWorkMatch,
  type ProjectId,
} from "@t3tools/contracts";
import type { TaskAssessment } from "@t3tools/provider-core/server/textGeneration";

const SENSITIVE =
  /\b(?:payments?|betaling\w*|betaal(?:pagina|methode|status|proces|provider|wijze|stap|knop|gegevens|link|module|optie|dienst|termijn|functie)\w*|betalen|checkout|afreken\w*|factu\w*|invoice\w*|tax(?:es)?|belasting\w*|btw|vat|auth(?:orization|entication|enticatie|orisatie)?|oauth|permissions?|rechten|wachtwoord\w*|passwords?|login|inloggen|security|beveilig\w*|credentials?|secrets?|tokens?|privacy|gdpr|avg|productie|production|migrat\w*|delet\w*|verwijder\w*|refund\w*|terugbetal\w*|pricing|prijs\w*|prices?|korting\w*|discount\w*|financ\w*|bank\w*|customer data|klantgegevens)\b/i;
const COMPLEX =
  /\b(?:architect\w*|refactor\w*|integrati\w*|sync\w*|database\w*|schema\w*|webhooks?|infrastruct\w*|multi[- ]?store\w*|deploy\w*|koppeling\w*|upgrade\w*)\b/i;
const SHARED =
  /\b(?:metafields?|metaobjects?|datamodel\w*|data model\w*|liquid|api|backend|logic\w*|logica|validation|validatie|cache\w*|session\w*|sessie\w*|state|remember|onthoud\w*|opslaan|persist\w*|shared|gedeeld\w*|component\w*|javascript|workflow\w*|search|zoekfunctie|formulieren?|forms?)\b/i;
const PRESENTATION =
  /\b(?:typos?|typefout\w*|spelling\w*|texts?|tekst\w*|vertaling\w*|translations?|copywriting|labels?|css|styling|uitlij\w*|align\w*|spacing|witruimte|margins?|marges?|padding|font\w*|lettergrootte|kleur\w*|colou?rs?|icoon|icons?|titel|koptekst|headings?)\b/i;
const LATER_STAGE =
  /\b(?:review (?:on |op )?(?:staging|production|productie)|ready for (?:staging|production|deployment|release|review)|in review|klaar voor (?:staging|productie|review|livegang)|deployed|released|merged)\b/i;
const NEEDS_INFO =
  /\b(?:needs? (?:more )?(?:info(?:rmation)?|input)|meer info nodig|wacht(?:en)? op (?:informatie|input)|info nodig)\b/i;
const BLOCKED =
  /\b(?:blocked|geblokkeerd|on hold|wachten op|waiting|backlog|in progress|mee bezig|in behandeling|in uitvoering|done|afgerond|vervallen|cancelled|do not run|no[- ]auto)\b/i;
const KEY_RE = /^[A-Z0-9][A-Z0-9_-]*$/;
const SKIP_HOLDS = new Set(["blocked", "laterStage", "needsInfo"]);
const LOCKED_REASONS = new Set(["restricted", "dependency", "modelFailed"]);

const decisionFor = (c: AsanaComplexity) =>
  c === "low" ? "candidate" : c === "high" ? "manual" : "review";

function assess(task: AsanaTaskSummary, detail: AsanaTaskDetail): AsanaAssessment {
  const request = task.name + " " + task.notes;
  if (SENSITIVE.test(request))
    return { complexity: "high", decision: "manual", reason: "restricted" };
  let ctx = request;
  for (const t of task.tags) ctx += " " + t.name;
  for (const c of detail.comments) ctx += " " + c.text;
  for (const s of detail.subtasks) ctx += " " + s.name;
  for (const d of detail.dependencies ?? []) if (d.name) ctx += " " + d.name;
  if (SENSITIVE.test(ctx)) return { complexity: "high", decision: "manual", reason: "restricted" };
  if (task.numSubtasks >= 4 || COMPLEX.test(ctx))
    return { complexity: "high", decision: "manual", reason: "complex" };
  if (detail.dependencies?.length)
    return { complexity: "unclear", decision: "review", reason: "dependency" };
  if (task.numSubtasks > 0 || SHARED.test(ctx))
    return { complexity: "medium", decision: "review", reason: "shared" };
  if (PRESENTATION.test(task.name) && request.length < 700 && task.notes.trim().length > 0)
    return { complexity: "low", decision: "candidate", reason: "presentation" };
  return { complexity: "unclear", decision: "review", reason: "unclear" };
}

export function asanaCandidates(
  tasks: ReadonlyArray<AsanaTaskSummary>,
  config: AsanaAutoRunConfig,
  active: ReadonlySet<ProjectId>,
) {
  const selected = new Map(config.projects.map((p) => [p.gid, p]));
  const branches = new Set<string>();
  const duplicates = new Set<string>();
  const items = [];
  for (const task of tasks) {
    if (task.completed) continue;
    let match: AsanaAutoRunConfig["projects"][number] | undefined;
    let ambiguous = false;
    for (const p of task.projects) {
      const cfg = selected.get(p.gid);
      if (!cfg) continue;
      if (!match) match = cfg;
      else if (cfg.projectId !== match.projectId) ambiguous = true;
    }
    if (!match) continue;
    const key = asanaTaskDisplayKey(task);
    const titleKey = asanaTaskDisplayKey({ name: task.name, customId: null });
    const conflict = titleKey && key !== titleKey ? titleKey : undefined;
    const proposed = key && KEY_RE.test(key) ? config.prefix + key + config.suffix : null;
    const branch = proposed && isAsanaBranchName(proposed) ? proposed : null;
    const identity = `${match.projectId}\0${branch ?? ""}`;
    if (branches.has(identity)) duplicates.add(identity);
    else branches.add(identity);
    let reason: AsanaAssessment["reason"] | null = ambiguous
      ? "ambiguous"
      : !active.has(match.projectId)
        ? "unmapped"
        : null;
    if (!reason) {
      let status = (task.status ?? "") + " " + (task.assigneeSectionName ?? "");
      for (const tag of task.tags) status += " " + tag.name;
      for (const m of task.memberships)
        if (m.section && selected.has(m.project.gid)) status += " " + m.section.name;
      reason = LATER_STAGE.test(status)
        ? "laterStage"
        : NEEDS_INFO.test(status)
          ? "needsInfo"
          : BLOCKED.test(status)
            ? "blocked"
            : conflict
              ? "keyConflict"
              : !branch
                ? "missingKey"
                : null;
    }
    items.push({
      task,
      identity,
      reason,
      row: {
        gid: task.gid,
        name: task.name,
        titleKey: conflict,
        status: task.status && task.status.toLowerCase() !== "none" ? task.status : undefined,
        key,
        projectGid: match.gid,
        branch,
        modifiedAt: task.modifiedAt,
      },
    });
  }
  return items.map(({ task, row, identity, reason }) => {
    const hold = reason ?? (duplicates.has(identity) ? "duplicate" : null);
    const held: AsanaAutoRunTask | null = hold
      ? {
          ...row,
          branch: null,
          complexity: "unclear",
          decision: SKIP_HOLDS.has(hold) ? "skipped" : "review",
          reason: hold,
        }
      : null;
    return { task, row, held };
  });
}

export function classifyAsanaTask(
  candidate: ReturnType<typeof asanaCandidates>[number],
  detail: AsanaTaskDetail | null,
): AsanaAutoRunTask {
  if (!detail || detail.task.completed || detail.task.modifiedAt !== candidate.task.modifiedAt)
    return {
      ...candidate.row,
      branch: null,
      complexity: "unclear",
      decision: "review",
      reason: "unavailable",
    };
  const assessment = assess(candidate.task, detail);
  return { ...candidate.row, ...assessment, assessment };
}

export function withModelAssessment(
  task: AsanaAutoRunTask,
  result: TaskAssessment | null,
): AsanaAutoRunTask {
  const prior = task.assessment;
  if (!prior || prior.decision === "manual" || prior.reason === "dependency") return task;
  const explanation = result?.explanation.trim().replace(/\s+/g, " ").slice(0, 240);
  if (!result || !explanation) {
    const assessment: AsanaAssessment = {
      complexity: "unclear",
      decision: "review",
      reason: "modelFailed",
    };
    return { ...task, ...assessment, assessment };
  }
  // An estimate can raise risk. A low estimate still needs a narrow, explicit presentation change.
  const complexity =
    result.complexity === "low" && prior.decision !== "candidate"
      ? prior.complexity
      : result.complexity;
  const assessment: AsanaAssessment = {
    complexity,
    decision: decisionFor(complexity),
    reason: complexity === result.complexity ? "model" : prior.reason,
    explanation,
  };
  return { ...task, ...assessment, assessment };
}

export function applyAsanaDecision(
  task: AsanaAutoRunTask,
  work: AsanaWorkMatch | undefined,
  override: AsanaComplexity | undefined,
): AsanaAutoRunTask {
  const base = task.assessment;
  if (!base) return { ...task, work };
  const row = { ...task, ...base, work, override, complexity: override ?? base.complexity };
  if (work === "unchecked")
    return base.decision === "manual" ? row : { ...row, decision: "review", reason: "unchecked" };
  if (work) return { ...row, decision: "skipped", reason: "existing" };
  if (!override || LOCKED_REASONS.has(base.reason)) return row;
  return { ...row, reason: "override", decision: decisionFor(override) };
}
