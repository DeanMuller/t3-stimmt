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
} from "@t3tools/contracts/asana";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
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

type Trigger = NonNullable<AsanaAssessment["trigger"]>;
type Field = readonly [Trigger["source"], string];

function matched(fields: readonly Field[], pattern: RegExp): Trigger | undefined {
  for (const [source, text] of fields) {
    const term = pattern.exec(text)?.[0];
    if (term) return { source, term: term.slice(0, 48) };
  }
  return undefined;
}

// Only mask the display phrase. A second operation in the same sentence still needs checking.
const DISPLAY_PRICE =
  /\b(?:(?:show|display|align|style|hide|toon|verberg|weergave van) (?:the |de |het |existing |bestaande |product )*(?:price|prijs)|(?:prijs|price) (?:tonen|weergeven|verbergen|uitlijnen|label|font|spacing|display|alignment|position)|prijs(?:weergave|label|opmaak))\b/gi;
const REMOVE_CONTROL =
  /\b(?:(?:remove|delete) (?:the |a |an )?(?:product|item) from (?:the )?(?:comparison|compare list)|(?:remove|delete) (?:the |a )?(?:link|icon|button)|(?:link|knop|icoon|icoontje) (?:op (?:de |het )?\w+ )?(?:te )?verwijderen|(?:product|item) (?:uit|van) (?:de )?(?:vergelijker|vergelijking|vergelijkingslijst) (?:te )?verwijderen)\b/gi;
