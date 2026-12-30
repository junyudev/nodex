import { createLinkRouter } from "@/lib/link-opening";
import { DEFAULT_LINK_OPENING_SETTINGS } from "../../../shared/link-opening-settings";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createWorkbenchLinkPresenter, linkBrowserOwner } from "./workbench-link-opening";
import { createWorkbenchSceneNavigator } from "@/lib/workbench-scene-navigator";
import { createWorkbenchSceneSurfacePresenter } from "@/lib/workbench-scene-surface-presenter";
import { createWorkbenchSceneCommands } from "@/lib/workbench-scene-commands";
import { readWorkbenchAgentContext } from "@/lib/workbench-agent-context";
import { getWorkbenchWindowOwner } from "@/lib/workbench-window-owner";
import {
  createMaitaiStore,
  createScopeHandle,
  disposeMaitaiStore,
  getMaitaiRootView,
} from "@/lib/maitai/maitai-store";
import { createDefaultWorkbenchLayoutSnapshot } from "../../../shared/workbench-layout";
import {
  createWorkbenchSceneSurface,
  makeWorkbenchSceneKey,
  materializeInitialWorkbenchScene,
  patchWorkbenchScenePanel,
  type WorkbenchSceneOwner,
  type WorkbenchSceneSnapshot,
  type WorkbenchSurfaceDescriptor,
} from "../../../shared/workbench-scene";
import { findWorkbenchPanelLeafForTab } from "../../../shared/workbench-panel-layout";
import type { ResolvedWebLinkOpenRequest } from "../../../shared/link-opening";

const url = "https://example.com/";
const request = (patch: Partial<ResolvedWebLinkOpenRequest> = {}): ResolvedWebLinkOpenRequest => ({
  url,
  initiator: "test",
  target: "in-app-browser",
  disposition: "default",
  download: false,
  ...patch,
});
const disposers: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

function fixture(owner: WorkbenchSceneOwner = { kind: "session", sessionId: "session-a" }) {
  const store = createMaitaiStore();
  disposers.push(() => disposeMaitaiStore(store));
  const windowOwner = getWorkbenchWindowOwner(
    createScopeHandle(getMaitaiRootView(store)),
    createDefaultWorkbenchLayoutSnapshot(),
  );
  windowOwner.initialize();
  windowOwner.navigate(
    owner.kind === "project"
      ? { kind: "project", projectId: owner.projectId }
      : { kind: "session", sessionId: "session-a", projectContextId: null },
  );
  let revision = 0;
  windowOwner.registerPersistenceCommit(async (snapshot) => ({
    ...snapshot,
    sessionId: "test-window",
    layoutRevision: ++revision,
  }));
  const readScene = () =>
    windowOwner.read().windowState.scenesByOwnerKey[makeWorkbenchSceneKey(owner)] ??
    materializeInitialWorkbenchScene(owner);
  const updateScene = (update: (scene: WorkbenchSceneSnapshot) => WorkbenchSceneSnapshot) =>
    windowOwner.setScene(owner, (scene) =>
      update(scene ?? materializeInitialWorkbenchScene(owner)),
    );
  const executor = createWorkbenchSceneCommands(windowOwner, {
    prepareClose: async () => true,
    close: async () => {},
  });
  let nextId = 0;
  const tabs: { browserTabId: string; url: string; pendingUrl?: string }[] = [];
  let agentActiveTabId: string | undefined;
  const openWindow = vi.fn(async () => true);
  const add = (
    id: string,
    committed = url,
    pendingUrl?: string,
    panelId: "right" | "bottom" = "right",
    browserTabId = id,
  ) => {
    const surface: WorkbenchSurfaceDescriptor = {
      id,
      kind: "browser",
      titleSnapshot: id,
      config: { browserTabId, url: committed },
      state: null,
      stateKey: 0,
    };
    updateScene((scene) => createWorkbenchSceneSurface(scene, { panelId, surface }));
    tabs.push({ browserTabId, url: committed, pendingUrl });
  };
  const navigator = createWorkbenchSceneNavigator(
    {
      getScene: readScene,
      presentDurable: createWorkbenchSceneSurfacePresenter(windowOwner, executor),
      hasConversation: () => true,
      setScene: (_owner, update) => {
        updateScene(update);
      },
      selectLocation: () => undefined,
      setSceneAndSelect: (_owner, update) => {
        updateScene(update);
      },
    },
    { createId: (kind) => `${kind}-${++nextId}` },
  );
  const open = createWorkbenchLinkPresenter({
    getOwner: () => owner,
    windowOwner,
    getBrowserState: () => ({ tabs, agentActiveTabId }),
    navigator,
    openWindow,
  });
  const active = () => {
    const scene = readScene();
    const panel = scene.panels.right;
    return findWorkbenchPanelLeafForTab(
      panel.layout,
      Object.keys(scene.panelSurfacesById).at(-1) ?? "",
    )?.activeTabId;
  };
  const observe = () => readWorkbenchAgentContext(windowOwner.read(), owner)!;
  let operation = 0;
  const show = (tabId: string) =>
    executor.execute({
      operationId: `show-${++operation}`,
      sceneOwner: owner,
      expectedPresentationRevision: windowOwner.read().presentationRevision,
      command: { kind: "activate_tab", tabId },
    });
  return {
    open,
    add,
    show,
    observe,
    windowOwner,
    openWindow,
    scene: readScene,
    windowState: () => windowOwner.read(),
    active,
    setAgent: (id: string) => {
      agentActiveTabId = id;
    },
  };
}

