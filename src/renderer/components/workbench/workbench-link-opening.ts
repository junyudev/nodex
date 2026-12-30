import type { ResolvedWebLinkOpenRequest } from "../../../shared/link-opening";
import {
  getWorkbenchSceneReturnLocation,
  type WorkbenchLocation,
} from "../../../shared/workbench-layout";
import {
  makeWorkbenchSceneKey,
  materializeInitialWorkbenchScene,
  patchWorkbenchScenePanel,
  type WorkbenchSceneOwner,
  type WorkbenchSceneSnapshot,
  type WorkbenchSurfaceDescriptor,
} from "../../../shared/workbench-scene";
import { browserUseStorageId } from "@/lib/browser-use-presentation-model";
import { readWorkbenchAgentContext } from "@/lib/workbench-agent-context";
import type { WorkbenchSceneNavigator } from "@/lib/workbench-scene-navigator";
import type { WorkbenchWindowOwner } from "@/lib/workbench-window-owner";

export function linkBrowserOwner(location: WorkbenchLocation): WorkbenchSceneOwner | null {
  const scene = getWorkbenchSceneReturnLocation(location);
  if (scene.kind === "project") return { kind: "project", projectId: scene.projectId };
  if (scene.kind === "session") return { kind: "session", sessionId: scene.sessionId };
  return null;
}
function normalizedUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}
export function findMatchingLinkBrowserTab(input: {
  readonly scene: WorkbenchSceneSnapshot;
  readonly url: string;
  readonly tabs: readonly {
    readonly browserTabId: string;
    readonly url: string;
    readonly pendingUrl?: string;
  }[];
  readonly agentActiveTabId?: string;
}): Extract<WorkbenchSurfaceDescriptor, { kind: "browser" }> | undefined {
  const url = normalizedUrl(input.url);
  const matches = Object.values(input.scene.panelSurfacesById).filter(
    (surface): surface is Extract<WorkbenchSurfaceDescriptor, { kind: "browser" }> => {
      if (surface.kind !== "browser") return false;
      const runtime = input.tabs.find((tab) => tab.browserTabId === surface.config.browserTabId);
      return (
        normalizedUrl(runtime?.url ?? surface.config.url) === url ||
        (runtime?.pendingUrl !== undefined && normalizedUrl(runtime.pendingUrl) === url)
      );
    },
  );
  return (
    matches.find((tab) => tab.config.browserTabId === input.agentActiveTabId) ?? matches.at(-1)
  );
}
/** The Browser page that asks for a tab. */
export interface LinkOpeningPage {
  readonly browserTabId: string;
  /** The tab to open, when an Agent has the page for it already. */
  readonly openedTabId?: string;
}

/**
 * Opens web links in Browser tabs. A tab that a page asks for opens right after that page, and
 * only ever covers the page itself: one that is out of sight changes nothing its reader sees.
 */
export function createWorkbenchLinkPresenter(port: {
  readonly getOwner: () => WorkbenchSceneOwner | null;
  readonly windowOwner: Pick<WorkbenchWindowOwner, "read" | "setScene">;
  readonly getBrowserState: (owner: WorkbenchSceneOwner) => {
    readonly tabs: readonly {
      readonly browserTabId: string;
      readonly url: string;
      readonly pendingUrl?: string;
    }[];
    readonly agentActiveTabId?: string;
  };
  readonly navigator: WorkbenchSceneNavigator;
  readonly openWindow: (url: string) => Promise<boolean>;
}) {
  return async (request: ResolvedWebLinkOpenRequest, page?: LinkOpeningPage): Promise<boolean> => {
    const owner = port.getOwner();
    if (!owner || (owner.kind !== "project" && owner.kind !== "session")) return false;
    const state = port.windowOwner.read();
    const opener = page
      ? readWorkbenchAgentContext(state, owner)?.tabs.find(
          ({ surface }) =>
            surface?.kind === "browser" && surface.config.browserTabId === page.browserTabId,
        )
      : undefined;
    if (page && !opener?.panelId) return false;
    const { presentationIntent, url } = request;
    if (presentationIntent === "new-window") return await port.openWindow(url);

    if (opener?.panelId) {
      const inBackground = request.disposition === "new-background-tab" || !opener.visible;
      const opened = await port.navigator.presentPanelSurface({
        owner,
        request: {
          kind: "browser",
          config: {
            url,
            ...(page?.openedTabId
              ? {
                  browserTabId: page.openedTabId,
                  browserStorageId: browserUseStorageId(page.openedTabId),
                }
              : {}),
          },
        },
        target: {
          panelId: opener.panelId,
          placement: { kind: "same-group", sourceSurfaceId: opener.tabId },
          afterSource: true,
        },
        mode: "durable",
        navigation: "background",
        tab: inBackground ? "background" : "activate",
      });
      return opened.status === "presented";
    }

    const scene =
      state.windowState.scenesByOwnerKey[makeWorkbenchSceneKey(owner)] ??
      materializeInitialWorkbenchScene(owner);
    const open =
      request.disposition === "default"
        ? findMatchingLinkBrowserTab({ scene, url, ...port.getBrowserState(owner) })
        : undefined;
    const inBackground = request.disposition === "new-background-tab";
    const result = await port.navigator.presentPanelSurface({
      owner,
      request: { kind: "browser", config: open?.config ?? { url } },
      target: { panelId: "right", bringOpenTab: presentationIntent !== undefined },
      mode: "durable",
      navigation: "background",
      tab: inBackground ? "background" : "activate",
    });
    if (result.status !== "presented") return false;
    if (!inBackground && !presentationIntent) return true;
    port.windowOwner.setScene(owner, (current = materializeInitialWorkbenchScene(owner)) =>
      patchWorkbenchScenePanel(current, "right", {
        collapsed: false,
        ...(presentationIntent
          ? {
              size: {
                ...current.panels.right.size,
                fullWidth: presentationIntent === "full-width",
              },
            }
          : {}),
      }),
    );
    return true;
  };
}
