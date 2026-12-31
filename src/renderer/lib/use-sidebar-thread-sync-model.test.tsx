import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, useEffect } from "react";
import type {
  CodexHostMessage,
  CodexSidebarSnapshot,
  CodexSidebarSyncResult,
  Project,
} from "./types";
import type { ProjectSessionsChangeEvent } from "../../shared/ipc-api";
import type { SidebarSectionSummary } from "../../shared/sidebar-sections";
import { useSidebarSectionsCatalog } from "../components/workbench/sidebar-custom-sections";
import { useSidebarThreadSyncModel } from "./use-sidebar-thread-sync-model";
import { installWindowApi } from "../test/browser-globals";
import { render } from "../test/dom";
import { createTestQueryClient, TestQueryProvider } from "../test/query";
import { queryKeys } from "./query-keys";

let invokeCalls: unknown[][] = [];
let hostMessageListener: ((message: CodexHostMessage) => void) | null = null;
let projectSessionListeners: Array<{
  listener: (event: ProjectSessionsChangeEvent) => void;
}> = [];
let syncResult: CodexSidebarSyncResult;

const emptySnapshot: CodexSidebarSnapshot = {
  items: [],
  pinnedThreadIds: [],
  projectAssignments: {},
  projectlessThreadIds: [],
  generatedAt: 1,
};

function makeProject(id: string): Project {
  return {
    id,
    libraryId: "library:test",
    databaseId: "database:test:primary",
    defaultDatabaseViewId: "view:test:primary",
    lifecycle: "active",
    bindingRevision: 1,
    name: id,
    description: "",
    appearance: { color: "black", marker: { kind: "icon", icon: "folder" } },
    sources: [{ kind: "directory" as const, path: `/work/${id}`, order: 0 }],
    primaryWorkspaceRoot: `/work/${id}`,
    pinned: false,
    pinnedOrder: null,
    created: new Date("2026-01-01T00:00:00.000Z"),
    updated: new Date("2026-01-01T00:00:00.000Z"),
  };
}

function makeSyncResult(
  input: {
    snapshot?: CodexSidebarSnapshot;
    changedProjectIds?: string[];
    projectlessChanged?: boolean;
    materializedSessionIds?: string[];
  } = {},
): CodexSidebarSyncResult {
  return {
    snapshot: input.snapshot ?? emptySnapshot,
    source: "core",
    refreshed: false,
    refreshedAt: 0,
    changedProjectIds: input.changedProjectIds ?? [],
    projectlessChanged: input.projectlessChanged ?? false,
    materializedSessionIds: input.materializedSessionIds ?? [],
    failedThreadIds: [],
  };
}

type SidebarThreadSyncActions = Pick<
  ReturnType<typeof useSidebarThreadSyncModel>,
  "applySnapshot" | "refresh" | "setPinned"
>;

function Harness(props: {
  projects: Project[];
  onSnapshot: (snapshot: CodexSidebarSnapshot) => void;
  onActions?: (actions: SidebarThreadSyncActions) => void;
}) {
  const { onActions, onSnapshot, projects } = props;
  const state = useSidebarThreadSyncModel({
    projects,
  });
  useEffect(() => {
    onSnapshot(state.snapshot);
  }, [onSnapshot, state.snapshot]);
  useEffect(() => {
    onActions?.({
      applySnapshot: state.applySnapshot,
      refresh: state.refresh,
      setPinned: state.setPinned,
    });
  }, [onActions, state.applySnapshot, state.refresh, state.setPinned]);
  return createElement("div", { "data-count": state.snapshot.items.length });
}

