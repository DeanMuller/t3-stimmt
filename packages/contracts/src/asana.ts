import * as Schema from "effect/Schema";
import {
  NonBlankString,
  NonNegativeInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { SecretReference } from "./secretReference.ts";

export const AsanaWorkspace = Schema.Struct({
  gid: Schema.String,
  name: Schema.String,
});
export type AsanaWorkspace = typeof AsanaWorkspace.Type;

export const AsanaUser = Schema.Struct({
  gid: Schema.String,
  name: Schema.String,
  email: Schema.NullOr(Schema.String),
  photoUrl: Schema.optional(Schema.String),
});
export type AsanaUser = typeof AsanaUser.Type;

export const AsanaProjectRef = Schema.Struct({
  gid: Schema.String,
  name: Schema.String,
  color: Schema.optional(Schema.String),
});
export type AsanaProjectRef = typeof AsanaProjectRef.Type;

export const AsanaSectionRef = Schema.Struct({
  gid: Schema.String,
  name: Schema.String,
});
export type AsanaSectionRef = typeof AsanaSectionRef.Type;

export const AsanaTag = Schema.Struct({
  gid: Schema.String,
  name: Schema.String,
  color: Schema.NullOr(Schema.String),
});
export type AsanaTag = typeof AsanaTag.Type;

export const AsanaMembership = Schema.Struct({
  project: AsanaProjectRef,
  section: Schema.NullOr(AsanaSectionRef),
});
export type AsanaMembership = typeof AsanaMembership.Type;

export const AsanaTaskSummary = Schema.Struct({
  gid: Schema.String,
  name: Schema.String,
  customId: Schema.NullOr(Schema.String),
  status: Schema.optional(Schema.String),
  completed: Schema.Boolean,
  dueOn: Schema.NullOr(Schema.String),
  dueAt: Schema.NullOr(Schema.String),
  modifiedAt: Schema.NullOr(Schema.String),
  permalinkUrl: Schema.String,
  notes: Schema.String,
  assigneeSectionName: Schema.NullOr(Schema.String),
  projects: Schema.Array(AsanaProjectRef),
  memberships: Schema.Array(AsanaMembership),
  tags: Schema.Array(AsanaTag),
  numSubtasks: Schema.Number,
});
export type AsanaTaskSummary = typeof AsanaTaskSummary.Type;

export const AsanaComment = Schema.Struct({
  gid: Schema.String,
  text: Schema.String,
  htmlText: Schema.optional(Schema.String),
  createdAt: Schema.String,
  authorName: Schema.String,
  authorPhotoUrl: Schema.optional(Schema.String),
  resourceSubtype: Schema.String,
});
export type AsanaComment = typeof AsanaComment.Type;

export const AsanaSubtask = Schema.Struct({
  gid: Schema.String,
  name: Schema.String,
  completed: Schema.Boolean,
  dueOn: Schema.NullOr(Schema.String),
  assigneeName: Schema.NullOr(Schema.String),
});
export type AsanaSubtask = typeof AsanaSubtask.Type;

const AsanaCustomField = Schema.Struct({
  gid: Schema.String,
  name: Schema.String,
  isId: Schema.Boolean,
  displayValue: Schema.NullOr(Schema.String),
  selections: Schema.Array(AsanaTag),
});

export const AsanaTaskDetail = Schema.Struct({
  task: AsanaTaskSummary,
  htmlNotes: Schema.optional(Schema.String),
  assignee: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        name: Schema.String,
        photoUrl: Schema.optional(Schema.String),
      }),
    ),
  ),
  dependencies: Schema.optional(
    Schema.Array(Schema.Struct({ gid: Schema.String, name: Schema.optional(Schema.String) })),
  ),
  customFields: Schema.optional(Schema.Array(AsanaCustomField)),
  comments: Schema.Array(AsanaComment),
  subtasks: Schema.Array(AsanaSubtask),
});
export type AsanaTaskDetail = typeof AsanaTaskDetail.Type;

