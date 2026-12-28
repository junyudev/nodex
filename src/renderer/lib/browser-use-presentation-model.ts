import type {
  BrowserSidebarTabSnapshot,
  BrowserUsePresentationRequest,
} from "../../shared/browser-sidebar";
import type { WorkbenchTabCreateInput, WorkbenchTabProjection } from "./types";

export function findWorkbenchBrowserTabByRuntimeId(
  tabs: readonly WorkbenchTabProjection[],
  browserTabId: string,
): WorkbenchTabProjection | null {
  return tabs.find((tab) => tab.kind === "browser" && tab.browserTabId === browserTabId) ?? null;
}

/** What a Browser tab stores of its live page, so it can open that page again. */
export function browserTabConfigFromPage(page: BrowserSidebarTabSnapshot) {
  return {
    ...(page.browserStorageId ? { browserStorageId: page.browserStorageId } : {}),
    ...(page.url ? { url: page.url } : {}),
    ...(page.title ? { title: page.title } : {}),
    ...(page.faviconUrl ? { faviconUrl: page.faviconUrl } : {}),
    deviceToolbarVisible: page.deviceToolbarVisible,
    deviceToolbarState: page.deviceToolbarState,
  };
}

export function buildBrowserUseWorkbenchTabCreateInput({
  request,
  sessionId,
  snapshot,
  targetLeafId,
}: {
  request: BrowserUsePresentationRequest;
  sessionId: string;
  snapshot: BrowserSidebarTabSnapshot | null;
  targetLeafId?: string;
}): WorkbenchTabCreateInput {
  const title =
    snapshot?.title.trim() || request.browserTabId.replace(/^browser-use:/u, "") || "Browser";
  return {
    sessionId,
    panelId: "right",
    ...(targetLeafId ? { targetLeafId } : {}),
    clientTabId: `tab:browser-use:${encodeURIComponent(request.browserTabId)}`,
    kind: "browser",
    browserTabId: request.browserTabId,
    title,
    config: {
      projectId: request.projectId,
      browserUseSource: {
        codexSessionId: request.codexSessionId,
      },
      browserStorageId: `browser:use:${request.browserTabId}`,
      ...(snapshot ? browserTabConfigFromPage(snapshot) : {}),
    },
  };
}
