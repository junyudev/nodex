import type { BrowserSidebarTabSnapshot } from "../../shared/browser-sidebar";
import { isBlankBrowserUrl, resolveBrowserTabTitle } from "../../shared/browser-url";
import { areStructurallyEqual } from "../../shared/structural-equality";
import {
  WORKBENCH_SURFACE_TITLE_MAX_LENGTH,
  makeWorkbenchSceneKey,
  resolveWorkbenchBrowserOwner,
  type WorkbenchSurfaceDescriptor,
} from "../../shared/workbench-scene";
import type {
  WorkbenchWindowNavigationSnapshot,
  WorkbenchWindowState,
} from "./workbench-window-state";

type BrowserTab = Extract<WorkbenchSurfaceDescriptor, { readonly kind: "browser" }>;

/**
 * A page chooses its own title, address and icon, and a Scene too large to save keeps the whole
 * window from being saved. A tab goes without an address or icon this long; the Browser still
 * keeps the page itself.
 */
const MAX_KEPT_ADDRESS_LENGTH = 16 * 1024;

const keepAddress = (address: string | undefined): string | undefined =>
  address && address.length <= MAX_KEPT_ADDRESS_LENGTH ? address : undefined;

/** What a tab keeps of its page: enough to read as that page, and to open it, once it is gone. */
export function browserTabFromPage(page: BrowserSidebarTabSnapshot): {
  readonly titleSnapshot: string;
  readonly config: Omit<BrowserTab["config"], "browserTabId" | "browserUseSource">;
} {
  const blank = isBlankBrowserUrl(page.url);
  const title = blank ? "" : page.title.trim().slice(0, WORKBENCH_SURFACE_TITLE_MAX_LENGTH);
  const url = blank ? undefined : keepAddress(page.url);
  const faviconUrl = blank ? undefined : keepAddress(page.faviconUrl);
  return {
    titleSnapshot: resolveBrowserTabTitle(page.url, title),
    config: {
      ...(page.browserStorageId ? { browserStorageId: page.browserStorageId } : {}),
      ...(url ? { url } : {}),
      ...(title ? { title } : {}),
      ...(faviconUrl ? { faviconUrl } : {}),
      deviceToolbarVisible: page.deviceToolbarVisible,
      deviceToolbarState: page.deviceToolbarState,
    },
  };
}

function followPage(tab: BrowserTab, page: BrowserSidebarTabSnapshot): BrowserTab {
  const { titleSnapshot, config } = browserTabFromPage(page);
  const { browserTabId, browserUseSource, browserStorageId } = tab.config;
  const next: BrowserTab = {
    ...tab,
    titleSnapshot,
    config: {
      ...config,
      browserTabId,
      ...(browserUseSource ? { browserUseSource } : {}),
      // The storage a tab was opened with is what finds its page again.
      ...(browserStorageId ? { browserStorageId } : {}),
    },
  };
  return areStructurallyEqual(tab, next) ? tab : next;
}

/**
 * The window with every Browser tab reading as its live page does now, whether or not the window
 * shows it. A tab without a live page keeps what it last read. Nothing to change returns the same
 * state.
 */
export function followBrowserPages(
  state: WorkbenchWindowState,
  pages: readonly BrowserSidebarTabSnapshot[],
): WorkbenchWindowState {
  let scenesByOwnerKey = state.scenesByOwnerKey;
  for (const page of pages) {
    const owner = resolveWorkbenchBrowserOwner(page.browserConversationId);
    if (!owner) continue;
    const sceneKey = makeWorkbenchSceneKey(owner);
    const scene = scenesByOwnerKey[sceneKey];
    if (!scene) continue;
    const tab = Object.values(scene.panelSurfacesById).find(
      (surface): surface is BrowserTab =>
        surface.kind === "browser" && surface.config.browserTabId === page.browserTabId,
    );
    if (!tab) continue;
    const next = followPage(tab, page);
    if (next === tab) continue;
    scenesByOwnerKey = {
      ...scenesByOwnerKey,
      [sceneKey]: { ...scene, panelSurfacesById: { ...scene.panelSurfacesById, [tab.id]: next } },
    };
  }
  if (scenesByOwnerKey === state.scenesByOwnerKey) return state;

  // History tells its entries apart by the Scenes they hold. One that holds the present Scenes
  // goes on holding them, or a page that renames its tab would read as a move to go back over.
  const keepPresent = (entry: WorkbenchWindowNavigationSnapshot) =>
    entry.scenesByOwnerKey === state.scenesByOwnerKey ? { ...entry, scenesByOwnerKey } : entry;
  return {
    ...state,
    scenesByOwnerKey,
    history: {
      backStack: state.history.backStack.map(keepPresent),
      forwardStack: state.history.forwardStack.map(keepPresent),
    },
  };
}
