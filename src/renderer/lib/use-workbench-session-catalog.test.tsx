import type { PropsWithChildren } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { installWindowApi } from "@/test/browser-globals";
import { ALL_HOME_SCOPE, homeScope, homeScopeFilter } from "../../shared/home-scope";
import * as codexNavigation from "../features/local-conversation/use-workbench-codex-navigation";
import { makeAttachedSession } from "../components/workbench/workbench-testkit/workbench-shell-fixtures";
import type {
  Project,
  ProjectSession,
  ProjectSessionSummary,
  ProjectSessionSummaryWindow,
  ProjectSessionSummaryWindowInput,
} from "../../shared/types";
import type { WorkbenchLocation } from "../../shared/workbench-layout";
import type { SidebarSectionItem } from "../../shared/sidebar-sections";
import { materializeInitialWorkbenchSessionView } from "../../shared/workbench-session-view";
import {
  applyLegacySessionViewToWorkbenchScene,
  createWorkbenchSceneSurface,
  makeWorkbenchSceneKey,
  materializeInitialWorkbenchScene,
} from "../../shared/workbench-scene";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock("./api", () => ({
  invoke: invokeMock,
}));

import {
  useSessionStart,
  useWorkbenchLibrarySessionLane,
  useWorkbenchSessionCatalog,
  useWorkbenchSessionCollections,
  type WorkbenchSessionCatalogWindowPort,
} from "./use-workbench-session-catalog";
import { queryKeys } from "./query-keys";
import {
  applyProjectSessionChangeBatch,
  invalidateProjectSessionScope,
  presentChatIntents,
  presentReviewDecisions,
} from "./project-session-query-cache";
import { reviewKey, type ReviewDecision } from "./review-decision";
import type { IntentReceipt } from "./local-intents";
import { SIDEBAR_SECTION_ITEMS_QUERY_KEY } from "./sidebar-sections-api";
import { chatChanges, setChatsSettled } from "./workspace-chat-actions";
import { presentSectionItems, workspaceIntentsFor, type SectionRead } from "./workspace-intents";
import { readSectionPlaces } from "./workspace-section-actions";
import { appendProjectSessionSummaryWindow } from "./project-session-summary-window";
import { agentRuntimeRuntime } from "./agent-runtime-runtime";

function makeProject(id: string): Project {
  return {
    id,
    libraryId: "library",
    databaseId: `database:${id}`,
    defaultDatabaseViewId: `view:${id}`,
    lifecycle: "active",
    bindingRevision: 0,
    name: id,
    description: "",
    appearance: {},
    sources: [{ kind: "directory" as const, path: `/work/${id}`, order: 0 }],
    primaryWorkspaceRoot: `/work/${id}`,
    pinned: false,
    pinnedOrder: null,
    created: new Date("2026-01-01T00:00:00.000Z"),
    updated: new Date("2026-01-01T00:00:00.000Z"),
  } as Project;
}

function makeSummary(
  id: string,
  projectId: string | null,
  overrides: Partial<ProjectSessionSummary> = {},
): ProjectSessionSummary {
  return {
    id,
    projectId,
    noThreadFallbackTitle: id,
    displayTitle: id,
    activityAt: 0,
    managed: false,
    pinned: false,
    pinnedOrder: null,
    archived: false,
    archivedAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    wokeAt: null,
    pageTurn: null,
    canManage: true,
    canStop: true,
    unread: false,
    thread: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeWindow(
  items: ProjectSessionSummary[],
  overrides: Partial<ProjectSessionSummaryWindow> = {},
): ProjectSessionSummaryWindow {
  return {
    items,
    totalCount: items.length,
    nextCursor: null,
    hasMore: false,
    projectionRevision: 1,
    ...overrides,
  };
}

function makeWindowPort(
  location: WorkbenchLocation = {
    kind: "session",
    sessionId: "session:alpha",
    projectContextId: "alpha",
  },
): WorkbenchSessionCatalogWindowPort {
  return {
    location,
    scenesByOwnerKey: {},
    setScene: vi.fn(),
    selectSession: vi.fn(),
    presentAutomationSession: vi.fn(),
    selectProject: vi.fn(),
    reconcileMissingSession: vi.fn(),
    reconcileSessionProject: vi.fn(),
    inheritForkedScene: vi.fn(),
  };
}

function createHarness(
  window: WorkbenchSessionCatalogWindowPort,
  options: {
    projects?: Project[];
    expandedProjectIds?: Set<string>;
  } = {},
) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: Infinity,
      },
    },
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    () =>
      useWorkbenchSessionCatalog({
        projects: options.projects ?? [makeProject("alpha")],
        expandedProjectIds: options.expandedProjectIds ?? new Set(["alpha"]),
        window,
      }),
    { wrapper },
  );
  return { client, hook };
}

beforeEach(() => {
  invokeMock.mockReset();
  installWindowApi({
    invoke: async (channel: string, ...args: unknown[]) => {
      if (!isWorkspaceSessionCommand(channel)) {
        return await invokeMock(channel, ...args);
      }
      const request = args[0] as { payload: Record<string, unknown> };
      const value = await invokeMock(
        channel,
        ...legacyWorkspaceSessionArgs(channel, request.payload),
      );
      return {
        ok: true,
        value,
        localCommit: {
          status: "committed",
          commit: {
            store_epoch: "epoch:test",
            commit_seq: 2,
            manifest_hash: "f".repeat(64),
          },
          delivery: null,
        },
      };
    },
  });
});

const WORKSPACE_SESSION_COMMANDS = new Set([
  "project-sessions:archive",
  "project-sessions:unarchive",
  "project-sessions:create",
  "project-sessions:ensure-default-draft",
  "project-sessions:mark-unread",
  "project-sessions:set-snooze",
  "project-sessions:place",
  "project-sessions:rename",
  "project-sessions:set-pinned",
  "project-sessions:set-settled",
]);

function isWorkspaceSessionCommand(channel: string): boolean {
  return WORKSPACE_SESSION_COMMANDS.has(channel);
}

function legacyWorkspaceSessionArgs(channel: string, payload: Record<string, unknown>): unknown[] {
  if (channel === "project-sessions:create") return [payload.input];
  if (channel === "project-sessions:archive" || channel === "project-sessions:unarchive")
    return [payload.sessionId];
  if (channel === "project-sessions:ensure-default-draft") return [payload.projectId];
  if (channel === "project-sessions:place") {
    return [payload.sessionId, payload.placement];
  }
  if (channel === "project-sessions:set-snooze")
    return [payload.sessionId, { snoozedUntil: payload.snoozedUntil }];
  if (channel === "project-sessions:mark-unread") {
    return [payload.sessionId, { unread: payload.unread }];
  }
  if (channel === "project-sessions:rename") return [payload.sessionId, payload.input];
  if (channel === "project-sessions:set-settled") return [payload];
  if (channel === "project-sessions:set-pinned") {
    return [payload.sessionId, { pinned: payload.pinned }];
  }
  throw new Error(`Unexpected Workspace Session command: ${channel}`);
}

test.each(["attachment first", "start refresh first"])(
  "an open Inbox chat leaves its start notice behind (%s)",
  async (order) => {
    const client = new QueryClient();
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const attached = makeAttachedSession();
    const pending = { ...attached, thread: null, executionRef: null };
    invokeMock.mockResolvedValue({
      proposalId: "proposal",
      pageId: "message",
      state: "starting",
      failureMessage: null,
      retryable: false,
    });
    const open = (initialProps: ProjectSession) =>
      renderHook((session: ProjectSession) => useSessionStart(session), {
        wrapper,
        initialProps,
      });
    const chat = open(pending);
    await waitFor(() => expect(chat.result.current?.state).toBe("starting"));

    const refresh = async () => {
      invokeMock.mockResolvedValue(null);
      await act(async () => {
        await client.invalidateQueries({ queryKey: queryKeys.projectSessions.start(attached.id) });
      });
    };
    if (order === "start refresh first") {
      await refresh();
      await waitFor(() => expect(chat.result.current).toBeNull());
    }
    chat.rerender(attached);
    expect(chat.result.current).toBeNull();
    if (order === "attachment first") await refresh();
    chat.unmount();

    const reopened = open(attached);
    expect(reopened.result.current).toBeNull();
    reopened.unmount();
    client.clear();
  },
);

