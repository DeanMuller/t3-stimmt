import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import {
  AsanaServiceError,
  type AsanaComment,
  type AsanaConnectInput,
  type AsanaConnectionSource,
  type AsanaConnectionStatus,
  type AsanaErrorReason,
  type AsanaMyTasksInput,
  type AsanaMyTasksResult,
  type AsanaPostCommentInput,
  type AsanaPostCommentResult,
  type AsanaProjectRef,
  type AsanaWorkspaceSelection,
  type AsanaSearchUsersInput,
  type AsanaSetConfigInput,
  type AsanaSubtask,
  type AsanaTaskDetail,
  type AsanaTaskDetailInput,
  type AsanaTaskSummary,
  type AsanaUser,
  type AsanaWorkspace,
} from "@t3tools/contracts/asana";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";

const ASANA_API_BASE = "https://app.asana.com/api/1.0";
const ASANA_SECRET_NAME = "asana-access-token";
const ASANA_CONFIG_FILENAME = "asana-config.json";
const REQUEST_TIMEOUT = "30 seconds";
const TASKS_PAGE_LIMIT = 100;
const MAX_STORY_PAGES = 5;
const STORIES_PAGE_LIMIT = 100;
const MAX_COMMENTS = 500;
const RECENT_COMPLETED_WINDOW_DAYS = 14;
const CREDENTIAL_CACHE_TTL_MS = 60_000;
const VIEWER_CACHE_TTL_MS = 5 * 60_000;
const MY_TASKS_CACHE_TTL_MS = 30_000;
const TASK_DETAIL_CACHE_TTL_MS = 45_000;
const MAX_VIEWER_CACHE_ENTRIES = 4;
const MAX_MY_TASKS_CACHE_ENTRIES = 10;
const MAX_TASK_DETAIL_CACHE_ENTRIES = 64;
const MAX_SUBTASK_HINT_ENTRIES = 500;

const TASK_OPT_FIELDS = [
  "gid",
  "name",
  "custom_id",
  "custom_fields.name",
  "custom_fields.id_prefix",
  "custom_fields.representation_type",
  "custom_fields.display_value",
  "custom_fields.enabled",
  "completed",
  "due_on",
  "modified_at",
  "permalink_url",
  "notes",
  "assignee_section.name",
  "projects.gid",
  "projects.name",
  "memberships.project.gid",
  "memberships.section.gid",
  "memberships.section.name",
  "tags.gid",
  "tags.name",
  "num_subtasks",
].join(",");

