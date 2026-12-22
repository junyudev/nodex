import { queryOptions } from "@tanstack/react-query";
import type { SidebarSectionItem, SidebarSectionSummary } from "../../shared/sidebar-sections";
import { invokeRendererQuery } from "./renderer-command";
import type { SectionRead } from "./workspace-intents";

/** Every read of the custom Sections; the list itself is one of them. */
export const SIDEBAR_SECTIONS_QUERY_KEY = ["sidebar-sections"] as const;
export const SIDEBAR_SECTION_LIST_QUERY_KEY = [...SIDEBAR_SECTIONS_QUERY_KEY, "list"] as const;
export const SIDEBAR_SECTION_ITEMS_QUERY_KEY = [...SIDEBAR_SECTIONS_QUERY_KEY, "items"] as const;

export const sidebarSectionListQueryOptions = () =>
  queryOptions({ queryKey: SIDEBAR_SECTION_LIST_QUERY_KEY, queryFn: listAllSidebarSections });

export const sidebarSectionItemsQueryOptions = (sectionId: string) =>
  queryOptions({
    queryKey: [...SIDEBAR_SECTION_ITEMS_QUERY_KEY, sectionId],
    queryFn: () => listAllSidebarSectionItems(sectionId),
  });

export function readSessionSidebarPlacements(sessionIds: readonly string[]) {
  return invokeRendererQuery("sidebar-sections:sessions:placements", sessionIds);
}

const SIDEBAR_SECTION_PAGE_SIZE = 200;
const MAX_SIDEBAR_SECTION_PAGES = 500;

async function collectKeysetPages<T>(
  readPage: (after: string | null) => Promise<{
    readonly items: readonly T[];
    readonly nextCursor: string | null;
    readonly projectionRevision: number;
  }>,
): Promise<SectionRead<T>> {
  const items: T[] = [];
  let after: string | null = null;
  // Pages can be read at different positions; together they show only what the oldest one does.
  let projectionRevision = Number.POSITIVE_INFINITY;

  for (let page = 0; page < MAX_SIDEBAR_SECTION_PAGES; page += 1) {
    const window = await readPage(after);
    items.push(...window.items);
    projectionRevision = Math.min(projectionRevision, window.projectionRevision);
    if (!window.nextCursor) return { items, projectionRevision };
    if (window.nextCursor === after) {
      throw new Error("Sidebar Section pagination did not advance");
    }
    after = window.nextCursor;
  }

  throw new Error("Sidebar Section pagination exceeded its safety bound");
}

export function listAllSidebarSections(): Promise<SectionRead<SidebarSectionSummary>> {
  return collectKeysetPages((after) =>
    invokeRendererQuery("sidebar-sections:list", {
      after,
      first: SIDEBAR_SECTION_PAGE_SIZE,
    }),
  );
}

export function listAllSidebarSectionItems(
  sectionId: string,
): Promise<SectionRead<SidebarSectionItem>> {
  return collectKeysetPages((after) =>
    invokeRendererQuery("sidebar-sections:items:list", sectionId, {
      after,
      first: SIDEBAR_SECTION_PAGE_SIZE,
    }),
  );
}
