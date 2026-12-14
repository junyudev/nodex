import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { installWindowApi } from "../test/browser-globals";
import { relatePageChat } from "./page-chat-cache";
import { invalidateProjectSessionScope } from "./project-session-query-cache";
import { pageChatActivitySummaryQueryOptions, pageChatWindowQueryOptions } from "./query-options";
import { queryKeys } from "./query-keys";
import type {
  PageChatActivitySummary,
  PageChatActivitySummaryInput,
  PageChatItem,
  PageChatWindow,
  ProjectSessionSummary,
} from "./types";
import { usePageChatActivitySummaries } from "./use-page-chat-activity-summaries";

const activity = (
  pageId: string,
  overrides: Partial<PageChatActivitySummary> = {},
): PageChatActivitySummary => ({
  pageId,
  relatedCount: 1,
  workingCount: 0,
  waitingOnApprovalCount: 0,
  waitingOnUserInputCount: 0,
  errorCount: 0,
  unreadCount: 0,
  soleSessionId: "chat:one",
  work: { activeChat: null, latestReport: null, managedSessionCount: 0 },
  runtimeSessionIds: [],
  ...overrides,
});

const item = (sessionId: string, overrides: Partial<PageChatItem> = {}): PageChatItem => ({
  report: null,
  sessionId,
  projectId: "alpha",
  projectName: "Alpha",
  displayTitle: sessionId,
  threadId: `thread:${sessionId}`,
  executionRef: { runtimeId: "runtime", threadId: `thread:${sessionId}` },
  threadPreview: "",
  threadStatus: null,
  threadArchived: false,
  unread: false,
  sessionArchived: false,
  conversationRecencyAt: 10,
  linkedAt: "2026-12-01T00:00:00.000Z",
  ...overrides,
});

const chatsOf = (...items: PageChatItem[]) => ({
  pages: [{ items, nextCursor: null, hasMore: false, projectionRevision: 1 } as PageChatWindow],
  pageParams: [null],
});

const sessionRow = (summary: ProjectSessionSummary, pageIds: string[]) => ({
  summary,
  listed: true,
  builtin: true,
  sideChat: null,
  pageIds,
  hasMorePages: false,
});

const summaryOf = (
  id: string,
  overrides: Partial<ProjectSessionSummary>,
): ProjectSessionSummary => ({
  id,
  projectId: "alpha",
  noThreadFallbackTitle: id,
  displayTitle: id,
  activityAt: 10,
  managed: false,
  pinned: false,
  pinnedOrder: null,
  archived: false,
  archivedAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  wokeAt: null,
  pageTurn: null,
  canManage: true,
  canStop: true,
  unread: false,
  thread: null,
  executionRef: { runtimeId: "runtime", threadId: `thread:${id}` },
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...overrides,
});

test("each Page keeps its activity: more Pages read only the new ones, a chat's change only its Pages", async () => {
  let relatedCount = 1;
  const invoke = vi.fn(async (channel: string, input: PageChatActivitySummaryInput) =>
    channel === "workspace:tasks:rows"
      ? {
          projectionRevision: 2,
          rows: [sessionRow(summaryOf("chat:one", { projectId: null }), ["page:0"])],
        }
      : {
          summaries: input.pageIds.map((pageId) =>
            activity(pageId, {
              relatedCount: pageId === "page:0" ? relatedCount : 1,
              soleSessionId: pageId === "page:0" && relatedCount === 1 ? "chat:one" : null,
            }),
          ),
          projectionRevision: relatedCount,
        },
  );
  installWindowApi({ invoke, on: () => () => undefined });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const pageIds = Array.from({ length: 201 }, (_, index) => `page:${index}`);
  const view = renderHook(
    ({ ids }: { readonly ids: readonly string[] }) => usePageChatActivitySummaries(ids),
    {
      initialProps: { ids: pageIds },
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    },
  );
  const activityReads = () =>
    invoke.mock.calls.flatMap(([channel, input]) =>
      channel === "page-chats:activity-summaries" ? [input.pageIds] : [],
    );
  const reads = () => activityReads().map((pageIds) => pageIds.length);
  try {
    await waitFor(() => expect(view.result.current.size).toBe(201));
    expect(reads()).toEqual([200, 1]);
    view.rerender({ ids: [...pageIds].reverse().concat("page:0") });
    expect(reads()).toEqual([200, 1]);

    // Loading another card reads that card alone; the others keep what they show.
    view.rerender({ ids: [...pageIds, "page:new"] });
    expect(view.result.current.size).toBe(201);
    await waitFor(() => expect(view.result.current.size).toBe(202));
    expect(activityReads().at(-1)).toEqual(["page:new"]);

    relatedCount = 2;
    await act(async () => {
      await invalidateProjectSessionScope(queryClient, {
        catalog: { kind: "rows", revision: 2, pageIds: ["page:0"], threadIds: [] },
        summaryScopes: [{ kind: "projectless" }],
        detailInvalidation: { kind: "sessions", sessionIds: ["chat:one"] },
        changeType: "update",
      });
    });
    await waitFor(() =>
      expect(view.result.current.get("page:0")).toMatchObject({
        relatedCount: 2,
        soleSessionId: null,
      }),
    );
    expect(activityReads().slice(3)).toEqual([["page:0"]]);
    expect(view.result.current.get("page:1")).toMatchObject({ relatedCount: 1 });

    view.rerender({ ids: [] });
    expect(view.result.current.size).toBe(0);
  } finally {
    view.unmount();
    queryClient.clear();
  }
});

