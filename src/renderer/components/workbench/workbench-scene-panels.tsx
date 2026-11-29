import type { CustomizeHomePage } from "../../../shared/customize-routes";
import { gitHubThreadTabChrome } from "./workbench-github-thread-tab";
import { getIntl, type IntlShape } from "@/lib/i18n";
import { AgentsTabIcon } from "@/features/agents/agents-surface";
import { PluginAppLogo } from "@/features/plugins/view/plugin-logo";
import type { ReactNode, Ref } from "react";
import { isRemoteSpace } from "@/lib/renderer-space";
import { SPACE_ACTION_REASON_MESSAGES } from "../../../shared/space-connection";
import {
  BrowserTabFavicon,
  browserPageAwaitsAnswer,
} from "@/features/browser-sidebar/browser-tab-favicon";
import { requestTerminalFocus } from "@/lib/terminal-focus";
import { isPanelActionTargetAllowed, type PanelNewTabAction } from "@/lib/workbench-panel-actions";
import { resolveWorkbenchSceneTabPresentation } from "@/lib/workbench-scene-tab-presentation";
import type { WorkbenchSceneDurablePanelCommands } from "@/lib/use-workbench-panel-controller";
import type { ExecuteWorkbenchUiCommand } from "@/lib/use-workbench-scene-commands";
import type { PanelId, Project } from "@/lib/types";
import { EVERY_PANEL } from "@/lib/workbench-panel-tab-model";
import {
  makePageTitleResourceKey,
  type PageTitleProjectionStore,
} from "@/lib/page-title-projection-store";
import type { CommandKeymapState } from "../../../shared/command-keybindings";
import {
  makeBrowserSidebarTabKey,
  type BrowserSidebarTabSnapshot,
} from "../../../shared/browser-sidebar";
import { listWorkbenchPanelLeaves } from "../../../shared/workbench-panel-layout";
import {
  makeWorkbenchSceneKey,
  resolveWorkbenchSceneSurface,
  type WorkbenchSceneSnapshot,
  type WorkbenchSurfaceDescriptor,
} from "../../../shared/workbench-scene";
import type { AppShellTabItem } from "./app-shell-tabs";
import {
  resolveContentTabLocation,
  type ContentTabLocationLookup,
  type LocatedTabSurface,
} from "./content-tab-location";
import { libraryContentRoute, projectContentRoute } from "../../../shared/content-routing-context";
import type { PanelDestination } from "./panel-destination-picker-model";
import { WorkbenchPanelHost } from "./workbench-panel-host";

export interface WorkbenchScenePanelsProps {
  readonly intl?: IntlShape;
  readonly scene: WorkbenchSceneSnapshot;
  /** The page a Customize Scene's Home shows, which names and marks its tab. */
  readonly customizeHomePage?: CustomizeHomePage["page"];
  readonly project: Project | null;
  readonly projects: Project[];
  /** Where each content tab lives, read by the Scene's host. */
  readonly locationOf: ContentTabLocationLookup;
  readonly currentLibraryId: string | null;
  readonly browserViewScopeId: string;
  readonly browserTabSnapshotByKey: ReadonlyMap<string, BrowserSidebarTabSnapshot>;
  readonly pageTitleStore: PageTitleProjectionStore;
  readonly commands: WorkbenchSceneDurablePanelCommands;
  readonly executeCommand: ExecuteWorkbenchUiCommand;
  readonly previewSurfaceIds: ReadonlySet<string>;
  readonly isMac: boolean;
  readonly commandKeymapState?: CommandKeymapState | null;
  readonly availableActions: readonly PanelNewTabAction[];
  readonly currentProjectDbViewExists: boolean;
  readonly rightPanelHeaderAfterList: ReactNode;
  readonly rightPanelActiveLeafRef?: Ref<HTMLDivElement>;
  readonly rightPanelHeaderStartInsetWidth: number;
  readonly bottomPanelGlobalHeaderInsetWidth: number;
  readonly renderNewTab?: (panelId: PanelId, leafId: string) => ReactNode;
  readonly renderEmptyLeaf?: (panelId: PanelId, leafId: string) => ReactNode;
  readonly openWebLink?: import("@/lib/link-opening").LinkRouter["openLink"];
  readonly renderSurface: (
    surface: WorkbenchSurfaceDescriptor,
    context: { readonly active: boolean; readonly panelId: PanelId },
  ) => ReactNode;
  readonly onOpenAction: (
    panelId: PanelId,
    leafId: string,
    action: PanelNewTabAction["kind"],
  ) => void;
  readonly onOpenDestination: (
    panelId: PanelId,
    leafId: string,
    destination: PanelDestination,
  ) => Promise<void>;
  readonly onFocusGroup?: (panelId: PanelId, leafId: string) => void;
  readonly onPinPreview: (panelId: PanelId, leafId: string, surfaceId: string) => void;
}

