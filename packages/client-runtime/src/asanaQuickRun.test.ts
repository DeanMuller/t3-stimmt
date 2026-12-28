import { describe, expect, it } from "vite-plus/test";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type AsanaTaskSummary } from "@t3tools/contracts/asana";

import {
  asanaTaskDisplayKey,
  asanaTaskDisplayTitle,
  asanaThreadTitle,
  buildAsanaQuickRunPrompt,
  createAsanaProjectMatcher,
  createAsanaThreadIndex,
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

  it("builds concise link-only prompts reflecting write response and merge options", () => {
    const plain = buildAsanaQuickRunPrompt({
      task: sampleTask,
      options: {
        writeAsanaResponse: false,
        mergeTarget: "none",
      },
    });
    expect(plain).toBe(`Work on this Asana task: ${sampleTask.permalinkUrl}`);

    const draftOnly = buildAsanaQuickRunPrompt({
      task: sampleTask,
      options: {
        writeAsanaResponse: true,
        mergeTarget: "staging",
      },
    });
    expect(draftOnly).toContain(`Work on this Asana task: ${sampleTask.permalinkUrl}`);
    expect(draftOnly).not.toContain("Due Date:");
    expect(draftOnly).not.toContain("Asana Project(s):");
    expect(draftOnly).toContain("Do NOT post it to Asana automatically");
    expect(draftOnly).toContain("merge them into the `staging` branch");

    const draftAndMaster = buildAsanaQuickRunPrompt({
      task: sampleTask,
      options: {
        writeAsanaResponse: true,
        mergeTarget: "master",
        extraInstructions: "Keep PR small.",
      },
    });
    expect(draftAndMaster).toContain("Do NOT post it to Asana automatically");
    expect(draftAndMaster).toContain("merge them into `master`");
    expect(draftAndMaster).toContain("Additional instructions:\nKeep PR small.");

    const continuation = buildAsanaQuickRunPrompt({
      task: sampleTask,
      options: {
        writeAsanaResponse: false,
        mergeTarget: "none",
      },
      mode: "continue",
    });
    expect(continuation).toBe(
      `Continue working on this Asana task (check Asana for any new comments or updates first, and build on the existing work in this thread): ${sampleTask.permalinkUrl}`,
    );

    const settledFinish = buildAsanaQuickRunPrompt({
      task: sampleTask,
      options: {
        writeAsanaResponse: true,
        mergeTarget: "staging",
      },
      mode: "continue",
    });
    expect(settledFinish).toContain(`Revisit this Asana task in this thread`);
    expect(settledFinish).toContain(sampleTask.permalinkUrl);
    expect(settledFinish).toContain("merge them into the `staging` branch");

    const runningFollowUp = buildAsanaQuickRunPrompt({
      task: sampleTask,
      options: {
        writeAsanaResponse: true,
        mergeTarget: "master",
      },
      mode: "running_followup",
    });
    expect(runningFollowUp).toContain(
      `Once your current work is finished and verified, complete these follow-up steps for ${sampleTask.permalinkUrl}:`,
    );
    expect(runningFollowUp).not.toContain("Check mobile cart layout and fix spacing.");
    expect(runningFollowUp).toContain("merge them into `master`");

    expect(
      hasAsanaFollowUpActions({
        writeAsanaResponse: false,
        mergeTarget: "none",
      }),
    ).toBe(false);
    expect(
      hasAsanaFollowUpActions({
        writeAsanaResponse: false,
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
    expect(threadTitleMatchesFingerprint("Fix header (MI-567)", "MI-567")).toBe("contains");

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

  it("matches projects and threads identically through pre-built indexes", () => {
    const p1 = ProjectId.make("p-gw");
    const p2 = ProjectId.make("p-ts");
    const projects = [
      { id: p1, title: "gartenwelt", workspaceRoot: "/code/gartenwelt" },
      { id: p2, title: "tersteege", workspaceRoot: "/code/tersteege" },
      {
        id: ProjectId.make("p-scratch"),
        title: "gartenwelt",
        workspaceRoot: "/tmp",
        isScratch: true,
      },
    ];
    const mappings = { "proj-mapped": p2 };
    const projectMatcher = createAsanaProjectMatcher(projects, mappings);

    const tasks = [
      sampleTask,
      { ...sampleTask, gid: "t-mapped", projects: [{ gid: "proj-mapped", name: "Gartenwelt" }] },
      { ...sampleTask, gid: "t-multi", customId: "A-B-12", name: "A-B-12: Multi hyphen key" },
      { ...sampleTask, gid: "t-plain", customId: "TASK99", name: "TASK99: Plain alphanumeric key" },
    ];
    const threads = [
      {
        id: ThreadId.make("t-1"),
        projectId: p1,
        title: "GW-1274: Improve checkout",
        updatedAt: "2026-12-19T12:00:00.000Z",
        archivedAt: null,
        settled: false,
        running: true,
      },
      {
        id: ThreadId.make("t-2"),
        projectId: p2,
        title: "Follow up on A-B-12 today",
        updatedAt: "2026-12-19T11:00:00.000Z",
        archivedAt: null,
        settled: true,
        running: false,
      },
      {
        id: ThreadId.make("t-3"),
        projectId: p1,
        title: "TASK99: Handle export",
        updatedAt: "2026-12-19T10:00:00.000Z",
        archivedAt: null,
        settled: false,
        running: false,
      },
      {
        id: ThreadId.make("t-archived"),
        projectId: p1,
        title: "GW-1274: Archived duplicate",
        updatedAt: "2026-12-19T15:00:00.000Z",
        archivedAt: "2026-12-19T16:00:00.000Z",
        settled: true,
        running: false,
      },
    ];
    const threadIndex = createAsanaThreadIndex(threads);

    for (const task of tasks) {
      const expectedProject = matchAsanaTaskProject(task, projects, mappings);
      const indexedProject = projectMatcher.match(task);
      expect(indexedProject).toEqual(expectedProject);

      const expectedThread = findMatchingAsanaThread({
        task,
        threads,
        preferredProjectId: expectedProject?.project.id,
      });
      const indexedThread = threadIndex.findMatch({
        task,
        preferredProjectId: indexedProject?.project.id,
      });
      expect(indexedThread).toEqual(expectedThread);
      // Repeated lookup returns stable reference
      expect(threadIndex.findMatch({ task, preferredProjectId: indexedProject?.project.id })).toBe(
        indexedThread,
      );
    }
  });
});
