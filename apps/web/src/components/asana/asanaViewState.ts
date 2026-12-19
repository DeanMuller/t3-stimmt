import * as Schema from "effect/Schema";
import { useLayoutEffect, useRef } from "react";
import { create } from "zustand";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { observeResize } from "~/lib/observeResize";

const Layout = Schema.Struct({
  projectGid: Schema.NullOr(Schema.String),
  projectsHidden: Schema.Boolean,
  detail: Schema.Literals(["open", "closed", "expanded"]),
  pane: Schema.Literals(["projects", "tasks", "details"]),
});

const TaskList = Schema.Struct({
  taskGid: Schema.NullOr(Schema.String),
  groupBy: Schema.Literals(["project", "section", "status", "due"]),
  sortBy: Schema.Literals(["project", "due", "modified", "name"]),
  collapsed: Schema.Array(Schema.String),
});

export function useAsanaLayout(scope: string) {
  const [layout, setLayout] = useLocalStorage(
    `t3code:asana:layout:v1:${scope}`,
    { projectGid: null, projectsHidden: false, detail: "open", pane: "tasks" },
    Layout,
  );
  const updateLayout = (patch: Partial<typeof Layout.Type>) =>
    setLayout((current) => ({ ...current, ...patch }));
  return { layout, updateLayout };
}

export function useAsanaTaskList(scope: string, projectGid: string | null) {
  const key = `t3code:asana:list:v1:${scope}:${projectGid ?? "all"}`;
  const [list, setList] = useLocalStorage(
    key,
    {
      taskGid: null,
      groupBy: projectGid ? "status" : "project",
      sortBy: projectGid ? "due" : "project",
      collapsed: [],
    },
    TaskList,
  );
  const updateList = (patch: Partial<typeof TaskList.Type>) =>
    setList((current) => ({ ...current, ...patch }));
  return { list, updateList, key };
}

export interface AsanaTaskDraft {
  readonly comment?: string;
  readonly posting?: boolean;
  readonly instructions?: string;
}

interface Session {
  readonly search: string;
  readonly projectSearch: string | null;
  readonly workingOnly: boolean;
  readonly filteredCollapsed: readonly string[];
  readonly drafts: Readonly<Record<string, AsanaTaskDraft>>;
}

const emptySession: Session = {
  search: "",
  projectSearch: null,
  workingOnly: false,
  filteredCollapsed: [],
  drafts: {},
};

// Keep search text and unfinished replies across navigation without storing them on disk.
const useSessions = create<Record<string, Session>>(() => ({}));

export function useAsanaSession(scope: string) {
  const session = useSessions((sessions) => sessions[scope] ?? emptySession);
  const updateSession = (patch: Partial<Session> | ((current: Session) => Partial<Session>)) =>
    useSessions.setState((sessions) => {
      const current = sessions[scope] ?? emptySession;
      return { [scope]: { ...current, ...(typeof patch === "function" ? patch(current) : patch) } };
    });
  return { session, updateSession };
}

const scrollPositions = new Map<string, { top: number; selection: string | null }>();

export function useAsanaScroll(key: string, ready = true, selection: string | null = null) {
  const ref = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore only once the pane is visible and its asynchronous content has rendered
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !ready) return;
    const save = () => {
      if (node.clientHeight) scrollPositions.set(key, { top: node.scrollTop, selection });
    };
    // Wait for the saved panel widths before restoring. Text wrapping changes the scroll range.
    const stop = observeResize(node, () => {
      if (!node.clientHeight) return;
      stop();
      const previous = scrollPositions.get(key);
      if (previous?.selection === selection) {
        node.scrollTop = previous.top;
      } else if (selection !== null) {
        node.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
      }
      save();
      node.addEventListener("scroll", save, { passive: true });
    });
    return () => {
      stop();
      node.removeEventListener("scroll", save);
    };
  }, [key, ready, selection]);
  return ref;
}
