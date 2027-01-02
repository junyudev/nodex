import { listWorkbenchPanelLeaves } from "../../shared/workbench-panel-layout";
import {
  resolveWorkbenchSceneSurface,
  type WorkbenchSceneSnapshot,
} from "../../shared/workbench-scene";

export interface WorkbenchPanelTabShortcutItem {
  readonly id: string;
  readonly closable?: boolean;
}

export interface WorkbenchPanelTabShortcutProjection {
  readonly itemsByLeafId: Readonly<Record<string, readonly WorkbenchPanelTabShortcutItem[]>>;
  readonly activeTabIdsByLeafId: Readonly<Record<string, string | null>>;
}

export interface WorkbenchPanelTabShortcutTarget {
  readonly tabId: string;
  readonly leafId: string;
}

export interface WorkbenchPanelTabShortcutState {
  readonly ownerKey: string;
  readonly projection: WorkbenchPanelTabShortcutProjection;
  readonly selectTab: (target: WorkbenchPanelTabShortcutTarget) => void | Promise<void>;
  readonly closeTab: (target: WorkbenchPanelTabShortcutTarget) => void | Promise<void>;
}

export interface WorkbenchPanelTabShortcutFocus {
  readonly ownerKey: string;
  readonly leafId: string;
}

/**
 * The Chat fills a full view: content tabs stay listed but none is presented, so tab
 * shortcuts never close or cycle a tab the user cannot see.
 */
export function concealWorkbenchPanelTabs({
  itemsByLeafId,
}: WorkbenchPanelTabShortcutProjection): WorkbenchPanelTabShortcutProjection {
  return {
    itemsByLeafId,
    activeTabIdsByLeafId: Object.fromEntries(
      Object.keys(itemsByLeafId).map((leafId) => [leafId, null]),
    ),
  };
}

export function buildWorkbenchScenePanelTabShortcutProjection(
  scene: WorkbenchSceneSnapshot,
): WorkbenchPanelTabShortcutProjection {
  const itemsByLeafId: Record<string, readonly WorkbenchPanelTabShortcutItem[]> = {};
  const activeTabIdsByLeafId: Record<string, string | null> = {};

  for (const leaf of listWorkbenchPanelLeaves(scene.panel.layout)) {
    const items = leaf.tabIds.flatMap((surfaceId) => {
      const surface = resolveWorkbenchSceneSurface(scene, surfaceId);
      if (!surface) return [];
      return [
        {
          id: surface.id,
          closable: surface.id !== scene.primary?.id,
        },
      ];
    });
    itemsByLeafId[leaf.id] = items;
    activeTabIdsByLeafId[leaf.id] = items.some((item) => item.id === leaf.activeTabId)
      ? leaf.activeTabId
      : (items[0]?.id ?? null);
  }

  return {
    itemsByLeafId,
    activeTabIdsByLeafId,
  };
}