describe("useSidebarThreadSyncModel", () => {
  beforeEach(() => {
    syncResult = makeSyncResult();
    installWindowApi({
      invoke: async (channel: string, ...args: unknown[]) => {
        invokeCalls.push([channel, ...args]);
        if (channel === "codex:sidebar:snapshot") return emptySnapshot;
        if (channel === "codex:sidebar:sync") return syncResult;
        if (channel === "codex:threads:pinned:set") return syncResult.snapshot;
        return null;
      },
      on: (channel: string, listener: (...args: unknown[]) => void) => {
        if (channel === "codex:host-message") {
          hostMessageListener = (message) => listener(message);
          return () => {
            hostMessageListener = null;
          };
        }
        if (channel === "project-sessions-changed") {
          const sessionListener = (event: ProjectSessionsChangeEvent) => listener(event);
          projectSessionListeners.push({
            listener: sessionListener,
          });
          return () => {
            projectSessionListeners = projectSessionListeners.filter(
              (entry) => entry.listener !== sessionListener,
            );
          };
        }
        return () => undefined;
      },
    });
  });

  afterEach(() => {
    invokeCalls = [];
    hostMessageListener = null;
    projectSessionListeners = [];
    syncResult = makeSyncResult();
  });

  test("applies sidebarSyncUpdated host messages without scheduling another sync", async () => {
    syncResult = makeSyncResult();
    const snapshots: CodexSidebarSnapshot[] = [];
    render(
      createElement(TestQueryProvider, {
        client: createTestQueryClient(),
        children: createElement(Harness, {
          projects: [makeProject("alpha"), makeProject("beta")],
          onSnapshot: (snapshot) => snapshots.push(snapshot),
        }),
      }),
    );
    await waitFor(() => {
      if (hostMessageListener === null) throw new Error("missing host listener");
    });
    expect(
      invokeCalls.some(
        (call) =>
          call[0] === "codex:sidebar:sync" &&
          (call[1] as { policy?: string } | undefined)?.policy === "force" &&
          (call[1] as { reason?: string } | undefined)?.reason === "mount",
      ),
    ).toBe(false);
    snapshots.length = 0;
    const callsBeforeMessage = invokeCalls.length;
    const broadcastResult = makeSyncResult({
      snapshot: {
        ...emptySnapshot,
        projectAssignments: { thr_beta: "beta" },
        generatedAt: 2,
      },
      changedProjectIds: ["beta"],
      materializedSessionIds: ["session_beta"],
    });

    await act(async () => {
      hostMessageListener?.({
        type: "sidebarSyncUpdated",
        hostId: "local",
        result: broadcastResult,
        reason: "host-message",
      });
      await Promise.resolve();
    });

    expect(invokeCalls.length).toBe(callsBeforeMessage);
    await waitFor(() => {
      if (snapshots[snapshots.length - 1]?.projectAssignments.thr_beta !== "beta") {
        throw new Error("missing beta snapshot");
      }
    });
  });

  test("keeps sidebar mutation actions stable across snapshot updates", async () => {
    const actionSnapshots: SidebarThreadSyncActions[] = [];
    const snapshots: CodexSidebarSnapshot[] = [];
    render(
      createElement(TestQueryProvider, {
        client: createTestQueryClient(),
        children: createElement(Harness, {
          projects: [makeProject("alpha")],
          onSnapshot: (snapshot) => snapshots.push(snapshot),
          onActions: (actions) => actionSnapshots.push(actions),
        }),
      }),
    );
    await waitFor(() => {
      if (hostMessageListener === null || actionSnapshots.length === 0) {
        throw new Error("missing sidebar sync harness state");
      }
    });
    const initialActions = actionSnapshots.at(-1);
    const nextSnapshot: CodexSidebarSnapshot = {
      ...emptySnapshot,
      generatedAt: 2,
      projectAssignments: { thread_alpha: "alpha" },
    };

    await act(async () => {
      hostMessageListener?.({
        type: "sidebarSyncUpdated",
        hostId: "local",
        result: makeSyncResult({ snapshot: nextSnapshot }),
        reason: "host-message",
      });
      await Promise.resolve();
    });
    await waitFor(() => {
      if (snapshots.at(-1)?.generatedAt !== 2) throw new Error("missing updated snapshot");
    });

    const updatedActions = actionSnapshots.at(-1);
    expect(updatedActions?.applySnapshot).toBe(initialActions?.applySnapshot);
    expect(updatedActions?.refresh).toBe(initialActions?.refresh);
    expect(updatedActions?.setPinned).toBe(initialActions?.setPinned);
  });

  test("invalidates all explicit Session scopes through one global subscription", async () => {
    syncResult = makeSyncResult();
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.projectSessions.summaries("beta"), []);
    queryClient.setQueryData(queryKeys.projectSessions.summaries(null), []);
    queryClient.setQueryData(queryKeys.projectSessions.summaries("beta", "builtin"), []);
    queryClient.setQueryData(queryKeys.projectSessions.summaries(null, "builtin"), []);
    queryClient.setQueryData(queryKeys.projectSessions.detail("session-beta"), {});
    render(
      createElement(TestQueryProvider, {
        client: queryClient,
        children: createElement(Harness, {
          projects: [makeProject("alpha"), makeProject("beta")],
          onSnapshot: () => undefined,
        }),
      }),
    );
    await waitFor(() => {
      if (projectSessionListeners.length !== 1) {
        throw new Error("missing project session listeners");
      }
    });
    const callsBeforeEvent = invokeCalls.length;

    await act(async () => {
      projectSessionListeners[0]?.listener({
        summaryScopes: [{ kind: "project", projectId: "beta" }, { kind: "projectless" }],
        detailInvalidation: {
          kind: "sessions",
          sessionIds: ["session-beta"],
        },
        changeType: "update",
      });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(
        queryClient.getQueryState(queryKeys.projectSessions.summaries("beta"))?.isInvalidated,
      ).toBe(true);
      expect(
        queryClient.getQueryState(queryKeys.projectSessions.summaries(null))?.isInvalidated,
      ).toBe(true);
      expect(
        queryClient.getQueryState(queryKeys.projectSessions.summaries("beta", "builtin"))
          ?.isInvalidated,
      ).toBe(true);
      expect(
        queryClient.getQueryState(queryKeys.projectSessions.summaries(null, "builtin"))
          ?.isInvalidated,
      ).toBe(true);
      expect(
        queryClient.getQueryState(queryKeys.projectSessions.detail("session-beta"))?.isInvalidated,
      ).toBe(true);
    });
    expect(invokeCalls.length).toBe(callsBeforeEvent);
  });
});

