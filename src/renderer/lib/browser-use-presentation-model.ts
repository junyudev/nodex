import type {
  BrowserSidebarTabSnapshot,
  BrowserUsePresentationRequest,
} from "../../shared/browser-sidebar";
import { BROWSER_NEW_TAB_TITLE } from "../../shared/browser-url";
import type { WorkbenchTabCreateInput, WorkbenchTabProjection } from "./types";
import { browserTabFromPage } from "./workbench-browser-tabs";

/** What a page an Agent opens is stored under. A page its person opened has a name of its own. */
export function browserUseStorageId(browserTabId: string): string {
  return `browser:use:${browserTabId}`;
}

export function findWorkbenchBrowserTabByRuntimeId(
  tabs: readonly WorkbenchTabProjection[],
  browserTabId: string,
): WorkbenchTabProjection | null {
  return tabs.find((tab) => tab.kind === "browser" && tab.browserTabId === browserTabId) ?? null;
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
  const tab = snapshot ? browserTabFromPage(snapshot) : null;
  return {
    sessionId,
    panelId: "right",
    ...(targetLeafId ? { targetLeafId } : {}),
    clientTabId: `tab:browser-use:${encodeURIComponent(request.browserTabId)}`,
    kind: "browser",
    browserTabId: request.browserTabId,
    title: tab?.titleSnapshot ?? BROWSER_NEW_TAB_TITLE,
    config: {
      projectId: request.projectId,
      browserUseSource: {
        codexSessionId: request.codexSessionId,
      },
      browserStorageId: browserUseStorageId(request.browserTabId),
      ...tab?.config,
    },
  };
}
