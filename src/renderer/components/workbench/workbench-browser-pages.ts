import { useLayoutEffect } from "react";
import { toast } from "@/components/ui/toast";
import { invokeBrowserSidebarCommand } from "@/features/browser-sidebar/browser-sidebar-commands";
import { browserSidebarRendererStateStore } from "@/features/browser-sidebar/browser-sidebar-renderer-state-store";
import { readWorkbenchAgentContext } from "@/lib/workbench-agent-context";
import { browserTabFromPage } from "@/lib/workbench-browser-tabs";
import type { ExecuteWorkbenchUiCommand } from "@/lib/workbench-scene-command-runtime";
import type { WorkbenchSceneNavigator } from "@/lib/workbench-scene-navigator";
import type { WorkbenchWindowOwner } from "@/lib/workbench-window-owner";
import type { BrowserSidebarTabSnapshot } from "../../../shared/browser-sidebar";
import { resolveWorkbenchBrowserOwner } from "../../../shared/workbench-scene";

/** Keeps the window's Browser tabs reading as their pages do, from the first thing it shows on. */
export function useWorkbenchBrowserPages(
  windowOwner: Pick<WorkbenchWindowOwner, "followBrowserPages">,
): void {
  useLayoutEffect(() => {
    const follow = () =>
      windowOwner.followBrowserPages(browserSidebarRendererStateStore.getSnapshot().state.tabs);
    follow();
    return browserSidebarRendererStateStore.subscribe(follow);
  }, [windowOwner]);
}

/** Goes to a live page where it belongs: its chat or Project, with its tab in front. */
export async function showWorkbenchBrowserPage(
  navigator: Pick<WorkbenchSceneNavigator, "presentPanelSurface">,
  page: BrowserSidebarTabSnapshot,
): Promise<void> {
  const owner = resolveWorkbenchBrowserOwner(page.browserConversationId);
  if (!owner) return;
  const { titleSnapshot, config } = browserTabFromPage(page);
  const result = await navigator.presentPanelSurface({
    owner,
    request: {
      kind: "browser",
      titleSnapshot,
      config: { browserTabId: page.browserTabId, ...config },
    },
    target: { panelId: "right" },
    mode: "durable",
    navigation: "select-owner",
  });
  if (result.status === "unavailable") toast.danger(result.reason);
}

/** Closes a live page as its own tab would, whichever Scene the window shows. */
export async function closeWorkbenchBrowserPage(
  windowOwner: Pick<WorkbenchWindowOwner, "read">,
  executeSceneCommand: ExecuteWorkbenchUiCommand,
  page: BrowserSidebarTabSnapshot,
): Promise<void> {
  const { browserConversationId, browserTabId, browserViewScopeId } = page;
  const owner = resolveWorkbenchBrowserOwner(browserConversationId);
  const tab =
    owner &&
    readWorkbenchAgentContext(windowOwner.read(), owner)?.tabs.find(
      ({ surface }) => surface?.kind === "browser" && surface.config.browserTabId === browserTabId,
    );
  if (tab) {
    await executeSceneCommand(owner, { kind: "close_tab", tabId: tab.tabId });
    return;
  }
  // An Agent's page may have no tab yet.
  await invokeBrowserSidebarCommand({
    type: "close-tab",
    browserConversationId,
    browserViewScopeId,
    browserTabId,
  });
}
