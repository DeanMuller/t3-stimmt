import { describe, expect, it } from "vite-plus/test";
import { ProjectId, ThreadId, type AsanaTaskSummary } from "@t3tools/contracts";

import {
  asanaTaskDisplayKey,
  asanaTaskDisplayTitle,
  asanaThreadTitle,
  buildAsanaQuickRunPrompt,
  findMatchingAsanaThread,
  hasAsanaFollowUpActions,
  matchAsanaTaskProject,
  threadTitleMatchesFingerprint,
} from "./asanaQuickRun.ts";

const sampleTask: AsanaTaskSummary = {
  gid: "1219024157398226",
  name: "GW-1274: Improve checkout conversion",
  customId: null,
  completed: false,
  dueOn: "2026-12-20",
  dueAt: null,
  modifiedAt: "2026-12-19T10:00:00.000Z",
  permalinkUrl: "https://app.asana.com/0/1201250290869419/1219024157398226",
  notes: "Check mobile cart layout and fix spacing.",
  assigneeSectionName: "Do today",
  projects: [{ gid: "1201250290869419", name: "Gartenwelt - In progress (30)" }],
  memberships: [
    {
      project: { gid: "1201250290869419", name: "Gartenwelt - In progress (30)" },
      section: { gid: "sec-1", name: "Sprint 12" },
    },
  ],
  tags: [{ gid: "tag-1", name: "cro", color: "green" }],
  numSubtasks: 1,
};

