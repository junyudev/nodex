import { toast } from "@/components/ui/toast";
import { invokeBrowserSidebarCommand } from "@/features/browser-sidebar/browser-sidebar-commands";
import { browserTabConfigFromPage } from "@/lib/browser-use-presentation-model";
import { readWorkbenchAgentContext } from "@/lib/workbench-agent-context";
import type { ExecuteWorkbenchUiCommand } from "@/lib/workbench-scene-command-runtime";
import type { WorkbenchSceneNavigator } from "@/lib/workbench-scene-navigator";
import type { WorkbenchWindowOwner } from "@/lib/workbench-window-owner";
import type { BrowserSidebarTabSnapshot } from "../../../shared/browser-sidebar";
import { resolveBrowserTabTitle } from "../../../shared/browser-url";
import { resolveWorkbenchBrowserOwner } from "../../../shared/workbench-scene";

/** Goes to a live page where it belongs: its chat or Project, with its tab in front. */
export async function showWorkbenchBrowserPage(
  navigator: Pick<WorkbenchSceneNavigator, "presentPanelSurface">,
  page: BrowserSidebarTabSnapshot,
): Promise<void> {
  const owner = resolveWorkbenchBrowserOwner(page.browserConversationId);
  if (!owner) return;
  const result = await navigator.presentPanelSurface({
    owner,
    request: {
      kind: "browser",
      titleSnapshot: resolveBrowserTabTitle(page.url, page.title),
      config: { browserTabId: page.browserTabId, ...browserTabConfigFromPage(page) },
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
