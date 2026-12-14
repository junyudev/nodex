import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { normalizePageChatPageIds } from "./page-chat-queries";
import { pageChatActivitySummaryQueryOptions } from "./query-options";
import type { PageChatActivitySummary } from "./types";

const summariesByPageId = (
  results: readonly UseQueryResult<PageChatActivitySummary>[],
): ReadonlyMap<string, PageChatActivitySummary> =>
  new Map(results.flatMap(({ data }) => (data ? [[data.pageId, data] as const] : [])));

/**
 * Bounded Page-chat reads share Session-event invalidation across Library and Project surfaces.
 * Each Page keeps its summary while it is read again, so showing more Pages or a change to one
 * never blanks the others. Controls add linked Runtime Sessions' live activity through
 * usePageChatActivity.
 */
export function usePageChatActivitySummaries(
  pageIds: readonly string[],
): ReadonlyMap<string, PageChatActivitySummary> {
  return useQueries({
    queries: normalizePageChatPageIds(pageIds).map((pageId) =>
      pageChatActivitySummaryQueryOptions(pageId),
    ),
    combine: summariesByPageId,
  });
}
