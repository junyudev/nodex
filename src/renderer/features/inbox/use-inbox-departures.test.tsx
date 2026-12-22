import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { LIBRARY_INBOX, projectInbox, type InboxItem } from "../../../shared/inbox";
import { createLocalIntentStore, type IntentReceipt } from "@/lib/local-intents";
import { placeInStream, presentInboxItems, sentInboxItem, type InboxChange } from "./inbox-intents";
import {
  INBOX_DEPARTURE_MS,
  INBOX_DEPARTURE_RELEASE_MS,
  useInboxDepartures,
} from "./use-inbox-departures";

const message = (pageId: string, submittedAt: string): InboxItem => ({
  pageId,
  rowKind: "intake",
  agent: null,
  snooze: null,
  turn: null,
  basis: { pageId, contentHash: "content:1" },
  pageKey: null,
  pageStatus: null,
  title: pageId,
  titleProvisional: false,
  body: pageId,
  bodyTruncated: false,
  bodyEditable: true,
  submittedAt,
  source: { kind: "user" },
  replyToPageId: null,
  kind: null,
  important: false,
  waiting: true,
  suggestionState: "settled",
  suggestionError: null,
  automationDecision: null,
  scope: { kind: "library" },
  location: { kind: "inbox" },
  proposal: null,
  revision: 1,
});

// Newest first, as Core lists the Inbox.
const newest = message("page:newest", "2026-10-11T12:00:00.000Z");
const middle = message("page:middle", "2026-10-11T11:00:00.000Z");
const oldest = message("page:oldest", "2026-10-11T10:00:00.000Z");
const ids = (items: readonly InboxItem[]) => items.map((item) => item.pageId);

describe("placeInStream", () => {
  test("puts a decided message Core no longer lists back where it was", () => {
    expect(ids(placeInStream([newest, oldest], [middle]))).toEqual(ids([newest, middle, oldest]));
    expect(ids(placeInStream([middle, oldest], [newest]))).toEqual(ids([newest, middle, oldest]));
    expect(ids(placeInStream([newest, middle], [oldest]))).toEqual(ids([newest, middle, oldest]));
    // Still listed, it is not repeated.
    expect(ids(placeInStream([newest, middle], [middle]))).toEqual(ids([newest, middle]));
  });
});

describe("an Inbox under its reader's own gestures", () => {
  const read = (items: readonly InboxItem[], projectionRevision: number) => ({
    pages: [{ items, projectionRevision, nextCursor: null, storeEpoch: "epoch:1" }],
    pageParams: [null],
  });
  const inbox = { scope: LIBRARY_INBOX, snoozed: false };
  const deferred = () => {
    let resolve!: (receipt: IntentReceipt<void>) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<IntentReceipt<void>>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    return { promise, resolve, reject };
  };

  test("decided rows stay away from reads that began before Core's commit, and wait again if refused", async () => {
    const store = createLocalIntentStore<InboxChange>();
    const shown = (items: readonly InboxItem[], revision: number) =>
      ids(presentInboxItems(read(items, revision), store.getSnapshot(), inbox));
    const accepted = deferred();
    const refused = deferred();
    const done = store.submit({
      change: { kind: "leave", items: [newest] },
      subjects: [newest.pageId],
      send: () => accepted.promise,
    });
    const kept = store.submit({
      change: { kind: "leave", items: [middle] },
      subjects: [middle.pageId],
      send: () => refused.promise,
    });
    expect(shown([newest, middle, oldest], 1)).toEqual(ids([oldest]));

    accepted.resolve({ value: undefined, commitSeq: 5 });
    refused.reject(new Error("Changed since"));
    await done;
    await expect(kept).rejects.toThrow("Changed since");
    expect(shown([newest, middle, oldest], 4)).toEqual(ids([middle, oldest]));
    // A read at the commit is Core's own word, such as a row that asks again.
    expect(shown([newest, middle, oldest], 5)).toEqual(ids([newest, middle, oldest]));
  });

  test("an undone decision is back in its place before Core lists the row again", async () => {
    const store = createLocalIntentStore<InboxChange>();
    await store.submit({
      change: { kind: "leave", items: [middle] },
      subjects: [middle.pageId],
      send: () => Promise.resolve({ value: undefined, commitSeq: 5 }),
    });
    void store.submit({
      change: { kind: "enter", items: [middle] },
      subjects: [middle.pageId],
      send: () => deferred().promise,
    });
    const stale = read([newest, middle, oldest], 4);
    const current = read([newest, oldest], 5);
    for (const data of [stale, current])
      expect(ids(presentInboxItems(data, store.getSnapshot(), inbox))).toEqual(
        ids([newest, middle, oldest]),
      );
    // It is no longer set aside either.
    expect(
      presentInboxItems(current, store.getSnapshot(), { ...inbox, snoozed: true }).length,
    ).toBe(2);
    expect(
      presentInboxItems(read([middle], 5), store.getSnapshot(), { ...inbox, snoozed: true }),
    ).toEqual([]);
  });

  test("a sent message waits in the Inboxes that show its place, once", () => {
    const store = createLocalIntentStore<InboxChange>();
    const sent = sentInboxItem({
      operationId: "operation:1",
      pageId: "page:sent",
      documentId: "document:sent",
      issuedAt: Date.parse("2026-10-11T11:30:00.000Z"),
      storeEpoch: "epoch:1",
      scope: projectInbox("alpha"),
      body: "Look at the login page",
    });
    store.show({ kind: "enter", items: [sent] }, 5);
    const shown = (items: readonly InboxItem[], revision: number, projectId?: string) =>
      ids(
        presentInboxItems(read(items, revision), store.getSnapshot(), {
          ...inbox,
          scope: projectId ? projectInbox(projectId) : LIBRARY_INBOX,
        }),
      );
    expect(shown([newest, middle], 4)).toEqual(ids([newest, sent, middle]));
    expect(shown([], 4, "alpha")).toEqual(["page:sent"]);
    expect(shown([], 4, "beta")).toEqual([]);
    expect(shown([newest, sent, middle], 5)).toEqual(ids([newest, sent, middle]));
  });
});

