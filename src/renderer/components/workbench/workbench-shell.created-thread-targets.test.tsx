import type { InfiniteData } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { agentRuntimeRuntime } from "@/lib/agent-runtime-runtime";
import { composerDraftIntents } from "@/lib/composer-draft-intents";
import {
  createMaitaiStore,
  getConcretePersistedAtom,
  preloadPersistedAtom,
  setMaitaiPersistenceTransport,
} from "@/lib/maitai";
import { composerDraftsAtom } from "@/features/local-conversation/view/composer/composer-draft-state";
import { EMPTY_COMPOSER_DRAFT } from "../../../shared/saved-composer-draft";
import { useWorkbenchSessionCommands } from "@/lib/use-workbench-session-commands";
import type { WorkbenchSessionPresentation } from "@/lib/workbench-session-presentation";
import type { AgentPanelTab } from "@/lib/workbench-panel-tab-model";
import { TestMaitaiRoot } from "@/test/app-maitai";
import { installWindowApi } from "@/test/browser-globals";
import { createTestQueryClient, TestQueryProvider } from "@/test/query";
import { queryKeys } from "@/lib/query-keys";
import { useWorkbenchWindowOwner } from "@/lib/use-workbench-window-state";
import type { PageChatItem, PageChatWindow } from "@/lib/types";
import { deferred } from "./agent-instance-settings.test-fixtures";
import { makeSessionSceneFixture } from "./workbench-testkit/session-scene-fixture";
import { makeAttachedSession, makeSession } from "./workbench-testkit/workbench-shell-fixtures";

vi.mock("@/lib/use-agent-runtime-session-launch", () => ({
  useAgentRuntimeSessionLaunch: () => async () => {
    throw new Error("A draft must not start a Run");
  },
  useModsLeftOut: () => async () => ({}),
}));

type CommandInput = Parameters<typeof useWorkbenchSessionCommands>[0];
type CatalogPorts = Pick<CommandInput["catalog"], "readCurrent" | "ensureDefaultDraft"> &
  Partial<Pick<CommandInput["catalog"], "prefetch" | "openDefaultDraft" | "resolveScene">>;

