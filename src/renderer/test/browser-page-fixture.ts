import {
  DEFAULT_BROWSER_SIDEBAR_FIND_STATE,
  type BrowserSidebarTabSnapshot,
} from "../../shared/browser-sidebar";
import { DEFAULT_BROWSER_DEVICE_TOOLBAR } from "../../shared/browser/browser-page-viewport";

/** A live page as its window hears of it. */
export function makeBrowserPageFixture(
  overrides: Partial<BrowserSidebarTabSnapshot> = {},
): BrowserSidebarTabSnapshot {
  return {
    browserConversationId: "session-1",
    browserViewScopeId: "window-session-1",
    browserTabId: "tab-browser",
    projectId: "alpha",
    webContentsId: 42,
    mountGeneration: 1,
    url: "https://www.google.com/",
    title: "Google",
    isLoading: false,
    isWaitingForResponse: false,
    canGoBack: false,
    canGoForward: false,
    zoomPercent: 100,
    deviceToolbar: DEFAULT_BROWSER_DEVICE_TOOLBAR,
    interactionMode: "browse",
    findState: DEFAULT_BROWSER_SIDEBAR_FIND_STATE,
    hasBrowserPage: true,
    pageActionsDisabled: false,
    updatedAt: 1,
    ...overrides,
  };
}
