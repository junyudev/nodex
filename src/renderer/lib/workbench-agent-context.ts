import { boundWorkbenchSubmission } from "../../shared/nodex-app-tools/workbench-context-budget";
import { workbenchSurfaceFromPreviewTab } from "./workbench-panel-preview";
import { projectWorkbenchSurfaceReference } from "../../shared/nodex-app-tools/workbench";
import type {
  WorkbenchAgentResult,
  WorkbenchObservedTab,
  WorkbenchRendererObservation,
  WorkbenchSubmitPresentation,
  WorkbenchSurfaceReference,
} from "../../shared/nodex-app-tools/workbench";
import {
  listWorkbenchPanelLeaves,
  type WorkbenchPanelNode,
} from "../../shared/workbench-panel-layout";
import {
  makeWorkbenchSceneKey,
  resolveWorkbenchSceneSurface,
  type WorkbenchSceneOwner,
  type WorkbenchSceneSnapshot,
  type WorkbenchSurfaceDescriptor,
} from "../../shared/workbench-scene";
import { buildSessionPanelRenderModel } from "./workbench-panel-projection";
import { makeWorkbenchPanelSlotKey } from "./workbench-panel-slot-key";
import { isTransientPanelTab, type ProjectSessionRenderableTab } from "./workbench-panel-tab-model";
import { presentWorkbenchSessionPanelsWithScene } from "./workbench-scene-presentation";
import { projectWorkbenchScenePreviews } from "./workbench-scene-preview";
import type { WorkbenchWindowPresentationState } from "./workbench-window-owner";
import type { WorkbenchDatabaseViewReference } from "./workbench-database-view-presentation";

export interface WorkbenchAgentContextOptions {
  /** Exact Session metadata, when hydrated. Undefined stays unknown until metadata is loaded. */
  readonly resolveSessionProjectId?: (sessionId: string) => string | null | undefined;
  readonly resolveDatabaseView?: (
    sceneOwner: WorkbenchSceneOwner,
    surface: WorkbenchDatabaseViewReference,
  ) => string | null;
}

type TabDescription = Pick<
  WorkbenchObservedTab,
  "tabId" | "protected" | "persisted" | "preview" | "surface" | "auxiliary"
>;
type PanelProjection = {
  readonly panel: WorkbenchSceneSnapshot["panel"];
  readonly collapsed: boolean;
  readonly tabsByLeaf: Readonly<Record<string, readonly TabDescription[]>>;
  readonly selectedTabsByLeaf: Readonly<Record<string, string | null>>;
};

function selectedSceneOwner(state: WorkbenchWindowPresentationState): WorkbenchSceneOwner | null {
  const { location } = state.windowState;
  if (location.kind === "project") return { kind: "project", projectId: location.projectId };
  if (location.kind === "session") return { kind: "session", sessionId: location.sessionId };
  if (location.kind === "library" || location.kind === "inbox" || location.kind === "customize")
    return { kind: location.kind };
  return null;
}

export function discoverWorkbenchAgentScenes(
  state: WorkbenchWindowPresentationState,
  sessionId: string,
): Extract<WorkbenchAgentResult, { kind: "discover" }> {
  const sceneOwners = Object.values(
    state.windowState.scenesByOwnerKey,
  ).flatMap<WorkbenchSceneOwner>((scene) => {
    if (scene.owner.kind === "session" && scene.owner.sessionId === sessionId) return [scene.owner];
    if (
      scene.owner.kind === "project" &&
      scene.agentDock?.binding.kind === "session" &&
      scene.agentDock.binding.sessionId === sessionId
    )
      return [scene.owner];
    return [];
  });
  return {
    kind: "discover",
    presentationRevision: state.presentationRevision,
    selectedSceneOwner: selectedSceneOwner(state),
    sceneOwners,
  };
}

function surfaceReference(surface: WorkbenchSurfaceDescriptor): WorkbenchSurfaceReference {
  return projectWorkbenchSurfaceReference(surface);
}

function auxiliaryReference(tab: ProjectSessionRenderableTab): WorkbenchObservedTab["auxiliary"] {
  if (!isTransientPanelTab(tab)) return null;
  if ("sideChat" in tab) return { kind: "side_chat", title: tab.title };
  if ("mcpApp" in tab) return { kind: "mcp_app", title: tab.title };
  if ("planPanel" in tab) return { kind: "plan", title: tab.title };
  if ("automationPanel" in tab) return { kind: "automation", title: tab.title };
  if ("processOutputPanel" in tab) return { kind: "process_output", title: tab.title };
  if ("imageEditor" in tab) return { kind: "image_editor", title: tab.title };
  return { kind: "agent", title: tab.title };
}