beforeEach(() => {
  installWindowApi({});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderCommands(catalog: CatalogPorts, client = createTestQueryClient()) {
  const source = makeAttachedSession({ id: "source", threadId: "source-root", tabs: [] });
  let selectedSession = source.id;
  let agentTabs: Readonly<Record<string, AgentPanelTab[]>> = {};
  const input = {
    activeSession: source,
    knownSessions: [source],
    catalog,
    controller: {
      pendingProcessOutputOpen: null,
      durable: { patchPanel: () => {} },
      upsertEphemeralTab: (tab: AgentPanelTab) => {
        agentTabs = {
          ...agentTabs,
          [tab.sessionId]: [
            ...(agentTabs[tab.sessionId] ?? []).filter(({ id }) => id !== tab.id),
            tab,
          ],
        };
      },
      updateBackgroundAgentTabsBySession: (
        update: (current: typeof agentTabs) => typeof agentTabs,
      ) => {
        agentTabs = update(agentTabs);
      },
      updatePanelCollapsedOverrides: () => {},
    },
    lifecycle: { ensureActivePanelOpenWithoutRefresh: async () => {} },
    panelOpeners: {},
    selectSession(session: Parameters<CommandInput["selectSession"]>[0]) {
      selectedSession = session.id;
      result.current.window.selectSession(session);
    },
    setSettingsPath: () => {},
    setAutomationsPath: () => {},
    closePendingWorktreeRoute: () => {},
  };
  const store = createMaitaiStore();
  // These commands use the Catalog, selection, draft view, and route state ports.
  const { result } = renderHook(
    () => ({
      commands: useWorkbenchSessionCommands(input as unknown as CommandInput),
      window: useWorkbenchWindowOwner(),
    }),
    {
      wrapper: ({ children }) => (
        <TestMaitaiRoot store={store}>
          <TestQueryProvider client={client}>{children}</TestQueryProvider>
        </TestMaitaiRoot>
      ),
    },
  );
  return {
    commands: result.current.commands,
    owner: result.current.window,
    store,
    location: () => result.current.window.read().windowState.location,
    selectedSession: () => selectedSession,
    agentTabs: () => agentTabs,
  };
}

function draftPresentation(id: string): WorkbenchSessionPresentation {
  const draft = makeSession({ id, projectId: "alpha", tabs: [] });
  return { domain: draft, scene: makeSessionSceneFixture(draft) };
}

test("a known chat opens without reads; a Thread from another Session shows no foreign transcript", async () => {
  const source = makeAttachedSession({ id: "source", threadId: "source-root", tabs: [] });
  const inspect = vi.spyOn(agentRuntimeRuntime, "inspect").mockResolvedValue({
    sessionId: "other",
    threadId: "other-root",
    rootThreadId: "other-root",
  } as Awaited<ReturnType<typeof agentRuntimeRuntime.inspect>>);
  const readCurrent = vi.fn(async () => source);
  const { commands, selectedSession, agentTabs } = renderCommands({
    readCurrent,
    ensureDefaultDraft: async () => {
      throw new Error("Opening a Thread must not allocate a draft");
    },
  });

  await act(async () => {
    expect(
      await commands.openAttachedThreadSessionById("source-root", { runtimeSessionId: source.id }),
    ).toBe(true);
  });
  expect(readCurrent).not.toHaveBeenCalled();
  expect(inspect).not.toHaveBeenCalled();

  await act(async () => {
    expect(
      await commands.openAttachedThreadSessionById("other-root", { runtimeSessionId: source.id }),
    ).toBe(false);
  });
  expect(readCurrent).not.toHaveBeenCalled();
  expect(selectedSession()).toBe(source.id);
  // The named chat's Subagents tab confirmed the Thread is not its own and shows the overview.
  expect(agentTabs()[source.id]).toEqual([
    expect.objectContaining({ rootThreadId: "source-root", selectedThreadId: null }),
  ]);
});

test("a Page's linked chat opens at once from the row the window holds, before any read", async () => {
  const client = createTestQueryClient();
  const linked: PageChatItem = {
    report: null,
    sessionId: "linked",
    projectId: "beta",
    projectName: "Beta",
    displayTitle: "Linked chat",
    threadId: "linked-root",
    executionRef: { runtimeId: "runtime", threadId: "linked-root" },
    threadPreview: "",
    threadStatus: null,
    threadArchived: false,
    unread: false,
    sessionArchived: false,
    conversationRecencyAt: null,
    linkedAt: "2026-12-01T00:00:00.000Z",
  };
  client.setQueryData<InfiniteData<PageChatWindow>>(queryKeys.pageChats.detail("page", false, 20), {
    pages: [{ items: [linked], nextCursor: null, hasMore: false, projectionRevision: 1 }],
    pageParams: [null],
  });
  const read = deferred<null>();
  const prefetch = vi.fn(() => read.promise);
  const { commands, location } = renderCommands(
    {
      readCurrent: async () => null,
      ensureDefaultDraft: async () => {
        throw new Error("Opening a chat must not allocate a draft");
      },
      prefetch,
    },
    client,
  );

  await act(async () => {
    await commands.openLinkedChat("linked");
  });
  // The chat is open while its own read is still on its way.
  expect(location()).toMatchObject({
    kind: "session",
    sessionId: "linked",
    projectContextId: "beta",
  });
  await act(async () => read.resolve(null));
});

test("a task suggestion opens the owning Project's draft with its authored prompt", async () => {
  const draft = draftPresentation("new-draft");
  const { commands, selectedSession } = renderCommands({
    readCurrent: async () => null,
    ensureDefaultDraft: async (projectId) => {
      expect(projectId).toBe("alpha");
      return draft;
    },
  });
  const chat = { kind: "session", sessionId: draft.domain.id } as const;
  try {
    await act(async () => {
      await commands.startNewChatWithPrompt({ projectId: "alpha", prompt: "Review the changes" });
    });
    expect(selectedSession()).toBe(draft.domain.id);
    expect(composerDraftIntents.read(chat)?.prompt).toBe("Review the changes");
  } finally {
    const intent = composerDraftIntents.read(chat);
    if (intent) composerDraftIntents.consume(chat, intent.focusNonce);
  }
});

test("a suggestion that retires during draft allocation leaves selection and authored text alone", async () => {
  const draft = draftPresentation("allocated-draft");
  const receipt = deferred<WorkbenchSessionPresentation>();
  const ensureDefaultDraft = vi.fn(() => receipt.promise);
  const { commands, selectedSession } = renderCommands({
    readCurrent: async () => null,
    ensureDefaultDraft,
  });
  const chat = { kind: "session", sessionId: draft.domain.id } as const;
  const existing = { prompt: "My draft", focusNonce: 1 };
  composerDraftIntents.set(chat, existing);
  let current = true;
  try {
    await act(async () => {
      const pending = commands.startNewChatWithPrompt({
        projectId: "alpha",
        prompt: "Discarded suggestion",
        isSourceCurrent: () => current,
      });
      expect(ensureDefaultDraft).toHaveBeenCalledOnce();
      current = false;
      receipt.resolve(draft);
      await pending;
    });
    expect(selectedSession()).toBe("source");
    expect(composerDraftIntents.read(chat)).toBe(existing);
  } finally {
    const intent = composerDraftIntents.read(chat);
    if (intent) composerDraftIntents.consume(chat, intent.focusNonce);
  }
});

test.each([false, true])(
  "New chat opens before confirmation and takes its edits along (left the chat: %s)",
  async (leave) => {
    const shown = draftPresentation("shown");
    const actual = draftPresentation("confirmed");
    const receipt = deferred<WorkbenchSessionPresentation["domain"]>();
    const { commands, store, owner } = renderCommands({
      readCurrent: async () => null,
      ensureDefaultDraft: async () => actual,
      openDefaultDraft: () => ({
        session: shown.domain,
        provisional: false,
        confirmation: receipt.promise,
      }),
      resolveScene: (session) => (session.id === shown.domain.id ? shown.scene : actual.scene),
    });
    let revision = 0;
    setMaitaiPersistenceTransport(store, {
      subscribe: () => () => {},
      readSnapshot: async () => ({ revision, values: {} }),
      mutate: async (mutation) => ({ ...mutation, revision: ++revision, originRendererId: null }),
    });
    await preloadPersistedAtom(store, composerDraftsAtom);
    const drafts = getConcretePersistedAtom(store, composerDraftsAtom);
    const retained = { ...EMPTY_COMPOSER_DRAFT, prompt: "kept " };
    const saved = { ...EMPTY_COMPOSER_DRAFT, prompt: "started " };
    await store.jotaiStore.set(drafts, { "session:shown": retained, "session:confirmed": saved });
    const target = { kind: "session", sessionId: "confirmed" } as const;
    try {
      await act(async () => {
        const arrival = commands.pressNewChat("alpha");
        expect(owner.read().windowState.location).toMatchObject({ sessionId: "shown" });
        await store.jotaiStore.set(drafts, (current) => ({
          ...current,
          "session:shown": { ...retained, prompt: "kept abc" },
        }));
        if (leave) owner.selectProject("beta");
        receipt.resolve(actual.domain);
        await arrival;
      });
      expect(owner.read().windowState.location).toMatchObject(
        leave ? { kind: "project", projectId: "beta" } : target,
      );
      expect(store.jotaiStore.get(drafts).value).toMatchObject({
        "session:shown": retained,
        "session:confirmed": { prompt: "started abc" },
      });
      expect(Boolean(composerDraftIntents.read(target))).toBe(!leave);
    } finally {
      for (const sessionId of ["shown", "confirmed"]) {
        const chat = { kind: "session", sessionId } as const;
        const intent = composerDraftIntents.read(chat);
        if (intent) composerDraftIntents.acknowledge(chat, intent);
      }
    }
  },
);
