import type { CustomizeHomePage } from "../../../shared/customize-routes";
import { browserTabChrome } from "./workbench-browser-tab";
import { gitHubThreadTabChrome } from "./workbench-github-thread-tab";
import { getIntl, type IntlShape } from "@/lib/i18n";
import { AgentsTabIcon } from "@/features/agents/agents-surface";
import { PluginAppLogo } from "@/features/plugins/view/plugin-logo";
import type { ReactNode, Ref } from "react";
import { isRemoteSpace } from "@/lib/renderer-space";
import { SPACE_ACTION_REASON_MESSAGES } from "../../../shared/space-connection";
import { requestTerminalFocus } from "@/lib/terminal-focus";
import type { PanelNewTabAction } from "@/lib/workbench-panel-actions";
import { resolveWorkbenchSceneTabPresentation } from "@/lib/workbench-scene-tab-presentation";
import type { WorkbenchSceneDurablePanelCommands } from "@/lib/use-workbench-panel-controller";
import type { ExecuteWorkbenchUiCommand } from "@/lib/use-workbench-scene-commands";
import type { Project } from "@/lib/types";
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

export interface WorkbenchScenePanelProps {
  readonly intl?: IntlShape;
  readonly scene: WorkbenchSceneSnapshot;
  /** The page a Customize Scene's Home shows, which names and marks its tab. */
  readonly customizeHomePage?: CustomizeHomePage["page"];
  readonly project: Project | null;
  readonly taskProject?: Project | null;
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
  readonly renderNewTab?: (leafId: string) => ReactNode;
  readonly renderEmptyLeaf?: (leafId: string) => ReactNode;
  readonly openWebLink?: import("@/lib/link-opening").LinkRouter["openLink"];
  readonly renderSurface: (
    surface: WorkbenchSurfaceDescriptor,
    context: { readonly active: boolean },
  ) => ReactNode;
  readonly onOpenAction: (leafId: string, action: PanelNewTabAction["kind"]) => void;
  readonly onOpenDestination: (leafId: string, destination: PanelDestination) => Promise<void>;
  readonly onFocusGroup?: (leafId: string) => void;
  readonly onPinPreview: (leafId: string, surfaceId: string) => void;
}

/** Every surface a Scene's panel shows as a tab, for reading their locations together. */
export function listWorkbenchSceneTabSurfaces(
  scene: WorkbenchSceneSnapshot,
): readonly LocatedTabSurface[] {
  return listWorkbenchPanelLeaves(scene.panel.layout).flatMap((leaf) =>
    leaf.tabIds.flatMap((surfaceId): LocatedTabSurface[] => {
      const surface = resolveWorkbenchSceneSurface(scene, surfaceId);
      return surface ? [surface] : [];
    }),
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
  renderSurface: WorkbenchScenePanelProps["renderSurface"],
  locationOf: ContentTabLocationLookup,
  intl: IntlShape,
  openWebLink: WorkbenchScenePanelProps["openWebLink"],
  customizeHomePage: WorkbenchScenePanelProps["customizeHomePage"],
  taskProject: Project | null,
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
  for (const leaf of listWorkbenchPanelLeaves(scene.panel.layout)) {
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
        { taskProject },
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
      const browserChrome =
        surface.kind === "browser"
          ? browserTabChrome(
              { page: browserTabSnapshot, faviconUrl: surface.config.faviconUrl },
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
        ...(browserChrome
          ? { status: browserChrome.status, contextMenuItems: [browserChrome.muteItem] }
          : {}),
        icon: presentation.icon,
        iconElement:
          browserChrome?.iconElement ??
          (surface.kind === "agents" ? (
            <AgentsTabIcon scope={surface.config} className="icon-xs" />
          ) : surface.kind === "plugin_app" ? (
            <PluginAppLogo presentation={surface.config.presentation} className="icon-xs" />
          ) : undefined),
        closable: surface.id !== scene.primary?.id,
        preview,
        movable: surface.id !== scene.primary?.id,
        renderPanel: (_close, context) =>
          isRemoteSpace() && ["files", "terminal", "review"].includes(surface.kind) ? (
            <p className="p-3 text-sm text-token-text-secondary">
              {intl.formatMessage(SPACE_ACTION_REASON_MESSAGES.remoteFilesystem)}
            </p>
          ) : (
            renderSurface(surface, {
              active: context.active,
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
export function buildWorkbenchScenePanel({
  intl = getIntl(),
  scene,
  customizeHomePage,
  project,
  taskProject = null,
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
  renderNewTab,
  renderEmptyLeaf,
  renderSurface,
  openWebLink,
  onOpenAction,
  onOpenDestination,
  onFocusGroup,
  onPinPreview,
}: WorkbenchScenePanelProps) {
  const ownerKey = makeWorkbenchSceneKey(scene.owner);

  const projection = makePanelItems(
    scene,
    projects,
    currentLibraryId,
    ownerKey,
    browserViewScopeId,
    browserTabSnapshotByKey,
    pageTitleStore,
    previewSurfaceIds,
    renderSurface,
    locationOf,
    intl,
    openWebLink,
    customizeHomePage,
    taskProject,
  );
  return (
    <WorkbenchPanelHost
      sessionId={ownerKey}
      sessionProjectId={project?.id ?? null}
      layout={scene.panel.layout}
      tabItemsByLeafId={projection.itemsByLeafId}
      activeTabIdsByLeafId={projection.activeTabIdsByLeafId}
      availableActions={availableActions.filter(
        (action) =>
          !isRemoteSpace() || !["files", "side_chat", "terminal", "review"].includes(action.kind),
      )}
      projects={projects}
      isMac={isMac}
      commandKeymapState={commandKeymapState}
      currentProjectDbViewExists={currentProjectDbViewExists}
      activeLeafRef={rightPanelActiveLeafRef}
      renderAfterList={() => rightPanelHeaderAfterList}
      headerStartInsetPx={rightPanelHeaderStartInsetWidth}
      renderNewTab={renderNewTab}
      renderEmptyLeaf={renderEmptyLeaf}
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
          onPinPreview(leafId, surfaceId);
        },
        reorderTab: (leafId, surfaceId, targetIndex) => {
          const leaf = listWorkbenchPanelLeaves(scene.panel.layout).find(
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
            groupId: leafId,
            tabIds: orderedSurfaceIds,
          });
        },
        moveTab: (surfaceId, targetLeafId, targetIndex, splitTarget) => {
          const groupId = splitTarget?.leafId ?? targetLeafId;
          const leaf = listWorkbenchPanelLeaves(scene.panel.layout).find(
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
            groupId,
            index,
            ...(splitTarget ? { splitSide: splitTarget.side } : {}),
          });
        },
        splitGroup: (leafId, side, surfaceId) => {
          void executeCommand(scene.owner, {
            kind: "split_group",
            groupId: leafId,
            side,
            ...(surfaceId ? { tabId: surfaceId } : {}),
          });
        },
        focusGroup: (leafId) => {
          onFocusGroup?.(leafId);
          commands.activateSurface(scene.owner, leafId);
        },
        activateGroup: (leafId, surfaceId) => {
          if (surfaceId) {
            void executeCommand(scene.owner, { kind: "activate_tab", tabId: surfaceId });
            return;
          }
          commands.activateSurface(scene.owner, leafId);
        },
        resizeGroup: (branchId, ratio) => {
          commands.resizeBranch(scene.owner, {
            branchId,
            ratio,
          });
        },
        openAction: (action, leafId) => {
          onOpenAction(leafId, action);
        },
        openDestination: async (destination, leafId) => {
          await onOpenDestination(leafId, destination);
        },
      }}
    />
  );
}