const REQUEST =
  /\b(?:could you|can (?:you|we)|should|still (?:broken|missing|fails)|doesn['’]t work|not working|bring back|restore|add|fix|change|show|move|adjust|missing|please (?:update|remove|revert|use|make|include|replace)|graag|kun(?:nen)? (?:je|jullie|we)|kan (?:je|dit|deze|het)|zou (?:je|dit|het)|lijkt me (?:wel )?handig|verwacht ik|ontbreekt|werkt (?:nog steeds |nog )?niet|toevoegen|aanpassen|terugzetten|terugplaatsen|tonen|weergeven)\b/i;
const RESOLVED =
  /\b(?:no longer needed|never mind|all good|looks good|fixed now|niet meer nodig|laat maar|opgelost|mag (?:hij |het |zo )*live|staat (?:klaar |op )*staging|thanks for (?:the |this |your )?(?:fix|change)|bedankt voor (?:de |het )?aanpassing)\b/i;
const STATUS_QUESTION =
  /\b(?:any updates?|(?:what is|what's) the status|when (?:will|can)|hoe staat het|wanneer (?:kan|komt|is)|status ?update)\b/i;

function requestsChange(text: string) {
  const request = text.split(/\b(?:but|however|maar|alleen)\b/i).at(-1)!;
  return REQUEST.test(request) && !RESOLVED.test(request) && !STATUS_QUESTION.test(request);
}

function assess(
  task: AsanaTaskSummary,
  detail: AsanaTaskDetail,
  comments: readonly string[],
  followUp: boolean,
): AsanaAssessment {
  const fields: Field[] = [
    ["title", task.name],
    ["description", task.notes],
    ...task.tags.map((t) => ["tag", t.name] as const),
    ...comments.map((text) => ["comment", text] as const),
    ...detail.subtasks.map((t) => ["subtask", t.name] as const),
    ...(detail.dependencies ?? []).map((t) => ["dependency", t.name ?? ""] as const),
  ];
  const sensitive = matched(
    fields.map(([source, text]) => [
      source,
      text.replace(DISPLAY_PRICE, " ").replace(REMOVE_CONTROL, " "),
    ]),
    SENSITIVE,
  );
  if (sensitive)
    return { complexity: "high", decision: "manual", reason: "restricted", trigger: sensitive };
  const scope = followUp
    ? fields.filter(([source]) => source !== "description" && source !== "title")
    : fields;
  const complex = matched(scope, COMPLEX);
  if (task.numSubtasks >= 4 || complex)
    return { complexity: "high", decision: "manual", reason: "complex", trigger: complex };
  if (detail.dependencies?.length)
    return { complexity: "unclear", decision: "review", reason: "dependency" };
  const shared = matched(scope, SHARED);
  if (task.numSubtasks > 0 || shared)
    return { complexity: "medium", decision: "review", reason: "shared", trigger: shared };
  const presentation = matched(followUp ? scope : [["title", task.name]], PRESENTATION);
  if (
    presentation &&
    (followUp || (task.name.length + task.notes.length < 700 && task.notes.trim()))
  )
    return {
      complexity: "low",
      decision: followUp ? "review" : "candidate",
      reason: "presentation",
      trigger: presentation,
    };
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
    let trigger: Trigger | undefined;
    if (!reason) {
      const fields: Field[] = [
        ["status", task.status ?? ""],
        ["section", task.assigneeSectionName ?? ""],
      ];
      for (const tag of task.tags) fields.push(["tag", tag.name]);
      for (const m of task.memberships)
        if (m.section && selected.has(m.project.gid)) fields.push(["section", m.section.name]);
      for (const [rule, pattern] of [
        ["laterStage", LATER_STAGE],
        ["needsInfo", NEEDS_INFO],
        ["blocked", BLOCKED],
      ] as const) {
        trigger = matched(fields, pattern);
        if (trigger) {
          reason = rule;
          break;
        }
      }
      reason ??= conflict ? "keyConflict" : !branch ? "missingKey" : null;
    }
    items.push({
      task,
      identity,
      reason,
      row: {
        trigger,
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
  commit?: AsanaAutoRunTask["commit"],
  useModel = false,
): AsanaAutoRunTask {
  if (!detail || detail.task.completed || detail.task.modifiedAt !== candidate.task.modifiedAt)
    return {
      ...candidate.row,
      branch: null,
      complexity: "unclear",
      decision: "review",
      reason: "unavailable",
    };
  const recent = commit
    ? detail.comments
        .filter((c) => Date.parse(c.createdAt) > commit.at)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    : detail.comments;
  const last = commit && recent[0];
  const text = last?.text
    .replace(/https?:\/\/\S+|\S+@\S+\.\S+|[\w-]{40,}/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  const feedback =
    last && text && (useModel || requestsChange(text))
      ? {
          gid: last.gid,
          at: Date.parse(last.createdAt),
          excerpt: text.length > 320 ? text.slice(0, 319) + "…" : text,
        }
      : undefined;
  const assessment = assess(
    candidate.task,
    detail,
    recent.map((c) => c.text),
    Boolean(feedback),
  );
  // No model is consulted for locked work. An acknowledgement alone cannot reopen it.
  const locked = assessment.decision === "manual" || assessment.reason === "dependency";
  return {
    ...candidate.row,
    ...assessment,
    assessment,
    commit,
    feedback: locked && text && !requestsChange(text) ? undefined : feedback,
  };
}

export function withModelAssessment(
  task: AsanaAutoRunTask,
  result: TaskAssessment | null,
): AsanaAutoRunTask {
  const prior = task.assessment;
  if (!prior || prior.decision === "manual" || prior.reason === "dependency") return task;
  const explanation = result?.explanation.trim().replace(/\s+/g, " ").slice(0, 240);
  const assessment: AsanaAssessment =
    !result || !explanation
      ? { complexity: "unclear", decision: "review", reason: "modelFailed" }
      : (() => {
          // Follow-ups always require a separate brief, even for a low estimate.
          const allowLow =
            prior.decision === "candidate" ||
            (task.feedback && result.followUp && prior.complexity !== "medium");
          const complexity =
            result.complexity === "low" && !allowLow ? prior.complexity : result.complexity;
          return {
            complexity,
            decision: decisionFor(complexity),
            reason: complexity === result.complexity ? "model" : prior.reason,
            explanation,
          };
        })();
  return {
    ...task,
    ...assessment,
    assessment,
    trigger: assessment.trigger,
    feedback:
      result?.followUp || (!result && task.feedback && requestsChange(task.feedback.excerpt))
        ? task.feedback
        : undefined,
  };
}

export function applyAsanaDecision(
  task: AsanaAutoRunTask,
  work: AsanaWorkMatch | undefined,
  override: AsanaComplexity | undefined,
): AsanaAutoRunTask {
  const base = task.assessment;
  if (!base) return { ...task, work };
  const correction = base.decision === "manual" ? undefined : override;
  const row = {
    ...task,
    ...base,
    work,
    override: correction,
    complexity: correction ?? base.complexity,
  };
  if (work === "unchecked")
    return base.decision === "manual" ? row : { ...row, decision: "review", reason: "unchecked" };
  if (work) return { ...row, decision: "skipped", reason: "existing" };
  if (LOCKED_REASONS.has(base.reason) || base.decision === "manual") return row;
  const decision = override ? decisionFor(override) : base.decision;
  return {
    ...row,
    reason: override ? "override" : base.reason,
    decision: task.feedback && decision === "candidate" ? "review" : decision,
  };
}