describe("Workbench link presentation", () => {
  it("reuses normalized committed or pending URLs, preferring the Agent-active match", async () => {
    const f = fixture();
    f.add("first");
    f.add("last", "https://pending.example", "https://example.com");
    expect(await f.open(request())).toBe(true);
    expect(f.active()).toBe("last");
    f.setAgent("first");
    expect(await f.open(request())).toBe(true);
    expect(f.active()).toBe("first");
    expect(Object.keys(f.scene().panelSurfacesById)).toHaveLength(2);
  });
  it("creates distinct foreground and background tabs without stealing the active tab", async () => {
    const f = fixture();
    f.add("original");
    const initial = f.active();
    await f.open(request({ disposition: "new-background-tab" }));
    expect(f.active()).toBe(initial);
    expect(f.scene().panels.right.collapsed).toBe(false);
    expect(Object.keys(f.scene().panelSurfacesById)).toHaveLength(2);
    await f.open(request({ disposition: "new-tab" }));
    expect(f.active()).not.toBe(initial);
    expect(Object.keys(f.scene().panelSurfacesById)).toHaveLength(3);
  });
  it("reveals an initially collapsed panel for background links", async () => {
    const f = fixture();
    await f.open(request({ disposition: "new-background-tab" }));
    expect(f.scene().panels.right.collapsed).toBe(false);
    expect(f.active()).toBeTruthy();
  });
  it("projects full view and split onto the owning Browser panel", async () => {
    const f = fixture();
    await f.open(request({ presentationIntent: "full-width" }));
    expect(f.scene().panels.right.size.fullWidth).toBe(true);
    await f.open(request({ presentationIntent: "split" }));
    expect(f.scene().panels.right.size.fullWidth).toBe(false);
    expect(Object.keys(f.scene().panelSurfacesById)).toHaveLength(1);
  });
  it("brings a matching bottom-panel Browser into the right panel for full view", async () => {
    const f = fixture();
    f.add("bottom", url, undefined, "bottom");
    await f.open(request({ presentationIntent: "full-width" }));
    expect(findWorkbenchPanelLeafForTab(f.scene().panels.bottom.layout, "bottom")).toBeNull();
    expect(findWorkbenchPanelLeafForTab(f.scene().panels.right.layout, "bottom")?.activeTabId).toBe(
      "bottom",
    );
    expect(f.scene().panels.right.size.fullWidth).toBe(true);
    expect(Object.keys(f.scene().panelSurfacesById)).toHaveLength(1);
  });
  it("uses detached windows without creating an extra tab", async () => {
    const f = fixture();
    expect(await f.open(request({ presentationIntent: "new-window" }))).toBe(true);
    expect(f.openWindow).toHaveBeenCalledWith(url);
    expect(Object.keys(f.scene().panelSurfacesById)).toHaveLength(0);
  });
  for (const owner of [
    { kind: "session", sessionId: "session-a" },
    { kind: "project", projectId: "project-a" },
  ] as const) {
    for (const panelId of ["right", "bottom"] as const) {
      const cases = [
        { page: "in front", disposition: "new-tab", covered: true },
        { page: "in front", disposition: "new-background-tab", covered: false },
        { page: "behind another tab", disposition: "new-tab", covered: false },
        { page: "in a hidden panel", disposition: "new-tab", covered: false },
        { page: "under Settings", disposition: "new-tab", covered: false },
      ] as const;
      // A project's right panel holds its main view and stays open.
      const alwaysOpen = owner.kind === "project" && panelId === "right";
      it.each(cases.filter(({ page }) => !alwaysOpen || page !== "in a hidden panel"))(
        `opens the $disposition of a page $page after it in the ${owner.kind}'s ${panelId} panel (covers it: $covered)`,
        async ({ page, disposition, covered }) => {
          const f = fixture(owner);
          f.add("before", "https://before.example/", undefined, panelId);
          f.add("opener", url, undefined, panelId, "opener-runtime");
          f.add("last", "https://last.example/", undefined, panelId);
          if (page !== "behind another tab") await f.show("opener");
          if (page === "in a hidden panel")
            f.windowOwner.setScene(owner, (scene) =>
              patchWorkbenchScenePanel(scene!, panelId, { collapsed: true }),
            );
          if (page === "under Settings")
            f.windowOwner.openRoute({ kind: "settings", path: "/browser" });
          const before = findWorkbenchPanelLeafForTab(f.scene().panels[panelId].layout, "opener")!;
          const existingIds = new Set(Object.keys(f.scene().panelSurfacesById));
          const { collapsed } = f.scene().panels[panelId];
          const location = f.windowState().windowState.location;

          expect(
            await f.open(request({ source: "manual", initiator: "window_open", disposition }), {
              browserTabId: "opener-runtime",
            }),
          ).toBe(true);

          const scene = f.scene();
          const child = Object.values(scene.panelSurfacesById).find(
            (surface) => !existingIds.has(surface.id),
          )!;
          const leaf = findWorkbenchPanelLeafForTab(scene.panels[panelId].layout, child.id)!;
          expect(leaf.id).toBe(before.id);
          expect(leaf.tabIds).toEqual(
            before.tabIds.flatMap((id) => (id === "opener" ? [id, child.id] : [id])),
          );
          expect(leaf.activeTabId).toBe(covered ? child.id : before.activeTabId);
          expect(child.kind === "browser" && child.config.browserTabId).not.toBe("opener-runtime");
          expect(scene.panels[panelId].collapsed).toBe(collapsed);
          expect(f.windowState().windowState.location).toEqual(location);
          if (!covered)
            expect(leaf.mruTabIds.filter((id) => id !== child.id)).toEqual(before.mruTabIds);
        },
      );
    }
  }
  it("shows the tab an Agent has the page for already", async () => {
    const f = fixture();
    f.add("opener", url, undefined, "right", "opener-runtime");
    await f.open(request({ disposition: "new-tab" }), {
      browserTabId: "opener-runtime",
      openedTabId: "browser-use:child",
    });
    const shown = f.observe().tabs.find((tab) => tab.visible && tab.panelId);
    expect(f.scene().panelSurfacesById[shown!.tabId]?.config).toEqual({
      browserTabId: "browser-use:child",
      browserStorageId: "browser:use:browser-use:child",
      url,
    });
  });
  it("brings a tab with the address in front of a side chat", async () => {
    const f = fixture();
    f.add("open already");
    const { groupId } = f.observe().tabs.find((tab) => tab.tabId === "open already")!;
    f.windowOwner.dispatchEphemeral({
      type: "update",
      field: "sideChatTabsBySession",
      update: {
        "session-a": [
          {
            sideChat: true,
            id: "side-chat",
            sessionId: "session-a",
            panelId: "right",
            leafId: groupId!,
            parentThreadId: "parent",
            parentNavigationPath: "session:session-a",
            threadId: "child",
            title: "Side chat",
            status: "ready",
            stateKey: 0,
          },
        ],
      },
    });
    await f.show("side-chat");
    const selected = () => f.observe().groups.find((group) => group.groupId === groupId);
    expect(selected()?.selectedTabId).toBe("side-chat");
    expect(await f.open(request())).toBe(true);
    expect(selected()?.selectedTabId).toBe("open already");
    expect(Object.keys(f.scene().panelSurfacesById)).toHaveLength(1);
  });
  it("opens a Browser request in a detached window without adding a tab", async () => {
    const f = fixture();
    f.add("opener", url, undefined, "bottom", "opener-runtime");
    const before = f.scene();
    expect(
      await f.open(request({ presentationIntent: "new-window" }), {
        browserTabId: "opener-runtime",
      }),
    ).toBe(true);
    expect(f.openWindow).toHaveBeenCalledWith(url);
    expect(f.scene()).toBe(before);
  });
  it("ignores requests whose opener no longer belongs to the owner", async () => {
    const f = fixture();
    f.add("unrelated");
    const before = f.scene();
    const missing = { browserTabId: "missing-runtime" };
    expect(await f.open(request({ disposition: "new-tab" }), missing)).toBe(false);
    expect(await f.open(request({ presentationIntent: "new-window" }), missing)).toBe(false);
    expect(f.openWindow).not.toHaveBeenCalled();
    expect(f.scene()).toBe(before);
  });
  it("uses Settings' originating scene and declines owners without Browser capability", () => {
    expect(
      linkBrowserOwner({
        kind: "settings",
        path: "/browser",
        returnTo: { kind: "session", sessionId: "a", projectContextId: null },
      }),
    ).toEqual({ kind: "session", sessionId: "a" });
    expect(linkBrowserOwner({ kind: "project", projectId: "p" })).toEqual({
      kind: "project",
      projectId: "p",
    });
    expect(linkBrowserOwner({ kind: "library" })).toBeNull();
    expect(linkBrowserOwner({ kind: "inbox" })).toBeNull();
  });
});

