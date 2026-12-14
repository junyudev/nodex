import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/react-query";
import type { ProjectSessionCatalogRows } from "../../shared/types";
import type {
  PageChatActivitySummary,
  PageChatItem,
  PageChatWindow,
  ProjectSessionSummary,
} from "./types";
import { linkPageChat, unlinkPageChat } from "./page-chat-runtime";
import { queryKeys } from "./query-keys";

type CatalogRow = ProjectSessionCatalogRows["rows"][number];
type PageChatWindows = InfiniteData<PageChatWindow>;

/** The Page a cached Page chat query lists, and whether it is the Page's activity or its chats. */
export function pageChatQueryCoordinates(
  key: QueryKey,
): { readonly family: "activity" | "detail"; readonly pageId: string } | null {
  const prefix = queryKeys.pageChats.all();
  const [family, pageId] = key.slice(prefix.length);
  if ((family !== "activity" && family !== "detail") || typeof pageId !== "string") return null;
  return { family, pageId };
}

/** Whether a cached activity summary names this chat as one of the Page's chats. */
export const activityNamesSession = (
  summary: PageChatActivitySummary | undefined,
  sessionIds: ReadonlySet<string>,
): boolean =>
  !!summary &&
  (summary.runtimeSessionIds.some((id) => sessionIds.has(id)) ||
    (summary.soleSessionId !== null && sessionIds.has(summary.soleSessionId)));

/** Whether a Page's cached chat list shows one of these chats. */
export const windowListsSession = (
  windows: PageChatWindows | undefined,
  sessionIds: ReadonlySet<string>,
): boolean =>
  windows?.pages.some((page) => page.items.some((item) => sessionIds.has(item.sessionId))) ?? false;

/** What a Page's chat list shows of a chat, as its Session reads now. */
const chatFields = (summary: ProjectSessionSummary) => ({
  displayTitle: summary.displayTitle,
  threadId: summary.thread?.threadId ?? summary.executionRef?.threadId ?? null,
  executionRef: summary.executionRef ?? null,
  threadPreview: summary.thread?.threadPreview ?? "",
  threadStatus: summary.thread
    ? { statusType: summary.thread.statusType, activeFlags: [...summary.thread.statusActiveFlags] }
    : null,
  threadArchived: summary.thread?.archived ?? false,
  unread: summary.unread,
  sessionArchived: summary.archived,
  conversationRecencyAt: summary.activityAt,
});

/** A linked chat as its Session row reads it now. The Page's own report is not on the row. */
const itemFromSummary = (item: PageChatItem, summary: ProjectSessionSummary): PageChatItem => ({
  ...item,
  ...chatFields(summary),
});

/** Core lists a Page's chats by recency, then by when they were linked. */
const compareItems = (left: PageChatItem, right: PageChatItem): number =>
  (right.conversationRecencyAt ?? -Infinity) - (left.conversationRecencyAt ?? -Infinity) ||
  right.linkedAt.localeCompare(left.linkedAt) ||
  left.sessionId.localeCompare(right.sessionId);

/**
 * A Page's cached chat list with its chats' rows applied in place, or null when the rows cannot say
 * what Core would list: a chat that moved Project, left the list or moved across a loaded window's
 * boundary, or whose row did not come back.
 */
export function patchPageChatWindows(
  windows: PageChatWindows,
  pageId: string,
  includeArchived: boolean,
  sessionIds: ReadonlySet<string>,
  rows: ReadonlyMap<string, CatalogRow>,
): PageChatWindows | null {
  let changed = false;
  let reordered = false;
  const pages: PageChatWindow[] = [];
  for (const page of windows.pages) {
    const items: PageChatItem[] = [];
    for (const item of page.items) {
      if (!sessionIds.has(item.sessionId)) {
        items.push(item);
        continue;
      }
      const row = rows.get(item.sessionId);
      const listsPage = row?.pageIds.includes(pageId) ?? false;
      if (!row || (!listsPage && row.hasMorePages) || row.summary.projectId !== item.projectId)
        return null;
      changed = true;
      if (!listsPage || (row.summary.archived && !includeArchived)) continue;
      const next = itemFromSummary(item, row.summary);
      reordered ||= next.conversationRecencyAt !== item.conversationRecencyAt;
      items.push(next);
    }
    pages.push({ ...page, items });
  }
  if (!changed) return windows;
  if (!reordered) return { ...windows, pages };
  // A loaded prefix cannot place a chat that may now belong past its boundary.
  const [only] = pages;
  if (pages.length !== 1 || !only || only.hasMore) return null;
  return { ...windows, pages: [{ ...only, items: only.items.toSorted(compareItems) }] };
}