test("a chat's change patches the Page chats shown in place and never waits on a read", async () => {
  const invoke = vi.fn((channel: string, _input?: unknown) => {
    if (channel === "workspace:tasks:rows")
      return Promise.resolve({
        projectionRevision: 3,
        rows: [
          sessionRow(
            summaryOf("chat:one", { unread: true, activityAt: 20, displayTitle: "Renamed" }),
            ["page:shown"],
          ),
        ],
      });
    // A read that never answers would hold an awaiting pipeline forever.
    return new Promise(() => {});
  });
  installWindowApi({ invoke, on: () => () => undefined });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const chats = pageChatWindowQueryOptions({ pageId: "page:shown", first: 20 });
  client.setQueryData(
    chats.queryKey,
    chatsOf(item("chat:two", { conversationRecencyAt: 15 }), item("chat:one")),
  );
  const shownActivity = pageChatActivitySummaryQueryOptions("page:shown");
  const otherActivity = pageChatActivitySummaryQueryOptions("page:other");
  client.setQueryData(shownActivity.queryKey, activity("page:shown"));
  client.setQueryData(
    otherActivity.queryKey,
    activity("page:other", { soleSessionId: "chat:two" }),
  );
  const observers = [
    new QueryObserver(client, { queryKey: chats.queryKey }),
    new QueryObserver(client, shownActivity),
    new QueryObserver(client, otherActivity),
  ].map((observer) => observer.subscribe(() => {}));
  try {
    await invalidateProjectSessionScope(client, {
      catalog: { kind: "rows", revision: 3, pageIds: [], threadIds: [] },
      summaryScopes: [{ kind: "project", projectId: "alpha" }],
      detailInvalidation: { kind: "sessions", sessionIds: ["chat:one"] },
      changeType: "update",
    });
    const shown = client.getQueryData<{ pages: PageChatWindow[] }>(chats.queryKey)!;
    expect(
      shown.pages[0]!.items.map(({ sessionId, unread, displayTitle }) => [
        sessionId,
        unread,
        displayTitle,
      ]),
    ).toEqual([
      ["chat:one", true, "Renamed"],
      ["chat:two", false, "chat:two"],
    ]);
    // Only the Page the chat is linked to reads its counts again, in the background.
    await waitFor(() =>
      expect(invoke.mock.calls).toEqual([
        ["workspace:tasks:rows", ["chat:one"], 3],
        ["page-chats:activity-summaries", { pageIds: ["page:shown"] }],
      ]),
    );
  } finally {
    observers.forEach((unsubscribe) => unsubscribe());
    client.clear();
  }
});

test("removing a linked chat shows at once and returns if Core declines", async () => {
  let decline: (error: Error) => void = () => {};
  const invoke = vi.fn((channel: string) =>
    channel === "page-chats:unlink"
      ? new Promise((_, reject) => (decline = reject))
      : Promise.reject(new Error(channel)),
  );
  installWindowApi({ invoke, on: () => () => undefined });
  const client = new QueryClient();
  const chats = pageChatWindowQueryOptions({ pageId: "page", first: 20 });
  const before = chatsOf(item("chat:one"));
  client.setQueryData(chats.queryKey, before);
  client.setQueryData(queryKeys.pageChats.activity("page"), activity("page"));
  try {
    const removal = relatePageChat(client, {
      pageId: "page",
      sessionId: "chat:one",
      linked: false,
    });
    await waitFor(() =>
      expect(client.getQueryData(queryKeys.pageChats.activity("page"))).toMatchObject({
        relatedCount: 0,
        soleSessionId: null,
      }),
    );
    expect(
      client.getQueryData<{ pages: PageChatWindow[] }>(chats.queryKey)!.pages[0]!.items,
    ).toEqual([]);
    decline(new Error("Page is unavailable"));
    await expect(removal).rejects.toThrow("Page is unavailable");
    expect(client.getQueryData(chats.queryKey)).toEqual(before);
    expect(client.getQueryData(queryKeys.pageChats.activity("page"))).toEqual(activity("page"));
  } finally {
    client.clear();
  }
});