/** Every surface a Scene's panels show as a tab, for reading their locations together. */
export function listWorkbenchSceneTabSurfaces(
  scene: WorkbenchSceneSnapshot,
): readonly LocatedTabSurface[] {
  return (["right", "bottom"] as const).flatMap((panelId) =>
    listWorkbenchPanelLeaves(scene.panels[panelId].layout).flatMap((leaf) =>
      leaf.tabIds.flatMap((surfaceId): LocatedTabSurface[] => {
        const surface = resolveWorkbenchSceneSurface(scene, surfaceId);
        return surface ? [surface] : [];
      }),
    ),
  );
}

function makePanelItems(
  scene: WorkbenchSceneSnapshot,
  projects: readonly Project[],
  currentLibraryId: string | null,
  browserConversationId: string,
  browserViewScopeId: string,
  browserTabSnapshotByKey: ReadonlyMap<string, BrowserSidebarTabSnapshot>,
  pageTitleStore: PageTitleProjectionStore,
  previewSurfaceIds: ReadonlySet<string>,
  panelId: PanelId,
  renderSurface: WorkbenchScenePanelsProps["renderSurface"],
  locationOf: ContentTabLocationLookup,
  intl: IntlShape,
  openWebLink: WorkbenchScenePanelsProps["openWebLink"],
  customizeHomePage: WorkbenchScenePanelsProps["customizeHomePage"],
): {
  readonly itemsByLeafId: Record<string, AppShellTabItem[]>;
  readonly activeTabIdsByLeafId: Record<string, string | null>;
} {
  const itemsByLeafId: Record<string, AppShellTabItem[]> = {};
  const activeTabIdsByLeafId: Record<string, string | null> = {};
  const home =
    scene.owner.kind === "project"
      ? projectContentRoute(scene.owner.projectId)
      : scene.owner.kind === "session"
        ? null
        : libraryContentRoute;
  for (const leaf of listWorkbenchPanelLeaves(scene.panels[panelId].layout)) {
    const surfaces = leaf.tabIds.flatMap((surfaceId) => {
      const surface = resolveWorkbenchSceneSurface(scene, surfaceId);
      return surface ? [surface] : [];
    });
    itemsByLeafId[leaf.id] = surfaces.map((surface) => {
      const preview = previewSurfaceIds.has(surface.id);
      const browserTabSnapshot =
        surface.kind === "browser"
          ? browserTabSnapshotByKey.get(
              makeBrowserSidebarTabKey({
                browserConversationId,
                browserViewScopeId,
                browserTabId: surface.config.browserTabId,
              }),
            )
          : undefined;
      const presentation = resolveWorkbenchSceneTabPresentation(
        surface,
        intl,
        {
          browserPage: browserTabSnapshot,
          standardDatabaseTitle: scene.owner.kind === "project",
        },
        customizeHomePage,
      );
      const { title } = presentation;
      const titleSource =
        surface.kind === "page_stage" && currentLibraryId
          ? pageTitleStore.createSource(
              makePageTitleResourceKey(currentLibraryId, surface.config.pageId),
              title,
              intl,
            )
          : undefined;
      return {
        id: surface.id,
        title,
        titleSource,
        ...resolveContentTabLocation(
          surface,
          { projects, home, location: locationOf(surface) },
          intl,
        ),
        ...(surface.kind === "github_thread"
          ? gitHubThreadTabChrome(
              { config: surface.config, titleSnapshot: title },
              intl,
              openWebLink,
            )
          : {}),
        icon: presentation.icon,
        iconElement:
          surface.kind === "browser" ? (
            <BrowserTabFavicon
              className="icon-xs"
              faviconUrl={browserTabSnapshot?.faviconUrl ?? surface.config.faviconUrl}
              awaitsAnswer={browserPageAwaitsAnswer(browserTabSnapshot)}
              isLoading={browserTabSnapshot?.isLoading ?? false}
              isWaitingForResponse={browserTabSnapshot?.isWaitingForResponse ?? false}
            />
          ) : surface.kind === "agents" ? (
            <AgentsTabIcon scope={surface.config} className="icon-xs" />
          ) : surface.kind === "plugin_app" ? (
            <PluginAppLogo presentation={surface.config.presentation} className="icon-xs" />
          ) : undefined,
        closable: surface.id !== scene.primary?.id,
        preview,
        placement:
          surface.id === scene.primary?.id
            ? undefined
            : surface.kind === "agents"
              ? ["right"]
              : EVERY_PANEL,
        renderPanel: (_close, context) =>
          isRemoteSpace() && ["files", "terminal", "review"].includes(surface.kind) ? (
            <p className="p-3 text-sm text-token-text-secondary">
              {intl.formatMessage(SPACE_ACTION_REASON_MESSAGES.remoteFilesystem)}
            </p>
          ) : (
            renderSurface(surface, {
              active: context.active,
              panelId,
            })
          ),
      };
    });
    activeTabIdsByLeafId[leaf.id] =
      leaf.activeTabId && resolveWorkbenchSceneSurface(scene, leaf.activeTabId)
        ? leaf.activeTabId
        : (surfaces[0]?.id ?? null);
  }
  return { itemsByLeafId, activeTabIdsByLeafId };
}

