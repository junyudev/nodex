import { tabDrafts, useWindowDraft } from "@/lib/workbench-tab-draft";
import type { InboxDispatchDraft } from "./inbox-dispatch-editor";
import { draftWithout } from "./use-inbox-selection";
import { useEffect, useEffectEvent, useMemo } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import type {
  ActivityFilter,
  ActivityRow,
  InboxCounts,
  InboxItem,
  InboxWindow,
  InboxScope,
  UpdateInboxSettingsInput,
} from "../../../shared/inbox";
import { DEFAULT_INBOX_SETTINGS, inboxScopeKey } from "../../../shared/inbox";
import { subscribeInboxChanges } from "@/lib/api";
import {
  readInboxCounts,
  readInboxSettings,
  readInboxSummary,
  readInboxWindow,
  readInboxActivity,
  updateInboxSettings,
} from "@/lib/inbox-runtime";
import { useShowPagesInChat, type ShowPagesInChatInput } from "@/lib/page-chat-actions";
import { queryKeys } from "@/lib/query-keys";
import { presentInboxItems, useInboxIntents, type InboxWaitingFilter } from "./inbox-intents";

/** A follow-up is one line, and batches read best with all of them in view. */
const WINDOW_SIZE: Readonly<Record<InboxWaitingFilter, number>> = {
  inbox: 50,
  follow_ups: 100,
  snoozed: 50,
};
const ACTIVITY_WINDOW_SIZE = 50;

export const invalidateInbox = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: queryKeys.inbox.all() });

/** A burst of changes, such as typing in a message's Page, refreshes the Inbox once per window. */
const INBOX_INVALIDATION_COALESCE_MS = 120;

/**
 * Keeps every Inbox query in the window fresh. Core announces each change to what the Inbox
 * shows: its own operations, and edits anywhere to a message Page's body, title, lifecycle or
 * Database rows; Main adds the dispatched chats' activity. The workbench owns the one
 * subscription per window.
 */
export function useInboxInvalidation(): void {
  const queryClient = useQueryClient();
  const refresh = useEffectEvent(() => invalidateInbox(queryClient));
  useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeInboxChanges(() => {
      if (pending !== null) return;
      pending = setTimeout(() => {
        pending = null;
        void refresh();
      }, INBOX_INVALIDATION_COALESCE_MS);
    });
    return () => {
      unsubscribe();
      if (pending !== null) clearTimeout(pending);
    };
  }, []);
}

export function useInboxSummary(scope: InboxScope) {
  return useQuery({
    queryKey: queryKeys.inbox.summary(inboxScopeKey(scope)),
    queryFn: () => readInboxSummary({ scope }),
    staleTime: 5_000,
  });
}

const NO_COUNTS: InboxCounts = {
  library: 0,
  projects: {},
  waiting: { library: false, projects: {} },
};

/** Messages waiting in the Library Inbox and each Project's Inbox, for navigation badges. */
export function useInboxCounts(): InboxCounts {
  const query = useQuery({
    queryKey: queryKeys.inbox.counts(),
    queryFn: readInboxCounts,
    staleTime: 5_000,
  });
  return query.data ?? NO_COUNTS;
}

export function useInboxSettingsQuery() {
  return useQuery({
    queryKey: queryKeys.inbox.settings(),
    queryFn: readInboxSettings,
    staleTime: 30_000,
  });
}

/**
 * Shows the Pages an Inbox decision started a chat for in that chat's right panel, the first one
 * active, while the person stays where they decided. `Settings → Inbox` can turn it off.
 */
export function useShowPagesBesideNewChat(): (input: ShowPagesInChatInput) => void {
  const show = useShowPagesInChat();
  const { showPageBesideNewChats } = useInboxSettingsQuery().data ?? DEFAULT_INBOX_SETTINGS;
  return (input) => {
    if (show && showPageBesideNewChats && input.pages.length > 0) void show(input);
  };
}

export function useUpdateInboxSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateInboxSettingsInput) => updateInboxSettings(input),
    onSuccess: (settings) => {
      queryClient.setQueryData(queryKeys.inbox.settings(), settings);
    },
  });
}

