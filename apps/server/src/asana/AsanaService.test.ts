import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { ProjectId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as AsanaService from "./AsanaService.ts";

function makeFakeHttpClient(
  handler: (input: {
    readonly method: string;
    readonly url: URL;
    readonly auth: string | undefined;
    readonly body: unknown;
  }) => { readonly status: number; readonly body: unknown },
) {
  return HttpClient.make((request) => {
    const url = new URL(request.url);
    for (const [key, value] of request.urlParams) {
      url.searchParams.append(key, Redacted.isRedacted(value) ? Redacted.value(value) : value);
    }
    const auth = request.headers["authorization"];
    let parsedBody: unknown;
    if (request.body._tag === "Uint8Array") {
      parsedBody = JSON.parse(new TextDecoder().decode(request.body.body));
    }
    const result = handler({ method: request.method, url, auth, body: parsedBody });
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(result.body), {
          status: result.status,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
  });
}

describe("AsanaService", () => {
  it.effect(
    "connects, fetches assigned tasks and detail, persists mappings, posts comments, and disconnects",
    () => {
      const writes: unknown[] = [];
      let rejectFollowers = false;
      const httpClient = makeFakeHttpClient(({ method, url, auth, body }) => {
        if (auth !== "Bearer good-pat") {
          return {
            status: 401,
            body: { errors: [{ message: "Not Authorized" }] },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/users/me") {
          return {
            status: 200,
            body: {
              data: {
                gid: "user-1",
                name: "Dean Muller",
                email: "dean@example.com",
                workspaces: [
                  { gid: "ws-1", name: "Stimmt" },
                  { gid: "ws-2", name: "Personal" },
                ],
              },
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks") {
          expect(url.searchParams.get("opt_fields")).toContain("custom_fields.id_prefix");
          expect(url.searchParams.get("opt_fields")).toContain("custom_fields.name");
          expect(url.searchParams.get("opt_fields")).not.toContain("html_notes");
          expect(url.searchParams.get("completed_since")).toBe("now");
          const offset = url.searchParams.get("offset");
          if (!offset) {
            return {
              status: 200,
              body: {
                data: [
                  {
                    gid: "task-1",
                    name: "GW-1274: Improve checkout",
                    custom_id: "GW-1274",
                    completed: false,
                    due_on: "2026-12-20",
                    due_at: null,
                    modified_at: "2026-12-19T12:00:00.000Z",
                    permalink_url: "https://app.asana.com/0/proj-1/task-1",
                    notes: "Task description",
                    assignee_section: { name: "Do today" },
                    projects: [{ gid: "proj-1", name: "Gartenwelt - In progress" }],
                    memberships: [
                      {
                        project: { gid: "proj-1", name: "Gartenwelt - In progress" },
                        section: { gid: "sec-1", name: "Sprint" },
                      },
                    ],
                    tags: [{ gid: "tag-1", name: "urgent", color: "red" }],
                    num_subtasks: 1,
                  },
                ],
                next_page: { offset: "page-2" },
              },
            };
          }
          return {
            status: 200,
            body: {
              data: [
                {
                  gid: "task-2",
                  name: "Security check",
                  custom_id: null,
                  custom_fields: [
                    { gid: "ref", name: "Reference", display_value: "GW-100" },
                    { gid: "id", name: "TS", id_prefix: null, display_value: "TS-2077" },
                    { gid: "project-status", name: "Projectstatus", display_value: "Development" },
                    { gid: "status", name: "Status", display_value: "Ready for production" },
                  ],
                  completed: false,
                  due_on: null,
                  due_at: null,
                  modified_at: "2026-12-18T12:00:00.000Z",
                  permalink_url: "https://app.asana.com/0/proj-2/task-2",
                  notes: "",
                  assignee_section: { name: "(no section)" },
                  projects: [{ gid: "proj-2", name: "Ter Steege - Backlog" }],
                  memberships: [],
                  tags: [],
                  num_subtasks: 0,
                },
              ],
              next_page: null,
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks/task-1") {
          expect(url.searchParams.get("opt_fields")).toContain("custom_fields.enum_value.color");
          return {
            status: 200,
            body: {
              data: {
                gid: "task-1",
                name: "GW-1274: Improve checkout",
                custom_id: "GW-1274",
                completed: false,
                due_on: "2026-12-20",
                due_at: null,
                modified_at: "2026-12-19T12:00:00.000Z",
                permalink_url: "https://app.asana.com/0/proj-1/task-1",
                notes: "Full notes",
                html_notes: "<body><strong>Full notes</strong></body>",
                assignee: { name: "Dean", photo: { image_60x60: "https://example.com/photo" } },
                dependencies: [{ gid: "task-2" }],
                custom_fields: [
                  {
                    gid: "id",
                    name: "GW",
                    representation_type: "custom_id",
                    display_value: "GW-1274",
                  },
                  {
                    gid: "priority",
                    name: "Priority",
                    enum_value: { gid: "mid", name: "Medium", color: "yellow-orange" },
                  },
                  {
                    gid: "areas",
                    name: "Areas",
                    multi_enum_values: [
                      { gid: "fe", name: "Frontend", color: "blue" },
                      { gid: "be", name: "Backend" },
                    ],
                  },
                  { gid: "empty", name: "Hours", display_value: null },
                  { gid: "disabled", name: "Old field", enabled: false },
                ],
                assignee_section: { name: "Do today" },
                projects: [{ gid: "proj-1", name: "Gartenwelt - In progress" }],
                memberships: [],
                tags: [],
                num_subtasks: 1,
              },
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks/task-1/dependencies") {
          return { status: 200, body: { data: [{ gid: "task-2", name: "Security check" }] } };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks/task-1/stories") {
          expect(url.searchParams.get("opt_fields")).toContain("html_text");
          if (url.searchParams.get("offset") === "next") {
            return {
              status: 200,
              body: { data: [{ gid: "reply", type: "comment", text: "Thanks!" }] },
            };
          }
          return {
            status: 200,
            body: {
              next_page: { offset: "next" },
              data: [
                {
                  gid: "story-system",
                  text: "Dean added this to Gartenwelt",
                  created_at: "2026-12-18T09:00:00.000Z",
                  created_by: { name: "Dean" },
                  type: "system",
                  resource_subtype: "added_to_project",
                },
                {
                  gid: "story-comment",
                  text: "Please check mobile layout too.",
                  html_text: "<body>Please check <strong>mobile</strong> layout too.</body>",
                  created_at: "2026-12-19T10:00:00.000Z",
                  created_by: {
                    name: "Colleague",
                    photo: { image_60x60: "https://example.com/author" },
                  },
                  type: "comment",
                  resource_subtype: "comment_added",
                },
              ],
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks/task-1/subtasks") {
          return {
            status: 200,
            body: {
              data: [
                {
                  gid: "sub-1",
                  name: "Verify checkout button",
                  completed: true,
                  due_on: "2026-12-19",
                  assignee: { name: "Dean Muller" },
                },
              ],
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/workspaces/ws-2/typeahead") {
          expect(url.searchParams.get("resource_type")).toBe("user");
          expect(url.searchParams.get("query")).toBe("Alex");
          return { status: 200, body: { data: [{ gid: "123", name: "Alex Smith" }] } };
        }
        if (method === "POST" && url.pathname === "/api/1.0/tasks/task-1/addFollowers") {
          writes.push(body);
          return rejectFollowers
            ? { status: 403, body: { errors: [{ message: "Sharing denied" }] } }
            : { status: 200, body: { data: {} } };
        }
        if (method === "POST" && url.pathname === "/api/1.0/tasks/task-1/stories") {
          const text = (body as { data?: { text?: string } })?.data?.text ?? "";
          writes.push(body);
          return {
            status: 201,
            body: {
              data: {
                gid: "story-new",
                text,
                created_at: "2026-12-19T16:00:00.000Z",
                created_by: { name: "Dean Muller" },
                type: "comment",
                resource_subtype: "comment_added",
              },
            },
          };
        }
        return { status: 404, body: { errors: [{ message: "Not found" }] } };
      });

      const configLayer = ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-asana-service-test-",
      });
      const layer = AsanaService.layer.pipe(
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provideMerge(
          Layer.mergeAll(
            configLayer,
            Layer.succeed(HttpClient.HttpClient, httpClient),
            Layer.succeed(HostProcess.Environment, {}),
          ),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      return Effect.gen(function* () {
        const asana = yield* AsanaService.AsanaService;

        const initial = yield* asana.status;
        expect(initial.connected).toBe(false);
        expect(initial.user).toBeNull();

        const badExit = yield* Effect.exit(asana.connect({ token: "bad-pat" }));
        expect(Exit.isFailure(badExit)).toBe(true);

        const stillDisconnected = yield* asana.status;
        expect(stillDisconnected.connected).toBe(false);

        const connected = yield* asana.connect({ token: "good-pat" });
        expect(connected.connected).toBe(true);
        expect(connected.source).toBe("secret");
        expect(connected.user?.name).toBe("Dean Muller");
        expect(connected.selectedWorkspaceGid).toBe("ws-1");

        const myTasks = yield* asana.myTasks({});
        expect(myTasks.tasks).toHaveLength(2);
        expect(myTasks.tasks[0]?.gid).toBe("task-1");
        expect(myTasks.tasks[0]?.assigneeSectionName).toBe("Do today");
        expect(myTasks.tasks[1]?.assigneeSectionName).toBeNull();
        expect(myTasks.tasks[1]?.customId).toBe("TS-2077");
        expect(myTasks.tasks[1]?.status).toBe("Ready for production");

        const detail = yield* asana.taskDetail({ taskGid: "task-1" });
        expect(detail.task.notes).toBe("Full notes");
        expect(detail.assignee).toEqual({ name: "Dean", photoUrl: "https://example.com/photo" });
        expect(detail.dependencies).toEqual([{ gid: "task-2", name: "Security check" }]);
        expect(detail.htmlNotes).toContain("<strong>Full notes</strong>");
        expect(detail.customFields).toMatchObject([
          { isId: true, displayValue: "GW-1274" },
          { selections: [{ name: "Medium", color: "yellow-orange" }] },
          {
            selections: [
              { name: "Frontend", color: "blue" },
              { name: "Backend", color: null },
            ],
          },
          { displayValue: null, selections: [] },
        ]);
        expect(detail.comments).toHaveLength(2);
        expect(detail.comments[0]?.authorPhotoUrl).toBe("https://example.com/author");
        expect(detail.comments[0]?.htmlText).toContain("<strong>mobile</strong>");
        expect(detail.comments[1]?.text).toBe("Thanks!");
        expect(detail.comments[0]?.text).toBe("Please check mobile layout too.");
        expect(detail.subtasks).toHaveLength(1);
        expect(detail.subtasks[0]?.completed).toBe(true);

        const mapped = yield* asana.setConfig({
          workspaceGid: "ws-2",
          projectMappings: { "proj-1": ProjectId.make("project-gw") },
        });
        expect(mapped.selectedWorkspaceGid).toBe("ws-2");
        expect(mapped.projectMappings["proj-1"]).toBe("project-gw");

        const posted = yield* asana.postComment({
          taskGid: "task-1",
          text: "Deployed to staging.",
        });
        expect(posted.comment.gid).toBe("story-new");
        const [alex] = yield* asana.searchUsers({ workspaceGid: "ws-2", query: "Alex" });
        expect(alex).toMatchObject({ gid: "123", name: "Alex Smith" });
        const taggedComment = {
          taskGid: "task-1",
          text: "  @Alex Smith & <team>\n@Sam, check @Alex Smith and @Sam",
          mentions: [
            { start: 2, userGid: "123", name: "Alex Smith" },
            { start: 23, userGid: "456", name: "Sam" },
            { start: 35, userGid: "123", name: "Alex Smith" },
          ],
        };
        const posting = yield* Effect.forkChild(asana.postComment(taggedComment));
        yield* TestClock.adjust("2 seconds");
        expect(writes).toEqual([
          { data: { text: "Deployed to staging." } },
          { data: { followers: ["123", "456"] } },
        ]);
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(posting);
        expect(writes[2]).toEqual({
          data: {
            html_text:
              '<body><a data-asana-gid="123"/> &amp; &lt;team&gt;\n<a data-asana-gid="456"/>, check <a data-asana-gid="123"/> and @Sam</body>',
          },
        });
        rejectFollowers = true;
        const rejected = yield* Effect.flip(asana.postComment(taggedComment));
        expect(rejected.operation).toBe("addFollowers");
        expect(writes).toHaveLength(4);
        expect(writes[3]).toEqual({ data: { followers: ["123", "456"] } });

        const disconnected = yield* asana.connect({ token: null });
        expect(disconnected.connected).toBe(false);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "deduplicates concurrent reads, caches viewer/tasks/detail, skips 0-subtask and inline dependency calls, and honors forceRefresh/invalidation",
    () => {
      const counts = new Map<string, number>();
      const bump = (key: string) => {
        counts.set(key, (counts.get(key) ?? 0) + 1);
      };
      let taskRevision = 1;
      let commentRevision = 1;

      const httpClient = makeFakeHttpClient(({ method, url }) => {
        bump(`${method} ${url.pathname}`);
        if (method === "GET" && url.pathname === "/api/1.0/users/me") {
          return {
            status: 200,
            body: {
              data: {
                gid: "user-1",
                name: "Dean Muller",
                email: "dean@example.com",
                workspaces: [{ gid: "ws-1", name: "Stimmt" }],
              },
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks") {
          return {
            status: 200,
            body: {
              data: [
                {
                  gid: "task-zero",
                  name: `GW-100: Rev ${taskRevision}`,
                  custom_id: "GW-100",
                  completed: false,
                  due_on: null,
                  modified_at: "2026-12-19T12:00:00.000Z",
                  permalink_url: "https://app.asana.com/0/proj-1/task-zero",
                  notes: "",
                  assignee_section: null,
                  projects: [{ gid: "proj-1", name: "Gartenwelt" }],
                  memberships: [
                    {
                      project: { gid: "proj-1" },
                      section: { gid: "sec-1", name: "Sprint" },
                    },
                  ],
                  tags: [],
                  num_subtasks: 0,
                },
              ],
              next_page: null,
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks/task-zero") {
          expect(url.searchParams.get("opt_fields")).toContain("dependencies.name");
          return {
            status: 200,
            body: {
              data: {
                gid: "task-zero",
                name: "GW-100: Rev 1",
                custom_id: "GW-100",
                completed: false,
                due_on: null,
                modified_at: "2026-12-19T12:00:00.000Z",
                permalink_url: "https://app.asana.com/0/proj-1/task-zero",
                notes: "Notes",
                dependencies: [{ gid: "dep-1", name: "Inline Dependency" }],
                projects: [{ gid: "proj-1", name: "Gartenwelt" }],
                memberships: [],
                tags: [],
                num_subtasks: 0,
              },
            },
          };
        }
        if (method === "GET" && url.pathname === "/api/1.0/tasks/task-zero/stories") {
          return {
            status: 200,
            body: {
              data: [
                {
                  gid: `story-${commentRevision}`,
                  text: `Comment rev ${commentRevision}`,
                  created_at: "2026-12-19T10:00:00.000Z",
                  created_by: { name: "Dean" },
                  type: "comment",
                  resource_subtype: "comment_added",
                },
              ],
              next_page: null,
            },
          };
        }
        if (method === "POST" && url.pathname === "/api/1.0/tasks/task-zero/stories") {
          commentRevision += 1;
          return {
            status: 201,
            body: {
              data: {
                gid: `story-${commentRevision}`,
                text: `Comment rev ${commentRevision}`,
                created_at: "2026-12-19T11:00:00.000Z",
                created_by: { name: "Dean" },
                type: "comment",
                resource_subtype: "comment_added",
              },
            },
          };
        }
        return { status: 404, body: { errors: [{ message: "Not found" }] } };
      });

      const configLayer = ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-asana-service-cache-test-",
      });
      const layer = AsanaService.layer.pipe(
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provideMerge(
          Layer.mergeAll(
            configLayer,
            Layer.succeed(HttpClient.HttpClient, httpClient),
            Layer.succeed(HostProcess.Environment, {}),
          ),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      );

      return Effect.gen(function* () {
        const asana = yield* AsanaService.AsanaService;
        yield* asana.connect({ token: "good-pat" });
        expect(counts.get("GET /api/1.0/users/me")).toBe(1);

        // Concurrent myTasks reuse cached viewer and deduplicate upstream /tasks call
        const [first, second] = yield* Effect.all([asana.myTasks({}), asana.myTasks({})], {
          concurrency: 2,
        });
        expect(counts.get("GET /api/1.0/users/me")).toBe(1);
        expect(counts.get("GET /api/1.0/tasks")).toBe(1);
        expect(first.tasks[0]?.memberships[0]?.project.name).toBe("Gartenwelt");
        expect(second.tasks[0]?.name).toBe("GW-100: Rev 1");

        // Warm status reuses cached viewer
        yield* asana.status;
        expect(counts.get("GET /api/1.0/users/me")).toBe(1);

        // forceRefresh bypasses myTasks TTL cache
        taskRevision = 2;
        const refreshed = yield* asana.myTasks({ forceRefresh: true });
        expect(counts.get("GET /api/1.0/tasks")).toBe(2);
        expect(refreshed.tasks[0]?.name).toBe("GW-100: Rev 2");

        // taskDetail skips /subtasks (0 subtasks known) and /dependencies (inline names returned)
        const [detail1, detail2] = yield* Effect.all(
          [asana.taskDetail({ taskGid: "task-zero" }), asana.taskDetail({ taskGid: "task-zero" })],
          { concurrency: 2 },
        );
        expect(counts.get("GET /api/1.0/tasks/task-zero")).toBe(1);
        expect(counts.get("GET /api/1.0/tasks/task-zero/stories")).toBe(1);
        expect(counts.get("GET /api/1.0/tasks/task-zero/subtasks")).toBeUndefined();
        expect(counts.get("GET /api/1.0/tasks/task-zero/dependencies")).toBeUndefined();
        expect(detail1.dependencies).toEqual([{ gid: "dep-1", name: "Inline Dependency" }]);
        expect(detail2.comments[0]?.text).toBe("Comment rev 1");

        // postComment invalidates taskDetail cache for that task
        yield* asana.postComment({ taskGid: "task-zero", text: "New comment" });
        const detailAfterComment = yield* asana.taskDetail({ taskGid: "task-zero" });
        expect(counts.get("GET /api/1.0/tasks/task-zero")).toBe(2);
        expect(detailAfterComment.comments[0]?.text).toBe("Comment rev 2");
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("refuses HTTP redirects on outbound Asana requests", () => {
    const redirectModes: Array<string | undefined> = [];
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      redirectModes.push(init?.redirect);
      if (init?.redirect === "error") throw new TypeError("fetch failed");
      return Response.json({
        data: { gid: "user-1", name: "Dean", email: null, workspaces: [] },
      });
    };

    const configLayer = ServerConfig.layerTest(process.cwd(), {
      prefix: "t3-asana-service-redirect-test-",
    });
    const layer = AsanaService.layer.pipe(
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          configLayer,
          FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))),
          Layer.succeed(HostProcess.Environment, {}),
        ),
      ),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );

    return Effect.gen(function* () {
      const asana = yield* AsanaService.AsanaService;
      const error = yield* Effect.flip(asana.connect({ token: "good-pat" }));
      expect(error.reason).toBe("failed");
      expect(redirectModes).toEqual(["error"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("bounds story pagination by page limit, cycle detection, and comment cap", () => {
    const storyCalls = new Map<string, number>();

    const httpClient = makeFakeHttpClient(({ method, url }) => {
      if (method === "GET" && url.pathname === "/api/1.0/users/me") {
        return {
          status: 200,
          body: {
            data: { gid: "user-1", name: "Dean", workspaces: [{ gid: "ws-1", name: "Stimmt" }] },
          },
        };
      }
      const taskMatch = /^\/api\/1\.0\/tasks\/(task-[a-z]+)$/.exec(url.pathname);
      if (method === "GET" && taskMatch) {
        return {
          status: 200,
          body: { data: { gid: taskMatch[1], name: taskMatch[1], num_subtasks: 0 } },
        };
      }
      if (method === "GET" && /^\/api\/1\.0\/tasks\/task-[a-z]+\/subtasks$/.test(url.pathname)) {
        return { status: 200, body: { data: [] } };
      }
      const storiesMatch = /^\/api\/1\.0\/tasks\/(task-[a-z]+)\/stories$/.exec(url.pathname);
      if (method === "GET" && storiesMatch) {
        const taskGid = storiesMatch[1]!;
        const count = (storyCalls.get(taskGid) ?? 0) + 1;
        storyCalls.set(taskGid, count);

        if (taskGid === "task-cycle") {
          return {
            status: 200,
            body: {
              data: [{ gid: `c-${count}`, type: "comment", text: `Cycle ${count}` }],
              next_page: { offset: "same-offset" },
            },
          };
        }
        if (taskGid === "task-pages") {
          return {
            status: 200,
            body: {
              data: [{ gid: `p-${count}`, type: "comment", text: `Page ${count}` }],
              next_page: { offset: `offset-${count}` },
            },
          };
        }
        if (taskGid === "task-flood") {
          return {
            status: 200,
            body: {
              data: Array.from({ length: 600 }, (_, i) => ({
                gid: `f-${i}`,
                type: "comment",
                text: `Flood ${i}`,
              })),
              next_page: { offset: "more" },
            },
          };
        }
      }
      return { status: 404, body: { errors: [{ message: "Not found" }] } };
    });

    const configLayer = ServerConfig.layerTest(process.cwd(), {
      prefix: "t3-asana-service-pagination-test-",
    });
    const layer = AsanaService.layer.pipe(
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          configLayer,
          Layer.succeed(HttpClient.HttpClient, httpClient),
          Layer.succeed(HostProcess.Environment, {}),
        ),
      ),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );

    return Effect.gen(function* () {
      const asana = yield* AsanaService.AsanaService;
      yield* asana.connect({ token: "good-pat" });

      const cycle = yield* asana.taskDetail({ taskGid: "task-cycle" });
      expect(storyCalls.get("task-cycle")).toBe(2);
      expect(cycle.comments).toHaveLength(2);

      const paged = yield* asana.taskDetail({ taskGid: "task-pages" });
      expect(storyCalls.get("task-pages")).toBe(5);
      expect(paged.comments).toHaveLength(5);

      const flooded = yield* asana.taskDetail({ taskGid: "task-flood" });
      expect(storyCalls.get("task-flood")).toBe(1);
      expect(flooded.comments).toHaveLength(500);
    }).pipe(Effect.provide(layer));
  });
});