/** Panel chrome for durable and renderer-only preview surfaces in an owner Scene. */
export function buildWorkbenchScenePanels({
  intl = getIntl(),
  scene,
  customizeHomePage,
  project,
  projects,
  locationOf,
  currentLibraryId,
  browserViewScopeId,
  browserTabSnapshotByKey,
  pageTitleStore,
  commands,
  executeCommand,
  previewSurfaceIds,
  isMac,
  commandKeymapState,
  availableActions,
  currentProjectDbViewExists,
  rightPanelHeaderAfterList,
  rightPanelActiveLeafRef,
  rightPanelHeaderStartInsetWidth,
  bottomPanelGlobalHeaderInsetWidth,
  renderNewTab,
  renderEmptyLeaf,
  renderSurface,
  openWebLink,
  onOpenAction,
  onOpenDestination,
  onFocusGroup,
  onPinPreview,
}: WorkbenchScenePanelsProps) {
  const ownerKey = makeWorkbenchSceneKey(scene.owner);

  const renderPanel = (panelId: PanelId) => {
    const projection = makePanelItems(
      scene,
      projects,
      currentLibraryId,
      ownerKey,
      browserViewScopeId,
      browserTabSnapshotByKey,
      pageTitleStore,
      previewSurfaceIds,
      panelId,
      renderSurface,
      locationOf,
      intl,
      openWebLink,
      customizeHomePage,
    );
    return (
      <WorkbenchPanelHost
        sessionId={ownerKey}
        sessionProjectId={project?.id ?? null}
        panelId={panelId}
        layout={scene.panels[panelId].layout}
        tabItemsByLeafId={projection.itemsByLeafId}
        activeTabIdsByLeafId={projection.activeTabIdsByLeafId}
        availableActions={availableActions.filter(
          (action) =>
            isPanelActionTargetAllowed(action, panelId) &&
            (!isRemoteSpace() ||
              !["files", "side_chat", "terminal", "review"].includes(action.kind)),
        )}
        projects={projects}
        isMac={isMac}
        commandKeymapState={commandKeymapState}
        currentProjectDbViewExists={currentProjectDbViewExists}
        activeLeafRef={panelId === "right" ? rightPanelActiveLeafRef : undefined}
        renderAfterList={panelId === "right" ? () => rightPanelHeaderAfterList : undefined}
        headerStartInsetPx={panelId === "right" ? rightPanelHeaderStartInsetWidth : undefined}
        headerEndInsetPx={panelId === "bottom" ? bottomPanelGlobalHeaderInsetWidth : undefined}
        renderNewTab={renderNewTab ? (leafId) => renderNewTab(panelId, leafId) : undefined}
        renderEmptyLeaf={renderEmptyLeaf ? (leafId) => renderEmptyLeaf(panelId, leafId) : undefined}
        commands={{
          selectTab: (_leafId, surfaceId) => {
            void executeCommand(scene.owner, { kind: "activate_tab", tabId: surfaceId }).then(() =>
              requestTerminalFocus(scene.panelSurfacesById[surfaceId]),
            );
          },
          closeTab: (_leafId, surfaceId) => {
            void executeCommand(scene.owner, { kind: "close_tab", tabId: surfaceId });
          },
          pinTab: (leafId, surfaceId) => {
            if (!previewSurfaceIds.has(surfaceId)) return;
            onPinPreview(panelId, leafId, surfaceId);
          },
          reorderTab: (leafId, surfaceId, targetIndex) => {
            const leaf = listWorkbenchPanelLeaves(scene.panels[panelId].layout).find(
              (candidate) => candidate.id === leafId,
            );
            if (!leaf) return;
            const orderedSurfaceIds = [...leaf.tabIds];
            const sourceIndex = orderedSurfaceIds.indexOf(surfaceId);
            if (sourceIndex < 0) return;
            if (sourceIndex === targetIndex) return;
            orderedSurfaceIds.splice(sourceIndex, 1);
            orderedSurfaceIds.splice(targetIndex, 0, surfaceId);
            void executeCommand(scene.owner, {
              kind: "reorder_tabs",
              panelId,
              groupId: leafId,
              tabIds: orderedSurfaceIds,
            });
          },
          moveTab: (surfaceId, targetPanelId, targetLeafId, targetIndex, splitTarget) => {
            const groupId =
              splitTarget?.leafId ??
              targetLeafId ??
              scene.panels[targetPanelId].layout.activeLeafId;
            const leaf = listWorkbenchPanelLeaves(scene.panels[targetPanelId].layout).find(
              (candidate) => candidate.id === groupId,
            );
            if (!leaf) return;
            const index = splitTarget
              ? 0
              : Math.min(
                  targetIndex ?? leaf.tabIds.length,
                  leaf.tabIds.filter((id) => id !== surfaceId).length,
                );
            void executeCommand(scene.owner, {
              kind: "move_tab",
              tabId: surfaceId,
              panelId: targetPanelId,
              groupId,
              index,
              ...(splitTarget ? { splitSide: splitTarget.side } : {}),
            });
          },
          splitGroup: (leafId, side, surfaceId) => {
            void executeCommand(scene.owner, {
              kind: "split_group",
              panelId,
              groupId: leafId,
              side,
              ...(surfaceId ? { tabId: surfaceId } : {}),
            });
          },
          focusGroup: (leafId) => {
            onFocusGroup?.(panelId, leafId);
            commands.activateSurface(scene.owner, panelId, leafId);
          },
          activateGroup: (leafId, surfaceId) => {
            if (surfaceId) {
              void executeCommand(scene.owner, { kind: "activate_tab", tabId: surfaceId });
              return;
            }
            commands.activateSurface(scene.owner, panelId, leafId);
          },
          resizeGroup: (branchId, ratio) => {
            commands.resizeBranch(scene.owner, {
              panelId,
              branchId,
              ratio,
            });
          },
          openAction: (action, leafId) => {
            onOpenAction(panelId, leafId, action);
          },
          openDestination: async (destination, leafId) => {
            await onOpenDestination(panelId, leafId, destination);
          },
        }}
      />
    );
  };

  return {
    right: renderPanel("right"),
    bottom: renderPanel("bottom"),
  };
}