/** Core windows of one place messages wait in; each further page reaches the ones after it. */
function useInboxWindow(scope: InboxScope, filter: InboxWaitingFilter, enabled: boolean) {
  const query = useInfiniteQuery({
    queryKey: queryKeys.inbox.window(inboxScopeKey(scope), filter),
    queryFn: ({ pageParam }) =>
      readInboxWindow({ scope, filter, after: pageParam, first: WINDOW_SIZE[filter] }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 2_000,
    enabled,
  });
  const intents = useInboxIntents();
  const items = useMemo<readonly InboxItem[]>(
    () => presentInboxItems(query.data, intents, { scope, filter }),
    [filter, intents, query.data, scope],
  );
  return {
    items,
    /** When the window last arrived from Core, so a tidy knows it reads the Inbox after asking. */
    updatedAt: query.dataUpdatedAt,
    error: query.error,
    retry: query.refetch,
    isPending: query.isPending,
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    fetchNextPage: query.fetchNextPage,
  };
}

/** What still needs the user, newest first. */
export const useInboxStream = (scope: InboxScope) => useInboxWindow(scope, "inbox", true);

/** What Agents noticed, read while Follow-ups shows. Core never splits a batch between pages. */
export const useInboxFollowUps = (scope: InboxScope, enabled: boolean) =>
  useInboxWindow(scope, "follow_ups", enabled);

/** What was set aside, read while Snoozed shows, soonest first. */
export const useInboxSnooze = (scope: InboxScope, enabled: boolean) =>
  useInboxWindow(scope, "snoozed", enabled);

/**
 * Newest-first Core windows of one Activity filter, read while Activity shows. Each further page
 * reaches older facts under the same cursor.
 */
export function useInboxActivity(scope: InboxScope, filter: ActivityFilter, enabled: boolean) {
  const query = useInfiniteQuery({
    queryKey: queryKeys.inbox.activity(inboxScopeKey(scope), filter),
    queryFn: ({ pageParam }) =>
      readInboxActivity({ scope, filter, after: pageParam, first: ACTIVITY_WINDOW_SIZE }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 2_000,
    enabled,
  });
  const rows = useMemo<readonly ActivityRow[]>(
    () => (query.data?.pages ?? []).flatMap((page) => page.rows),
    [query.data],
  );
  return {
    rows,
    error: query.error,
    retry: query.refetch,
    isPending: query.isPending,
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    fetchNextPage: query.fetchNextPage,
  };
}

type DispatchDrafts = Readonly<Record<string, InboxDispatchDraft>>;
type DispatchDraftChange =
  | InboxDispatchDraft
  | null
  | ((current: InboxDispatchDraft) => InboxDispatchDraft | null);
const dispatchDrafts = tabDrafts<DispatchDrafts>("inbox-dispatch");

function changeDispatchDraft(
  current: DispatchDrafts,
  id: string,
  change: DispatchDraftChange,
): DispatchDrafts | null {
  const { [id]: held, ...others } = current;
  const draft = typeof change === "function" ? held && change(held) : change;
  if (draft) return { ...others, [id]: draft };
  return Object.keys(others).length ? others : null;
}

export type InboxDispatchDrafts = ReturnType<typeof useInboxDispatchDrafts>;

/**
 * What is being written for messages waiting in one view: by message, by batch, and under `bulk`
 * for the selected ones together. Only a complete window from Core can tell that a message left:
 * an optimistic departure can be refused, and one beyond the last loaded page can still wait.
 */
export function useInboxDispatchDrafts(scopeKey: string, filter: "inbox" | "follow_ups") {
  const client = useQueryClient();
  const queryKey = queryKeys.inbox.window(scopeKey, filter);
  const [drafts, , update] = useWindowDraft(dispatchDrafts, JSON.stringify(queryKey), (revise) => {
    const cache = client.getQueryCache();
    return cache.subscribe((event) => {
      if (
        event.type !== "updated" ||
        event.action.type !== "success" ||
        event.query !== cache.find({ queryKey })
      )
        return;
      const pages = client.getQueryData<InfiniteData<InboxWindow>>(queryKey)?.pages;
      if (!pages || pages.at(-1)?.nextCursor !== null) return;
      const waiting = new Set(
        pages.flatMap((page) =>
          page.items.filter((item) => item.rowKind === "intake").map((item) => item.pageId),
        ),
      );
      revise((current) => {
        const kept = Object.entries(current).flatMap(([id, draft]) => {
          const left = draftWithout(draft, ({ pageId }) => !waiting.has(pageId));
          return left ? [[id, left] as const] : [];
        });
        if (kept.length === 0) return null;
        const unchanged =
          kept.length === Object.keys(current).length &&
          kept.every(([id, draft]) => current[id] === draft);
        return unchanged ? current : Object.fromEntries(kept);
      });
    });
  });
  const edit = (id: string, change: DispatchDraftChange) =>
    update((current) => changeDispatchDraft(current ?? {}, id, change));
  const entries: DispatchDrafts = drafts ?? {};
  return { drafts: entries, edit };
}
