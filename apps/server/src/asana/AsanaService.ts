import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import {
  AsanaServiceError,
  ProjectId,
  type AsanaComment,
  type AsanaConnectInput,
  type AsanaConnectionSource,
  type AsanaConnectionStatus,
  type AsanaErrorReason,
  type AsanaMyTasksInput,
  type AsanaMyTasksResult,
  type AsanaPostCommentInput,
  type AsanaPostCommentResult,
  type AsanaSetConfigInput,
  type AsanaSubtask,
  type AsanaTaskDetail,
  type AsanaTaskDetailInput,
  type AsanaTaskSummary,
  type AsanaUser,
  type AsanaWorkspace,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";

const ASANA_API_BASE = "https://app.asana.com/api/1.0";
const ASANA_SECRET_NAME = "asana-access-token";
const ASANA_CONFIG_FILENAME = "asana-config.json";
const REQUEST_TIMEOUT = "30 seconds";
const MAX_TASK_PAGES = 3;
const TASKS_PAGE_LIMIT = 100;
const RECENT_COMPLETED_WINDOW_DAYS = 14;

const TASK_OPT_FIELDS = [
  "gid",
  "name",
  "custom_id",
  "custom_fields.name",
  "custom_fields.id_prefix",
  "custom_fields.representation_type",
  "custom_fields.display_value",
  "custom_fields.enabled",
  "custom_fields.enum_value.name",
  "custom_fields.enum_value.color",
  "completed",
  "due_on",
  "due_at",
  "modified_at",
  "permalink_url",
  "notes",
  "assignee_section.name",
  "projects.gid",
  "projects.name",
  "projects.color",
  "memberships.project.gid",
  "memberships.project.name",
  "memberships.project.color",
  "memberships.section.gid",
  "memberships.section.name",
  "tags.gid",
  "tags.name",
  "tags.color",
  "num_subtasks",
].join(",");

const DETAIL_OPT_FIELDS = [
  TASK_OPT_FIELDS,
  "html_notes",
  "assignee.name",
  "assignee.photo.image_60x60",
  "dependencies.gid",
  "custom_fields.multi_enum_values.name",
  "custom_fields.multi_enum_values.color",
].join(",");
const STORY_OPT_FIELDS =
  "gid,text,html_text,created_at,created_by.name,created_by.photo.image_60x60,resource_subtype,type";
const SUBTASK_OPT_FIELDS = "gid,name,completed,due_on,assignee.name";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const StoredAsanaConfig = Schema.fromJsonString(
  Schema.Struct({
    selectedWorkspaceGid: Schema.NullOr(Schema.String),
    projectMappings: Schema.Record(Schema.String, ProjectId),
  }),
);
type StoredAsanaConfigValue = typeof StoredAsanaConfig.Type;

const EMPTY_CONFIG: StoredAsanaConfigValue = {
  selectedWorkspaceGid: null,
  projectMappings: {},
};

const decodeStoredConfig = Schema.decodeUnknownOption(StoredAsanaConfig);
const encodeStoredConfig = Schema.encodeSync(StoredAsanaConfig);

const AsanaErrorBody = Schema.fromJsonString(
  Schema.Struct({
    errors: Schema.optional(
      Schema.Array(
        Schema.Struct({
          message: Schema.optional(Schema.String),
          help: Schema.optional(Schema.String),
        }),
      ),
    ),
  }),
);
const decodeAsanaErrorBody = Schema.decodeUnknownOption(AsanaErrorBody);

const WireWorkspace = Schema.Struct({
  gid: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
});

const WirePhoto = Schema.optional(
  Schema.NullOr(
    Schema.Struct({
      image_60x60: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
);

const WirePerson = Schema.Struct({
  name: Schema.optional(Schema.NullOr(Schema.String)),
  photo: WirePhoto,
});

const WireUserMeResponse = Schema.Struct({
  data: Schema.Struct({
    ...WirePerson.fields,
    gid: Schema.String,
    email: Schema.optional(Schema.NullOr(Schema.String)),
    workspaces: Schema.optional(Schema.Array(WireWorkspace)),
  }),
});

const WireNamedRef = Schema.Struct({
  gid: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
});

const WireTag = Schema.Struct({
  ...WireNamedRef.fields,
  color: Schema.optional(Schema.NullOr(Schema.String)),
});

const WireCustomField = Schema.Struct({
  ...WireNamedRef.fields,
  enabled: Schema.optional(Schema.Boolean),
  representation_type: Schema.optional(Schema.NullOr(Schema.String)),
  id_prefix: Schema.optional(Schema.NullOr(Schema.String)),
  display_value: Schema.optional(Schema.NullOr(Schema.String)),
  enum_value: Schema.optional(Schema.NullOr(WireTag)),
  multi_enum_values: Schema.optional(Schema.NullOr(Schema.Array(WireTag))),
});

const WireMembership = Schema.Struct({
  project: Schema.optional(Schema.NullOr(WireTag)),
  section: Schema.optional(Schema.NullOr(WireNamedRef)),
});

const WireTask = Schema.Struct({
  gid: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  custom_id: Schema.optional(Schema.NullOr(Schema.String)),
  custom_fields: Schema.optional(Schema.Array(WireCustomField)),
  completed: Schema.optional(Schema.Boolean),
  due_on: Schema.optional(Schema.NullOr(Schema.String)),
  due_at: Schema.optional(Schema.NullOr(Schema.String)),
  modified_at: Schema.optional(Schema.NullOr(Schema.String)),
  permalink_url: Schema.optional(Schema.NullOr(Schema.String)),
  notes: Schema.optional(Schema.NullOr(Schema.String)),
  assignee_section: Schema.optional(
    Schema.NullOr(Schema.Struct({ name: Schema.optional(Schema.NullOr(Schema.String)) })),
  ),
  projects: Schema.optional(Schema.Array(WireTag)),
  memberships: Schema.optional(Schema.Array(WireMembership)),
  tags: Schema.optional(Schema.Array(WireTag)),
  num_subtasks: Schema.optional(Schema.NullOr(Schema.Number)),
});

const WireTasksPageResponse = Schema.Struct({
  data: Schema.Array(WireTask),
  next_page: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        offset: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});

const WireTaskResponse = Schema.Struct({
  data: Schema.Struct({
    ...WireTask.fields,
    html_notes: Schema.optional(Schema.NullOr(Schema.String)),
    assignee: Schema.optional(Schema.NullOr(WirePerson)),
    dependencies: Schema.optional(Schema.Array(WireNamedRef)),
  }),
});

const WireStory = Schema.Struct({
  gid: Schema.String,
  text: Schema.optional(Schema.NullOr(Schema.String)),
  html_text: Schema.optional(Schema.NullOr(Schema.String)),
  created_at: Schema.optional(Schema.NullOr(Schema.String)),
  created_by: Schema.optional(Schema.NullOr(WirePerson)),
  resource_subtype: Schema.optional(Schema.NullOr(Schema.String)),
  type: Schema.optional(Schema.NullOr(Schema.String)),
});

const WireStoriesResponse = Schema.Struct({
  data: Schema.Array(WireStory),
  next_page: WireTasksPageResponse.fields.next_page,
});

const WireStoryResponse = Schema.Struct({
  data: WireStory,
});

const WireSubtask = Schema.Struct({
  gid: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  completed: Schema.optional(Schema.Boolean),
  due_on: Schema.optional(Schema.NullOr(Schema.String)),
  assignee: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        name: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});

const WireSubtasksResponse = Schema.Struct({
  data: Schema.Array(WireSubtask),
});

function fail(
  operation: string,
  reason: AsanaErrorReason,
  detail: string,
  cause?: unknown,
): AsanaServiceError {
  return new AsanaServiceError({
    operation,
    reason,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });
}

function mapProject(project: typeof WireTag.Type) {
  return {
    gid: project.gid,
    name: project.name?.trim() || project.gid,
    color: project.color ?? undefined,
  };
}

function mapChoice(item: typeof WireTag.Type) {
  return { gid: item.gid, name: item.name?.trim() || item.gid, color: item.color ?? null };
}

function isIdField(field: typeof WireCustomField.Type) {
  if (field.representation_type === "custom_id" || field.id_prefix) return true;
  // Some workspaces store an ID like MI-507 in a field named MI without ID metadata.
  const prefix = /^([a-z][a-z0-9]{1,15})-[a-z0-9]*\d+$/i.exec(
    field.display_value?.trim() ?? "",
  )?.[1];
  return Boolean(prefix && prefix.toUpperCase() === field.name?.trim().toUpperCase());
}

function mapWireTask(raw: typeof WireTask.Type): AsanaTaskSummary {
  const projects = (raw.projects ?? []).map(mapProject);
  const memberships = (raw.memberships ?? []).flatMap((membership) => {
    if (!membership.project) return [];
    const sectionName = membership.section?.name?.trim() || null;
    return [
      {
        project: mapProject(membership.project),
        section:
          membership.section && sectionName && sectionName !== "(no section)"
            ? { gid: membership.section.gid, name: sectionName }
            : null,
      },
    ];
  });
  const tags = (raw.tags ?? []).map(mapChoice);
  const ids = (raw.custom_fields ?? []).flatMap((field) => {
    const value = field.display_value?.trim();
    return value && field.enabled !== false && isIdField(field) ? [value] : [];
  });
  const titleId = raw.name?.trim().split(/[\s:]/, 1)[0]?.toUpperCase();
  const id =
    ids.find((value) => value.toUpperCase() === titleId) ?? (ids.length === 1 ? ids[0] : null);
  const status = raw.custom_fields?.find(
    (field) =>
      field.enabled !== false &&
      field.name?.trim().toLowerCase() === "status" &&
      (field.enum_value || field.display_value?.trim()),
  );
  const assigneeSectionName = raw.assignee_section?.name?.trim() || null;
  return {
    gid: raw.gid,
    name: raw.name?.trim() || "(Untitled task)",
    customId: raw.custom_id?.trim() || id || null,
    completed: raw.completed === true,
    dueOn: raw.due_on ?? null,
    dueAt: raw.due_at ?? null,
    modifiedAt: raw.modified_at ?? null,
    permalinkUrl: raw.permalink_url?.trim() || `https://app.asana.com/0/0/${raw.gid}`,
    notes: raw.notes ?? "",
    assigneeSectionName:
      assigneeSectionName && assigneeSectionName !== "(no section)" ? assigneeSectionName : null,
    status: status?.enum_value
      ? mapChoice(status.enum_value)
      : status?.display_value
        ? { gid: status.gid, name: status.display_value.trim(), color: null }
        : undefined,
    projects,
    memberships,
    tags,
    numSubtasks: raw.num_subtasks ?? 0,
  };
}

function mapWireStory(raw: typeof WireStory.Type): AsanaComment {
  return {
    gid: raw.gid,
    text: raw.text ?? "",
    htmlText: raw.html_text?.trim() || undefined,
    createdAt: raw.created_at ?? "",
    authorName: raw.created_by?.name?.trim() || "Unknown",
    authorPhotoUrl: raw.created_by?.photo?.image_60x60 ?? undefined,
    resourceSubtype: raw.resource_subtype ?? raw.type ?? "comment_added",
  };
}

function mapWireSubtask(raw: typeof WireSubtask.Type): AsanaSubtask {
  return {
    gid: raw.gid,
    name: raw.name?.trim() || "(Untitled subtask)",
    completed: raw.completed === true,
    dueOn: raw.due_on ?? null,
    assigneeName: raw.assignee?.name?.trim() || null,
  };
}

function resolveSelectedWorkspaceGid(
  configured: string | null,
  workspaces: ReadonlyArray<AsanaWorkspace>,
): string | null {
  if (configured !== null && workspaces.some((workspace) => workspace.gid === configured)) {
    return configured;
  }
  return workspaces[0]?.gid ?? configured;
}

export class AsanaService extends Context.Service<
  AsanaService,
  {
    readonly status: Effect.Effect<AsanaConnectionStatus, AsanaServiceError>;
    readonly connect: (
      input: AsanaConnectInput,
    ) => Effect.Effect<AsanaConnectionStatus, AsanaServiceError>;
    readonly setConfig: (
      input: AsanaSetConfigInput,
    ) => Effect.Effect<AsanaConnectionStatus, AsanaServiceError>;
    readonly myTasks: (
      input: AsanaMyTasksInput,
    ) => Effect.Effect<AsanaMyTasksResult, AsanaServiceError>;
    readonly taskDetail: (
      input: AsanaTaskDetailInput,
    ) => Effect.Effect<AsanaTaskDetail, AsanaServiceError>;
    readonly postComment: (
      input: AsanaPostCommentInput,
    ) => Effect.Effect<AsanaPostCommentResult, AsanaServiceError>;
  }
>()("t3/asana/AsanaService") {}

interface ResolvedCredential {
  readonly token: string;
  readonly source: AsanaConnectionSource;
}

function resolveAsanaApiBase(configured: string | undefined): string {
  const trimmed = configured?.trim();
  if (!trimmed) return ASANA_API_BASE;
  const parsed = URL.parse(trimmed);
  if (parsed === null) return ASANA_API_BASE;
  const isLoopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
    return ASANA_API_BASE;
  }
  return trimmed.replace(/\/+$/, "");
}

const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const processEnv = yield* HostProcess.Environment;
  const writeLock = yield* Semaphore.make(1);

  const apiBase = resolveAsanaApiBase(processEnv["ASANA_API_BASE_URL"]);
  const configPath = path.join(serverConfig.stateDir, ASANA_CONFIG_FILENAME);

  const readConfig = Effect.fn("AsanaService.readConfig")(function* () {
    const exists = yield* fs.exists(configPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return EMPTY_CONFIG;
    const raw = yield* fs.readFileString(configPath).pipe(Effect.orElseSucceed(() => ""));
    return Option.getOrElse(decodeStoredConfig(raw), () => EMPTY_CONFIG);
  });

  const writeConfig = Effect.fn("AsanaService.writeConfig")(function* (
    next: StoredAsanaConfigValue,
  ) {
    yield* fs
      .makeDirectory(serverConfig.stateDir, { recursive: true })
      .pipe(
        Effect.mapError((cause) =>
          fail(
            "writeConfig",
            "failed",
            "Could not create server state directory for Asana config.",
            cause,
          ),
        ),
      );
    yield* fs
      .writeFileString(configPath, encodeStoredConfig(next))
      .pipe(
        Effect.mapError((cause) =>
          fail("writeConfig", "failed", "Could not save Asana settings.", cause),
        ),
      );
  });

  const resolveCredential = Effect.fn("AsanaService.resolveCredential")(function* (
    operation: string,
  ): Effect.fn.Return<ResolvedCredential | null, AsanaServiceError> {
    const stored = yield* secrets
      .get(ASANA_SECRET_NAME)
      .pipe(
        Effect.mapError((cause) =>
          fail(operation, "failed", "Could not read the stored Asana access token.", cause),
        ),
      );
    if (Option.isSome(stored)) {
      const token = decoder.decode(stored.value).trim();
      if (token.length > 0) {
        return { token, source: "secret" };
      }
    }
    const envToken = (processEnv["ASANA_ACCESS_TOKEN"] ?? processEnv["ASANA_PAT"] ?? "").trim();
    if (envToken.length > 0) {
      return { token: envToken, source: "env" };
    }
    return null;
  });

  const refusal = Effect.fn("AsanaService.refusal")(function* (
    operation: string,
    response: HttpClientResponse.HttpClientResponse,
  ): Effect.fn.Return<never, AsanaServiceError> {
    const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    const said = Option.match(decodeAsanaErrorBody(body), {
      onNone: () => undefined,
      onSome: (parsed) =>
        parsed.errors
          ?.map((entry) => entry.message?.trim())
          .find((message): message is string => Boolean(message && message.length > 0)),
    });
    if (response.status === 401 || response.status === 403) {
      return yield* fail(
        operation,
        "unauthorized",
        said ?? "Asana rejected the access token. Check your Personal Access Token.",
      );
    }
    if (response.status === 404) {
      return yield* fail(operation, "not-found", said ?? "That Asana resource was not found.");
    }
    if (response.status === 429) {
      return yield* fail(
        operation,
        "rate-limited",
        said ?? "Asana rate limit reached. Try again shortly.",
      );
    }
    return yield* fail(operation, "failed", said ?? `Asana returned HTTP ${response.status}.`);
  });

  const send = Effect.fn("AsanaService.send")(function* <S extends Schema.Top>(
    operation: string,
    schema: S,
    request: {
      readonly method: "GET" | "POST";
      readonly path: string;
      readonly query?: Readonly<Record<string, string | number | undefined>>;
      readonly body?: unknown;
      readonly token?: string;
    },
  ): Effect.fn.Return<S["Type"], AsanaServiceError, S["DecodingServices"]> {
    yield* Effect.annotateCurrentSpan({ "asana.operation": operation });
    let token = request.token;
    if (token === undefined) {
      const credential = yield* resolveCredential(operation);
      if (credential === null) {
        return yield* fail(
          operation,
          "unconfigured",
          "Asana is not connected. Add an Asana Personal Access Token in Settings or on the Asana page.",
        );
      }
      token = credential.token;
    }
    const base = HttpClientRequest.make(request.method)(`${apiBase}${request.path}`, {
      urlParams: Object.entries(request.query ?? {}).flatMap(([key, value]) =>
        value === undefined ? [] : [[key, String(value)] as const],
      ),
    }).pipe(HttpClientRequest.acceptJson, HttpClientRequest.bearerToken(token));

    const unreachable = (cause: unknown) =>
      fail(operation, "failed", "Asana could not be reached.", cause);

    return yield* Effect.gen(function* () {
      const response = yield* httpClient
        .execute(
          request.body === undefined
            ? base
            : base.pipe(HttpClientRequest.bodyJsonUnsafe(request.body)),
        )
        .pipe(Effect.mapError(unreachable));
      if (response.status < 200 || response.status >= 300) {
        return yield* refusal(operation, response);
      }
      return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.mapError((cause) =>
          fail(operation, "failed", "Asana returned an unexpected response body.", cause),
        ),
      );
    }).pipe(
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError((error) => (Cause.isTimeoutError(error) ? unreachable(error) : error)),
    );
  });

  const fetchViewer = Effect.fn("AsanaService.fetchViewer")(function* (
    operation: string,
    token: string,
  ): Effect.fn.Return<
    { readonly user: AsanaUser; readonly workspaces: ReadonlyArray<AsanaWorkspace> },
    AsanaServiceError
  > {
    const response = yield* send(operation, WireUserMeResponse, {
      method: "GET",
      path: "/users/me",
      query: { opt_fields: "gid,name,email,photo.image_60x60,workspaces.gid,workspaces.name" },
      token,
    });
    const user: AsanaUser = {
      gid: response.data.gid,
      name: response.data.name?.trim() || "Asana user",
      email: response.data.email?.trim() || null,
      photoUrl: response.data.photo?.image_60x60 ?? undefined,
    };
    const workspaces: ReadonlyArray<AsanaWorkspace> = (response.data.workspaces ?? []).map(
      (workspace) => ({
        gid: workspace.gid,
        name: workspace.name?.trim() || workspace.gid,
      }),
    );
    return { user, workspaces };
  });

  const loadStatus = Effect.fn("AsanaService.loadStatus")(function* (): Effect.fn.Return<
    AsanaConnectionStatus,
    AsanaServiceError
  > {
    const config = yield* readConfig();
    const credential = yield* resolveCredential("status");
    if (credential === null) {
      return {
        connected: false,
        source: null,
        user: null,
        workspaces: [],
        selectedWorkspaceGid: config.selectedWorkspaceGid,
        detail: null,
        projectMappings: config.projectMappings,
      };
    }
    return yield* fetchViewer("status", credential.token).pipe(
      Effect.map(({ user, workspaces }): AsanaConnectionStatus => ({
        connected: true,
        source: credential.source,
        user,
        workspaces,
        selectedWorkspaceGid: resolveSelectedWorkspaceGid(config.selectedWorkspaceGid, workspaces),
        detail: null,
        projectMappings: config.projectMappings,
      })),
      Effect.catch((error) =>
        Effect.succeed<AsanaConnectionStatus>({
          connected: true,
          source: credential.source,
          user: null,
          workspaces: [],
          selectedWorkspaceGid: config.selectedWorkspaceGid,
          detail: error.detail,
          projectMappings: config.projectMappings,
        }),
      ),
    );
  });

  const connect: AsanaService["Service"]["connect"] = Effect.fn("AsanaService.connect")(
    function* (input) {
      return yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          if (input.token === null) {
            yield* secrets
              .remove(ASANA_SECRET_NAME)
              .pipe(
                Effect.mapError((cause) =>
                  fail(
                    "connect",
                    "failed",
                    "Could not remove the stored Asana access token.",
                    cause,
                  ),
                ),
              );
            return yield* loadStatus();
          }

          const token = input.token.trim();
          const { user, workspaces } = yield* fetchViewer("connect", token);
          yield* secrets
            .set(ASANA_SECRET_NAME, encoder.encode(token))
            .pipe(
              Effect.mapError((cause) =>
                fail("connect", "failed", "Could not save the Asana access token.", cause),
              ),
            );
          const currentConfig = yield* readConfig();
          const requestedWorkspaceGid =
            input.workspaceGid === undefined
              ? currentConfig.selectedWorkspaceGid
              : input.workspaceGid;
          const nextWorkspaceGid = resolveSelectedWorkspaceGid(requestedWorkspaceGid, workspaces);
          const nextConfig: StoredAsanaConfigValue = {
            ...currentConfig,
            selectedWorkspaceGid: nextWorkspaceGid,
          };
          yield* writeConfig(nextConfig);
          return {
            connected: true,
            source: "secret",
            user,
            workspaces,
            selectedWorkspaceGid: nextWorkspaceGid,
            detail: null,
            projectMappings: nextConfig.projectMappings,
          } satisfies AsanaConnectionStatus;
        }),
      );
    },
  );

  const setConfig: AsanaService["Service"]["setConfig"] = Effect.fn("AsanaService.setConfig")(
    function* (input) {
      return yield* writeLock.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* readConfig();
          const nextMappings: Record<string, ProjectId> = { ...current.projectMappings };
          if (input.projectMappings !== undefined) {
            for (const [asanaProjectGid, projectId] of Object.entries(input.projectMappings)) {
              if (projectId === null) {
                delete nextMappings[asanaProjectGid];
              } else {
                nextMappings[asanaProjectGid] = projectId;
              }
            }
          }
          const nextConfig: StoredAsanaConfigValue = {
            selectedWorkspaceGid:
              input.workspaceGid === undefined ? current.selectedWorkspaceGid : input.workspaceGid,
            projectMappings: nextMappings,
          };
          yield* writeConfig(nextConfig);
          return yield* loadStatus();
        }),
      );
    },
  );

  const myTasks: AsanaService["Service"]["myTasks"] = Effect.fn("AsanaService.myTasks")(
    function* (input) {
      const now = yield* DateTime.now;
      const fetchedAt = DateTime.formatIso(now);
      const connection = yield* loadStatus();
      if (!connection.connected || connection.user === null) {
        return { connection, tasks: [], fetchedAt } satisfies AsanaMyTasksResult;
      }

      const workspaceGid =
        input.workspaceGid ?? connection.selectedWorkspaceGid ?? connection.workspaces[0]?.gid;
      if (!workspaceGid) {
        return { connection, tasks: [], fetchedAt } satisfies AsanaMyTasksResult;
      }

      const completedSince =
        input.includeCompleted === true
          ? DateTime.formatIso(DateTime.subtract(now, { days: RECENT_COMPLETED_WINDOW_DAYS }))
          : "now";

      const tasks: Array<AsanaTaskSummary> = [];
      let offset: string | undefined;
      for (let page = 0; page < MAX_TASK_PAGES; page += 1) {
        const response = yield* send("myTasks", WireTasksPageResponse, {
          method: "GET",
          path: "/tasks",
          query: {
            assignee: "me",
            workspace: workspaceGid,
            completed_since: completedSince,
            limit: TASKS_PAGE_LIMIT,
            opt_fields: TASK_OPT_FIELDS,
            ...(offset === undefined ? {} : { offset }),
          },
        });
        for (const rawTask of response.data) {
          tasks.push(mapWireTask(rawTask));
        }
        const nextOffset = response.next_page?.offset?.trim();
        if (!nextOffset) break;
        offset = nextOffset;
      }

      return {
        connection: {
          ...connection,
          selectedWorkspaceGid: workspaceGid,
        },
        tasks,
        fetchedAt,
      } satisfies AsanaMyTasksResult;
    },
  );

  const fetchComments = Effect.fn("AsanaService.fetchComments")(function* (encodedGid: string) {
    const comments: AsanaComment[] = [];
    let offset: string | undefined;
    do {
      const page = yield* send("taskDetail.stories", WireStoriesResponse, {
        method: "GET",
        path: `/tasks/${encodedGid}/stories`,
        query: { limit: 100, opt_fields: STORY_OPT_FIELDS, offset },
      });
      for (const story of page.data) {
        if (
          (story.type === "comment" || story.resource_subtype === "comment_added") &&
          (story.text?.trim() || story.html_text?.trim())
        ) {
          comments.push(mapWireStory(story));
        }
      }
      offset = page.next_page?.offset?.trim();
    } while (offset);
    return comments;
  });

  const taskDetail: AsanaService["Service"]["taskDetail"] = Effect.fn("AsanaService.taskDetail")(
    function* (input) {
      const encodedGid = encodeURIComponent(input.taskGid);
      const { taskResponse, comments, subtasksResponse } = yield* Effect.all(
        {
          taskResponse: send("taskDetail.task", WireTaskResponse, {
            method: "GET",
            path: `/tasks/${encodedGid}`,
            query: { opt_fields: DETAIL_OPT_FIELDS },
          }),
          comments: fetchComments(encodedGid),
          subtasksResponse: send("taskDetail.subtasks", WireSubtasksResponse, {
            method: "GET",
            path: `/tasks/${encodedGid}/subtasks`,
            query: { limit: 100, opt_fields: SUBTASK_OPT_FIELDS },
          }),
        },
        { concurrency: 3 },
      );

      const raw = taskResponse.data;
      const dependencies = raw.dependencies ?? [];
      const namedDependencies = dependencies.some((ref) => !ref.name)
        ? yield* send(
            "taskDetail.dependencies",
            Schema.Struct({ data: Schema.Array(WireNamedRef) }),
            {
              method: "GET",
              path: `/tasks/${encodedGid}/dependencies`,
              query: { opt_fields: "gid,name", limit: 100 },
            },
          ).pipe(
            Effect.map((result) => result.data),
            Effect.orElseSucceed(() => []),
          )
        : [];

      return {
        task: mapWireTask(raw),
        htmlNotes: raw.html_notes?.trim() || undefined,
        assignee: raw.assignee
          ? {
              name: raw.assignee.name?.trim() || "Unknown",
              photoUrl: raw.assignee.photo?.image_60x60 ?? undefined,
            }
          : null,
        dependencies: dependencies.map((ref) => ({
          gid: ref.gid,
          name:
            ref.name || namedDependencies.find((item) => item.gid === ref.gid)?.name || undefined,
        })),
        customFields: (raw.custom_fields ?? [])
          .filter((field) => field.enabled !== false)
          .map((field) => ({
            gid: field.gid,
            name: field.name?.trim() || field.gid,
            displayValue: field.display_value?.trim() || null,
            isId: isIdField(field),
            selections: (field.enum_value
              ? [field.enum_value]
              : (field.multi_enum_values ?? [])
            ).map(mapChoice),
          })),
        comments,
        subtasks: subtasksResponse.data.map(mapWireSubtask),
      } satisfies AsanaTaskDetail;
    },
  );

  const postComment: AsanaService["Service"]["postComment"] = Effect.fn("AsanaService.postComment")(
    function* (input) {
      const encodedGid = encodeURIComponent(input.taskGid);
      const response = yield* send("postComment", WireStoryResponse, {
        method: "POST",
        path: `/tasks/${encodedGid}/stories`,
        query: { opt_fields: STORY_OPT_FIELDS },
        body: { data: { text: input.text } },
      });
      return {
        comment: mapWireStory(response.data),
      } satisfies AsanaPostCommentResult;
    },
  );

  return AsanaService.of({
    status: loadStatus(),
    connect,
    setConfig,
    myTasks,
    taskDetail,
    postComment,
  });
});

export const layer = Layer.effect(AsanaService, make);