describe("useInboxDepartures", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("a decided message shows where it went in place, then folds away", async () => {
    const hook = renderHook(({ items }) => useInboxDepartures(items), {
      initialProps: { items: [newest, middle, oldest] as readonly InboxItem[] },
    });
    act(() => {
      hook.result.current.depart([middle], {
        kind: "chat",
        type: "new_chat",
        sessionId: "session:new",
        chatTitle: null,
        projectName: "Nodex",
      });
    });
    expect(hook.result.current.outcomeOf("page:middle")).toMatchObject({
      label: "Starting a chat in Nodex",
      open: { kind: "session", sessionId: "session:new" },
    });
    expect(hook.result.current.outcomeOf("page:newest")).toBeNull();

    // Core takes it out of the Inbox; it keeps its place until its moment is over.
    hook.rerender({ items: [newest, oldest] });
    expect(ids(hook.result.current.items)).toEqual(ids([newest, middle, oldest]));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(INBOX_DEPARTURE_MS);
    });
    expect(ids(hook.result.current.items)).toEqual(ids([newest, oldest]));
    expect(hook.result.current.outcomeOf("page:middle")).toBeNull();
  });

  test("a message stays while the pointer rests on it and leaves soon after", async () => {
    const hook = renderHook(({ items }) => useInboxDepartures(items), {
      initialProps: { items: [newest, middle] as readonly InboxItem[] },
    });
    act(() => hook.result.current.depart([newest], { kind: "done" }));
    hook.rerender({ items: [middle] });
    act(() => hook.result.current.hold("page:newest", true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(INBOX_DEPARTURE_MS * 3);
    });
    expect(hook.result.current.outcomeOf("page:newest")).toMatchObject({ label: "Done" });

    act(() => hook.result.current.hold("page:newest", false));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(INBOX_DEPARTURE_RELEASE_MS);
    });
    expect(ids(hook.result.current.items)).toEqual(["page:middle"]);
  });

  test("the pointer that decided a message holds it, but never cuts its moment short", async () => {
    const hook = renderHook(({ items }) => useInboxDepartures(items), {
      initialProps: { items: [newest, middle] as readonly InboxItem[] },
    });
    // The pointer is on the card when its decision button is clicked.
    act(() => hook.result.current.hold("page:newest", true));
    act(() => hook.result.current.depart([newest], { kind: "keep" }));
    hook.rerender({ items: [middle] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(INBOX_DEPARTURE_MS * 2);
    });
    expect(hook.result.current.outcomeOf("page:newest")).toMatchObject({ label: "Added to Todo" });

    // Leaving right after deciding still leaves the outcome up for its full moment.
    hook.rerender({ items: [newest, middle] });
    act(() => hook.result.current.depart([middle], { kind: "done" }));
    act(() => hook.result.current.hold("page:middle", true));
    act(() => hook.result.current.hold("page:middle", false));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(INBOX_DEPARTURE_RELEASE_MS);
    });
    expect(hook.result.current.outcomeOf("page:middle")).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(INBOX_DEPARTURE_MS - INBOX_DEPARTURE_RELEASE_MS);
    });
    expect(hook.result.current.outcomeOf("page:middle")).toBeNull();
  });

  test("a refused decision takes its outcome back, and an accepted one names the chat it started", () => {
    const hook = renderHook(({ items }) => useInboxDepartures(items), {
      initialProps: { items: [newest, middle] as readonly InboxItem[] },
    });
    const starting = {
      kind: "chat",
      type: "new_chat",
      sessionId: null,
      chatTitle: null,
      projectName: "Nodex",
    } as const;
    act(() => hook.result.current.depart([newest, middle], starting));
    expect(hook.result.current.outcomeOf("page:newest")).toMatchObject({ open: null });
    act(() => {
      hook.result.current.update(["page:newest"], { ...starting, sessionId: "session:new" });
      hook.result.current.recall(["page:middle"]);
    });
    expect(hook.result.current.outcomeOf("page:newest")).toMatchObject({
      open: { kind: "session", sessionId: "session:new" },
    });
    expect(hook.result.current.outcomeOf("page:middle")).toBeNull();
  });
});