/**
 * Shows a chat joining or leaving a Page's chats at once, before Core confirms it. Leaving drops the
 * chat from the Page's lists and counts; joining counts it, and lists it where the reader's caches
 * already know the chat. Returns the undo.
 */
export function applyPageChatRelation(
  client: QueryClient,
  input: {
    readonly pageId: string;
    readonly sessionId: string;
    readonly linked: boolean;
    /** The chat's row, when joining lists it in the Page's chats. */
    readonly item?: PageChatItem;
  },
): () => void {
  const { pageId, sessionId, linked } = input;
  const rollback: Array<() => void> = [];
  const update = <T>(key: QueryKey, next: (current: T) => T) => {
    const current = client.getQueryData<T>(key);
    if (current === undefined) return;
    const replacement = next(current);
    if (replacement === current) return;
    // The cache shares structure with what it held, so it keeps its own copy.
    const installed = client.setQueryData(key, replacement);
    rollback.push(() => {
      if (client.getQueryData(key) === installed) client.setQueryData(key, current);
    });
  };
  for (const [key] of client.getQueriesData<PageChatWindows>({
    queryKey: [...queryKeys.pageChats.all(), "detail", pageId],
  })) {
    update<PageChatWindows>(key, (windows) => {
      const listed = windows.pages.some((page) =>
        page.items.some((item) => item.sessionId === sessionId),
      );
      if (linked === listed) return windows;
      if (!linked)
        return {
          ...windows,
          pages: windows.pages.map((page) => ({
            ...page,
            items: page.items.filter((item) => item.sessionId !== sessionId),
          })),
        };
      const [first, ...rest] = windows.pages;
      if (!input.item || !first) return windows;
      return {
        ...windows,
        pages: [{ ...first, items: [input.item, ...first.items].toSorted(compareItems) }, ...rest],
      };
    });
  }
  update<PageChatActivitySummary>(queryKeys.pageChats.activity(pageId), (summary) => {
    const named =
      summary.soleSessionId === sessionId || summary.runtimeSessionIds.includes(sessionId);
    if (!linked)
      return summary.relatedCount === 0
        ? summary
        : {
            ...summary,
            relatedCount: summary.relatedCount - 1,
            soleSessionId: named ? null : summary.soleSessionId,
            runtimeSessionIds: summary.runtimeSessionIds.filter((id) => id !== sessionId),
          };
    if (named) return summary;
    return {
      ...summary,
      relatedCount: summary.relatedCount + 1,
      soleSessionId: summary.relatedCount === 0 ? sessionId : null,
      runtimeSessionIds:
        input.item?.executionRef && !summary.runtimeSessionIds.includes(sessionId)
          ? [sessionId, ...summary.runtimeSessionIds]
          : summary.runtimeSessionIds,
    };
  });
  return () => {
    for (const undo of rollback.toReversed()) undo();
  };
}

/**
 * Links a chat to a Page, or unlinks it, showing the result at once. The Page's lists return to
 * what they were if Core declines; Core's announcement of the commit brings them up to date.
 */
export async function relatePageChat(
  client: QueryClient,
  input: {
    readonly pageId: string;
    readonly sessionId: string;
    readonly linked: boolean;
    /** The chat as the reader's caches know it, so a new link lists it at once. */
    readonly chat?: {
      readonly session: ProjectSessionSummary;
      readonly projectName: string | null;
    };
  },
): Promise<void> {
  const { pageId, sessionId, linked, chat } = input;
  // A read already on its way must not bring back what the reader just changed.
  await client.cancelQueries({
    queryKey: queryKeys.pageChats.all(),
    predicate: (query) =>
      query.state.data !== undefined && pageChatQueryCoordinates(query.queryKey)?.pageId === pageId,
  });
  const undo = applyPageChatRelation(client, {
    pageId,
    sessionId,
    linked,
    ...(chat && {
      item: {
        report: null,
        sessionId,
        projectId: chat.session.projectId,
        projectName: chat.projectName,
        ...chatFields(chat.session),
        linkedAt: new Date().toISOString(),
      },
    }),
  });
  try {
    await (linked ? linkPageChat : unlinkPageChat)(sessionId, { pageId });
  } catch (error) {
    undo();
    throw error;
  }
}
