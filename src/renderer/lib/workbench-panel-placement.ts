import {
  findNearestWorkbenchPanelLeafToRight,
  findWorkbenchPanelLeaf,
  findWorkbenchPanelLeafForTab,
  getWorkbenchPanelActiveLeaf,
  listWorkbenchPanelLeaves,
  type WorkbenchPanelLayout,
} from "../../shared/workbench-panel-layout";
import type { WorkbenchTabProjection } from "@/lib/types";
import type { WorkbenchSessionRenderProjection } from "@/lib/workbench-session-presentation";

export type RightNeighborPanelPlacement =
  | { readonly kind: "fallback" }
  | { readonly kind: "existing"; readonly leafId: string }
  | { readonly kind: "ensure"; readonly sourceLeafId: string };

export type WorkbenchSurfaceRelativePlacement =
  | {
      readonly kind: "same-group";
      readonly sourceSurfaceId: string;
    }
  | {
      readonly kind: "adjacent-right";
      readonly sourceSurfaceId: string;
    };

/**
 * An Inbox opens a message's Page beside itself, as a preview in the group to its right: the
 * stream stays in view, and the next Page opened replaces it until the reader works in it.
 */
export function inboxPagePeek(inboxSurfaceId: string) {
  return {
    placement: { kind: "adjacent-right", sourceSurfaceId: inboxSurfaceId },
    mode: "preview",
  } as const satisfies {
    readonly placement: WorkbenchSurfaceRelativePlacement;
    readonly mode: "preview";
  };
}

export type WorkbenchSessionPanelSurfaceTarget =
  | { readonly kind: "fallback" }
  | { readonly kind: "existing"; readonly leafId: string }
  | { readonly kind: "ensure-right"; readonly sourceLeafId: string };

export interface WorkbenchPanelSurfaceSlot {
  readonly leafId: string;
}

export function resolveRightNeighborPanelPlacement(
  layout: WorkbenchPanelLayout,
  sourceLeafId: string | null,
  options: {
    readonly fullWidth: boolean;
  },
): RightNeighborPanelPlacement {
  if (!sourceLeafId) return { kind: "fallback" };
  if (!findWorkbenchPanelLeaf(layout, sourceLeafId)) {
    return { kind: "fallback" };
  }

  const existingLeafId = findNearestWorkbenchPanelLeafToRight(layout, sourceLeafId);
  if (existingLeafId) return { kind: "existing", leafId: existingLeafId };
  if (!options.fullWidth) {
    return { kind: "fallback" };
  }
  if (listWorkbenchPanelLeaves(layout).length !== 1) {
    return { kind: "fallback" };
  }
  return { kind: "ensure", sourceLeafId };
}

export function resolveSessionPanelActiveTabId(
  session: WorkbenchSessionRenderProjection,
): string | null {
  const panel = session.panel;
  return getWorkbenchPanelActiveLeaf(panel.layout).activeTabId ?? session.tabs[0]?.id ?? null;
}

export function resolveSessionPanelActiveLeafId(
  session: Pick<WorkbenchSessionRenderProjection, "panel">,
): string {
  return getWorkbenchPanelActiveLeaf(session.panel.layout).id;
}

export function resolveLeafIdForPanelTab(
  session: WorkbenchSessionRenderProjection,
  tabId: string,
): string {
  return (
    findWorkbenchPanelLeafForTab(session.panel.layout, tabId)?.id ??
    resolveSessionPanelActiveLeafId(session)
  );
}

export function resolveSessionPanelSurfaceTarget(
  session: WorkbenchSessionRenderProjection,
  placement: WorkbenchSurfaceRelativePlacement | undefined,
  options: {
    readonly panelFullWidth: boolean;
    readonly sourceSlot?: WorkbenchPanelSurfaceSlot | null;
  },
): WorkbenchSessionPanelSurfaceTarget {
  if (!placement) return { kind: "fallback" };

  const sourceTab = session.tabs.find((tab) => tab.id === placement.sourceSurfaceId);
  const durableSourceLeaf = sourceTab
    ? findWorkbenchPanelLeafForTab(session.panel.layout, sourceTab.id)
    : null;
  const durableSourceSlot =
    sourceTab && durableSourceLeaf ? { leafId: durableSourceLeaf.id } : null;
  const sourceSlot = durableSourceSlot ?? options.sourceSlot;
  if (!sourceSlot) return { kind: "fallback" };

  if (placement.kind === "same-group") {
    return { kind: "existing", ...sourceSlot };
  }

  const adjacent = resolveRightNeighborPanelPlacement(session.panel.layout, sourceSlot.leafId, {
    fullWidth: options.panelFullWidth,
  });
  if (adjacent.kind === "existing") {
    return { kind: "existing", leafId: adjacent.leafId };
  }
  if (adjacent.kind === "ensure") {
    return { kind: "ensure-right", sourceLeafId: adjacent.sourceLeafId };
  }
  return { kind: "existing", leafId: sourceSlot.leafId };
}

export function readPageStagePanelTabPageRef(
  tab: WorkbenchTabProjection | null | undefined,
): { pageId: string } | null {
  return tab?.kind === "page_stage" ? { pageId: tab.config.pageId } : null;
}
