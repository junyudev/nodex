import type { PropsWithChildren } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { ALL_HOME_SCOPE, homeScope } from "../../shared/home-scope";
import {
  createDefaultWorkbenchLayoutSnapshot,
  getWorkbenchPrimaryDestination,
} from "../../shared/workbench-layout";
import {
  createWorkbenchSceneSurface,
  materializeInitialWorkbenchScene,
  type WorkbenchSceneOwner,
} from "../../shared/workbench-scene";
import type {
  WindowSessionBootstrap,
  WindowSessionSaveLayoutInput,
} from "../../shared/window-session";
import { makeBrowserPageFixture } from "../test/browser-page-fixture";
import { createMaitaiStore, MaitaiProvider } from "./maitai";
import { useNewTabSearch } from "./workbench-tab-draft";
import { useWorkbenchWindowOwner, useWorkbenchWindowState } from "./use-workbench-window-state";
import { useWorkbenchPanelController } from "./use-workbench-panel-controller";
import { WorkbenchPresentationConflict, type WorkbenchWindowOwner } from "./workbench-window-owner";
import {
  useWindowSessionLayoutPersistence,
  windowSessionLayoutPersistenceTiming,
} from "./use-window-session-layout-persistence";
import { saveWindowSessionLayout } from "./window-sessions";
import { makeWorkbenchSessionPanelSlotKey } from "./workbench-panel-slot-key";

vi.mock("./window-sessions", () => ({ saveWindowSessionLayout: vi.fn() }));

function wrapper() {
  const store = createMaitaiStore();
  return function Wrapper({ children }: PropsWithChildren) {
    return <MaitaiProvider store={store}>{children}</MaitaiProvider>;
  };
}

function accept(input: WindowSessionSaveLayoutInput): WindowSessionBootstrap {
  return {
    session: {
      id: input.sessionId,
      lifecycle: { state: "open" },
      layoutRevision: input.revision,
      layout: input.layout,
      createdAt: "2026-09-08T00:00:00Z",
      updatedAt: "2026-09-08T00:00:00Z",
      focusedAt: "2026-09-08T00:00:00Z",
    },
  };
}

const chat: WorkbenchSceneOwner = { kind: "session", sessionId: "session-1" };

function openChatWithPage(owner: WorkbenchWindowOwner) {
  owner.selectSession({ id: "session-1", projectId: null });
  owner.setScene(chat, (scene) =>
    createWorkbenchSceneSurface(scene ?? materializeInitialWorkbenchScene(chat), {
      panelId: "right",
      surface: {
        id: "tab",
        kind: "browser",
        titleSnapshot: "New tab",
        config: { browserTabId: "tab-browser" },
        stateKey: 0,
        state: null,
      },
    }),
  );
}

const renamePage = (owner: WorkbenchWindowOwner, title: string) =>
  owner.followBrowserPages([makeBrowserPageFixture({ title })]);