export const AsanaConnectionSource = Schema.Literals(["secret", "env"]);
export type AsanaConnectionSource = typeof AsanaConnectionSource.Type;

export const AsanaConnectionStatus = Schema.Struct({
  connected: Schema.Boolean,
  source: Schema.NullOr(AsanaConnectionSource),
  user: Schema.NullOr(AsanaUser),
  workspaces: Schema.Array(AsanaWorkspace),
  selectedWorkspaceGid: Schema.NullOr(Schema.String),
  detail: Schema.NullOr(Schema.String),
  projectMappings: Schema.Record(Schema.String, ProjectId),
});
export type AsanaConnectionStatus = typeof AsanaConnectionStatus.Type;

export const AsanaConnectInput = Schema.Struct({
  token: Schema.NullOr(TrimmedNonEmptyString),
  workspaceGid: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type AsanaConnectInput = typeof AsanaConnectInput.Type;

export const AsanaSetConfigInput = Schema.Struct({
  workspaceGid: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  projectMappings: Schema.optional(Schema.Record(Schema.String, Schema.NullOr(ProjectId))),
});
export type AsanaSetConfigInput = typeof AsanaSetConfigInput.Type;

export const AsanaMyTasksInput = Schema.Struct({
  workspaceGid: Schema.optional(TrimmedNonEmptyString),
  includeCompleted: Schema.optional(Schema.Boolean),
  forceRefresh: Schema.optional(Schema.Boolean),
});
export type AsanaMyTasksInput = typeof AsanaMyTasksInput.Type;

export const AsanaMyTasksResult = Schema.Struct({
  connection: AsanaConnectionStatus,
  tasks: Schema.Array(AsanaTaskSummary),
  fetchedAt: Schema.String,
});
export type AsanaMyTasksResult = typeof AsanaMyTasksResult.Type;

export const AsanaTaskDetailInput = Schema.Struct({
  taskGid: TrimmedNonEmptyString,
  forceRefresh: Schema.optional(Schema.Boolean),
});
export type AsanaTaskDetailInput = typeof AsanaTaskDetailInput.Type;

export const AsanaSearchUsersInput = Schema.Struct({
  workspaceGid: TrimmedNonEmptyString,
  query: Schema.String.check(Schema.isMaxLength(100)),
});
export type AsanaSearchUsersInput = typeof AsanaSearchUsersInput.Type;

const AsanaMention = Schema.Struct({
  userGid: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  start: NonNegativeInt,
});
export type AsanaMention = typeof AsanaMention.Type;

export const AsanaPostCommentInput = Schema.Struct({
  taskGid: TrimmedNonEmptyString,
  // Mention offsets refer to the untrimmed textarea value.
  text: NonBlankString,
  mentions: Schema.optional(Schema.Array(AsanaMention)),
});
export type AsanaPostCommentInput = typeof AsanaPostCommentInput.Type;

export const AsanaPostCommentResult = Schema.Struct({
  comment: AsanaComment,
});
export type AsanaPostCommentResult = typeof AsanaPostCommentResult.Type;

export const AsanaErrorReason = Schema.Literals([
  "unconfigured",
  "unauthorized",
  "not-found",
  "rate-limited",
  "failed",
]);
export type AsanaErrorReason = typeof AsanaErrorReason.Type;

export class AsanaServiceError extends Schema.TaggedError<AsanaServiceError>()(
  "AsanaServiceError",
  {
    operation: Schema.String,
    reason: AsanaErrorReason,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export const AsanaWorkspaceSelection = Schema.Struct({
  userGid: TrimmedNonEmptyString,
  workspaceGid: TrimmedNonEmptyString,
});
export type AsanaWorkspaceSelection = typeof AsanaWorkspaceSelection.Type;

const AsanaExcludedStatuses = Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(250));
const SITE_PATH_RE = /^[a-z0-9_-][a-z0-9._-]*(?:\/[a-z0-9_-][a-z0-9._-]*)*\/?$/i;
const BRANCH_OK_RE = /^[a-z0-9_][a-z0-9._/-]*$/i;
const BRANCH_BAD_RE = /(?:\.\.|\/\/|\/\.|\.lock(?:\/|$)|[./]$)/i;
const DEPLOY_BRANCH_RE = /^(staging|stage|test|acceptance|acc|stg)(?:[-/][a-z0-9._/-]+)?$/i;
const STAGING_HOST_RE = /^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/;
const STAGING_SUB_RE = /(?:^|[.-])(?:stage|stg|staging|test|acc|acceptance)(?:[.-])/;

export const isAsanaSitePath = (value: string) =>
  value === "" || (value.length <= 300 && SITE_PATH_RE.test(value));
export const isAsanaBranchName = (value: string) =>
  BRANCH_OK_RE.test(value) && !BRANCH_BAD_RE.test(value);
export const isDeploymentBranch = (branch: string) =>
  DEPLOY_BRANCH_RE.test(branch) && isAsanaBranchName(branch);

export const AsanaSiteCheck = Schema.Struct({
  kind: Schema.Literals(["magento", "craft"]),
  path: Schema.String.check(Schema.makeFilter(isAsanaSitePath)),
  expected: Schema.String.check(Schema.isMaxLength(300)),
});
export type AsanaSiteCheck = typeof AsanaSiteCheck.Type;

const AsanaStagingBranch = Schema.String.check(
  Schema.isMaxLength(150),
  Schema.makeFilter(isAsanaBranchName),
);

function isStagingOrigin(value: string) {
  if (!URL.canParse(value)) return false;
  const { protocol, origin, hostname } = new URL(value);
  return (
    protocol === "https:" &&
    origin === value &&
    STAGING_HOST_RE.test(hostname) &&
    STAGING_SUB_RE.test(hostname)
  );
}

export const AsanaStaging = Schema.Struct({
  repository: Schema.String.check(
    Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9_.-]{0,99}$/i),
  ),
  origin: Schema.String.check(Schema.makeFilter(isStagingOrigin)),
  workflow: Schema.String.check(Schema.isPattern(/^(?:[a-z0-9_-][a-z0-9._-]{0,118}\.ya?ml)?$/i)),
  revisionPath: Schema.String.check(
    Schema.makeFilter((p) => p.startsWith("/") && p.length > 1 && isAsanaSitePath(p.slice(1))),
  ),
  login: Schema.optional(
    SecretReference.check(
      Schema.makeFilter(({ reference }) => {
        if (!reference.startsWith("op://") || reference.length + 9 > 1024) return false;
        const parts = reference.slice(5).split("/");
        return (
          parts.length === 2 && parts.every((n) => n === n.trim() && /^[A-Za-z0-9 ._-]+$/.test(n))
        );
      }),
    ),
  ),
});
export type AsanaStaging = typeof AsanaStaging.Type;
export const isAsanaStaging = Schema.is(AsanaStaging);

export const AsanaAutoRunConfig = Schema.Struct({
  ...AsanaWorkspaceSelection.fields,
  enabled: Schema.Boolean,
  useModel: Schema.optional(Schema.Boolean),
  modelsByComplexity: Schema.optional(
    Schema.Struct({
      low: Schema.optional(ModelSelection),
      medium: Schema.optional(ModelSelection),
      unclear: Schema.optional(ModelSelection),
    }),
  ),
  excludedStatuses: Schema.optional(AsanaExcludedStatuses),
  intervalMinutes: Schema.Literals([15, 30, 60]),
  prefix: Schema.String.check(Schema.isMaxLength(48)),
  suffix: Schema.String.check(Schema.isMaxLength(48)),
  projects: Schema.Array(
    Schema.Struct({
      gid: TrimmedNonEmptyString,
      name: TrimmedNonEmptyString,
      projectId: ProjectId,
      site: Schema.optional(AsanaSiteCheck),
      stagingBranch: Schema.optional(AsanaStagingBranch),
      staging: Schema.optional(AsanaStaging),
    }),
  ).check(Schema.isMaxLength(250)),
});
export type AsanaAutoRunConfig = typeof AsanaAutoRunConfig.Type;

const AsanaComplexity = Schema.Literals(["low", "medium", "high", "unclear"]);
export type AsanaComplexity = typeof AsanaComplexity.Type;
export const asanaRunModel = (config: AsanaAutoRunConfig, complexity: AsanaComplexity) =>
  complexity === "high" ? undefined : config.modelsByComplexity?.[complexity];

export const AsanaAutoRunOverride = Schema.Struct({
  ...AsanaWorkspaceSelection.fields,
  gid: TrimmedNonEmptyString,
  modifiedAt: Schema.NullOr(Schema.String),
  scanAt: Schema.Number,
  previous: Schema.NullOr(AsanaComplexity),
  complexity: Schema.NullOr(AsanaComplexity),
});
export type AsanaAutoRunOverride = typeof AsanaAutoRunOverride.Type;

const AsanaAssessment = Schema.Struct({
  complexity: AsanaComplexity,
  decision: Schema.Literals(["candidate", "review", "manual", "skipped"]),
  reason: Schema.Literals([
    "presentation",
    "shared",
    "complex",
    "restricted",
    "unclear",
    "blocked",
    "dependency",
    "ambiguous",
    "unmapped",
    "missingKey",
    "duplicate",
    "unavailable",
    "keyConflict",
    "laterStage",
    "needsInfo",
    "existing",
    "unchecked",
    "model",
    "modelFailed",
    "override",
  ]),
  explanation: Schema.optional(Schema.String),
  trigger: Schema.optional(
    Schema.Struct({
      source: Schema.Literals([
        "title",
        "description",
        "comment",
        "subtask",
        "dependency",
        "tag",
        "status",
        "section",
      ]),
      term: Schema.String,
    }),
  ),
});
export type AsanaAssessment = typeof AsanaAssessment.Type;
export const AsanaWorkMatch = Schema.Literals([
  "thread",
  "branch",
  "commit",
  "pullRequest",
  "unchecked",
]);
export type AsanaWorkMatch = typeof AsanaWorkMatch.Type;

const AsanaAutoRunTask = Schema.Struct({
  gid: Schema.String,
  name: Schema.String,
  key: Schema.NullOr(Schema.String),
  projectGid: Schema.String,
  branch: Schema.NullOr(Schema.String),
  modifiedAt: Schema.NullOr(Schema.String),
  ...AsanaAssessment.fields,
  assessment: Schema.optional(AsanaAssessment),
  assessmentVersion: Schema.optional(Schema.Number),
  commit: Schema.optional(Schema.Struct({ hash: Schema.String, at: Schema.Number })),
  feedback: Schema.optional(
    Schema.Struct({ gid: Schema.String, at: Schema.Number, excerpt: Schema.String }),
  ),
  assessmentModel: Schema.optional(Schema.NullOr(Schema.String)),
  override: Schema.optional(AsanaComplexity),
  work: Schema.optional(AsanaWorkMatch),
  titleKey: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
});
export type AsanaAutoRunTask = typeof AsanaAutoRunTask.Type;

const AsanaScan = Schema.Struct({
  startedAt: Schema.Number,
  finishedAt: Schema.Number,
  trigger: Schema.Literals(["manual", "scheduled"]),
  assigned: NonNegativeInt,
  included: NonNegativeInt,
  excludedByStatus: Schema.optional(NonNegativeInt),
  excludedStatuses: Schema.optional(AsanaExcludedStatuses),
  candidates: NonNegativeInt,
  failure: Schema.NullOr(AsanaErrorReason),
});
export type AsanaScan = typeof AsanaScan.Type;

export const AsanaAutoRunState = Schema.Struct({
  config: Schema.NullOr(AsanaAutoRunConfig),
  nextScanAt: Schema.NullOr(Schema.Number),
  startedAt: Schema.NullOr(Schema.Number),
  history: Schema.Array(AsanaScan),
  tasks: Schema.Array(AsanaAutoRunTask),
});
export type AsanaAutoRunState = typeof AsanaAutoRunState.Type;

export const ASANA_LOCAL_LIMIT = 3;
const NON_RUNNABLE_REASONS = new Set(["modelFailed", "dependency", "restricted", "complex"]);

export const isAsanaLocalRunnable = (task: AsanaAutoRunTask) =>
  Boolean(
    task.key &&
    task.branch &&
    task.modifiedAt &&
    task.assessment &&
    !task.work &&
    !task.titleKey &&
    task.complexity !== "high" &&
    task.assessment.complexity !== "high" &&
    (task.decision === "candidate" || task.decision === "review") &&
    !NON_RUNNABLE_REASONS.has(task.assessment.reason),
  );

export const asanaNeedsBrief = (task: AsanaAutoRunTask) =>
  Boolean(task.feedback) ||
  task.complexity === "unclear" ||
  task.assessment?.complexity === "unclear";

export const AsanaLocalStart = Schema.Struct({
  ...AsanaWorkspaceSelection.fields,
  scanAt: Schema.Number,
  tasks: Schema.Array(
    Schema.Struct({
      gid: TrimmedNonEmptyString,
      projectId: ProjectId,
      modifiedAt: TrimmedNonEmptyString,
      complexity: AsanaComplexity,
      branch: TrimmedNonEmptyString,
      baseRef: TrimmedNonEmptyString.check(Schema.isMaxLength(150)),
      brief: Schema.String.check(Schema.isMaxLength(2000)),
      modelSelection: ModelSelection,
      site: Schema.optional(AsanaSiteCheck),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(ASANA_LOCAL_LIMIT)),
});
export type AsanaLocalStart = typeof AsanaLocalStart.Type;

export const AsanaLocalCheck = Schema.Struct({
  url: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  expected: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
});
export type AsanaLocalCheck = typeof AsanaLocalCheck.Type;

const taskArtifactFields = {
  threadId: ThreadId,
  projectGid: Schema.optional(Schema.String),
  key: Schema.String,
  name: Schema.String,
  branch: Schema.String,
  files: Schema.Array(Schema.String),
  fileCount: NonNegativeInt,
  site: Schema.optional(AsanaSiteCheck),
  evidence: Schema.optional(
    Schema.Struct({
      desktop: Schema.String,
      mobile: Schema.String,
      revision: Schema.String,
      flow: Schema.optional(
        Schema.Struct({
          path: Schema.String,
          desktop: Schema.String,
          mobile: Schema.String,
          unavailable: Schema.optional(Schema.String),
          unavailablePath: Schema.optional(Schema.String),
          differentLock: Schema.optional(Schema.Boolean),
          missingImages: Schema.optional(Schema.Boolean),
        }),
      ),
    }),
  ),
};

export const AsanaLocalRun = Schema.Struct({
  ...AsanaWorkspaceSelection.fields,
  ...taskArtifactFields,
  runId: Schema.optional(RunId),
  projectId: ProjectId,
  gid: Schema.String,
  baseRef: Schema.String,
  stagingBranch: Schema.optional(AsanaStagingBranch),
  complexity: AsanaComplexity,
  startedAt: Schema.Number,
  updatedAt: Schema.Number,
  status: Schema.Literals([
    "preparing",
    "running",
    "verifying",
    "review",
    "approved",
    "failed",
    "stopped",
    "blocked",
  ]),
  problem: Schema.optional(
    Schema.Literals([
      "launch",
      "agent",
      "workspace",
      "empty",
      "check",
      "playwright",
      "changed",
      "ddev",
      "setup",
      "functional",
      "cleanup",
    ]),
  ),
  stagingVerified: Schema.optional(Schema.Boolean),
  check: Schema.optional(AsanaLocalCheck),
});
export type AsanaLocalRun = typeof AsanaLocalRun.Type;

export const isAsanaLocalActive = (run: AsanaLocalRun) =>
  run.status === "preparing" || run.status === "running" || run.status === "verifying";

export const AsanaLocalAction = Schema.Struct({
  ...AsanaWorkspaceSelection.fields,
  threadId: ThreadId,
  updatedAt: Schema.Number,
  action: Schema.Literals(["stop", "verify", "approve", "revoke"]),
  check: Schema.optional(AsanaLocalCheck),
  site: Schema.optional(AsanaSiteCheck),
});
export type AsanaLocalAction = typeof AsanaLocalAction.Type;

export const ASANA_BATCH_LIMIT = 10;
const releaseAction = {
  ...AsanaWorkspaceSelection.fields,
  id: TrimmedNonEmptyString,
  version: NonNegativeInt,
  target: AsanaStaging,
};

export const AsanaBatchAction = Schema.Union([
  Schema.Struct({ ...releaseAction, action: Schema.Literals(["deploy", "retry"]) }),
  Schema.Struct({ ...releaseAction, action: Schema.Literal("pr"), threadId: ThreadId }),
  Schema.Struct({
    ...AsanaWorkspaceSelection.fields,
    action: Schema.Literals(["archive", "restore"]),
    id: TrimmedNonEmptyString,
    threadId: ThreadId,
    version: NonNegativeInt,
  }),
  Schema.Struct({
    ...AsanaWorkspaceSelection.fields,
    action: Schema.Literals(["check", "test"]),
    tasks: Schema.Array(Schema.Struct({ threadId: ThreadId, updatedAt: Schema.Number })).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(ASANA_BATCH_LIMIT),
    ),
  }),
  Schema.Struct({
    ...AsanaWorkspaceSelection.fields,
    action: Schema.Literal("stop"),
    id: TrimmedNonEmptyString,
  }),
]);
export type AsanaBatchAction = typeof AsanaBatchAction.Type;

export const AsanaSiteFailure = Schema.Struct({
  device: Schema.Literals(["desktop", "mobile"]),
  step: Schema.Literals(["page", "text", "quantity", "cart", "stock", "link", "back"]),
});
export type AsanaSiteFailure = typeof AsanaSiteFailure.Type;

export const AsanaBatchTask = Schema.Struct({
  ...taskArtifactFields,
  gid: Schema.optional(Schema.String),
  approvedAt: Schema.optional(Schema.Number),
  revision: Schema.String,
  status: Schema.Literals([
    "pending",
    "applied",
    "checking",
    "passed",
    "failed",
    "conflict",
    "changed",
  ]),
  conflicts: Schema.Array(Schema.String),
  failedCheck: Schema.optional(AsanaSiteFailure),
  stagingEvidence: taskArtifactFields.evidence,
  stagingFailure: Schema.optional(AsanaSiteFailure),
  prCommit: Schema.optional(Schema.String),
  prNumber: Schema.optional(NonNegativeInt),
  archivedAt: Schema.optional(Schema.Number),
});
export type AsanaBatchTask = typeof AsanaBatchTask.Type;

export const AsanaDeployment = Schema.Struct({
  target: AsanaStaging,
  version: NonNegativeInt,
  status: Schema.Literals([
    "preparing",
    "pushing",
    "waiting",
    "checking",
    "verified",
    "opening",
    "blocked",
    "stopped",
  ]),
  commit: Schema.optional(Schema.String),
  verifiedAt: Schema.optional(Schema.Number),
  task: Schema.optional(ThreadId),
  problem: Schema.optional(
    Schema.Literals([
      "configuration",
      "changed",
      "repository",
      "revision",
      "moved",
      "auth",
      "commit",
      "push",
      "workflow",
      "timeout",
      "functional",
      "interrupted",
      "branch",
      "pullRequest",
      "cleanup",
    ]),
  ),
});
export type AsanaDeployment = typeof AsanaDeployment.Type;

export const ASANA_BATCH_HISTORY_LIMIT = 20;
export const AsanaBatch = Schema.Struct({
  ...AsanaWorkspaceSelection.fields,
  id: TrimmedNonEmptyString,
  projectId: ProjectId,
  mode: Schema.Literals(["check", "test"]),
  stagingBranch: AsanaStagingBranch,
  baseRef: Schema.optional(Schema.String),
  baseSha: Schema.optional(Schema.String),
  treeSha: Schema.optional(Schema.String),
  startedAt: Schema.Number,
  restoredAt: Schema.optional(Schema.Number),
  evidenceExpired: Schema.optional(Schema.Boolean),
  finishedAt: Schema.optional(Schema.Number),
  status: Schema.Literals(["preparing", "building", "checking", "passed", "blocked", "stopped"]),
  problem: Schema.optional(
    Schema.Literals([
      "target",
      "moved",
      "changed",
      "conflict",
      "integrate",
      "workspace",
      "ddev",
      "setup",
      "functional",
      "cleanup",
      "interrupted",
    ]),
  ),
  tasks: Schema.Array(AsanaBatchTask),
  deployment: Schema.optional(AsanaDeployment),
});
export type AsanaBatch = typeof AsanaBatch.Type;

export const AsanaBatchReport = Schema.Struct({
  ...AsanaBatch.fields,
  olderArchivedTasks: Schema.optional(NonNegativeInt),
  superseded: Schema.optional(Schema.Boolean),
});
export type AsanaBatchReport = typeof AsanaBatchReport.Type;

const ACTIVE_DEPLOY = new Set(["preparing", "pushing", "waiting", "checking", "opening"]);
export const isAsanaBatchActive = (batch: AsanaBatch) =>
  batch.status === "preparing" ||
  batch.status === "building" ||
  batch.status === "checking" ||
  (batch.deployment !== undefined && ACTIVE_DEPLOY.has(batch.deployment.status));

export function asanaStagingTarget(config: AsanaAutoRunConfig | null, batch: AsanaBatch) {
  if (
    !config ||
    config.userGid !== batch.userGid ||
    config.workspaceGid !== batch.workspaceGid ||
    !isDeploymentBranch(batch.stagingBranch) ||
    batch.mode !== "test" ||
    batch.status !== "passed" ||
    !batch.baseSha ||
    !batch.treeSha ||
    !batch.tasks.length ||
    batch.tasks.some(
      (t) =>
        isDeploymentBranch(t.branch) ||
        !t.site ||
        !t.evidence?.flow ||
        t.evidence.revision !== batch.treeSha ||
        t.status !== "passed" ||
        t.approvedAt === undefined,
    )
  )
    return;
  const projects = config.projects.filter(
    (p) =>
      p.projectId === batch.projectId && (p.stagingBranch ?? "staging") === batch.stagingBranch,
  );
  const byGid = new Map(projects.map((p) => [p.gid, p]));
  const fallback = projects.length === 1 ? projects[0] : undefined;
  let first: AsanaStaging | undefined;
  for (const t of batch.tasks) {
    const s = (t.projectGid ? byGid.get(t.projectGid) : fallback)?.staging;
    if (!s) return;
    if (!first) first = s;
    else if (
      !sameStagingTarget(s, first) ||
      s.login?.provider !== first.login?.provider ||
      s.login?.reference !== first.login?.reference
    )
      return;
  }
  return first;
}

export const sameStagingTarget = (a: AsanaStaging, b: AsanaStaging) =>
  a.origin === b.origin &&
  a.repository === b.repository &&
  a.workflow === b.workflow &&
  a.revisionPath === b.revisionPath;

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