test("a draft that exists only in this window has no start to ask Core about", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  invokeMock.mockClear();
  const session = {
    ...makeAttachedSession(),
    id: "project-draft:1",
    thread: null,
    executionRef: null,
  };
  const draft = renderHook(() => useSessionStart(session, { draft: true }), {
    wrapper: ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(draft.result.current).toBeNull();
  expect(invokeMock).not.toHaveBeenCalled();
  client.clear();
});

describe("useWorkbenchSessionCatalog", () => {
  test("scopes Settled continuations and their retry state to the normalized search", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const first = makeSummary("roadmap", "alpha");
    const next = makeSummary("roadmap-details", "alpha");
    const other = makeSummary("other", "alpha");
    let rejectContinuation!: (error: Error) => void;
    const continuation = new Promise<ProjectSessionSummaryWindow>((_resolve, reject) => {
      rejectContinuation = reject;
    });
    let attempts = 0;
    invokeMock.mockImplementation(
      (_channel: string, _projectId: string | null, input: ProjectSessionSummaryWindowInput) => {
        if (input.query !== "roadmap") return Promise.resolve(makeWindow([other]));
        if (!input.after) {
          return Promise.resolve(
            makeWindow([first], {
              totalCount: 2,
              nextCursor: "roadmap-cursor",
              hasMore: true,
            }),
          );
        }
        attempts += 1;
        return attempts === 1
          ? continuation
          : Promise.resolve(makeWindow([next], { totalCount: 2, projectionRevision: 2 }));
      },
    );
    const { result, rerender } = renderHook(
      ({ search }) =>
        useWorkbenchLibrarySessionLane({
          filter: homeScopeFilter(ALL_HOME_SCOPE),
          order: "settlement",
          lifecycle: "settled",
          enabled: true,
          query: search,
          resolveScene: (session) =>
            materializeInitialWorkbenchScene({
              kind: "session",
              sessionId: session.id,
            }),
        }),
      { wrapper, initialProps: { search: "  roadmap " } },
    );

    await waitFor(() => expect(result.current.collection.totalCount).toBe(2));
    let loadMore!: Promise<void>;
    await act(async () => {
      loadMore = result.current.loadMore();
    });
    expect(result.current.loadingMore).toBe(true);
    await act(async () => {
      rejectContinuation(new Error("Network unavailable"));
      await loadMore;
    });
    expect(result.current.loadingMore).toBe(false);
    expect(result.current.loadMoreFailed).toBe(true);

    rerender({ search: " " });
    await waitFor(() => expect(result.current.collection.projections[0]?.id).toBe(other.id));
    expect(result.current.loadMoreFailed).toBe(false);
    rerender({ search: "roadmap" });
    expect(result.current.collection.projections[0]?.id).toBe(first.id);
    expect(result.current.loadMoreFailed).toBe(true);
    await act(async () => result.current.retry());
    expect(result.current.loadMoreFailed).toBe(false);

    await act(async () => result.current.loadMore());
    await waitFor(() => {
      expect(result.current.collection.projections.map((chat) => chat.id)).toEqual([
        first.id,
        next.id,
      ]);
    });
    expect(result.current.collection.totalCount).toBe(2);
  });

  test("pages and refreshes built-in sidebar lanes independently from the complete picker", async () => {
    const section = makeSummary("section-chat", "alpha");
    const visible = makeSummary("visible-chat", "alpha");
    const next = makeSummary("next-visible-chat", "alpha");
    const moved = makeSummary("moved-into-sidebar", "alpha");
    let revision = 1;
    const windowFor = (projectId: string | null, input: ProjectSessionSummaryWindowInput) => {
      if (projectId === null) return makeWindow([]);
      if (input.placementScope === "all")
        return makeWindow([section, visible], { projectionRevision: revision });
      expect(input.placementScope).toBe("builtin");
      expect(input.order).toBe("manual");
      if (revision === 2) return makeWindow([moved, visible], { projectionRevision: revision });
      if (input.after) {
        expect(input.after).toBe("builtin-next");
        return makeWindow([next], { totalCount: 2 });
      }
      return makeWindow([visible], { totalCount: 2, nextCursor: "builtin-next", hasMore: true });
    };
    const requests: { readonly projectId: string | null; readonly lanes: string[] }[] = [];
    const laneName = (input: ProjectSessionSummaryWindowInput) =>
      `${input.placementScope ?? "all"}:${input.order ?? "activity"}`;
    invokeMock.mockImplementation(
      async (
        channel: string,
        projectId: string | null,
        input: ProjectSessionSummaryWindowInput | readonly ProjectSessionSummaryWindowInput[],
      ) => {
        if (channel === "workspace:tasks:lanes") {
          const lanes = input as readonly ProjectSessionSummaryWindowInput[];
          requests.push({ projectId, lanes: lanes.map(laneName) });
          return lanes.map((lane) => windowFor(projectId, lane));
        }
        expect(channel).toBe("workspace:tasks:list");
        const lane = input as ProjectSessionSummaryWindowInput;
        requests.push({ projectId, lanes: [laneName(lane)] });
        return windowFor(projectId, lane);
      },
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const window = makeWindowPort({ kind: "project", projectId: "alpha" });
    const projects = [makeProject("alpha")];
    const expandedProjectIds = new Set(["alpha"]);
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const hook = renderHook(
      () => {
        const catalog = useWorkbenchSessionCatalog({ projects, expandedProjectIds, window });
        const sidebar = useWorkbenchSessionCollections({
          projects,
          expandedProjectIds,
          activeProjectId: "alpha",
          resolveScene: catalog.resolveScene,
          placementScope: "builtin",
          order: "manual",
        });
        return { catalog, sidebar };
      },
      { wrapper },
    );
    try {
      await waitFor(() =>
        expect(
          hook.result.current.sidebar.collectionsByProject.alpha.projections.map((item) => item.id),
        ).toEqual([visible.id]),
      );
      expect(
        hook.result.current.catalog.collectionsByProject.alpha.projections.map((item) => item.id),
      ).toEqual([section.id, visible.id]);
      // The first screen asks for both lanes of each scope in one request.
      expect(
        [...requests].sort((left, right) =>
          String(left.projectId).localeCompare(String(right.projectId)),
        ),
      ).toEqual([
        { projectId: "alpha", lanes: ["all:activity", "builtin:manual"] },
        { projectId: null, lanes: ["all:activity", "builtin:manual"] },
      ]);
      await act(async () => {
        await hook.result.current.sidebar.loadMore("alpha");
      });
      await waitFor(() =>
        expect(
          hook.result.current.sidebar.collectionsByProject.alpha.projections.map((item) => item.id),
        ).toEqual([visible.id, next.id]),
      );
      expect(
        hook.result.current.catalog.collectionsByProject.alpha.projections.map((item) => item.id),
      ).toEqual([section.id, visible.id]);
      revision = 2;
      await act(async () => {
        await hook.result.current.sidebar.refreshThrough("alpha", revision);
      });
      await waitFor(() =>
        expect(
          hook.result.current.sidebar.collectionsByProject.alpha.projections.map((item) => item.id),
        ).toEqual([moved.id, visible.id]),
      );
      expect(
        client.getQueryData<ProjectSessionSummaryWindow>(
          queryKeys.projectSessions.summaries("alpha"),
        )?.projectionRevision,
      ).toBe(1);
      await act(async () => {
        await hook.result.current.sidebar.retryCollection("alpha");
      });
      expect(
        client.getQueryData<ProjectSessionSummaryWindow>(
          queryKeys.projectSessions.summaries("alpha", "builtin", "manual"),
        )?.projectionRevision,
      ).toBe(2);
      await act(async () => {
        await hook.result.current.catalog.refresh("alpha");
      });
      expect(
        client
          .getQueryData<ProjectSessionSummaryWindow>(queryKeys.projectSessions.summaries("alpha"))
          ?.items.map((item) => item.id),
      ).toEqual([section.id, visible.id]);
    } finally {
      hook.unmount();
      client.clear();
    }
  });

  test("keeps a Runtime Session's persisted Review while hydrating its catalog", async () => {
    const session = makeAttachedSession({
      id: "session:runtime-review",
      thread: null,
      executionRef: { runtimeId: "runtime", threadId: "runtime-thread" },
    });
    const owner = { kind: "session", sessionId: session.id } as const;
    const scene = createWorkbenchSceneSurface(materializeInitialWorkbenchScene(owner), {
      panelId: "right",
      surface: {
        id: "runtime-review",
        kind: "review",
        titleSnapshot: "Review",
        config: { projectId: session.projectId },
        stateKey: 0,
        state: null,
      },
    });
    const window = {
      ...makeWindowPort({
        kind: "session",
        sessionId: session.id,
        projectContextId: session.projectId,
      }),
      scenesByOwnerKey: { [makeWorkbenchSceneKey(owner)]: scene },
    };
    invokeMock.mockImplementation(async (channel: string) =>
      channel === "project-sessions:get" ? session : makeWindow([session]),
    );
    const { hook } = createHarness(window);
    try {
      await waitFor(() => expect(hook.result.current.activeProjection?.id).toBe(session.id));
      expect(hook.result.current.activeProjection?.tabs).toEqual([
        expect.objectContaining({ id: "runtime-review", kind: "review" }),
      ]);
      expect(window.setScene).not.toHaveBeenCalled();
    } finally {
      hook.unmount();
    }
  });

  test("forks a Runtime child into an independently bound Session without native writers or transcript reads", async () => {
    const source = makeAttachedSession({
      id: "runtime-source",
      thread: null,
      executionRef: { runtimeId: "runtime", threadId: "root" },
    });
    const forked = makeAttachedSession({
      id: "runtime-fork",
      thread: null,
      executionRef: { runtimeId: "runtime", threadId: "fork-root" },
    });
    invokeMock.mockImplementation(async (channel: string) =>
      channel === "project-sessions:get" ? forked : makeWindow([]),
    );
    const fork = vi.spyOn(agentRuntimeRuntime, "fork").mockResolvedValue({
      sessionId: forked.id,
      projectId: "alpha",
      threadId: "fork-root",
      sourceSessionId: source.id,
      relocation: { from: "/repo", to: "/worktrees/fork/repo" },
    });
    const window = makeWindowPort({ kind: "project", projectId: "alpha" });
    const { hook } = createHarness(window);
    try {
      await waitFor(() =>
        expect(hook.result.current.collectionsByProject.alpha.state.kind).toBe("ready"),
      );
      let result!: Awaited<ReturnType<typeof hook.result.current.fork>>;
      await act(async () => {
        result = await hook.result.current.fork(source, {
          target: "newWorktree",
          turnId: "source-run",
          sourceThreadId: "child",
          localEnvironmentConfigPath: "environment.json",
          message: "Draft continuation",
        });
      });
      expect(fork).toHaveBeenCalledWith(
        expect.objectContaining({
          source: { sessionId: source.id, threadId: "child" },
          environment: "worktree",
          sourceRunId: "source-run",
          runInEnvironmentPath: "environment.json",
        }),
      );
      expect(result).toMatchObject({
        session: { id: forked.id, thread: null, executionRef: forked.executionRef },
        threadId: "fork-root",
        composerIntent: { prompt: "Draft continuation" },
      });
      // The fork starts with the source's side panel, moved to its own worktree.
      expect(window.inheritForkedScene).toHaveBeenCalledWith({
        sourceSessionId: source.id,
        targetSessionId: forked.id,
        relocation: { from: "/repo", to: "/worktrees/fork/repo" },
      });
      expect(
        invokeMock.mock.calls.filter(([channel]) =>
          ["project-sessions:fork", "agent-runtime:session:read", "codex:thread:resume"].includes(
            channel,
          ),
        ),
      ).toHaveLength(0);
    } finally {
      fork.mockRestore();
      hook.unmount();
    }
  });
  test("keeps a local native import passive instead of acquiring a legacy fork owner", async () => {
    invokeMock.mockResolvedValue(makeWindow([]));
    const source = makeAttachedSession({ executionRef: null });
    const { hook } = createHarness(makeWindowPort({ kind: "project", projectId: "alpha" }));
    await waitFor(() =>
      expect(hook.result.current.collectionsByProject.alpha.state.kind).toBe("ready"),
    );
    await act(async () => {
      await expect(hook.result.current.fork(source, { target: "local" })).rejects.toThrow(
        "no execution owner",
      );
    });
    expect(invokeMock.mock.calls.some(([channel]) => channel === "project-sessions:fork")).toBe(
      false,
    );
    hook.unmount();
  });
  test("keeps loading distinct from an empty catalog", async () => {
    let resolveProject: ((value: ProjectSessionSummaryWindow) => void) | null = null;
    invokeMock.mockImplementation((channel: string, projectId: string | null) => {
      if (channel === "project-sessions:get") {
        return Promise.resolve(makeSummary("session:alpha", "alpha") as ProjectSession);
      }
      expect(channel).toBe("workspace:tasks:list");
      if (projectId === null) return Promise.resolve(makeWindow([]));
      return new Promise<ProjectSessionSummaryWindow>((resolve) => {
        resolveProject = resolve;
      });
    });
    const window = makeWindowPort();
    const { hook } = createHarness(window);

    expect(hook.result.current.collectionsByProject.alpha.state).toEqual({ kind: "loading" });
    expect(hook.result.current.selectedDetailReady).toBe(false);
    expect(window.reconcileMissingSession).not.toHaveBeenCalled();

    await act(async () => {
      resolveProject?.(makeWindow([makeSummary("session:alpha", "alpha")]));
    });
    await waitFor(() => {
      expect(hook.result.current.selectedDetailReady).toBe(true);
    });
    expect(hook.result.current.active?.domain.id).toBe("session:alpha");
  });

  test("treats a Project with no Sessions as a ready empty collection", async () => {
    invokeMock.mockImplementation((channel: string) => {
      expect(channel).toBe("workspace:tasks:list");
      return Promise.resolve(makeWindow([]));
    });
    const window = makeWindowPort({
      kind: "project",
      projectId: "alpha",
    });
    const { hook } = createHarness(window);

    expect(hook.result.current.selectedDetailReady).toBe(true);
    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.state).toEqual({
        kind: "ready",
        refreshing: false,
        refreshError: null,
      });
    });
    expect(hook.result.current.collectionsByProject.alpha.projections).toEqual([]);
    expect(invokeMock.mock.calls.some(([channel]) => channel === "project-sessions:get")).toBe(
      false,
    );
  });

  test("isolates loading state between Session scopes", async () => {
    let resolveProjectless: ((value: ProjectSessionSummaryWindow) => void) | null = null;
    invokeMock.mockImplementation((channel: string, projectId: string | null) => {
      expect(channel).toBe("workspace:tasks:list");
      if (projectId === "alpha") return Promise.resolve(makeWindow([]));
      return new Promise<ProjectSessionSummaryWindow>((resolve) => {
        resolveProjectless = resolve;
      });
    });
    const { hook } = createHarness(
      makeWindowPort({
        kind: "project",
        projectId: "alpha",
      }),
    );

    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.state.kind).toBe("ready");
    });
    expect(hook.result.current.projectlessCollection.state.kind).toBe("loading");

    await act(async () => {
      resolveProjectless?.(makeWindow([]));
    });
  });

  test("keeps an unrequested inactive Project scope idle", async () => {
    invokeMock.mockImplementation((channel: string) => {
      expect(channel).toBe("workspace:tasks:list");
      return Promise.resolve(makeWindow([]));
    });
    const { hook } = createHarness(makeWindowPort({ kind: "project", projectId: "alpha" }), {
      projects: [makeProject("alpha"), makeProject("beta")],
      expandedProjectIds: new Set(),
    });

    expect(hook.result.current.collectionsByProject.beta.state).toEqual({ kind: "idle" });
    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.state.kind).toBe("ready");
    });
    expect(invokeMock.mock.calls.some(([, projectId]) => projectId === "beta")).toBe(false);
  });

  test("exposes a scope-local error that can be retried", async () => {
    let alphaAttempt = 0;
    invokeMock.mockImplementation((channel: string, projectId: string | null) => {
      expect(channel).toBe("workspace:tasks:list");
      if (projectId === null) return Promise.resolve(makeWindow([]));
      alphaAttempt += 1;
      if (alphaAttempt === 1) {
        return Promise.reject(new Error("Alpha is temporarily unavailable"));
      }
      return Promise.resolve(makeWindow([]));
    });
    const { hook } = createHarness(
      makeWindowPort({
        kind: "project",
        projectId: "alpha",
      }),
    );

    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.state).toEqual({
        kind: "error",
        message: "Alpha is temporarily unavailable",
      });
    });

    await act(async () => {
      await hook.result.current.retryCollection("alpha");
    });
    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.state.kind).toBe("ready");
    });
  });

  test("keeps cached rows ready through a failing background refresh", async () => {
    let refreshAlpha = false;
    let rejectRefresh: ((reason: Error) => void) | null = null;
    invokeMock.mockImplementation((channel: string, projectId: string | null) => {
      expect(channel).toBe("workspace:tasks:list");
      if (projectId === null) return Promise.resolve(makeWindow([]));
      if (!refreshAlpha) {
        return Promise.resolve(makeWindow([makeSummary("session:alpha", "alpha")]));
      }
      return new Promise<ProjectSessionSummaryWindow>((_resolve, reject) => {
        rejectRefresh = reject;
      });
    });
    const { client, hook } = createHarness(
      makeWindowPort({
        kind: "project",
        projectId: "alpha",
      }),
    );

    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.state.kind).toBe("ready");
    });
    refreshAlpha = true;
    act(() => {
      void client.invalidateQueries({
        queryKey: queryKeys.projectSessions.summaries("alpha"),
        exact: true,
      });
    });
    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.state).toEqual({
        kind: "ready",
        refreshing: true,
        refreshError: null,
      });
    });
    expect(hook.result.current.collectionsByProject.alpha.projections).toHaveLength(1);

    await act(async () => {
      rejectRefresh?.(new Error("Refresh failed"));
    });
    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.state).toEqual({
        kind: "ready",
        refreshing: false,
        refreshError: "Refresh failed",
      });
    });
    expect(hook.result.current.collectionsByProject.alpha.projections[0]?.id).toBe("session:alpha");
  });

  test("does not let an older in-flight TaskWindow refetch overwrite a committed refresh", async () => {
    let alphaReads = 0;
    let resolveOlderRefetch!: (window: ProjectSessionSummaryWindow) => void;
    invokeMock.mockImplementation((channel: string, projectId: string | null) => {
      expect(channel).toBe("workspace:tasks:list");
      if (projectId === null) return Promise.resolve(makeWindow([]));
      alphaReads += 1;
      if (alphaReads === 1) {
        return Promise.resolve(
          makeWindow([makeSummary("session:alpha", "alpha")], { projectionRevision: 1 }),
        );
      }
      if (alphaReads === 2) {
        return new Promise<ProjectSessionSummaryWindow>((resolve) => {
          resolveOlderRefetch = resolve;
        });
      }
      return Promise.resolve(
        makeWindow([makeSummary("session:beta", "alpha"), makeSummary("session:alpha", "alpha")], {
          projectionRevision: 2,
        }),
      );
    });
    const { client, hook } = createHarness(makeWindowPort());
    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.projectionRevision).toBe(1);
    });

    let olderRefetch!: Promise<void>;
    act(() => {
      olderRefetch = client.invalidateQueries({
        queryKey: queryKeys.projectSessions.summaries("alpha"),
        exact: true,
      });
    });
    await waitFor(() => {
      expect(alphaReads).toBe(2);
    });
    await act(async () => {
      await hook.result.current.refreshThrough("alpha", 2);
    });
    await act(async () => {
      resolveOlderRefetch(
        makeWindow([makeSummary("session:alpha", "alpha")], { projectionRevision: 1 }),
      );
      await olderRefetch;
    });

    expect(
      client.getQueryData<ProjectSessionSummaryWindow>(
        queryKeys.projectSessions.summaries("alpha"),
      ),
    ).toEqual(
      makeWindow([makeSummary("session:beta", "alpha"), makeSummary("session:alpha", "alpha")], {
        projectionRevision: 2,
      }),
    );
    await waitFor(() => {
      expect(
        hook.result.current.collectionsByProject.alpha.projections.map(
          (projection) => projection.id,
        ),
      ).toEqual(["session:beta", "session:alpha"]);
    });
  });

  test("hydrates selected detail while preserving an explicit window view", async () => {
    const persistedView = materializeInitialWorkbenchSessionView({
      id: "session:alpha",
      projectId: "alpha",
      databaseViewId: null,
    });
    const persistedScene = applyLegacySessionViewToWorkbenchScene(
      materializeInitialWorkbenchScene({
        kind: "session",
        sessionId: "session:alpha",
      }),
      persistedView,
    );
    const window = {
      ...makeWindowPort(),
      scenesByOwnerKey: {
        [makeWorkbenchSceneKey({
          kind: "session",
          sessionId: "session:alpha",
        })]: persistedScene,
      },
    };
    const thread = {
      threadId: "thread:alpha",
      cwd: "/work/alpha",
      executionProfile: null,
      backendBinding: { driver: "codex", instanceId: "codex" },
      managedWorktreePath: null,
      projectlessOutputDirectory: null,
      projectlessWorkspaceBrowserRoot: null,
    } as ProjectSession["thread"];
    const summary = makeSummary("session:alpha", "alpha", {
      thread: {
        threadId: "thread:alpha",
        cwd: "/work/alpha",
      } as ProjectSessionSummary["thread"],
    });
    const detail: ProjectSession = {
      ...summary,
      thread: {
        ...thread,
      } as NonNullable<ProjectSession["thread"]>,
    };
    invokeMock.mockImplementation((channel: string, value: string | null) => {
      if (channel === "workspace:tasks:list") {
        return Promise.resolve(makeWindow(value === "alpha" ? [summary] : []));
      }
      if (channel === "project-sessions:get") {
        return Promise.resolve(detail);
      }
      throw new Error(`Unexpected channel: ${channel}`);
    });
    const { hook } = createHarness(window);

    await waitFor(() => {
      expect(hook.result.current.active?.domain.thread?.threadId).toBe("thread:alpha");
    });
    expect(hook.result.current.active?.scene).toStrictEqual(persistedScene);
    expect(window.setScene).not.toHaveBeenCalled();
  });

  test("hydrates the exact selected Session outside the bounded summary window", async () => {
    const selected = makeSummary("session:beyond-first-window", "alpha") as ProjectSession;
    const firstSummary = makeSummary("session:first", "alpha");
    invokeMock.mockImplementation((channel: string, value: string | null) => {
      if (channel === "workspace:tasks:list") {
        return Promise.resolve(makeWindow(value === "alpha" ? [firstSummary] : []));
      }
      if (channel === "project-sessions:get") {
        expect(value).toBe("session:beyond-first-window");
        return Promise.resolve(selected);
      }
      throw new Error(`Unexpected channel: ${channel}`);
    });
    const window = makeWindowPort({
      kind: "session",
      sessionId: "session:beyond-first-window",
      projectContextId: "alpha",
    });
    const { hook } = createHarness(window);

    await waitFor(() => {
      expect(hook.result.current.active?.domain.id).toBe("session:beyond-first-window");
    });
    expect(hook.result.current.active?.domain.id).not.toBe("session:first");
    expect(window.reconcileMissingSession).not.toHaveBeenCalled();
  });

  test("reconciles only an authoritative missing exact Session", async () => {
    invokeMock.mockImplementation((channel: string, value: string | null) => {
      if (channel === "workspace:tasks:list") {
        return Promise.resolve(
          makeWindow(value === "alpha" ? [makeSummary("session:first", "alpha")] : []),
        );
      }
      if (channel === "project-sessions:get") return Promise.resolve(null);
      throw new Error(`Unexpected channel: ${channel}`);
    });
    const window = makeWindowPort({
      kind: "session",
      sessionId: "session:missing",
      projectContextId: "alpha",
    });
    const { hook } = createHarness(window);

    await waitFor(() => {
      expect(window.reconcileMissingSession).toHaveBeenCalledWith("session:missing");
    });
    expect(hook.result.current.active).toBeNull();
  });

  test("keeps exact location on a transient detail error", async () => {
    invokeMock.mockImplementation((channel: string) => {
      if (channel === "workspace:tasks:list") {
        return Promise.resolve(makeWindow([]));
      }
      if (channel === "project-sessions:get") {
        return Promise.reject(new Error("temporary outage"));
      }
      throw new Error(`Unexpected channel: ${channel}`);
    });
    const window = makeWindowPort({
      kind: "session",
      sessionId: "session:restore",
      projectContextId: "alpha",
    });
    const { hook } = createHarness(window);

    await waitFor(() => {
      expect(hook.result.current.selectedDetailError).toBe("temporary outage");
    });
    expect(window.reconcileMissingSession).not.toHaveBeenCalled();
    expect(window.location).toEqual({
      kind: "session",
      sessionId: "session:restore",
      projectContextId: "alpha",
    });
  });

  test("prefetches detail without fetching a full session list or board", async () => {
    const detail = makeSummary("session:alpha", "alpha") as ProjectSession;
    invokeMock.mockImplementation((channel: string, value: string | null) => {
      if (channel === "workspace:tasks:list") {
        return Promise.resolve(
          makeWindow(value === "alpha" ? [makeSummary("session:alpha", "alpha")] : []),
        );
      }
      if (channel === "project-sessions:get") return Promise.resolve(detail);
      throw new Error(`Unexpected channel: ${channel}`);
    });
    const { hook } = createHarness(makeWindowPort());
    await waitFor(() => {
      expect(hook.result.current.selectedDetailReady).toBe(true);
    });

    await act(async () => {
      await hook.result.current.prefetch("session:alpha");
    });

    expect(invokeMock).toHaveBeenCalledWith("project-sessions:get", "session:alpha");
    expect(
      invokeMock.mock.calls.some(
        ([channel]) => channel === "project-sessions:list" || channel === "boards:by-project",
      ),
    ).toBe(false);
  });

  test("appends a bounded continuation without duplicating summaries", async () => {
    invokeMock.mockImplementation(
      (channel: string, projectId: string | null, input?: { after?: string }) => {
        if (channel !== "workspace:tasks:list") {
          throw new Error(`Unexpected channel: ${channel}`);
        }
        if (projectId === null) return Promise.resolve(makeWindow([]));
        if (input?.after === "cursor:one") {
          return Promise.resolve(
            makeWindow([
              makeSummary("session:alpha", "alpha"),
              makeSummary("session:beta", "alpha"),
            ]),
          );
        }
        return Promise.resolve(
          makeWindow([makeSummary("session:alpha", "alpha")], {
            hasMore: true,
            nextCursor: "cursor:one",
          }),
        );
      },
    );
    const { client, hook } = createHarness(makeWindowPort());
    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.hasMore).toBe(true);
    });

    await act(async () => {
      await hook.result.current.loadMore("alpha");
    });

    expect(
      client
        .getQueryData<ProjectSessionSummaryWindow>(queryKeys.projectSessions.summaries("alpha"))
        ?.items.map((item) => item.id),
    ).toEqual(["session:alpha", "session:beta"]);
  });

  test("ignores a continuation when the cached first page has a different cursor", async () => {
    let resolveContinuation!: (window: ProjectSessionSummaryWindow) => void;
    invokeMock.mockImplementation(
      (channel: string, projectId: string | null, input?: { after?: string }) => {
        if (channel !== "workspace:tasks:list") {
          throw new Error(`Unexpected channel: ${channel}`);
        }
        if (projectId === null) return Promise.resolve(makeWindow([]));
        if (input?.after === "cursor:one") {
          return new Promise<ProjectSessionSummaryWindow>((resolve) => {
            resolveContinuation = resolve;
          });
        }
        return Promise.resolve(
          makeWindow([makeSummary("session:alpha", "alpha")], {
            hasMore: true,
            nextCursor: "cursor:one",
            projectionRevision: 1,
          }),
        );
      },
    );
    const { client, hook } = createHarness(makeWindowPort());
    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.hasMore).toBe(true);
    });

    let loadMore!: Promise<void>;
    act(() => {
      loadMore = hook.result.current.loadMore("alpha");
    });
    client.setQueryData<ProjectSessionSummaryWindow>(
      queryKeys.projectSessions.summaries("alpha"),
      makeWindow([makeSummary("session:beta", "alpha")], {
        hasMore: true,
        nextCursor: "cursor:two",
        projectionRevision: 2,
      }),
    );
    await act(async () => {
      resolveContinuation(
        makeWindow([makeSummary("session:stale", "alpha")], { projectionRevision: 1 }),
      );
      await loadMore;
    });

    expect(
      client
        .getQueryData<ProjectSessionSummaryWindow>(queryKeys.projectSessions.summaries("alpha"))
        ?.items.map((item) => item.id),
    ).toEqual(["session:beta"]);
    expect(
      client.getQueryData<ProjectSessionSummaryWindow>(queryKeys.projectSessions.summaries("alpha"))
        ?.projectionRevision,
    ).toBe(2);
  });

  test("seeds mutation responses in the Query detail cache", async () => {
    const current = makeSummary("session:alpha", "alpha") as ProjectSession;
    const updated = { ...current, unread: true };
    invokeMock.mockImplementation((channel: string, value: string | null) => {
      if (channel === "workspace:tasks:list") {
        return Promise.resolve(makeWindow(value === "alpha" ? [current] : []));
      }
      if (channel === "project-sessions:get") {
        return Promise.resolve(current);
      }
      if (channel === "project-sessions:mark-unread") {
        return Promise.resolve(updated);
      }
      throw new Error(`Unexpected channel: ${channel}`);
    });
    const { client, hook } = createHarness(makeWindowPort());
    await waitFor(() => {
      expect(hook.result.current.selectedDetailReady).toBe(true);
    });

    await act(async () => {
      await hook.result.current.markUnread(current, true);
    });

    expect(
      client.getQueryData<ProjectSession>(queryKeys.projectSessions.detail(current.id))?.unread,
    ).toBe(true);
  });

  test("commits accepted reminder times and clearing to detail and summary", async () => {
    const current = makeSummary("session:alpha", "alpha") as ProjectSession;
    const snoozedUntil = "2026-11-02T09:00:00.000Z";
    invokeMock.mockImplementation(
      (channel: string, value: string | null, input?: { snoozedUntil: string | null }) => {
        if (channel === "workspace:tasks:list")
          return Promise.resolve(makeWindow(value === "alpha" ? [current] : []));
        if (channel === "project-sessions:get") return Promise.resolve(current);
        if (channel === "project-sessions:set-snooze")
          return Promise.resolve({ ...current, snoozedUntil: input!.snoozedUntil });
        throw new Error(`Unexpected channel: ${channel}`);
      },
    );
    const { client, hook } = createHarness(makeWindowPort());
    await waitFor(() => expect(hook.result.current.selectedDetailReady).toBe(true));
    await act(async () => {
      await hook.result.current.setSnooze(current, snoozedUntil);
    });
    expect(
      client.getQueryData<ProjectSession>(queryKeys.projectSessions.detail(current.id))
        ?.snoozedUntil,
    ).toBe(snoozedUntil);
    expect(
      client.getQueryData<ProjectSessionSummaryWindow>(queryKeys.projectSessions.summaries("alpha"))
        ?.items[0]?.snoozedUntil,
    ).toBe(snoozedUntil);
    await act(async () => {
      await hook.result.current.setSnooze(current, null);
    });
    expect(
      client.getQueryData<ProjectSession>(queryKeys.projectSessions.detail(current.id))
        ?.snoozedUntil,
    ).toBeNull();
  });

  test("shows gestures on a chat outside every Project at once, over reads that began before them", async () => {
    const current = makeSummary("session:loose", null) as ProjectSession;
    const answer: Record<string, (value: ProjectSession) => void> = {};
    invokeMock.mockImplementation((channel: string, value: string | null) => {
      if (channel === "workspace:tasks:list")
        return Promise.resolve(makeWindow(value === null ? [current] : []));
      if (channel === "project-sessions:get") return Promise.resolve(current);
      return new Promise<ProjectSession>((resolve) => {
        answer[channel] = resolve;
      });
    });
    const { client, hook } = createHarness(
      makeWindowPort({ kind: "session", sessionId: current.id, projectContextId: null }),
    );
    const listed = () => hook.result.current.projectlessCollection.presentations[0]?.domain;
    // Each read brings a newer activity time, which tells when the list has taken it.
    const read = async (row: ProjectSessionSummary, projectionRevision: number) => {
      const activityAt = (listed()?.activityAt ?? 0) + 1;
      await act(async () => {
        client.setQueryData(
          queryKeys.projectSessions.summaries(null),
          makeWindow([{ ...row, activityAt }], { projectionRevision }),
        );
        await Promise.resolve();
      });
      await waitFor(() => expect(listed()?.activityAt).toBe(activityAt));
    };
    await waitFor(() => expect(hook.result.current.selectedDetailReady).toBe(true));

    let pin!: Promise<unknown>;
    let rename!: Promise<unknown>;
    await act(async () => {
      pin = hook.result.current.setPinned(current, true);
      rename = hook.result.current.rename(current, "Roadmap");
      await Promise.resolve();
    });
    const both = { pinned: true, displayTitle: "Roadmap" };
    expect(listed()).toMatchObject(both);
    expect(hook.result.current.active?.domain).toMatchObject(both);
    // The later gesture waits for the earlier one, whose answer must not undo it.
    expect(Object.keys(answer)).toEqual(["project-sessions:set-pinned"]);

    await read(current, 1);
    expect(listed()).toMatchObject(both);

    await act(async () => {
      answer["project-sessions:set-pinned"]!({ ...current, pinned: true });
      await pin;
    });
    expect(listed()).toMatchObject(both);
    await waitFor(() => expect(answer["project-sessions:rename"]).toBeDefined());
    await act(async () => {
      answer["project-sessions:rename"]!({ ...current, ...both });
      await rename;
    });
    await read(current, 1);
    expect(listed()).toMatchObject(both);

    // From the commit on, Core's rows win, whatever they say.
    await read({ ...current, displayTitle: "Named elsewhere" }, 2);
    expect(listed()).toMatchObject({ pinned: false, displayTitle: "Named elsewhere" });
  });

  test("undoing an archive shows the chat again at once, after every list has dropped it", async () => {
    const kept = makeSummary("session:kept", "alpha") as ProjectSession;
    const archived = makeSummary("session:archived", "alpha") as ProjectSession;
    invokeMock.mockImplementation((channel: string, value: string | null) => {
      if (channel === "workspace:tasks:list")
        return Promise.resolve(makeWindow(value === "alpha" ? [kept, archived] : []));
      if (channel === "project-sessions:get") return Promise.resolve(kept);
      if (channel === "project-sessions:archive") return Promise.resolve(archived);
      return new Promise(() => {});
    });
    const { client, hook } = createHarness(
      makeWindowPort({ kind: "session", sessionId: kept.id, projectContextId: "alpha" }),
    );
    const listed = () =>
      hook.result.current.collectionsByProject.alpha!.presentations.map(({ domain }) => domain.id);
    await waitFor(() => expect(listed()).toContain(archived.id));

    await act(async () => {
      await hook.result.current.archive(archived);
    });
    expect(listed()).toEqual([kept.id]);
    await act(async () => {
      client.setQueryData(
        queryKeys.projectSessions.summaries("alpha"),
        makeWindow([kept], { projectionRevision: 2 }),
      );
      await Promise.resolve();
    });
    expect(listed()).toEqual([kept.id]);

    await act(async () => {
      void hook.result.current.unarchive(archived);
      await Promise.resolve();
    });
    expect(listed()).toContain(archived.id);
  });

  test("undoing a settle files the chats back between the Section neighbours that stayed", async () => {
    const client = new QueryClient();
    const row = (id: string): SidebarSectionItem => ({
      placementId: `session:${id}`,
      rankKey: 0,
      revision: 1,
      kind: "session",
      session: makeSummary(id, null),
    });
    const key = [...SIDEBAR_SECTION_ITEMS_QUERY_KEY, "release"];
    const shown = () =>
      presentSectionItems(
        "release",
        client.getQueryData<SectionRead<SidebarSectionItem>>(key)!,
        workspaceIntentsFor(client).getSnapshot(),
      ).map(({ placementId }) => placementId.slice("session:".length));
    client.setQueryData(key, { items: ["a", "b", "c", "d"].map(row), projectionRevision: 1 });
    invokeMock.mockImplementation(async (_channel, input) => ({
      changedSessionIds: (input as { sessionIds: string[] }).sessionIds,
    }));

    const places = readSectionPlaces(client, ["b", "c"]);
    await setChatsSettled(client, ["b", "c"], true);
    expect(shown()).toEqual(["a", "d"]);
    // Core lists a Section without the chats that settled out of it, though they stay filed there.
    client.setQueryData(key, { items: ["a", "d"].map(row), projectionRevision: 1 });
    const reopening = setChatsSettled(client, ["b", "c"], false, places);
    expect(shown()).toEqual(["a", "b", "c", "d"]);
    await reopening;
    client.clear();
  });

  test("a refused gesture returns to what Core says now, and keeps the others", async () => {
    const current = makeSummary("session:alpha", "alpha") as ProjectSession;
    let rejectPin!: (error: Error) => void;
    invokeMock.mockImplementation((channel: string, value: string | null) => {
      if (channel === "workspace:tasks:list")
        return Promise.resolve(makeWindow(value === "alpha" ? [current] : []));
      if (channel === "project-sessions:get") return Promise.resolve(current);
      if (channel === "project-sessions:mark-unread") return new Promise(() => {});
      return new Promise<ProjectSession>((_resolve, reject) => {
        rejectPin = reject;
      });
    });
    const { client, hook } = createHarness(makeWindowPort());
    const listed = () => hook.result.current.collectionsByProject.alpha!.presentations[0]?.domain;
    await waitFor(() => expect(hook.result.current.selectedDetailReady).toBe(true));

    let pin!: Promise<unknown>;
    await act(async () => {
      pin = hook.result.current.setPinned(current, true);
      void hook.result.current.markUnread(current, true);
      await Promise.resolve();
    });
    expect(listed()).toMatchObject({ pinned: true, unread: true });

    const newer = { ...current, displayTitle: "Newer title" };
    const failure = new Error("pin failed");
    await act(async () => {
      client.setQueryData(queryKeys.projectSessions.detail(current.id), newer);
      client.setQueryData(
        queryKeys.projectSessions.summaries("alpha"),
        makeWindow([newer], { projectionRevision: 2 }),
      );
      rejectPin(failure);
      await expect(pin).rejects.toBe(failure);
    });

    const shown = { pinned: false, unread: true, displayTitle: "Newer title" };
    expect(listed()).toMatchObject(shown);
    expect(hook.result.current.active?.domain).toMatchObject(shown);
  });

  test("selects projectless sessions through the WindowState command port", async () => {
    invokeMock.mockImplementation((channel: string, projectId: string | null) => {
      if (channel !== "workspace:tasks:list") {
        throw new Error(`Unexpected channel: ${channel}`);
      }
      return Promise.resolve(
        makeWindow(
          projectId === null
            ? [makeSummary("session:projectless", null)]
            : [makeSummary("session:alpha", "alpha")],
        ),
      );
    });
    const window = makeWindowPort();
    const { hook } = createHarness(window);
    await waitFor(() => {
      expect(hook.result.current.selectedDetailReady).toBe(true);
    });

    act(() => {
      hook.result.current.select(hook.result.current.projectlessCollection.presentations[0]);
    });

    expect(window.selectSession).toHaveBeenCalledWith({
      id: "session:projectless",
      projectId: null,
    });
  });

  test("dispatches a newly resolved Thread before committing its Session route", async () => {
    invokeMock.mockImplementation(() => Promise.resolve(makeWindow([])));
    const window = makeWindowPort({ kind: "library" });
    const { hook } = createHarness(window);
    const order: string[] = [];
    const session = makeAttachedSession({
      id: "session:newly-resolved",
      threadId: "thread:resolved",
    });
    const dispatch = vi
      .spyOn(codexNavigation, "dispatchWorkbenchCodexNavigation")
      .mockImplementation(() => {
        order.push("dispatch");
      });
    vi.mocked(window.selectSession).mockImplementation(() => {
      order.push("route");
    });
    try {
      await act(async () => {
        hook.result.current.select(session);
        await Promise.resolve();
      });
      expect(order).toEqual(["dispatch", "route"]);
      expect(dispatch).toHaveBeenCalledWith(session.thread);
    } finally {
      dispatch.mockRestore();
    }
  });

  test("ensures the Core-owned default draft without scanning ordinary threadless Sessions", async () => {
    const ordinary = makeSummary("session:page-chat", "alpha", {
      displayTitle: "Page workspace",
    });
    const ensured = makeSummary("session:default", "alpha", {
      noThreadFallbackTitle: "New chat",
      displayTitle: "New chat",
    }) as ProjectSession;
    invokeMock.mockImplementation((channel: string, ...args: unknown[]) => {
      if (channel === "workspace:tasks:list") {
        return Promise.resolve(makeWindow([ordinary]));
      }
      if (channel === "project-sessions:ensure-default-draft") {
        expect(args).toEqual(["alpha"]);
        return Promise.resolve(ensured);
      }
      throw new Error(`Unexpected channel: ${channel}`);
    });
    const window = makeWindowPort({ kind: "project", projectId: "alpha" });
    const { client, hook } = createHarness(window);
    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.state.kind).toBe("ready");
    });

    let presentation!: Awaited<ReturnType<typeof hook.result.current.ensureDefaultDraft>>;
    await act(async () => {
      presentation = await hook.result.current.ensureDefaultDraft("alpha");
    });

    expect(presentation.domain.id).toBe("session:default");
    expect(
      client.getQueryData<ProjectSession>(queryKeys.projectSessions.detail("session:default"))?.id,
    ).toBe("session:default");
    expect(invokeMock.mock.calls.some(([channel]) => channel === "project-sessions:get")).toBe(
      false,
    );
  });

  test("commits canonical Session order for a pre-thread New Chat", async () => {
    const chat = makeSummary("session:chat", "alpha", { activityAt: 1 });
    const draft = makeSummary("session:draft", "alpha", {
      displayTitle: "New chat",
      activityAt: 2,
    });
    let canonical = [chat, draft];
    let projectionRevision = 1;
    invokeMock.mockImplementation((channel: string, ...args: unknown[]) => {
      if (channel === "workspace:tasks:list") {
        return Promise.resolve(makeWindow(canonical, { projectionRevision }));
      }
      if (channel === "project-sessions:place") {
        expect(args).toEqual(["session:draft", { kind: "before", sessionId: "session:chat" }]);
        canonical = [draft, chat];
        projectionRevision += 1;
        return Promise.resolve();
      }
      throw new Error(`Unexpected channel: ${channel}`);
    });
    const { hook } = createHarness(makeWindowPort({ kind: "project", projectId: "alpha" }));
    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.presentations).toHaveLength(2);
    });

    await act(async () => {
      await hook.result.current.place("session:draft", {
        kind: "before",
        sessionId: "session:chat",
      });
    });

    await waitFor(() => {
      expect(
        hook.result.current.collectionsByProject.alpha.presentations.map(
          (presentation) => presentation.domain.id,
        ),
      ).toEqual(["session:draft", "session:chat"]);
    });
  });

  test("creates explicitly ordinary Sessions with the caller's title snapshot", async () => {
    const created = makeSummary("session:page-chat", "alpha", {
      noThreadFallbackTitle: "Roadmap",
      displayTitle: "Roadmap",
    }) as ProjectSession;
    invokeMock.mockImplementation((channel: string, ...args: unknown[]) => {
      if (channel === "workspace:tasks:list") {
        return Promise.resolve(makeWindow([]));
      }
      if (channel === "project-sessions:create") {
        expect(args).toEqual([
          {
            projectId: "alpha",
            noThreadFallbackTitle: "Roadmap",
            initialPageIds: [],
          },
        ]);
        return Promise.resolve(created);
      }
      throw new Error(`Unexpected channel: ${channel}`);
    });
    const window = makeWindowPort({ kind: "project", projectId: "alpha" });
    const { hook } = createHarness(window);
    await waitFor(() => {
      expect(hook.result.current.collectionsByProject.alpha.state.kind).toBe("ready");
    });

    let presentation!: Awaited<ReturnType<typeof hook.result.current.createOrdinarySession>>;
    await act(async () => {
      presentation = await hook.result.current.createOrdinarySession("alpha", "Roadmap");
    });

    expect(presentation.domain.id).toBe("session:page-chat");
  });
});

