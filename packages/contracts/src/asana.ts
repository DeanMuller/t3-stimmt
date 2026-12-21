import * as Schema from "effect/Schema";
import { NonBlankString, NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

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
