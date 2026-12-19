import { describe, expect, it } from "vite-plus/test";
import { ProjectId, type AsanaTaskSummary } from "@t3tools/contracts";

import {
  asanaTaskDisplayKey,
  asanaTaskDisplayTitle,
  asanaThreadTitle,
  buildAsanaQuickRunPrompt,
  matchAsanaTaskProject,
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
  });
});
