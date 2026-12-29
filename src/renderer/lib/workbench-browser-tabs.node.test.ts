import { describe, expect, test } from "vite-plus/test";
import type { BrowserSidebarTabSnapshot } from "../../shared/browser-sidebar";
import { WorkbenchSceneSnapshotSchema } from "../../shared/schemas/workbench-scene";
import { createDefaultWorkbenchLayoutSnapshot } from "../../shared/workbench-layout";
import {
  createWorkbenchSceneSurface,
  materializeInitialWorkbenchScene,
  type WorkbenchSceneOwner,
  type WorkbenchSurfaceDescriptor,
} from "../../shared/workbench-scene";
import { makeBrowserPageFixture } from "../test/browser-page-fixture";
import { followBrowserPages } from "./workbench-browser-tabs";
import { createWorkbenchWindowState, type WorkbenchWindowState } from "./workbench-window-state";

type BrowserTab = Extract<WorkbenchSurfaceDescriptor, { readonly kind: "browser" }>;

const chat: WorkbenchSceneOwner = { kind: "session", sessionId: "session-1" };
const project: WorkbenchSceneOwner = { kind: "project", projectId: "alpha" };

function sceneWithTab(owner: WorkbenchSceneOwner, config: Partial<BrowserTab["config"]> = {}) {
  return createWorkbenchSceneSurface(materializeInitialWorkbenchScene(owner), {
    panelId: "right",
    surface: {
      id: "tab",
      kind: "browser",
      titleSnapshot: "New tab",
      config: { browserTabId: "tab-browser", ...config },
      stateKey: 0,
      state: null,
    },
  });
}

function windowWithTab(config: Partial<BrowserTab["config"]> = {}): WorkbenchWindowState {
  return createWorkbenchWindowState({
    ...createDefaultWorkbenchLayoutSnapshot(),
    scenesByOwnerKey: {
      "session:session-1": sceneWithTab(chat, config),
      "project:alpha": sceneWithTab(project, config),
    },
  });
}

const tabIn = (state: WorkbenchWindowState, sceneKey: "session:session-1" | "project:alpha") =>
  state.scenesByOwnerKey[sceneKey]!.panelSurfacesById["tab"] as BrowserTab;

const follow = (state: WorkbenchWindowState, page: Partial<BrowserSidebarTabSnapshot>) =>
  followBrowserPages(state, [makeBrowserPageFixture(page)]);

describe("Browser tabs follow their pages", () => {
  test("only the page's own tab reads as the page, in a chat or a Project", () => {
    const page = {
      title: " Breaking news ",
      url: "https://news.example/today",
      faviconUrl: "https://news.example/icon.png",
      deviceToolbarVisible: true,
    };
    const kept = {
      browserTabId: "tab-browser",
      title: "Breaking news",
      url: page.url,
      faviconUrl: page.faviconUrl,
      deviceToolbarVisible: true,
      deviceToolbarState: makeBrowserPageFixture().deviceToolbarState,
    };
    const before = windowWithTab();
    const inChat = follow(before, page);
    expect(tabIn(inChat, "session:session-1")).toMatchObject({ titleSnapshot: "Breaking news" });
    expect(tabIn(inChat, "session:session-1").config).toEqual(kept);
    expect(tabIn(inChat, "project:alpha")).toBe(tabIn(before, "project:alpha"));

    const inProject = follow(before, { ...page, browserConversationId: "project:alpha" });
    expect(tabIn(inProject, "project:alpha").config).toEqual(kept);
    expect(tabIn(inProject, "session:session-1")).toBe(tabIn(before, "session:session-1"));
  });

  test("a tab keeps what its page cannot tell: where it is stored and whose Agent opened it", () => {
    const own = { browserStorageId: "browser:own", browserUseSource: { codexSessionId: "thread" } };
    const next = follow(windowWithTab(own), { browserStorageId: "browser:legacy:tab-browser" });
    expect(tabIn(next, "session:session-1").config).toMatchObject({ ...own, title: "Google" });
  });

  test("a blank page takes the previous page's name, address and icon with it", () => {
    const visited = follow(windowWithTab(), { faviconUrl: "https://www.google.com/icon.png" });
    const blank = follow(visited, { url: "about:blank", title: "about:blank" });
    const tab = tabIn(blank, "session:session-1");
    expect(tab.titleSnapshot).toBe("New tab");
    expect(tab.config).not.toHaveProperty("url");
    expect(tab.config).not.toHaveProperty("title");
    expect(tab.config).not.toHaveProperty("faviconUrl");
  });

  test("no page can make its window too large to save", () => {
    const huge = `data:text/html,${"x".repeat(2_500_000)}`;
    const next = follow(windowWithTab(), {
      title: "t".repeat(4_096),
      url: huge,
      faviconUrl: huge,
    });
    const scene = next.scenesByOwnerKey["session:session-1"];
    expect(WorkbenchSceneSnapshotSchema.safeParse(scene).success).toBe(true);
    expect(tabIn(next, "session:session-1").titleSnapshot).toBe("t".repeat(2_000));
  });

  test("a page that says nothing new, or has no tab, leaves the window as it is", () => {
    const state = follow(windowWithTab(), {});
    expect(follow(state, { audible: true, updatedAt: 2 })).toBe(state);
    expect(follow(state, { browserTabId: "other", title: "Other" })).toBe(state);
    expect(follow(state, { browserConversationId: "unknown", title: "Other" })).toBe(state);
    expect(followBrowserPages(state, [])).toBe(state);
  });

  test("a renamed page is not a place to go back to", () => {
    const state = windowWithTab();
    const { scenesByOwnerKey, location, homeLocation } = state;
    const focus = { kind: "session", sessionId: "session-1" } as const;
    const present = { location, homeLocation, scenesByOwnerKey, focus };
    const older = { ...present, scenesByOwnerKey: { ...scenesByOwnerKey } };
    const next = follow(
      { ...state, history: { backStack: [older, present], forwardStack: [present] } },
      { title: "Renamed" },
    );
    const { backStack, forwardStack } = next.history;
    expect(backStack[0]).toBe(older);
    for (const entry of [backStack[1]!, forwardStack[0]!]) {
      expect(entry.scenesByOwnerKey).toBe(next.scenesByOwnerKey);
      expect(entry).toMatchObject({ location, focus });
    }
  });
});