describe("useSidebarSectionsCatalog", () => {
  const section = (sectionId: string, name: string, rankKey: number): SidebarSectionSummary => ({
    sectionId,
    kind: "custom",
    name,
    rankKey,
    revision: 1,
    lifecycle: "active",
    directItemCount: 0,
    effectiveSessionCount: 0,
    hasWaiting: false,
    hasRunning: false,
    hasUnread: false,
  });

  test("shows the Sections another window or an Agent changed, and reads nothing as chats run", async () => {
    let stored = [section("review", "Review", 1), section("later", "Later", 2)];
    let reads = 0;
    const listeners = new Set<(event: ProjectSessionsChangeEvent) => void>();
    installWindowApi({
      invoke: async (channel: string) => {
        if (channel === "sidebar-sections:list") reads += 1;
        const items = channel === "sidebar-sections:list" ? stored : [];
        return { items, nextCursor: null, hasMore: false, projectionRevision: reads };
      },
      on: (channel: string, listener: (...args: unknown[]) => void) => {
        if (channel !== "project-sessions-changed") return () => undefined;
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
    const announce = (event: Partial<ProjectSessionsChangeEvent>) =>
      act(async () => {
        for (const listener of listeners)
          listener({
            summaryScopes: [{ kind: "all" }],
            detailInvalidation: { kind: "sessions", sessionIds: [] },
            changeType: "update",
            ...event,
          });
        await Promise.resolve();
      });
    const client = createTestQueryClient();
    const view = renderHook(() => useSidebarSectionsCatalog(), {
      wrapper: ({ children }) => createElement(TestQueryProvider, { client, children }),
    });
    const names = () => view.result.current.sections.map(({ name }) => name);
    await waitFor(() => expect(names()).toEqual(["Review", "Later"]));

    stored = [section("later", "Later", 1), section("review", "Reviewed", 2)];
    await announce({});
    await waitFor(() => expect(names()).toEqual(["Later", "Reviewed"]));

    const settled = reads;
    await announce({
      catalog: { kind: "observation", revision: 2, pageIds: [], threadIds: [] },
    });
    expect(client.isFetching()).toBe(0);
    expect(reads).toBe(settled);
  });
});