function sessionTabDescription(
  scene: WorkbenchSceneSnapshot,
  tab: ProjectSessionRenderableTab,
): TabDescription | null {
  const surface = scene.panelSurfacesById[tab.id];
  if (surface)
    return {
      tabId: tab.id,
      protected: false,
      persisted: true,
      preview: false,
      surface: surfaceReference(surface),
      auxiliary: null,
    };
  const auxiliary = auxiliaryReference(tab);
  if (auxiliary)
    return {
      tabId: tab.id,
      protected: false,
      persisted: false,
      preview: "preview" in tab && tab.preview === true,
      surface: null,
      auxiliary,
    };
  if (isTransientPanelTab(tab) || tab.preview !== true) return null;
  return {
    tabId: tab.id,
    protected: false,
    persisted: false,
    preview: true,
    surface: projectWorkbenchSurfaceReference(workbenchSurfaceFromPreviewTab(tab)),
    auxiliary: null,
  };
}

function sessionPanelProjection(
  state: WorkbenchWindowPresentationState,
  scene: WorkbenchSceneSnapshot,
  options: WorkbenchAgentContextOptions,
): PanelProjection {
  if (scene.owner.kind !== "session")
    throw new Error("Session panel projection requires a Session Scene");
  const session = presentWorkbenchSessionPanelsWithScene(
    {
      id: scene.owner.sessionId,
      projectId: options.resolveSessionProjectId?.(scene.owner.sessionId),
    },
    scene,
  );
  const model = buildSessionPanelRenderModel({ ...state.ephemeralPanels, session });
  return {
    panel: scene.panel,
    collapsed: model.rightPanelCollapsed,
    tabsByLeaf: Object.fromEntries(
      Object.entries(model.renderableTabsByLeaf).map(([leafId, tabs]) => [
        leafId,
        tabs.flatMap((tab) => {
          const description = sessionTabDescription(scene, tab);
          return description ? [description] : [];
        }),
      ]),
    ),
    selectedTabsByLeaf: model.activeTabIdsByLeaf,
  };
}

function ownedPanelProjection(
  state: WorkbenchWindowPresentationState,
  scene: WorkbenchSceneSnapshot,
): PanelProjection {
  const projected = projectWorkbenchScenePreviews(
    scene,
    state.ephemeralPanels.previewSurfacesByPanel,
    state.ephemeralPanels.tabOrderByPanelGroup,
  );
  const ownerKey = makeWorkbenchSceneKey(scene.owner);
  const leaves = listWorkbenchPanelLeaves(projected.scene.panel.layout);
  return {
    panel: projected.scene.panel,
    collapsed:
      state.ephemeralPanels.panelCollapsedOverrides[makeWorkbenchPanelSlotKey(ownerKey)] ??
      scene.panel.collapsed,
    tabsByLeaf: Object.fromEntries(
      leaves.map((leaf) => [
        leaf.id,
        leaf.tabIds.flatMap((tabId) => {
          const surface = resolveWorkbenchSceneSurface(projected.scene, tabId);
          if (!surface) return [];
          const preview = projected.previewSurfaceIds.has(tabId);
          return [
            {
              tabId,
              protected: tabId === scene.primary?.id,
              persisted: !preview,
              preview,
              surface: surfaceReference(surface),
              auxiliary: null,
            },
          ];
        }),
      ]),
    ),
    selectedTabsByLeaf: Object.fromEntries(leaves.map((leaf) => [leaf.id, leaf.activeTabId])),
  };
}

function describeSplits(node: WorkbenchPanelNode): {
  readonly groupIds: string[];
  readonly splits: WorkbenchRendererObservation["splits"];
} {
  if (node.type === "leaf") return { groupIds: [node.id], splits: [] };
  const first = describeSplits(node.first);
  const second = describeSplits(node.second);
  return {
    groupIds: [...first.groupIds, ...second.groupIds],
    splits: [
      {
        branchId: node.id,
        direction: node.direction,
        ratio: node.ratio,
        firstGroupIds: first.groupIds,
        secondGroupIds: second.groupIds,
      },
      ...first.splits,
      ...second.splits,
    ],
  };
}

