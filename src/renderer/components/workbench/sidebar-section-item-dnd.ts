import type {
  SidebarSectionItem,
  SidebarSectionItemPlacement,
} from "../../../shared/sidebar-sections";
import { sidebarSectionItemRef } from "@/lib/workspace-intents";

export function isSidebarSectionSessionDragDisabled({
  placementId,
  threadId,
}: {
  placementId?: string;
  threadId: string | null;
}): boolean {
  return threadId === null && placementId === undefined;
}

export function resolveSidebarSectionItemPlacement(
  items: readonly SidebarSectionItem[],
  beforePlacementId: string | null | undefined,
): SidebarSectionItemPlacement {
  if (beforePlacementId === null) return { kind: "end" };
  if (beforePlacementId === undefined) {
    const firstItem = items[0];
    return firstItem ? { kind: "before", item: sidebarSectionItemRef(firstItem) } : { kind: "end" };
  }
  const beforeItem = items.find((item) => item.placementId === beforePlacementId);
  return beforeItem ? { kind: "before", item: sidebarSectionItemRef(beforeItem) } : { kind: "end" };
}
