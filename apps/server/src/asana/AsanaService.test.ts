import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { HttpClient, HttpClientResponse } from "effect/http";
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
      const postedComments: Array<{ readonly taskGid: string; readonly text: string }> = [];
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
          expect(url.searchParams.get("opt_fields")).toContain("custom_fields.enum_value.color");
          expect(url.searchParams.get("opt_fields")).toContain("projects.color");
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
                    projects: [{ gid: "proj-1", name: "Gartenwelt - In progress", color: "green" }],
                    custom_fields: [
                      { gid: "old", name: "Status", enabled: false, display_value: "Old" },
                      {
                        gid: "state",
                        name: "Status",
                        enum_value: { gid: "review", name: "Review on staging", color: "aqua" },
                      },
                    ],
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
        if (method === "POST" && url.pathname === "/api/1.0/tasks/task-1/stories") {
          const text = (body as { data?: { text?: string } })?.data?.text ?? "";
          postedComments.push({ taskGid: "task-1", text });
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
        expect(myTasks.tasks[0]?.projects[0]?.color).toBe("green");
        expect(myTasks.tasks[0]?.status).toEqual({
          gid: "review",
          name: "Review on staging",
          color: "aqua",
        });
        expect(myTasks.tasks[1]?.status).toBeUndefined();
        expect(myTasks.tasks[1]?.assigneeSectionName).toBeNull();
        expect(myTasks.tasks[1]?.customId).toBe("TS-2077");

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
        expect(postedComments).toEqual([{ taskGid: "task-1", text: "Deployed to staging." }]);

        const disconnected = yield* asana.connect({ token: null });
        expect(disconnected.connected).toBe(false);
      }).pipe(Effect.provide(layer));
    },
  );
});