describe("asanaQuickRun", () => {
  it("extracts display key and thread title cleanly", () => {
    expect(asanaTaskDisplayKey(sampleTask)).toBe("GW-1274");
    expect(asanaTaskDisplayTitle(sampleTask)).toBe("Improve checkout conversion");
    expect(asanaThreadTitle(sampleTask)).toBe("GW-1274: Improve checkout conversion");
    expect(asanaThreadTitle({ customId: "ACT-42", name: "Export docx" })).toBe(
      "ACT-42: Export docx",
    );
  });

  it("matches Asana projects via saved mapping first and fuzzy matching second", () => {
    const projects = [
      {
        id: ProjectId.make("p-gw"),
        title: "gartenwelt",
        workspaceRoot: "/Users/deanmuller/Codebase/gartenwelt",
      },
      {
        id: ProjectId.make("p-ts"),
        title: "tersteege",
        workspaceRoot: "/Users/deanmuller/Codebase/tersteege",
      },
      {
        id: ProjectId.make("p-kg"),
        title: "kunstgras",
        workspaceRoot: "/Users/deanmuller/Codebase/kunstgras",
      },
    ];

    const autoMatch = matchAsanaTaskProject(sampleTask, projects, {});
    expect(autoMatch?.source).toBe("auto");
    expect(autoMatch?.project.id).toBe("p-gw");

    const mappedMatch = matchAsanaTaskProject(sampleTask, projects, {
      "1201250290869419": ProjectId.make("p-ts"),
    });
    expect(mappedMatch?.source).toBe("mapped");
    expect(mappedMatch?.project.id).toBe("p-ts");

    const kunstgrasMatch = matchAsanaTaskProject(
      { projects: [{ gid: "kg-1", name: "Kunstgrasnet - Realisatie webshop" }] },
      projects,
      {},
    );
    expect(kunstgrasMatch?.project.id).toBe("p-kg");
  });

  it("builds prompts reflecting write response, post checkbox, and merge options", () => {
    const draftOnly = buildAsanaQuickRunPrompt({
      task: sampleTask,
      options: {
        writeAsanaResponse: true,
        postAsanaResponse: false,
        mergeTarget: "staging",
      },
    });
    expect(draftOnly).toContain("Do NOT post it to Asana automatically");
    expect(draftOnly).toContain("merge them into the `staging` branch");

    const postAndMaster = buildAsanaQuickRunPrompt({
      task: sampleTask,
      options: {
        writeAsanaResponse: true,
        postAsanaResponse: true,
        mergeTarget: "master",
        extraInstructions: "Keep PR small.",
      },
    });
    expect(postAndMaster).toContain(
      "post it directly as a comment on Asana task GID 1219024157398226",
    );
    expect(postAndMaster).toContain("merge them into `master`");
    expect(postAndMaster).toContain("Keep PR small.");

    const continuation = buildAsanaQuickRunPrompt({
      task: sampleTask,
      options: {
        writeAsanaResponse: false,
        postAsanaResponse: false,
        mergeTarget: "none",
      },
      mode: "continue",
    });
    expect(continuation).toContain("Continue working on Asana task GW-1274 in this thread:");
    expect(continuation).toContain("Build on the existing work in this thread");
    expect(continuation).toContain("Latest Asana description");

    const settledFinish = buildAsanaQuickRunPrompt({
      task: sampleTask,
      options: {
        writeAsanaResponse: true,
        postAsanaResponse: true,
        mergeTarget: "staging",
      },
      mode: "continue",
    });
    expect(settledFinish).toContain("Revisit Asana task GW-1274 in this thread");
    expect(settledFinish).toContain("merge them into the `staging` branch");

    const runningFollowUp = buildAsanaQuickRunPrompt({
      task: sampleTask,
      detail: {
        task: sampleTask,
        subtasks: [],
        comments: [
          {
            gid: "c1",
            text: "Please double-check mobile spacing.",
            createdAt: "2026-12-19T11:00:00.000Z",
            authorName: "Sarah",
            resourceSubtype: "comment_added",
          },
        ],
      },
      options: {
        writeAsanaResponse: true,
        postAsanaResponse: true,
        mergeTarget: "master",
        syncAsanaComments: true,
      },
      mode: "running_followup",
    });
    expect(runningFollowUp).toContain("Once your current work on Asana task GW-1274");
    expect(runningFollowUp).not.toContain("Check mobile cart layout and fix spacing.");
    expect(runningFollowUp).toContain("Please double-check mobile spacing.");
    expect(runningFollowUp).toContain("merge them into `master`");

    expect(
      hasAsanaFollowUpActions({
        writeAsanaResponse: false,
        postAsanaResponse: false,
        mergeTarget: "none",
      }),
    ).toBe(false);
    expect(
      hasAsanaFollowUpActions({
        writeAsanaResponse: false,
        postAsanaResponse: false,
        mergeTarget: "staging",
      }),
    ).toBe(true);
  });

  it("matches running and settled threads by fingerprint ID with exact token boundaries", () => {
    expect(asanaTaskDisplayKey({ customId: null, name: "OTTOSIMON-B58: Fix feed" })).toBe(
      "OTTOSIMON-B58",
    );
    expect(threadTitleMatchesFingerprint("MI-567: samenvatting winkelwagen", "MI-567")).toBe(
      "prefix",
    );
    expect(threadTitleMatchesFingerprint("MI-5670: unrelated task", "MI-567")).toBeNull();
    expect(threadTitleMatchesFingerprint("XMI-567: unrelated task", "MI-567")).toBeNull();

    const p1 = ProjectId.make("p-123");
    const settledMatch = findMatchingAsanaThread({
      task: { customId: null, name: "MI-567: samenvatting winkelwagen" },
      threads: [
        {
          id: ThreadId.make("t-archived"),
          projectId: p1,
          title: "MI-567: archived old run",
          updatedAt: "2026-12-19T12:00:00.000Z",
          archivedAt: "2026-12-19T13:00:00.000Z",
          settled: true,
          running: false,
        },
        {
          id: ThreadId.make("t-settled"),
          projectId: p1,
          title: "MI-567: samenvatting winkelwagen",
          updatedAt: "2026-12-18T12:00:00.000Z",
          archivedAt: null,
          settled: true,
          running: false,
        },
        {
          id: ThreadId.make("t-other"),
          projectId: p1,
          title: "MI-5670: different task",
          updatedAt: "2026-12-19T15:00:00.000Z",
          archivedAt: null,
          settled: false,
          running: true,
        },
      ],
    });
    expect(settledMatch?.thread.id).toBe("t-settled");
    expect(settledMatch?.fingerprintId).toBe("MI-567");

    const runningWins = findMatchingAsanaThread({
      task: { customId: null, name: "MI-567: samenvatting winkelwagen" },
      threads: [
        {
          id: ThreadId.make("t-settled"),
          projectId: p1,
          title: "MI-567: earlier settled",
          updatedAt: "2026-12-19T15:00:00.000Z",
          archivedAt: null,
          settled: true,
          running: false,
        },
        {
          id: ThreadId.make("t-running"),
          projectId: p1,
          title: "MI-567: active run",
          updatedAt: "2026-12-19T10:00:00.000Z",
          archivedAt: null,
          settled: false,
          running: true,
        },
      ],
    });
    expect(runningWins?.thread.id).toBe("t-running");
  });
});
