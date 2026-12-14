import type {
  PageChatActivitySummary,
  PageChatActivitySummaryInput,
  PageChatActivitySummaryResult,
} from "./types";

export const PAGE_CHAT_ACTIVITY_BATCH_SIZE = 200;

export function normalizePageChatPageIds(pageIds: readonly string[]): string[] {
  return [...new Set(pageIds)].sort((left, right) => left.localeCompare(right));
}

type ReadActivity = (input: PageChatActivitySummaryInput) => Promise<PageChatActivitySummaryResult>;

interface Waiter {
  readonly resolve: (summary: PageChatActivitySummary) => void;
  readonly reject: (error: unknown) => void;
}

/**
 * Each Page's chat activity is cached on its own, so a surface that shows more Pages reads only the
 * new ones and a change to one Page reads only that Page. Reads requested together, by one render
 * or one invalidation pass, still reach Core as bounded batches.
 */
export function createPageChatActivityReader(
  read: ReadActivity,
): (pageId: string) => Promise<PageChatActivitySummary> {
  let pending: Map<string, Waiter[]> | null = null;
  const settle = (waiters: Map<string, Waiter[]>, pageIds: readonly string[]) =>
    read({ pageIds: [...pageIds] }).then(
      (result) => {
        const summaries = new Map(result.summaries.map((summary) => [summary.pageId, summary]));
        for (const pageId of pageIds) {
          const summary = summaries.get(pageId);
          for (const waiter of waiters.get(pageId) ?? []) {
            if (summary) waiter.resolve(summary);
            else waiter.reject(new Error("Page chat activity is unavailable"));
          }
        }
      },
      (error: unknown) => {
        for (const pageId of pageIds)
          for (const waiter of waiters.get(pageId) ?? []) waiter.reject(error);
      },
    );
  const flush = (waiters: Map<string, Waiter[]>) => {
    const pageIds = normalizePageChatPageIds([...waiters.keys()]);
    for (let start = 0; start < pageIds.length; start += PAGE_CHAT_ACTIVITY_BATCH_SIZE)
      void settle(waiters, pageIds.slice(start, start + PAGE_CHAT_ACTIVITY_BATCH_SIZE));
  };
  return (pageId) =>
    new Promise((resolve, reject) => {
      let waiters = pending;
      if (!waiters) {
        const batch = new Map<string, Waiter[]>();
        waiters = pending = batch;
        setTimeout(() => {
          pending = null;
          flush(batch);
        }, 0);
      }
      waiters.set(pageId, [...(waiters.get(pageId) ?? []), { resolve, reject }]);
    });
}