describe("accepted reviews in chat lists", () => {
  const turn = {
    page_id: "page:login",
    episode: "episode:login",
    actor: { kind: "members" },
    reason: "review",
    since: "2026-01-01T00:00:00.000Z",
    hold: null,
  } as const;
  const chat = makeSummary("login", "alpha", { pageTurn: turn });
  const open = queryKeys.projectSessions.summaries("alpha", "all", "attention", "open");
  const scope = homeScopeFilter(homeScope(["alpha"]));
  const settled = queryKeys.projectSessions.librarySummaries(scope, "settlement", "settled");
  const decisions = (awaiting = [chat], commit: ReviewDecision["commit"] = null) =>
    new Map([[reviewKey(turn), { turn, decidedAt: 100, awaiting, commit }]]);

  test("keeps the same window when no review was decided", () => {
    const window = makeWindow([chat]);
    expect(presentReviewDecisions(open, window, new Map())).toBe(window);
  });

  test("removes the accepted chat from open chats and counts it as settled in the full list", () => {
    const other = makeSummary("other", "alpha");
    const window = makeWindow([chat, other], { totalCount: 12, hasMore: true });
    expect(presentReviewDecisions(open, window, decisions())).toMatchObject({
      items: [other],
      totalCount: 11,
    });
    const all = queryKeys.projectSessions.summaries("alpha");
    expect(presentReviewDecisions(all, window, decisions())).toMatchObject({
      items: [{ id: chat.id, settledAt: 100, pageTurn: null }, other],
      totalCount: 12,
    });
  });

  test.each(["pinned", "unread"] as const)(
    "keeps a %s chat open without the accepted review",
    (flag) => {
      const kept = { ...chat, [flag]: true };
      const accepted = decisions([kept]);
      expect(presentReviewDecisions(open, makeWindow([kept]), accepted)).toEqual(
        makeWindow([{ ...kept, pageTurn: null }]),
      );
      expect(presentReviewDecisions(settled, makeWindow([]), accepted).items).toEqual([]);
    },
  );

  test("prepends an awaiting chat once, only to unsearched settled lists in scope", () => {
    const older = makeSummary("older", "alpha", { settledAt: 50 });
    const window = makeWindow([older]);
    const accepted = decisions();
    expect(presentReviewDecisions(settled, window, accepted)).toMatchObject({
      items: [{ id: chat.id, settledAt: 100, pageTurn: null }, older],
      totalCount: 2,
    });

    const listed = makeWindow([older, makeSummary(chat.id, "alpha", { settledAt: 40 })]);
    expect(presentReviewDecisions(settled, listed, accepted)).toEqual(listed);
    const outside = queryKeys.projectSessions.librarySummaries(
      homeScopeFilter(homeScope(["beta"])),
      "settlement",
      "settled",
    );
    const searched = queryKeys.projectSessions.librarySummaries(
      scope,
      "settlement",
      "settled",
      "older",
    );
    expect(presentReviewDecisions(outside, makeWindow([]), accepted).items).toEqual([]);
    expect(presentReviewDecisions(searched, window, accepted)).toEqual(window);
  });

  test("leaves settled results to Core once the head or continuation covers the commit", () => {
    const accepted = decisions([chat], { storeEpoch: "epoch:one", commitSeq: 8 });
    const behind = makeWindow([], { projectionRevision: 7 });
    expect(presentReviewDecisions(settled, behind, accepted).items.map(({ id }) => id)).toEqual([
      chat.id,
    ]);
    for (const covered of [{ projectionRevision: 8 }, { minimumContinuationRevision: 8 }]) {
      const window = { ...behind, ...covered };
      expect(presentReviewDecisions(settled, window, accepted)).toEqual(window);
    }
  });
});