const readPageName = (owner: WorkbenchWindowOwner) =>
  owner.snapshotForPersistence().scenesByOwnerKey["session:session-1"]?.panelSurfacesById["tab"]
    ?.titleSnapshot;

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Workbench synchronous Window owner", () => {
  test("keeps a New tab search offscreen only while the same blank tab exists", async () => {
    const options = { wrapper: wrapper() };
    const view = renderHook(() => useWorkbenchWindowState(), options);
    const owner = view.result.current.owner;
    await act(async () => openChatWithPage(owner));
    const search = () => renderHook(() => useNewTabSearch(chat, "tab"), options);
    const first = search();
    const before = owner.read();
    await act(async () => first.result.current[1]("a half-written search"));
    expect(owner.read()).toBe(before);
    first.unmount();
    await act(async () => {
      owner.selectLibrary();
      owner.navigateBack();
    });
    const again = search();
    expect(again.result.current[0]).toBe("a half-written search");
    again.unmount();

    await act(async () => {
      renamePage(owner, "Reading");
      owner.followBrowserPages([makeBrowserPageFixture({ url: "about:blank", title: "New tab" })]);
    });
    const empty = search();
    expect(empty.result.current[0]).toBeNull();
    await act(async () => empty.result.current[1]("another search"));
    expect(empty.result.current[0]).toBe("another search");
    empty.unmount();
    await act(async () => owner.removeScene(chat));
    expect(search().result.current[0]).toBeNull();
  });

  test("keeps Home scope across navigation and remembers the last narrowed scope", async () => {
    const view = renderHook(() => useWorkbenchWindowState(), { wrapper: wrapper() });
    const muted = homeScope([], ["beta", "alpha", null]);
    expect(view.result.current.homeScope).toEqual(ALL_HOME_SCOPE);
    expect(view.result.current.lastHomeScope).toBeNull();

    await act(async () => {
      view.result.current.selectLibrary();
      view.result.current.setHomeScope(muted);
      view.result.current.navigateBack();
      view.result.current.navigateForward();
    });
    expect(view.result.current.homeScope).toEqual(muted);
    expect(view.result.current.lastHomeScope).toEqual(muted);

    const owner = view.result.current.owner;
    const revision = owner.read().presentationRevision;
    await act(async () => {
      view.result.current.setHomeScope(homeScope([], ["alpha", "beta", null]));
    });
    expect(owner.read().presentationRevision).toBe(revision);
    expect(view.result.current.homeScope).toEqual(muted);

    await act(async () => {
      view.result.current.setHomeScope(ALL_HOME_SCOPE);
    });
    expect(owner.snapshotForPersistence()).toMatchObject({
      homeScope: ALL_HOME_SCOPE,
      lastHomeScope: muted,
    });
  });

  test("clears panel focus atomically on Scene activation and never restores a previous Scene's focus", async () => {
    const view = renderHook(() => useWorkbenchWindowState(), { wrapper: wrapper() });
    const owner = view.result.current.owner;
    await act(async () => {
      owner.selectLibrary();
      owner.setFocusedPanelGroup({
        ownerKey: "library",
        panelId: "right",
        leafId: "library:right",
      });
      owner.setScene(
        { kind: "project", projectId: "background" },
        materializeInitialWorkbenchScene({ kind: "project", projectId: "background" }),
      );
    });
    expect(owner.read().focusedPanelGroup?.ownerKey).toBe("library");
    const observed: Array<string | null> = [];
    const unsubscribe = owner.subscribe(() =>
      observed.push(owner.read().focusedPanelGroup?.ownerKey ?? null),
    );
    await act(async () => {
      owner.selectProject("project");
      owner.setFocusedPanelGroup({
        ownerKey: "project:project",
        panelId: "bottom",
        leafId: "project:bottom",
      });
      owner.navigateBack();
      owner.navigateForward();
    });
    expect(observed).toEqual([null, "project:project", null, null]);
    expect(owner.read().focusedPanelGroup).toBeNull();
    unsubscribe();
    view.unmount();
  });

  test("a held place lapses once the window shows another place, even after the reader returns", async () => {
    const view = renderHook(() => useWorkbenchWindowState(), { wrapper: wrapper() });
    const owner = view.result.current.owner;
    await act(async () => {
      owner.selectSession({ id: "draft", projectId: null });
    });
    const held = owner.holdPlace();
    await act(async () => {
      // Rebuilding the same place, panel focus and background Scene updates are not a move.
      owner.selectSession({ id: "draft", projectId: null });
      owner.setFocusedPanelGroup({ ownerKey: "session:draft", panelId: "right", leafId: "leaf" });
      owner.setScene(
        { kind: "project", projectId: "background" },
        materializeInitialWorkbenchScene({ kind: "project", projectId: "background" }),
      );
    });
    expect(held()).toBe(true);
    await act(async () => {
      owner.selectSession({ id: "other", projectId: null });
      owner.navigateBack();
    });
    expect(owner.read().windowState.location).toMatchObject({
      kind: "session",
      sessionId: "draft",
    });
    expect(held()).toBe(false);
    expect(owner.holdPlace()()).toBe(true);
    view.unmount();
  });

  test("records only explicit foreground Session navigation, never restoration or background updates", async () => {
    const view = renderHook(() => useWorkbenchWindowState(), { wrapper: wrapper() });
    const owner = view.result.current.owner;
    const opened: string[] = [];
    const unregister = owner.registerSessionOpened((id) => opened.push(id));
    await act(async () => {
      owner.selectSession({ id: "one", projectId: null });
      owner.selectSession({ id: "one", projectId: null });
      owner.selectSession({ id: "two", projectId: null });
      owner.navigateBack();
      owner.navigateForward();
      owner.openRoute({ kind: "automations", path: "/automations" });
      owner.selectProject(null);
      owner.navigateBack();
      owner.presentAutomationSession({
        path: "/automations?runSessionId=automations",
        session: { id: "automations", projectId: null },
      });
      owner.replaceFromSnapshot({
        ...createDefaultWorkbenchLayoutSnapshot(),
        location: { kind: "session", sessionId: "restored", projectContextId: null },
      });
      owner.navigate(
        { kind: "session", sessionId: "silent", projectContextId: null },
        { record: false },
      );
      await Promise.resolve();
    });
    expect(opened).toEqual(["one", "two", "one", "two", "automations"]);
    unregister();
    await act(async () => {
      owner.selectSession({ id: "after-unmount", projectId: null });
      await Promise.resolve();
    });
    expect(opened).toHaveLength(5);
  });

  test("persists and returns to Inbox when Settings opens from Home over Space", async () => {
    const view = renderHook(() => useWorkbenchWindowState(), { wrapper: wrapper() });
    const owner = view.result.current.owner;
    await act(async () => {
      owner.selectLibrary();
      owner.selectInbox();
      owner.openRoute({ kind: "settings", path: "/settings/inbox" });
      await Promise.resolve();
    });
    const origin = { kind: "inbox" };
    expect(getWorkbenchPrimaryDestination(view.result.current.location)).toBe("home");
    expect(owner.snapshotForPersistence().location).toEqual({
      kind: "settings",
      path: "/settings/inbox",
      returnTo: origin,
    });
    expect(owner.read().presentationRevision).toBe(3);
    await act(async () => {
      owner.closeRoute();
      await Promise.resolve();
    });
    expect(view.result.current.location).toEqual(origin);
    expect(owner.read().presentationRevision).toBe(4);
  });

  test("restores Home through the same owner and publishes one transition per destination switch", async () => {
    const view = renderHook(() => useWorkbenchWindowState(), { wrapper: wrapper() });
    const owner = view.result.current.owner;
    const seen: number[] = [];
    const unsubscribe = owner.subscribe(() => seen.push(owner.read().presentationRevision));

    await act(async () => {
      owner.selectInbox();
      owner.selectLibrary();
      expect(owner.snapshotForPersistence().homeLocation).toEqual({ kind: "inbox" });
      owner.selectHome();
      owner.selectHome();
      await Promise.resolve();
    });

    expect(view.result.current.location).toEqual({ kind: "inbox" });
    expect(view.result.current.state.history.backStack).toHaveLength(3);
    expect(seen).toEqual([1, 2, 3]);
    unsubscribe();
  });

  test("a page that renames its tab is not something the person or an Agent did", async () => {
    const view = renderHook(() => useWorkbenchWindowState(), { wrapper: wrapper() });
    const { owner } = view.result.current;
    await act(async () => {
      openChatWithPage(owner);
      owner.selectLibrary();
      owner.selectSession({ id: "session-1", projectId: null });
      owner.navigateBack();
    });
    const { presentationRevision, windowState } = owner.read();

    await act(async () => {
      // The Library is in view; the page plays on in the chat behind it.
      for (const title of ["1:01", "1:02", "1:03"]) renamePage(owner, title);
    });
    expect(readPageName(owner)).toBe("1:03");
    expect(owner.read().presentationRevision).toBe(presentationRevision);
    expect(owner.read().windowState.history.backStack).toHaveLength(
      windowState.history.backStack.length,
    );

    await act(async () => {
      owner.navigateForward();
    });
    expect(owner.read().windowState.location).toMatchObject(chat);
    expect(readPageName(owner)).toBe("1:03");

    // Settings closes to where it opened, even though the page moved on in between.
    const { backStack } = owner.read().windowState.history;
    await act(async () => {
      owner.openRoute({ kind: "settings", path: "/settings" });
      renamePage(owner, "1:04");
      owner.closeRoute();
    });
    expect(owner.read().windowState.location).toMatchObject(chat);
    expect(owner.read().windowState.history.backStack).toHaveLength(backStack.length);
    expect(readPageName(owner)).toBe("1:04");
  });

  test("a submit reader mounted before the shell does not replace its bootstrap layout", () => {
    const sharedWrapper = wrapper();
    const earlyReader = renderHook(() => useWorkbenchWindowOwner(), { wrapper: sharedWrapper });
    const initialLayout = {
      ...createDefaultWorkbenchLayoutSnapshot(),
      location: { kind: "library" as const },
    };
    const shell = renderHook(() => useWorkbenchWindowState(initialLayout), {
      wrapper: sharedWrapper,
    });
    expect(shell.result.current.owner).toBe(earlyReader.result.current);
    expect(earlyReader.result.current.read().windowState.location).toEqual({ kind: "library" });
    expect(shell.result.current.location).toEqual({ kind: "library" });
    expect(shell.result.current.owner.read().presentationRevision).toBe(0);
  });

  test("shares one live owner per window and fences durable edits against ephemeral and focus changes", async () => {
    const firstWindow = renderHook(
      () => ({ first: useWorkbenchWindowState(), second: useWorkbenchWindowState() }),
      { wrapper: wrapper() },
    );
    const secondWindow = renderHook(() => useWorkbenchWindowState(), { wrapper: wrapper() });
    const owner = firstWindow.result.current.first.owner;
    expect(firstWindow.result.current.second.owner).toBe(owner);
    const seen: number[] = [];
    const unsubscribe = owner.subscribe(() => seen.push(owner.read().presentationRevision));
    const libraryOwner: WorkbenchSceneOwner = { kind: "library" };
    const libraryScene = materializeInitialWorkbenchScene(libraryOwner);

    await act(async () => {
      owner.setScene(libraryOwner, () => libraryScene, { expectedPresentationRevision: 0 });
      owner.dispatchEphemeral({
        type: "update",
        field: "panelCollapsedOverrides",
        update: { "session-a:right": true },
      });
      owner.setFocusedPanelGroup({ ownerKey: "library", panelId: "right", leafId: "leaf-a" });
      const beforeConflict = owner.read();
      expect(beforeConflict.presentationRevision).toBe(3);
      expect(() =>
        owner.setScene(libraryOwner, () => libraryScene, { expectedPresentationRevision: 1 }),
      ).toThrow(WorkbenchPresentationConflict);
      expect(owner.read()).toBe(beforeConflict);
      expect(owner.snapshotForPersistence().scenesByOwnerKey.library).toEqual(libraryScene);
      expect(owner.snapshotForPersistence()).not.toHaveProperty("ephemeralPanels");
      expect(secondWindow.result.current.owner.read().presentationRevision).toBe(0);
      owner.selectLibrary();
      expect(owner.read().focusedPanelGroup).toBeNull();
      await Promise.resolve();
    });

    expect(firstWindow.result.current.second.location).toEqual({ kind: "library" });
    expect(seen).toEqual([1, 2, 3, 4]);
    unsubscribe();
    await act(async () => {
      owner.selectProject("project-b");
      await Promise.resolve();
    });
    expect(seen).toEqual([1, 2, 3, 4]);
  });

  test("selects and removes a newly opened auxiliary tab before React renders again", async () => {
    const view = renderHook(
      () => {
        const window = useWorkbenchWindowState();
        const panels = useWorkbenchPanelController({
          mutateScene: (owner, mutation) => {
            const next = window.owner.setScene(owner, (previous) =>
              mutation(previous ?? materializeInitialWorkbenchScene(owner)),
            );
            const key =
              owner.kind === "session"
                ? `session:${owner.sessionId}`
                : owner.kind === "project"
                  ? `project:${owner.projectId}`
                  : owner.kind;
            return next.windowState.scenesByOwnerKey[key]!;
          },
        });
        return { window, panels };
      },
      { wrapper: wrapper() },
    );
    const { panels, window } = view.result.current;
    await act(async () => {
      panels.updateSideChatTabsBySession({
        "session-a": [
          {
            sideChat: true,
            id: "side-a",
            sessionId: "session-a",
            panelId: "right",
            leafId: "leaf-a",
            parentThreadId: "thread-a",
            parentNavigationPath: "/",
            threadId: null,
            title: "Side chat",
            status: "loading",
            stateKey: 0,
          },
        ],
      });
      expect(
        panels.selectRenderableTab({
          sessionId: "session-a",
          panelId: "right",
          leafId: "leaf-a",
          tabId: "side-a",
          durableTabIds: new Set(),
        }),
      ).toBe(true);
      expect(
        window.owner.read().ephemeralPanels.sideChatActiveTabByPanel[
          makeWorkbenchSessionPanelSlotKey("session-a", "right", "leaf-a")
        ],
      ).toBe("side-a");
      expect(
        panels.removeEphemeralTab({
          sessionId: "session-a",
          panelId: "right",
          leafId: "leaf-a",
          tabId: "side-a",
        })?.id,
      ).toBe("side-a");
      expect(window.owner.read().ephemeralPanels.sideChatTabsBySession["session-a"]).toHaveLength(
        0,
      );
      await Promise.resolve();
    });
    expect(view.result.current.panels.sideChatTabsBySession["session-a"]).toHaveLength(0);
  });

  test("commits a post-command snapshot immediately and preserves later debounced edits", async () => {
    vi.useFakeTimers();
    const initialLayout = createDefaultWorkbenchLayoutSnapshot();
    let finishFirstSave!: (result: WindowSessionBootstrap) => void;
    const firstSave = new Promise<WindowSessionBootstrap>((resolve) => {
      finishFirstSave = resolve;
    });
    vi.mocked(saveWindowSessionLayout)
      .mockImplementationOnce(() => firstSave)
      .mockImplementation(async (input) => accept(input));
    const view = renderHook(
      () => {
        const window = useWorkbenchWindowState(initialLayout);
        useWindowSessionLayoutPersistence({
          sessionId: "window-a",
          initialRevision: 4,
          initialLayout,
          owner: window.owner,
        });
        return window;
      },
      { wrapper: wrapper() },
    );
    const { owner } = view.result.current;
    let receiptPromise: ReturnType<typeof owner.commitCurrent> | undefined;
    await act(async () => {
      owner.selectLibrary();
      receiptPromise = owner.commitCurrent();
      owner.selectProject("project-b");
      await Promise.resolve();
    });
    expect(saveWindowSessionLayout).toHaveBeenCalledTimes(1);
    const firstRequest = vi.mocked(saveWindowSessionLayout).mock.calls[0]![0];
    expect(firstRequest.layout.location).toEqual({ kind: "library" });

    await act(async () => {
      finishFirstSave(accept(firstRequest));
      await receiptPromise;
    });
    await expect(receiptPromise).resolves.toMatchObject({
      layoutRevision: 5,
      presentationRevision: 1,
      layout: { location: { kind: "library" } },
    });
    expect(owner.read().presentationRevision).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(windowSessionLayoutPersistenceTiming.saveDebounceMs);
    });
    expect(saveWindowSessionLayout).toHaveBeenCalledTimes(2);
    expect(vi.mocked(saveWindowSessionLayout).mock.calls[1]![0]).toMatchObject({
      revision: 6,
      layout: { location: { kind: "project", projectId: "project-b" } },
    });
    view.unmount();
    await expect(owner.commitCurrent()).rejects.toThrow("persistence is unavailable");
  });

  test("saves a page's name soon, a page that keeps renaming itself once a minute, and a person's move at once", async () => {
    vi.useFakeTimers();
    vi.mocked(saveWindowSessionLayout).mockImplementation(async (input) => accept(input));
    const { saveDebounceMs, pageSaveIntervalMs } = windowSessionLayoutPersistenceTiming;
    const initialLayout = createDefaultWorkbenchLayoutSnapshot();
    const view = renderHook(
      () => {
        const window = useWorkbenchWindowState(initialLayout);
        useWindowSessionLayoutPersistence({
          sessionId: "window-a",
          initialRevision: 0,
          initialLayout,
          owner: window.owner,
        });
        return window;
      },
      { wrapper: wrapper() },
    );
    const { owner } = view.result.current;
    const elapse = async (ms: number) =>
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    const saves = () => vi.mocked(saveWindowSessionLayout).mock.calls.length;
    await act(async () => openChatWithPage(owner));
    await elapse(saveDebounceMs);
    const opened = saves();

    await act(async () => renamePage(owner, "0:00"));
    await elapse(saveDebounceMs);
    expect(saves()).toBe(opened + 1);

    for (let second = 1; second < 30; second += 1) {
      await act(async () => renamePage(owner, `0:${second}`));
      await elapse(1_000);
    }
    expect(saves()).toBe(opened + 1);

    // What the person does is saved as soon as ever, and takes the page's name along.
    await act(async () => owner.selectLibrary());
    await elapse(saveDebounceMs);
    expect(saves()).toBe(opened + 2);
    expect(
      vi.mocked(saveWindowSessionLayout).mock.lastCall?.[0].layout.scenesByOwnerKey[
        "session:session-1"
      ]?.panelSurfacesById["tab"],
    ).toMatchObject({ titleSnapshot: "0:29" });

    await act(async () => renamePage(owner, "0:30"));
    await elapse(pageSaveIntervalMs);
    expect(saves()).toBe(opened + 3);
    view.unmount();
  });
});