const DETAIL_OPT_FIELDS = [
  TASK_OPT_FIELDS,
  "due_at",
  "html_notes",
  "assignee.name",
  "assignee.photo.image_60x60",
  "dependencies.gid",
  "dependencies.name",
  "projects.color",
  "memberships.project.name",
  "memberships.project.color",
  "tags.color",
  "custom_fields.enum_value.name",
  "custom_fields.enum_value.color",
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

const WireUser = Schema.Struct({
  ...WirePerson.fields,
  gid: Schema.String,
  email: Schema.optional(Schema.NullOr(Schema.String)),
});
const WireUsersResponse = Schema.Struct({ data: Schema.Array(WireUser) });
const WireUserMeResponse = Schema.Struct({
  data: Schema.Struct({
    ...WireUser.fields,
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

const WireProjectsPageResponse = Schema.Struct({
  data: Schema.Array(WireNamedRef),
  next_page: WireTasksPageResponse.fields.next_page,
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
const WireAddFollowersResponse = Schema.Struct({ data: Schema.Unknown });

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

function mapUser(raw: typeof WireUser.Type): AsanaUser {
  return {
    gid: raw.gid,
    name: raw.name?.trim() || raw.email?.trim() || "Asana user",
    email: raw.email?.trim() || null,
    photoUrl: raw.photo?.image_60x60 ?? undefined,
  };
}

function escapeXml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function commentData({ text, mentions }: AsanaPostCommentInput) {
  if (!mentions?.length) return { text: text.trim() };
  let html = "";
  let cursor = 0;
  for (const { start, name, userGid } of mentions) {
    const label = `@${name}`;
    if (start < cursor || !text.startsWith(label, start)) return null;
    html += escapeXml(text.slice(cursor, start));
    html += `<a data-asana-gid="${escapeXml(userGid)}"/>`;
    cursor = start + label.length;
  }
  html += escapeXml(text.slice(cursor));
  return { html_text: `<body>${html.trim()}</body>` };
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

const ID_FIELD_VALUE_PATTERN = /^([a-z][a-z0-9]{1,15})-[a-z0-9]*\d+$/i;

function isIdField(field: typeof WireCustomField.Type) {
  if (field.representation_type === "custom_id" || field.id_prefix) return true;
  // Some workspaces store an ID like MI-507 in a field named MI without ID metadata.
  const prefix = ID_FIELD_VALUE_PATTERN.exec(field.display_value?.trim() ?? "")?.[1];
  return Boolean(prefix && prefix.toUpperCase() === field.name?.trim().toUpperCase());
}

function mapWireTask(raw: typeof WireTask.Type): AsanaTaskSummary {
  const rawProjects = raw.projects ?? [];
  const projects = rawProjects.map(mapProject);
  let projectByGid: Map<string, (typeof projects)[number]> | undefined;
  if (projects.length > 0 && (raw.memberships?.length ?? 0) > 0) {
    projectByGid = new Map();
    for (const project of projects) {
      projectByGid.set(project.gid, project);
    }
  }
  const memberships: Array<AsanaTaskSummary["memberships"][number]> = [];
  if (raw.memberships) {
    for (const membership of raw.memberships) {
      if (!membership.project) continue;
      const sectionName = membership.section?.name?.trim() || null;
      const fallbackProject = projectByGid?.get(membership.project.gid);
      const project =
        membership.project.name || !fallbackProject
          ? mapProject(membership.project)
          : {
              gid: membership.project.gid,
              name: fallbackProject.name,
              color: membership.project.color ?? fallbackProject.color,
            };
      memberships.push({
        project,
        section:
          membership.section && sectionName && sectionName !== "(no section)"
            ? { gid: membership.section.gid, name: sectionName }
            : null,
      });
    }
  }
  const tags = (raw.tags ?? []).map(mapChoice);
  let customId = raw.custom_id?.trim() || null;
  if (customId === null && raw.custom_fields && raw.custom_fields.length > 0) {
    let singleId: string | null = null;
    let idCount = 0;
    let titleId: string | undefined;
    for (const field of raw.custom_fields) {
      const value = field.display_value?.trim();
      if (!value || field.enabled === false || !isIdField(field)) continue;
      if (titleId === undefined) {
        titleId = raw.name?.trim().split(/[\s:]/, 1)[0]?.toUpperCase() ?? "";
      }
      if (titleId.length > 0 && value.toUpperCase() === titleId) {
        customId = value;
        break;
      }
      idCount += 1;
      if (idCount === 1) {
        singleId = value;
      } else {
        singleId = null;
      }
    }
    if (customId === null) {
      customId = singleId;
    }
  }
  const status = raw.custom_fields
    ?.find(
      (field) =>
        field.enabled !== false &&
        /^(?:task )?status$/i.test(field.name?.trim() ?? "") &&
        field.display_value?.trim(),
    )
    ?.display_value?.trim();
  const assigneeSectionName = raw.assignee_section?.name?.trim() || null;
  return {
    gid: raw.gid,
    name: raw.name?.trim() || "(Untitled task)",
    customId,
    status,
    completed: raw.completed === true,
    dueOn: raw.due_on ?? null,
    dueAt: raw.due_at ?? null,
    modifiedAt: raw.modified_at ?? null,
    permalinkUrl: raw.permalink_url?.trim() || `https://app.asana.com/0/0/${raw.gid}`,
    notes: raw.notes ?? "",
    assigneeSectionName:
      assigneeSectionName && assigneeSectionName !== "(no section)" ? assigneeSectionName : null,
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
    readonly connectionChanges: Stream.Stream<number>;
    readonly connect: (
      input: AsanaConnectInput,
    ) => Effect.Effect<AsanaConnectionStatus, AsanaServiceError>;
    readonly setConfig: (
      input: AsanaSetConfigInput,
    ) => Effect.Effect<AsanaConnectionStatus, AsanaServiceError>;
    readonly verifyWorkspace: (
      input: AsanaWorkspaceSelection,
    ) => Effect.Effect<void, AsanaServiceError>;
    readonly workspaceProjects: (
      input: AsanaWorkspaceSelection,
    ) => Effect.Effect<ReadonlyArray<AsanaProjectRef>, AsanaServiceError>;
    readonly myTasks: (
      input: AsanaMyTasksInput,
    ) => Effect.Effect<AsanaMyTasksResult, AsanaServiceError>;
    readonly taskDetail: (
      input: AsanaTaskDetailInput,
    ) => Effect.Effect<AsanaTaskDetail, AsanaServiceError>;
    readonly searchUsers: (
      input: AsanaSearchUsersInput,
    ) => Effect.Effect<ReadonlyArray<AsanaUser>, AsanaServiceError>;
    readonly postComment: (
      input: AsanaPostCommentInput,
    ) => Effect.Effect<AsanaPostCommentResult, AsanaServiceError>;
  }
>()("t3/asana/AsanaService") {}

interface ResolvedCredential {
  readonly token: string;
  readonly source: AsanaConnectionSource;
}

interface ViewerData {
  readonly user: AsanaUser;
  readonly workspaces: ReadonlyArray<AsanaWorkspace>;
}

interface SharedFlight<V, E> {
  readonly deferred: Deferred.Deferred<V, E>;
  waiters: number;
  fiber: Fiber.Fiber<void, never> | undefined;
}

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

// Coalesces concurrent requests per key and retains successful answers for ttlMs with LRU bounds.
function createSingleFlightTtlCache<V, E>(options: {
  readonly ttlMs: number;
  readonly maxEntries: number;
}) {
  const entries = new Map<string, { readonly value: V; readonly storedAtMs: number }>();
  const inFlight = new Map<string, SharedFlight<V, E>>();
  let generation = 0;

  const getFresh = Effect.fnUntraced(function* (key: string) {
    const entry = entries.get(key);
    if (entry === undefined) return Option.none<V>();
    const now = yield* Clock.currentTimeMillis;
    if (now - entry.storedAtMs >= options.ttlMs) {
      entries.delete(key);
      return Option.none<V>();
    }
    entries.delete(key);
    entries.set(key, entry);
    return Option.some(entry.value);
  });

  const set = Effect.fnUntraced(function* (key: string, value: V) {
    const now = yield* Clock.currentTimeMillis;
    setBoundedMapEntry(entries, key, { value, storedAtMs: now }, options.maxEntries);
  });

  const getOrLoad = Effect.fnUntraced(function* (
    key: string,
    load: () => Effect.Effect<V, E>,
    forceRefresh = false,
  ): Effect.fn.Return<V, E> {
    if (!forceRefresh) {
      const cached = yield* getFresh(key);
      if (Option.isSome(cached)) return cached.value;
    }

    const flightKey = forceRefresh ? `refresh:${key}` : key;
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        let flight = inFlight.get(flightKey);
        if (flight === undefined) {
          const startedGeneration = generation;
          const deferred = yield* Deferred.make<V, E>();
          const created: SharedFlight<V, E> = { deferred, waiters: 0, fiber: undefined };
          inFlight.set(flightKey, created);
          flight = created;
          const fiber = yield* load().pipe(
            Effect.interruptible,
            Effect.tap((value) =>
              startedGeneration === generation ? set(key, value) : Effect.void,
            ),
            Effect.onExit((exit) =>
              Effect.sync(() => {
                if (inFlight.get(flightKey) === created) {
                  inFlight.delete(flightKey);
                }
              }).pipe(Effect.andThen(Deferred.done(deferred, exit))),
            ),
            Effect.ignoreCause,
            Effect.forkDetach({ startImmediately: true }),
          );
          created.fiber = fiber;
        }
        const activeFlight = flight;
        activeFlight.waiters += 1;
        return yield* restore(Deferred.await(activeFlight.deferred)).pipe(
          Effect.onInterrupt(() => {
            activeFlight.waiters -= 1;
            if (activeFlight.waiters > 0) return Effect.void;
            if (inFlight.get(flightKey) === activeFlight) {
              inFlight.delete(flightKey);
            }
            return activeFlight.fiber === undefined
              ? Effect.void
              : Fiber.interrupt(activeFlight.fiber);
          }),
        );
      }),
    );
  });

  return {
    getFresh,
    set,
    getOrLoad,
    delete: (key: string) => {
      generation += 1;
      entries.delete(key);
      inFlight.delete(key);
      inFlight.delete(`refresh:${key}`);
    },
    clear: () => {
      generation += 1;
      entries.clear();
      inFlight.clear();
    },
  };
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
  const connectionVersion = yield* SubscriptionRef.make(0);
  const connectionChanged = SubscriptionRef.update(connectionVersion, (version) => version + 1);

  const apiBase = resolveAsanaApiBase(processEnv["ASANA_API_BASE_URL"]);
  const configPath = path.join(serverConfig.stateDir, ASANA_CONFIG_FILENAME);

  let cachedConfig: StoredAsanaConfigValue | null = null;
  let cachedCredential: {
    readonly value: ResolvedCredential | null;
    readonly loadedAtMs: number;
  } | null = null;

  const viewerCache = createSingleFlightTtlCache<ViewerData, AsanaServiceError>({
    ttlMs: VIEWER_CACHE_TTL_MS,
    maxEntries: MAX_VIEWER_CACHE_ENTRIES,
  });
  const myTasksCache = createSingleFlightTtlCache<AsanaMyTasksResult, AsanaServiceError>({
    ttlMs: MY_TASKS_CACHE_TTL_MS,
    maxEntries: MAX_MY_TASKS_CACHE_ENTRIES,
  });
  const taskDetailCache = createSingleFlightTtlCache<AsanaTaskDetail, AsanaServiceError>({
    ttlMs: TASK_DETAIL_CACHE_TTL_MS,
    maxEntries: MAX_TASK_DETAIL_CACHE_ENTRIES,
  });
  const knownSubtaskCounts = new Map<string, number>();

  const invalidateAllCaches = () => {
    cachedCredential = null;
    viewerCache.clear();
    myTasksCache.clear();
    taskDetailCache.clear();
    knownSubtaskCounts.clear();
  };

  const readConfig = Effect.fn("AsanaService.readConfig")(function* () {
    if (cachedConfig !== null) return cachedConfig;
    const exists = yield* fs.exists(configPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      cachedConfig = EMPTY_CONFIG;
      return EMPTY_CONFIG;
    }
    const raw = yield* fs.readFileString(configPath).pipe(Effect.orElseSucceed(() => ""));
    const parsed = Option.getOrElse(decodeStoredConfig(raw), () => EMPTY_CONFIG);
    cachedConfig = parsed;
    return parsed;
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
    cachedConfig = next;
  });

  const resolveCredential = Effect.fn("AsanaService.resolveCredential")(function* (
    operation: string,
  ): Effect.fn.Return<ResolvedCredential | null, AsanaServiceError> {
    const now = yield* Clock.currentTimeMillis;
    if (cachedCredential !== null && now - cachedCredential.loadedAtMs < CREDENTIAL_CACHE_TTL_MS) {
      return cachedCredential.value;
    }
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
        const value: ResolvedCredential = { token, source: "secret" };
        cachedCredential = { value, loadedAtMs: now };
        return value;
      }
    }
    const envToken = (processEnv["ASANA_ACCESS_TOKEN"] ?? processEnv["ASANA_PAT"] ?? "").trim();
    if (envToken.length > 0) {
      const value: ResolvedCredential = { token: envToken, source: "env" };
      cachedCredential = { value, loadedAtMs: now };
      return value;
    }
    cachedCredential = { value: null, loadedAtMs: now };
    return null;
  });

  const requireToken = Effect.fnUntraced(function* (
    operation: string,
  ): Effect.fn.Return<string, AsanaServiceError> {
    const credential = yield* resolveCredential(operation);
    if (credential === null) {
      return yield* fail(
        operation,
        "unconfigured",
        "Asana is not connected. Add an Asana Personal Access Token in Settings or on the Asana page.",
      );
    }
    return credential.token;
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
      cachedCredential = null;
      viewerCache.clear();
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
    const token = request.token ?? (yield* requireToken(operation));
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
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.mapError(unreachable),
        );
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

  const fetchViewerUncached = Effect.fn("AsanaService.fetchViewer")(function* (
    operation: string,
    token: string,
  ): Effect.fn.Return<ViewerData, AsanaServiceError> {
    const response = yield* send(operation, WireUserMeResponse, {
      method: "GET",
      path: "/users/me",
      query: { opt_fields: "gid,name,email,photo.image_60x60,workspaces.gid,workspaces.name" },
      token,
    });
    const user = mapUser(response.data);
    const workspaces: ReadonlyArray<AsanaWorkspace> = (response.data.workspaces ?? []).map(
      (workspace) => ({
        gid: workspace.gid,
        name: workspace.name?.trim() || workspace.gid,
      }),
    );
    return { user, workspaces };
  });

  const getViewer = Effect.fnUntraced(function* (
    operation: string,
    token: string,
    forceRefresh = false,
  ): Effect.fn.Return<ViewerData, AsanaServiceError> {
    return yield* viewerCache.getOrLoad(
      token,
      () => fetchViewerUncached(operation, token),
      forceRefresh,
    );
  });

  const buildConnectionStatus = (
    credential: ResolvedCredential,
    config: StoredAsanaConfigValue,
    viewer: ViewerData,
    workspaceOverride?: string,
  ): AsanaConnectionStatus => ({
    connected: true,
    source: credential.source,
    user: viewer.user,
    workspaces: viewer.workspaces,
    selectedWorkspaceGid:
      workspaceOverride ??
      resolveSelectedWorkspaceGid(config.selectedWorkspaceGid, viewer.workspaces),
    detail: null,
    projectMappings: config.projectMappings,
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
    return yield* getViewer("status", credential.token).pipe(
      Effect.map((viewer) => buildConnectionStatus(credential, config, viewer)),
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
            invalidateAllCaches();
            yield* connectionChanged;
            return yield* loadStatus();
          }

          const token = input.token.trim();
          const viewer = yield* fetchViewerUncached("connect", token);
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
          const nextWorkspaceGid = resolveSelectedWorkspaceGid(
            requestedWorkspaceGid,
            viewer.workspaces,
          );
          const nextConfig: StoredAsanaConfigValue = {
            ...currentConfig,
            selectedWorkspaceGid: nextWorkspaceGid,
          };
          yield* writeConfig(nextConfig);
          invalidateAllCaches();
          const now = yield* Clock.currentTimeMillis;
          cachedCredential = { value: { token, source: "secret" }, loadedAtMs: now };
          yield* viewerCache.set(token, viewer);
          yield* connectionChanged;
          return {
            connected: true,
            source: "secret",
            user: viewer.user,
            workspaces: viewer.workspaces,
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
          myTasksCache.clear();
          if (current.selectedWorkspaceGid !== nextConfig.selectedWorkspaceGid)
            yield* connectionChanged;
          return yield* loadStatus();
        }),
      );
    },
  );

  const fetchPages = Effect.fnUntraced(function* <A extends { readonly gid: string }>(
    operation: string,
    fetchPage: (offset: string | undefined) => Effect.Effect<
      {
        readonly data: ReadonlyArray<A>;
        readonly next_page?: typeof WireTasksPageResponse.Type.next_page;
      },
      AsanaServiceError
    >,
  ) {
    const rows = new Map<string, A>();
    const seenOffsets = new Set<string>();
    let offset: string | undefined;
    while (true) {
      const response = yield* fetchPage(offset);
      for (const row of response.data) rows.set(row.gid, row);
      const next = response.next_page?.offset?.trim();
      if (!next) return [...rows.values()];
      if (seenOffsets.has(next)) {
        return yield* fail(operation, "failed", "Asana returned a repeated page.");
      }
      seenOffsets.add(next);
      offset = next;
    }
  });

  const workspaceToken = Effect.fn("AsanaService.workspaceToken")(function* ({
    userGid,
    workspaceGid,
  }: AsanaWorkspaceSelection) {
    const token = yield* requireToken("workspace");
    const viewer = yield* getViewer("workspace", token);
    const config = yield* readConfig();
    if (
      viewer.user.gid !== userGid ||
      resolveSelectedWorkspaceGid(config.selectedWorkspaceGid, viewer.workspaces) !==
        workspaceGid ||
      !viewer.workspaces.some((w) => w.gid === workspaceGid)
    ) {
      return yield* fail(
        "workspace",
        "unconfigured",
        "The Asana account or workspace changed. Refresh and try again.",
      );
    }
    return token;
  });

  const workspaceProjects: AsanaService["Service"]["workspaceProjects"] = Effect.fn(
    "AsanaService.workspaceProjects",
  )(function* (input) {
    const { workspaceGid } = input;
    const token = yield* workspaceToken(input);
    const rows = yield* fetchPages("workspaceProjects", (offset) =>
      send("workspaceProjects", WireProjectsPageResponse, {
        method: "GET",
        path: `/workspaces/${encodeURIComponent(workspaceGid)}/projects`,
        query: { archived: "false", opt_fields: "gid,name", limit: 100, offset },
        token,
      }),
    );
    return rows.map(({ gid, name }) => ({ gid, name: name?.trim() || gid }));
  });

  const fetchTaskPages = Effect.fn("AsanaService.fetchTaskPages")(function* (
    token: string,
    workspaceGid: string,
    completedSince: string,
  ): Effect.fn.Return<Array<AsanaTaskSummary>, AsanaServiceError> {
    const rows = yield* fetchPages("myTasks", (offset) =>
      send("myTasks", WireTasksPageResponse, {
        method: "GET",
        path: "/tasks",
        query: {
          assignee: "me",
          workspace: workspaceGid,
          completed_since: completedSince,
          limit: TASKS_PAGE_LIMIT,
          opt_fields: TASK_OPT_FIELDS,
          offset,
        },
        token,
      }),
    );
    return rows.map((row) => {
      const mapped = mapWireTask(row);
      setBoundedMapEntry(
        knownSubtaskCounts,
        mapped.gid,
        mapped.numSubtasks,
        MAX_SUBTASK_HINT_ENTRIES,
      );
      return mapped;
    });
  });

  const myTasks: AsanaService["Service"]["myTasks"] = Effect.fn("AsanaService.myTasks")(
    function* (input) {
      const config = yield* readConfig();
      const credential = yield* resolveCredential("myTasks");
      if (credential === null) {
        const fetchedAt = DateTime.formatIso(yield* DateTime.now);
        return {
          connection: {
            connected: false,
            source: null,
            user: null,
            workspaces: [],
            selectedWorkspaceGid: config.selectedWorkspaceGid,
            detail: null,
            projectMappings: config.projectMappings,
          },
          tasks: [],
          fetchedAt,
        } satisfies AsanaMyTasksResult;
      }

      const includeCompleted = input.includeCompleted === true;
      const forceRefresh = input.forceRefresh === true;
      const cachedViewerOption = yield* viewerCache.getFresh(credential.token);

      // Fast path when viewer is already cached OR when a workspace is configured so viewer + tasks can overlap.
      const speculativeWorkspaceGid =
        input.workspaceGid ??
        (Option.isSome(cachedViewerOption)
          ? (resolveSelectedWorkspaceGid(
              config.selectedWorkspaceGid,
              cachedViewerOption.value.workspaces,
            ) ?? cachedViewerOption.value.workspaces[0]?.gid)
          : config.selectedWorkspaceGid);

      if (speculativeWorkspaceGid) {
        const cacheKey = `${credential.token}\0${speculativeWorkspaceGid}\0${includeCompleted ? "1" : "0"}`;
        return yield* myTasksCache.getOrLoad(
          cacheKey,
          () =>
            Effect.gen(function* () {
              const now = yield* DateTime.now;
              const fetchedAt = DateTime.formatIso(now);
              const completedSince = includeCompleted
                ? DateTime.formatIso(DateTime.subtract(now, { days: RECENT_COMPLETED_WINDOW_DAYS }))
                : "now";

              if (Option.isSome(cachedViewerOption)) {
                const tasks = yield* fetchTaskPages(
                  credential.token,
                  speculativeWorkspaceGid,
                  completedSince,
                );
                return {
                  connection: buildConnectionStatus(
                    credential,
                    config,
                    cachedViewerOption.value,
                    speculativeWorkspaceGid,
                  ),
                  tasks,
                  fetchedAt,
                } satisfies AsanaMyTasksResult;
              }

              // Cold start with a saved workspace: overlap /users/me and /tasks to cut a full RTT.
              const [viewerResult, tasksResult] = yield* Effect.all(
                [
                  Effect.result(getViewer("myTasks", credential.token)),
                  Effect.result(
                    fetchTaskPages(credential.token, speculativeWorkspaceGid, completedSince),
                  ),
                ],
                { concurrency: 2 },
              );

              if (viewerResult._tag === "Failure") {
                return {
                  connection: {
                    connected: true,
                    source: credential.source,
                    user: null,
                    workspaces: [],
                    selectedWorkspaceGid: config.selectedWorkspaceGid,
                    detail: viewerResult.failure.detail,
                    projectMappings: config.projectMappings,
                  },
                  tasks: [],
                  fetchedAt,
                } satisfies AsanaMyTasksResult;
              }

              const viewer = viewerResult.success;
              const resolvedWorkspaceGid =
                input.workspaceGid ??
                resolveSelectedWorkspaceGid(config.selectedWorkspaceGid, viewer.workspaces) ??
                viewer.workspaces[0]?.gid;
              if (!resolvedWorkspaceGid) {
                return {
                  connection: buildConnectionStatus(credential, config, viewer),
                  tasks: [],
                  fetchedAt,
                } satisfies AsanaMyTasksResult;
              }

              const tasks =
                resolvedWorkspaceGid === speculativeWorkspaceGid && tasksResult._tag === "Success"
                  ? tasksResult.success
                  : yield* fetchTaskPages(credential.token, resolvedWorkspaceGid, completedSince);

              return {
                connection: buildConnectionStatus(credential, config, viewer, resolvedWorkspaceGid),
                tasks,
                fetchedAt,
              } satisfies AsanaMyTasksResult;
            }),
          forceRefresh,
        );
      }

      // No saved workspace yet: resolve viewer first to discover default workspace.
      const connection = yield* loadStatus();
      const now = yield* DateTime.now;
      const fetchedAt = DateTime.formatIso(now);
      if (!connection.connected || connection.user === null) {
        return { connection, tasks: [], fetchedAt } satisfies AsanaMyTasksResult;
      }
      const workspaceGid = connection.selectedWorkspaceGid ?? connection.workspaces[0]?.gid;
      if (!workspaceGid) {
        return { connection, tasks: [], fetchedAt } satisfies AsanaMyTasksResult;
      }

      const cacheKey = `${credential.token}\0${workspaceGid}\0${includeCompleted ? "1" : "0"}`;
      return yield* myTasksCache.getOrLoad(
        cacheKey,
        () =>
          Effect.gen(function* () {
            const completedSince = includeCompleted
              ? DateTime.formatIso(DateTime.subtract(now, { days: RECENT_COMPLETED_WINDOW_DAYS }))
              : "now";
            const tasks = yield* fetchTaskPages(credential.token, workspaceGid, completedSince);
            return {
              connection: { ...connection, selectedWorkspaceGid: workspaceGid },
              tasks,
              fetchedAt,
            } satisfies AsanaMyTasksResult;
          }),
        forceRefresh,
      );
    },
  );

  const fetchComments = Effect.fn("AsanaService.fetchComments")(function* (
    encodedGid: string,
    token: string,
  ) {
    const comments: AsanaComment[] = [];
    const seenOffsets = new Set<string>();
    let offset: string | undefined;
    for (let pageIndex = 0; pageIndex < MAX_STORY_PAGES; pageIndex += 1) {
      const page = yield* send("taskDetail.stories", WireStoriesResponse, {
        method: "GET",
        path: `/tasks/${encodedGid}/stories`,
        query: { limit: STORIES_PAGE_LIMIT, opt_fields: STORY_OPT_FIELDS, offset },
        token,
      });
      for (const story of page.data) {
        if (
          (story.type === "comment" || story.resource_subtype === "comment_added") &&
          (story.text?.trim() || story.html_text?.trim())
        ) {
          comments.push(mapWireStory(story));
          if (comments.length >= MAX_COMMENTS) return comments;
        }
      }
      const nextOffset = page.next_page?.offset?.trim();
      if (!nextOffset || seenOffsets.has(nextOffset)) break;
      seenOffsets.add(nextOffset);
      offset = nextOffset;
    }
    return comments;
  });

  const fetchSubtasks = Effect.fn("AsanaService.fetchSubtasks")(function* (
    encodedGid: string,
    token: string,
  ) {
    const response = yield* send("taskDetail.subtasks", WireSubtasksResponse, {
      method: "GET",
      path: `/tasks/${encodedGid}/subtasks`,
      query: { limit: 100, opt_fields: SUBTASK_OPT_FIELDS },
      token,
    });
    return response.data.map(mapWireSubtask);
  });

  const taskDetail: AsanaService["Service"]["taskDetail"] = Effect.fn("AsanaService.taskDetail")(
    function* (input) {
      const token = yield* requireToken("taskDetail");
      const cacheKey = `${token}\0${input.taskGid}`;
      return yield* taskDetailCache.getOrLoad(
        cacheKey,
        () =>
          Effect.gen(function* () {
            const encodedGid = encodeURIComponent(input.taskGid);
            const skipInitialSubtasks = knownSubtaskCounts.get(input.taskGid) === 0;

            const { taskResponse, comments, prefetchedSubtasks } = skipInitialSubtasks
              ? yield* Effect.all(
                  {
                    taskResponse: send("taskDetail.task", WireTaskResponse, {
                      method: "GET",
                      path: `/tasks/${encodedGid}`,
                      query: { opt_fields: DETAIL_OPT_FIELDS },
                      token,
                    }),
                    comments: fetchComments(encodedGid, token),
                    prefetchedSubtasks: Effect.succeed<ReadonlyArray<AsanaSubtask> | null>(null),
                  },
                  { concurrency: 2 },
                )
              : yield* Effect.all(
                  {
                    taskResponse: send("taskDetail.task", WireTaskResponse, {
                      method: "GET",
                      path: `/tasks/${encodedGid}`,
                      query: { opt_fields: DETAIL_OPT_FIELDS },
                      token,
                    }),
                    comments: fetchComments(encodedGid, token),
                    prefetchedSubtasks: fetchSubtasks(encodedGid, token),
                  },
                  { concurrency: 3 },
                );

            const raw = taskResponse.data;
            const liveSubtaskCount = raw.num_subtasks ?? 0;
            setBoundedMapEntry(
              knownSubtaskCounts,
              input.taskGid,
              liveSubtaskCount,
              MAX_SUBTASK_HINT_ENTRIES,
            );

            const dependencies = raw.dependencies ?? [];
            const needsNamedDependencies = dependencies.some((ref) => !ref.name);
            const needsLateSubtasks = prefetchedSubtasks === null && liveSubtaskCount > 0;

            const [namedDependencies, lateSubtasks] = yield* Effect.all(
              [
                needsNamedDependencies
                  ? send(
                      "taskDetail.dependencies",
                      Schema.Struct({ data: Schema.Array(WireNamedRef) }),
                      {
                        method: "GET",
                        path: `/tasks/${encodedGid}/dependencies`,
                        query: { opt_fields: "gid,name", limit: 100 },
                        token,
                      },
                    ).pipe(
                      Effect.map((result) => result.data),
                      Effect.orElseSucceed(() => [] as ReadonlyArray<typeof WireNamedRef.Type>),
                    )
                  : Effect.succeed<ReadonlyArray<typeof WireNamedRef.Type>>([]),
                needsLateSubtasks
                  ? fetchSubtasks(encodedGid, token)
                  : Effect.succeed<ReadonlyArray<AsanaSubtask>>([]),
              ],
              { concurrency: 2 },
            );

            let depNamesByGid: Map<string, string> | undefined;
            if (namedDependencies.length > 0) {
              depNamesByGid = new Map();
              for (const item of namedDependencies) {
                if (item.name) depNamesByGid.set(item.gid, item.name);
              }
            }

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
                name: ref.name || depNamesByGid?.get(ref.gid) || undefined,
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
              subtasks: prefetchedSubtasks ?? lateSubtasks,
            } satisfies AsanaTaskDetail;
          }),
        input.forceRefresh === true,
      );
    },
  );

  const searchUsers: AsanaService["Service"]["searchUsers"] = Effect.fn("AsanaService.searchUsers")(
    function* ({ workspaceGid, query }) {
      const response = yield* send("searchUsers", WireUsersResponse, {
        method: "GET",
        path: `/workspaces/${encodeURIComponent(workspaceGid)}/typeahead`,
        query: {
          resource_type: "user",
          query,
          count: 6,
          opt_fields: "gid,name,email,photo.image_60x60",
        },
      });
      return response.data.map(mapUser);
    },
  );

  const postComment: AsanaService["Service"]["postComment"] = Effect.fn("AsanaService.postComment")(
    function* (input) {
      const data = commentData(input);
      if (data === null)
        return yield* fail("postComment", "failed", "A mention no longer matches the comment.");
      const token = yield* requireToken("postComment");
      const encodedGid = encodeURIComponent(input.taskGid);
      const followers = [...new Set(input.mentions?.map((mention) => mention.userGid))];
      if (followers.length > 0) {
        yield* send("addFollowers", WireAddFollowersResponse, {
          method: "POST",
          path: `/tasks/${encodedGid}/addFollowers`,
          query: { opt_fields: "gid" },
          body: { data: { followers } },
          token,
        }).pipe(
          Effect.mapError((error) =>
            fail("addFollowers", error.reason, `Could not add task collaborators. ${error.detail}`),
          ),
        );
        // Asana needs a few seconds to register new followers for mention notifications.
        yield* Effect.sleep("3 seconds");
      }
      const response = yield* send("postComment", WireStoryResponse, {
        method: "POST",
        path: `/tasks/${encodedGid}/stories`,
        query: { opt_fields: STORY_OPT_FIELDS },
        body: { data },
        token,
      }).pipe(
        Effect.mapError((error) =>
          followers.length > 0
            ? fail(
                "postComment",
                error.reason,
                `Tagged people are now task collaborators. ${error.detail}`,
              )
            : error,
        ),
      );
      taskDetailCache.delete(`${token}\0${input.taskGid}`);
      return {
        comment: mapWireStory(response.data),
      } satisfies AsanaPostCommentResult;
    },
  );

  return AsanaService.of({
    status: loadStatus(),
    connectionChanges: SubscriptionRef.changes(connectionVersion),
    connect,
    setConfig,
    verifyWorkspace: Effect.fn("AsanaService.verifyWorkspace")(workspaceToken, Effect.asVoid),
    workspaceProjects,
    myTasks,
    taskDetail,
    searchUsers,
    postComment,
  });
});

export const layer = Layer.effect(AsanaService, make);
