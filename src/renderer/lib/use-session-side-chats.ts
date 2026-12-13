import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useMemo, useRef } from "react";
import type { ThreadSummaryPanelSessionSideChat } from "@/features/local-conversation/projection/thread-summary-panel-side-chat-row-model";
import {
  listSessionSideChats,
  readCurrentProjectSessionDetail,
} from "./project-session-query-cache";
import { queryKeys } from "./query-keys";
import { sideChatTabsToReopen } from "./side-chat-selection";
import { workspaceSessionCommands } from "./workspace-catalog-commands";

const SIDE_CHAT_PAGE_SIZE = 50;
const NO_SIDE_CHATS: readonly ThreadSummaryPanelSessionSideChat[] = [];

export interface SessionSideChats {
  /** Newest first; the read continues with `loadMore` while `hasMore`. */
  readonly sideChats: readonly ThreadSummaryPanelSessionSideChat[];
  /** The first page has been read. */
  readonly loaded: boolean;
  readonly hasMore: boolean;
  readonly loadMore: () => void;
}

/**
 * A chat's side chats, open or closed, so a closed one can be found and reopened. Session changes
 * refresh the read; an open tab supplies its live title and placement separately.
 */
export function useSessionSideChats(sourceSessionId: string | null): SessionSideChats {
  const query = useInfiniteQuery({
    queryKey: queryKeys.projectSessions.sideChats(sourceSessionId ?? ""),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      listSessionSideChats(sourceSessionId!, { after: pageParam, first: SIDE_CHAT_PAGE_SIZE }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: sourceSessionId !== null,
  });
  const pages = query.data?.pages;
  const sideChats = useMemo(
    () =>
      pages
        ? pages.flatMap((page) =>
            page.items.flatMap((sideChat) =>
              sideChat.archived
                ? []
                : [
                    {
                      sessionId: sideChat.sessionId,
                      title: sideChat.displayTitle,
                      unread: sideChat.unread,
                    },
                  ],
            ),
          )
        : NO_SIDE_CHATS,
    [pages],
  );
  return {
    sideChats,
    loaded: pages !== undefined,
    hasMore: query.hasNextPage,
    loadMore: () => {
      if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
  };
}

/**
 * While a chat is shown, an unread side chat reply always has a tab to lead to: its chat's row
 * leads the person here, and the tab's own dot leads them to the reply. The tab comes back without
 * being selected, and without revealing a panel the person hid with other tabs in it.
 */
export function useUnreadSideChatTabs(input: {
  readonly sourceSessionId: string | null;
  readonly sideChats: SessionSideChats;
  readonly openSideChatSessionIds: readonly string[];
  readonly reopen: (sideChat: ThreadSummaryPanelSessionSideChat) => void;
}) {
  const { sideChats, loaded } = input.sideChats;
  const observed = useRef<{
    readonly source: string;
    readonly unread: ReadonlySet<string>;
  } | null>(null);
  const reopen = useEffectEvent((ids: readonly string[]) => {
    for (const id of ids) {
      const sideChat = sideChats.find((candidate) => candidate.sessionId === id);
      if (sideChat) input.reopen(sideChat);
    }
  });
  const source = input.sourceSessionId;
  const openKey = input.openSideChatSessionIds.join("\n");
  useEffect(() => {
    // Leaving the chat forgets it, so coming back is an arrival.
    if (observed.current?.source !== source) observed.current = null;
    if (!source || !loaded) return;
    const unread = new Set(
      sideChats.flatMap((sideChat) => (sideChat.unread ? [sideChat.sessionId] : [])),
    );
    const previous = observed.current?.unread ?? null;
    observed.current = { source, unread };
    reopen(sideChatTabsToReopen(previous, unread, new Set(openKey ? openKey.split("\n") : [])));
  }, [source, loaded, sideChats, openKey]);
}

/** Closing a side chat's tab dismisses an unread reply, so the tab does not come back for it. */
export async function dismissSideChatReply(sessionId: string): Promise<void> {
  const session = await readCurrentProjectSessionDetail(sessionId);
  // Core's change reaches the side chat's tab and list like any read.
  if (session?.unread) await workspaceSessionCommands.markUnread(sessionId, { unread: false });
}
