import {
  matchesBrowserSidebarTabIdentity,
  type BrowserSidebarTabIdentity,
} from "../../shared/browser-sidebar";

/**
 * Where a Browser page is in the layout.
 *
 * Moving a page within the document would reload it, so every page has a layer of its own above
 * the layout, and the layout keeps an empty place that the layer is drawn over. Both say which
 * tab they belong to. Nothing of the layout is around the page itself: whatever asks what
 * surrounds a page, such as the panel group that shows it, has to start from its place.
 */
const PAGE_LAYER = "data-browser-sidebar-webview-manager-root";
const PAGE_PLACE = "data-browser-sidebar-webview-host-root";
const CONVERSATION = "data-browser-sidebar-conversation-id";
const VIEW_SCOPE = "data-browser-sidebar-view-scope-id";
const TAB = "data-browser-sidebar-browser-tab-id";

const tabMarks = (tab: BrowserSidebarTabIdentity) => ({
  [CONVERSATION]: tab.browserConversationId,
  [VIEW_SCOPE]: tab.browserViewScopeId,
  [TAB]: tab.browserTabId,
});

const readTab = (marked: Element): BrowserSidebarTabIdentity => ({
  browserConversationId: marked.getAttribute(CONVERSATION) ?? "",
  browserViewScopeId: marked.getAttribute(VIEW_SCOPE) ?? "",
  browserTabId: marked.getAttribute(TAB) ?? "",
});

const findMarked = (document: Document, kind: string, tab: BrowserSidebarTabIdentity) =>
  [...document.querySelectorAll(`[${kind}]`)].filter((marked) =>
    matchesBrowserSidebarTabIdentity(readTab(marked), tab),
  );

/** Attributes of the element that a tab's page is drawn over. */
export const browserPagePlaceMarks = (tab: BrowserSidebarTabIdentity) => ({
  [PAGE_PLACE]: "",
  ...tabMarks(tab),
});

export function markBrowserPageLayer(layer: Element, tab: BrowserSidebarTabIdentity): void {
  layer.setAttribute(PAGE_LAYER, "");
  for (const [name, value] of Object.entries(tabMarks(tab))) layer.setAttribute(name, value);
}

/** The place that shows a tab's page. A layout that is out of sight can keep one of its own. */
export function findBrowserPagePlace(
  document: Document,
  tab: BrowserSidebarTabIdentity,
): Element | null {
  return (
    findMarked(document, PAGE_PLACE, tab).find(
      (place) => place.checkVisibility?.({ visibilityProperty: true }) ?? true,
    ) ?? null
  );
}

export function findBrowserPage(
  document: Document,
  tab: BrowserSidebarTabIdentity,
): HTMLElement | null {
  return findMarked(document, PAGE_LAYER, tab)[0]?.querySelector("webview") ?? null;
}

/** Whether the layout has a place for an element. A page outlives the one it was drawn over. */
export function hasPlaceInLayout(element: Element): boolean {
  const layer = element.closest(`[${PAGE_LAYER}]`);
  return !layer || findBrowserPagePlace(layer.ownerDocument, readTab(layer)) !== null;
}

/** Where an element is in the layout: a page, and whatever is drawn over it, is at its place. */
export function placeInLayout(element: Element): Element {
  const layer = element.closest(`[${PAGE_LAYER}]`);
  return (layer && findBrowserPagePlace(layer.ownerDocument, readTab(layer))) ?? element;
}