describe("live chat catalog repairs", () => {
  test("settlement moves chats into only the unsearched settled lanes that include their place", async () => {
    const client = new QueryClient();
    const scope = homeScopeFilter(homeScope(["alpha", "beta", null]));
    const other = homeScopeFilter(homeScope(["gamma"]));
    const loose = homeScopeFilter(homeScope([null]));
    const open = queryKeys.projectSessions.librarySummaries(scope, "attention", "open");
    const matching = queryKeys.projectSessions.librarySummaries(scope, "settlement", "settled");
    const projectless = queryKeys.projectSessions.librarySummaries(loose, "settlement", "settled");
    const unrelated = queryKeys.projectSessions.librarySummaries(other, "settlement", "settled");
    const searched = queryKeys.projectSessions.librarySummaries(
      scope,
      "settlement",
      "settled",
      "road",
    );
    const chats = [makeSummary("project-chat", "beta"), makeSummary("loose-chat", null)];
    const old = makeWindow(chats, { nextCursor: "older", hasMore: true, totalCount: 9 });
    client.setQueryData(open, old);
    for (const key of [matching, projectless, unrelated, searched])
      client.setQueryData(key, makeWindow([]));
    const store = workspaceIntentsFor(client);
    const lane = (key: typeof matching) =>
      presentChatIntents(
        key,
        client.getQueryData<ProjectSessionSummaryWindow>(key)!,
        store.getSnapshot(),
      );
    const ids = (key: typeof matching) => lane(key).items.map(({ id }) => id);
    const settle = (send: () => Promise<IntentReceipt<void>>) => {
      const sessionIds = chats.map(({ id }) => id);
      const patch = { settledAt: 100 };
      const items = chatChanges(client, sessionIds, { patch });
      return store.submit({ change: { items }, subjects: sessionIds, send });
    };
    try {
      const refused = settle(() => Promise.reject(new Error("offline")));
      expect(lane(open)).toMatchObject({ items: [], totalCount: 7, hasMore: true });
      expect(ids(matching).toSorted()).toEqual(["loose-chat", "project-chat"]);
      expect(lane(matching).totalCount).toBe(2);
      expect(ids(projectless)).toEqual(["loose-chat"]);
      expect(ids(unrelated)).toEqual([]);
      expect(ids(searched)).toEqual([]);
      await expect(refused).rejects.toThrow("offline");
      expect(lane(open)).toBe(old);
      expect(ids(matching)).toEqual([]);

      await settle(() => Promise.resolve({ value: undefined, commitSeq: 5 }));
      // One list reads past the commit before the other; neither shows a chat twice or not at all.
      client.setQueryData(matching, makeWindow([chats[0]!], { projectionRevision: 5 }));
      expect(ids(matching)).toEqual(["project-chat"]);
      expect(ids(open)).toEqual([]);
    } finally {
      client.clear();
    }
  });

  test("a chat moved out of the projectless place repairs both Home scopes through loaded pages", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    const departing = queryKeys.projectSessions.librarySummaries(
      homeScopeFilter(homeScope(["alpha", null])),
      "attention",
      "open",
    );
    const arriving = queryKeys.projectSessions.librarySummaries(
      homeScopeFilter(homeScope([], ["gamma", null])),
      "attention",
      "open",
    );
    const unrelated = queryKeys.projectSessions.librarySummaries(
      homeScopeFilter(homeScope(["gamma"])),
      "attention",
      "open",
    );
    const anchor = makeSummary("loaded-head", "alpha", { activityAt: 100 });
    const oldChat = makeSummary("moved-chat", null, { activityAt: 50 });
    const moved = { ...oldChat, projectId: "beta" };
    const tail = makeSummary("loaded-tail", "alpha", { activityAt: 10 });
    const loaded = {
      nextCursor: "loaded-prefix",
      hasMore: true,
      hasLoadedContinuation: true,
    } satisfies Partial<ProjectSessionSummaryWindow>;
    client.setQueryData(
      departing,
      makeWindow([anchor, oldChat, tail], { ...loaded, totalCount: 6 }),
    );
    client.setQueryData(arriving, makeWindow([anchor, tail], { ...loaded, totalCount: 5 }));
    const outside = makeWindow([makeSummary("other-chat", "gamma")]);
    client.setQueryData(unrelated, outside);
    const observe = (queryKey: typeof departing) =>
      new QueryObserver(client, { queryKey }).subscribe(() => {});
    const subscriptions = [departing, arriving, unrelated].map(observe);
    invokeMock.mockImplementation((channel, _, input: ProjectSessionSummaryWindowInput) => {
      if (channel === "workspace:tasks:rows") {
        return Promise.resolve({
          projectionRevision: 2,
          rows: [
            {
              summary: moved,
              listed: true,
              builtin: true,
              sideChat: null,
              pageIds: [],
              hasMorePages: false,
            },
          ],
        });
      }
      if (channel === "workspace:tasks:list") {
        const except = input.libraryScope?.kind === "except";
        return Promise.resolve(
          makeWindow([anchor], {
            nextCursor: "new-head",
            hasMore: true,
            totalCount: except ? 6 : 5,
            projectionRevision: 2,
          }),
        );
      }
      throw new Error(`Unexpected channel: ${channel}`);
    });
    try {
      await invalidateProjectSessionScope(client, {
        catalog: { kind: "structure", revision: 2, pageIds: [], threadIds: [] },
        summaryScopes: [{ kind: "projectless" }, { kind: "project", projectId: "beta" }],
        detailInvalidation: { kind: "sessions", sessionIds: [moved.id] },
        changeType: "update",
      });
      expect(client.getQueryData(departing)).toMatchObject({
        items: [anchor, tail],
        totalCount: 5,
      });
      expect(client.getQueryData(arriving)).toMatchObject({
        items: [anchor, moved, tail],
        totalCount: 6,
      });
      expect(client.getQueryData(unrelated)).toBe(outside);
    } finally {
      subscriptions.forEach((unsubscribe) => unsubscribe());
      client.clear();
    }
  });

  test("a side chat's reply reaches its chat's side chat list, read now if shown and again when next shown", async () => {
    const side = makeSummary("side", "alpha", { unread: false });
    const list = (sourceId: string) => queryKeys.projectSessions.sideChats(sourceId);
    const sideChatWindow = {
      pages: [
        {
          items: [
            {
              sessionId: side.id,
              displayTitle: "Riskiest step",
              createdAt: "2026-12-13T00:00:00.000Z",
              updatedAt: "2026-12-13T00:00:00.000Z",
              archived: false,
              unread: false,
            },
          ],
          nextCursor: null,
          projectionRevision: 1,
        },
      ],
      pageParams: [null],
    };
    invokeMock.mockResolvedValue({
      projectionRevision: 2,
      rows: [
        {
          summary: { ...side, unread: true },
          listed: false,
          builtin: false,
          sideChat: { sourceId: "source", title: "Riskiest step" },
          pageIds: [],
          hasMorePages: false,
        },
      ],
    });
    const change = {
      catalog: { kind: "rows", revision: 2, pageIds: [], threadIds: [] },
      summaryScopes: [{ kind: "project", projectId: "alpha" }],
      detailInvalidation: { kind: "sessions", sessionIds: [side.id] },
      changeType: "update",
    } as const;
    for (const shown of [true, false]) {
      const client = new QueryClient();
      client.setQueryData(list("source"), sideChatWindow);
      const unsubscribe = shown
        ? new QueryObserver(client, {
            queryKey: list("source"),
            queryFn: () => sideChatWindow,
            staleTime: Number.POSITIVE_INFINITY,
          }).subscribe(() => {})
        : () => {};
      try {
        await invalidateProjectSessionScope(client, change);
        const query = client.getQueryCache().find({ queryKey: list("source"), exact: true })!;
        const unread = (query.state.data as typeof sideChatWindow).pages[0]!.items[0]!.unread;
        // A shown list takes the row at once; an unshown one reads its side chats when shown.
        expect({ unread, invalidated: query.state.isInvalidated }).toEqual(
          shown ? { unread: true, invalidated: false } : { unread: false, invalidated: true },
        );
      } finally {
        unsubscribe();
        client.clear();
      }
    }
  });

  test("one renderer batch patches only the named rows and preserves the original keyset boundary", async () => {
    const client = new QueryClient();
    const key = queryKeys.projectSessions.summaries("alpha");
    const original = [
      makeSummary("first", "alpha", { activityAt: 90 }),
      makeSummary("tail", "alpha", { activityAt: 80 }),
    ];
    client.setQueryData(
      key,
      makeWindow(original, { nextCursor: "seek-after-80", hasMore: true, totalCount: 4 }),
    );
    const movedOut = { ...original[1]!, activityAt: 60 };
    const movedIn = makeSummary("previously-unloaded", "alpha", { activityAt: 95 });
    invokeMock.mockResolvedValue({
      projectionRevision: 3,
      rows: [movedOut, movedIn].map((summary) => ({
        summary,
        listed: true,
        builtin: true,
        sideChat: null,
        pageIds: [],
        hasMorePages: false,
      })),
    });
    try {
      await applyProjectSessionChangeBatch(
        client,
        [movedOut, movedIn].map((row, index) => ({
          catalog: { kind: "rows", revision: index + 2, pageIds: [], threadIds: [] },
          summaryScopes: [{ kind: "project", projectId: "alpha" }],
          detailInvalidation: { kind: "sessions", sessionIds: [row.id] },
          changeType: "update",
        })),
      );
      expect(invokeMock.mock.calls).toEqual([
        ["workspace:tasks:rows", ["previously-unloaded", "tail"], 3],
      ]);
      const current = client.getQueryData<ProjectSessionSummaryWindow>(key)!;
      expect(current.items.map(({ id }) => id)).toEqual(["previously-unloaded", "first"]);
      expect(current.nextCursor).toBe("seek-after-80");
      const remaining = [
        makeSummary("unchanged-after-fence", "alpha", { activityAt: 75 }),
        movedOut,
      ];
      expect(
        appendProjectSessionSummaryWindow(
          current,
          "seek-after-80",
          makeWindow(remaining, {
            projectionRevision: 2,
            totalCount: 4,
          }),
        ),
      ).toBe(current);
      const next = appendProjectSessionSummaryWindow(
        current,
        "seek-after-80",
        makeWindow(remaining, {
          projectionRevision: 3,
          totalCount: 4,
        }),
      );
      expect(next?.items.map(({ id }) => id)).toEqual([
        "previously-unloaded",
        "first",
        "unchanged-after-fence",
        "tail",
      ]);
    } finally {
      client.clear();
    }
  });

  test("a structural change reads one head in the affected scope and keeps unrelated loaded pages", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    const alpha = queryKeys.projectSessions.summaries("alpha");
    const beta = queryKeys.projectSessions.summaries("beta");
    const makeLoaded = (project: string) =>
      makeWindow(
        Array.from({ length: 75 }, (_, index) =>
          makeSummary(`${project}:${index}`, project, { activityAt: 100 - index }),
        ),
        { nextCursor: "loaded-prefix", hasMore: true, totalCount: 90, hasLoadedContinuation: true },
      );
    client.setQueryData(alpha, makeLoaded("alpha"));
    client.setQueryData(beta, makeLoaded("beta"));
    const observe = (queryKey: typeof alpha) =>
      new QueryObserver(client, { queryKey }).subscribe(() => {});
    const unsubscribe = [observe(alpha), observe(beta)];
    const newHead = makeWindow(makeLoaded("alpha").items.slice(1, 51), {
      nextCursor: "new-head",
      hasMore: true,
      totalCount: 89,
      projectionRevision: 2,
    });
    invokeMock.mockResolvedValueOnce({ projectionRevision: 2, rows: [] });
    invokeMock.mockResolvedValueOnce(newHead);
    try {
      await invalidateProjectSessionScope(client, {
        catalog: { kind: "structure", revision: 2, pageIds: [], threadIds: [] },
        summaryScopes: [{ kind: "project", projectId: "alpha" }],
        detailInvalidation: { kind: "sessions", sessionIds: ["alpha:0"] },
        changeType: "delete",
      });
      expect(invokeMock.mock.calls).toEqual([
        ["workspace:tasks:rows", ["alpha:0"], 2],
        [
          "workspace:tasks:list",
          "alpha",
          { first: 50, placementScope: "all", order: "activity", lifecycle: "all" },
          2,
        ],
      ]);
      expect(client.getQueryData(alpha)).toMatchObject({
        items: makeLoaded("alpha").items.slice(1),
        nextCursor: "loaded-prefix",
        totalCount: 89,
        minimumContinuationRevision: 2,
      });
      expect(client.getQueryData(beta)).toEqual(makeLoaded("beta"));
    } finally {
      unsubscribe.forEach((release) => release());
      client.clear();
    }
  });
});