it("captures the GitHub opener before reading preferences, independently of Browser", async () => {
  const originalOpen = vi.fn(async () => true);
  const nextOpen = vi.fn(async () => true);
  const openExternal = vi.fn(async () => true);
  const browserOpen = vi.fn(async () => true);
  let currentOpen = originalOpen;
  const preferences = { ...DEFAULT_LINK_OPENING_SETTINGS, nativeGitHubHosts: ["github.com"] };
  let finishReading!: (settings: typeof preferences) => void;
  const router = createLinkRouter({
    browserAvailable: false,
    browser: () => ({ available: false, open: browserOpen }),
    github: () => currentOpen,
    readSettings: () =>
      new Promise((resolve) => {
        finishReading = resolve;
      }),
    openExternal,
  });
  const result = router.openLink({
    url: "https://github.com/org/repo/issues/9",
    initiator: "test",
  });
  currentOpen = nextOpen;
  finishReading(preferences);
  expect(await result).toBe(true);
  expect(originalOpen).toHaveBeenCalledWith({
    ref: { host: "github.com", owner: "org", repo: "repo", number: 9 },
    kind: "issue",
    reveal: { view: "overview", anchor: null },
  });
  expect(nextOpen).not.toHaveBeenCalled();
  expect(browserOpen).not.toHaveBeenCalled();
  expect(openExternal).not.toHaveBeenCalled();
});
