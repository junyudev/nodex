import {
  activateWorkbenchPanelLeaf,
  findWorkbenchPanelLeaf,
  insertWorkbenchPanelTabInBackground,
  listWorkbenchPanelLeaves,
  reorderWorkbenchPanelLeafTabs,
} from "../../shared/workbench-panel-layout";
import { orderWorkbenchPanelTabs } from "./workbench-panel-order";
import {
  makeWorkbenchSceneKey,
  type WorkbenchSceneOwner,
  type WorkbenchSceneSnapshot,
  type WorkbenchSurfaceDescriptor,
} from "../../shared/workbench-scene";
import { makeWorkbenchPanelSlotKey } from "./workbench-panel-slot-key";
import type { WorkbenchScenePreviewEntry } from "./workbench-scene-navigator";

export function makeWorkbenchScenePreviewSlotKey(
  owner: WorkbenchSceneOwner,
  leafId: string,
): string {
  return makeWorkbenchPanelSlotKey(makeWorkbenchSceneKey(owner), leafId);
}

export function listWorkbenchScenePreviewEntries(
  scene: WorkbenchSceneSnapshot,
  previewSurfacesByPanel: Readonly<Record<string, WorkbenchSurfaceDescriptor>>,
  tabOrderByPanelGroup: Readonly<Record<string, readonly string[]>> = {},
): WorkbenchScenePreviewEntry[] {
  const entries: WorkbenchScenePreviewEntry[] = [];
  for (const leaf of listWorkbenchPanelLeaves(scene.panel.layout)) {
    const slotKey = makeWorkbenchScenePreviewSlotKey(scene.owner, leaf.id);
    const surface = previewSurfacesByPanel[slotKey];
    if (!surface || scene.panelSurfacesById[surface.id]) continue;
    const index = tabOrderByPanelGroup[slotKey]?.indexOf(surface.id);
    entries.push({
      leafId: leaf.id,
      surface,
      ...(index !== undefined && index >= 0 ? { targetIndex: index } : {}),
    });
  }
  return entries;
}

/**
 * Builds the renderer-only Scene projection consumed by tab chrome, presence,
 * and breadcrumbs. Preview descriptors never enter the persisted Scene.
 */
export function projectWorkbenchScenePreviews(
  scene: WorkbenchSceneSnapshot,
  previewSurfacesByPanel: Readonly<Record<string, WorkbenchSurfaceDescriptor>>,
  tabOrderByPanelGroup: Readonly<Record<string, readonly string[]>> = {},
): {
  readonly scene: WorkbenchSceneSnapshot;
  readonly previewSurfaceIds: ReadonlySet<string>;
} {
  const entries = listWorkbenchScenePreviewEntries(
    scene,
    previewSurfacesByPanel,
    tabOrderByPanelGroup,
  );
  if (entries.length === 0 && Object.keys(tabOrderByPanelGroup).length === 0) {
    return { scene, previewSurfaceIds: new Set() };
  }

  const panelSurfacesById = { ...scene.panelSurfacesById };
  const previewSurfaceIds = new Set<string>();

  const durableLayout = scene.panel.layout;
  let layout = durableLayout;
  for (const entry of entries) {
    layout = insertWorkbenchPanelTabInBackground(layout, {
      tabId: entry.surface.id,
      targetLeafId: entry.leafId,
      targetIndex: entry.targetIndex,
    });
    layout = activateWorkbenchPanelLeaf(layout, entry.leafId, entry.surface.id);
    panelSurfacesById[entry.surface.id] = entry.surface;
    previewSurfaceIds.add(entry.surface.id);
  }
  for (const leaf of listWorkbenchPanelLeaves(layout)) {
    const order = tabOrderByPanelGroup[makeWorkbenchScenePreviewSlotKey(scene.owner, leaf.id)];
    if (!order) continue;
    const orderedIds = orderWorkbenchPanelTabs(
      leaf.tabIds.map((id) => ({ id })),
      order,
    ).map((tab) => tab.id);
    layout = reorderWorkbenchPanelLeafTabs(layout, leaf.id, orderedIds);
  }

  return {
    scene: {
      ...scene,
      panel: {
        ...scene.panel,
        layout: {
          ...layout,
          activeLeafId: durableLayout.activeLeafId,
          mruLeafIds: durableLayout.mruLeafIds,
          maximizedLeafId: durableLayout.maximizedLeafId,
        },
      },
      panelSurfacesById,
    },
    previewSurfaceIds,
  };
}

/** Install a preview at a requested position while retaining the group's authored mixed order. */
export function orderWorkbenchScenePreview(
  scene: WorkbenchSceneSnapshot,
  leafId: string,
  surfaceId: string,
  targetIndex: number,
  current: Record<string, readonly string[]>,
): Record<string, readonly string[]> {
  const key = makeWorkbenchScenePreviewSlotKey(scene.owner, leafId);
  const leaf = findWorkbenchPanelLeaf(scene.panel.layout, leafId);
  const ids = orderWorkbenchPanelTabs(
    (leaf?.tabIds ?? []).map((id) => ({ id })),
    current[key],
  )
    .map((tab) => tab.id)
    .filter((id) => id !== surfaceId);
  ids.splice(targetIndex, 0, surfaceId);
  return { ...current, [key]: ids };
}