/** Read the live presentation owner without materializing an absent Scene or changing selection. */
export function readWorkbenchAgentContext(
  state: WorkbenchWindowPresentationState,
  sceneOwner: WorkbenchSceneOwner,
  options: WorkbenchAgentContextOptions = {},
): WorkbenchRendererObservation | null {
  const ownerKey = makeWorkbenchSceneKey(sceneOwner);
  const scene = state.windowState.scenesByOwnerKey[ownerKey];
  if (!scene || makeWorkbenchSceneKey(scene.owner) !== ownerKey) return null;
  const selectedOwner = selectedSceneOwner(state);
  const mounted = selectedOwner !== null && makeWorkbenchSceneKey(selectedOwner) === ownerKey;
  const projection =
    scene.owner.kind === "session"
      ? sessionPanelProjection(state, scene, options)
      : ownedPanelProjection(state, scene);
  const groups: WorkbenchRendererObservation["groups"] = [];
  const tabs: WorkbenchObservedTab[] = [];
  const { panel, collapsed } = projection;
  const focus = state.focusedPanelGroup;
  for (const leaf of listWorkbenchPanelLeaves(panel.layout)) {
    const groupTabs = projection.tabsByLeaf[leaf.id] ?? [];
    const activeTabId = projection.selectedTabsByLeaf[leaf.id] ?? null;
    const selectedTabId = groupTabs.some((tab) => tab.tabId === activeTabId) ? activeTabId : null;
    const visible =
      mounted &&
      !collapsed &&
      (!panel.layout.maximizedLeafId || panel.layout.maximizedLeafId === leaf.id);
    groups.push({
      groupId: leaf.id,
      tabIds: groupTabs.map((tab) => tab.tabId),
      selectedTabId,
      focused: visible && focus?.ownerKey === ownerKey && focus.leafId === leaf.id,
      visible,
    });
    tabs.push(
      ...groupTabs.map((tab) => ({
        ...tab,
        groupId: leaf.id,
        selected: tab.tabId === selectedTabId,
        visible: visible && tab.tabId === selectedTabId,
      })),
    );
  }
  if (scene.owner.kind === "session" && scene.primary) {
    const contentOnly = !collapsed && panel.size.fullWidth === true;
    tabs.unshift({
      tabId: scene.primary.id,
      groupId: null,
      protected: true,
      persisted: true,
      preview: false,
      selected: true,
      visible: mounted && !contentOnly,
      surface: surfaceReference(scene.primary),
      auxiliary: null,
    });
  }
  const focusedGroup = groups.find((group) => group.focused && group.selectedTabId !== null);
  const focusedTarget = focusedGroup?.selectedTabId
    ? {
        tabId: focusedGroup.selectedTabId,
        groupId: focusedGroup.groupId,
      }
    : null;
  return {
    sceneOwner: scene.owner,
    selectedSceneOwner: selectedOwner,
    presentationRevision: state.presentationRevision,
    mounted,
    focusedTarget,
    tabs: tabs.map((tab) => {
      if (tab.surface?.kind !== "db_view") return tab;
      const databaseViewId = options.resolveDatabaseView?.(scene.owner, tab.surface);
      if (!databaseViewId) return tab;
      return {
        ...tab,
        surface: {
          ...tab.surface,
          config: {
            ...tab.surface.config,
            target: { kind: "database-view" as const, databaseViewId },
          },
        },
      };
    }),
    groups,
    panel: {
      ...(panel.side === undefined ? {} : { side: panel.side }),
      collapsed,
      activeGroupId: panel.layout.activeLeafId,
      maximizedGroupId: panel.layout.maximizedLeafId ?? null,
      size: { ...panel.size },
    },
    splits: describeSplits(panel.layout.root).splits,
  };
}

/** Capture at the originating submit event, before any turn delegation or asynchronous work. */
export function readWorkbenchSubmitPresentation(
  state: WorkbenchWindowPresentationState,
  rendererGeneration: string,
  options: WorkbenchAgentContextOptions = {},
): WorkbenchSubmitPresentation {
  const sceneOwner = selectedSceneOwner(state);
  const observation = sceneOwner ? readWorkbenchAgentContext(state, sceneOwner, options) : null;
  return boundWorkbenchSubmission({
    rendererGeneration,
    sceneOwner,
    presentationRevision: state.presentationRevision,
    focusedTarget: observation?.focusedTarget ?? null,
    selectedTabs: observation?.tabs.filter((tab) => tab.selected && tab.visible) ?? [],
  });
}
