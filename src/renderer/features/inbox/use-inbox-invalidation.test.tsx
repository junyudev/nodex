import { createMaitaiStore } from "@/lib/maitai";
import { TestMaitaiRoot } from "@/test/app-maitai";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { queryKeys } from "@/lib/query-keys";
import type { InboxItem } from "../../../shared/inbox";
import type { InboxDispatchDraft } from "./inbox-dispatch-editor";
import { useInboxDispatchDrafts, useInboxInvalidation } from "./use-inbox";
import { useInboxSelection } from "./use-inbox-selection";

const inboxChanges = vi.hoisted(() => ({ emit: () => {} }));
vi.mock("@/lib/api", () => ({
  subscribeInboxChanges: (listener: () => void) => {
    inboxChanges.emit = listener;
    return () => {
      inboxChanges.emit = () => {};
    };
  },
}));

describe("useInboxInvalidation", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("refreshes the Inbox once for a burst of changes, and again for the next", async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const hook = renderHook(() => useInboxInvalidation(), { wrapper });

    // Typing in a message's Page commits several times in quick succession.
    inboxChanges.emit();
    inboxChanges.emit();
    inboxChanges.emit();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.inbox.all() });

    inboxChanges.emit();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(invalidate).toHaveBeenCalledTimes(2);

    inboxChanges.emit();
    hook.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(invalidate).toHaveBeenCalledTimes(2);
  });
});

/** One window's drafts, and what Core answers when it is asked which messages wait. */
const inboxWindow = () => {
  const client = new QueryClient();
  const store = createMaitaiStore();
  return {
    wrapper: ({ children }: { children: ReactNode }) => (
      <TestMaitaiRoot store={store}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </TestMaitaiRoot>
    ),
    receive: async (items: readonly InboxItem[], nextCursor: string | null = null) =>
      act(async () => {
        client.setQueryData(queryKeys.inbox.window("library", "inbox"), {
          pages: [{ items, nextCursor, projectionRevision: 1, storeEpoch: "fixture" }],
          pageParams: [null],
        });
      }),
  };
};
const row = (pageId: string, rowKind: InboxItem["rowKind"] = "intake") =>
  ({ rowKind, pageId, basis: { pageId, contentHash: pageId } }) as InboxItem;
const promptFor = (...messages: readonly InboxItem[]): InboxDispatchDraft => ({
  type: "new_chat",
  sessionId: null,
  projectId: null,
  prompt: "A first pass",
  basis: messages.map(({ basis }) => basis),
});

test("a partial Inbox cannot discard a prompt, but a handled message loses it even while away", async () => {
  const { wrapper, receive } = inboxWindow();
  const hook = renderHook((scope: string) => useInboxDispatchDrafts(scope, "inbox"), {
    initialProps: "library",
    wrapper,
  });
  await act(async () => hook.result.current.edit("message", promptFor(row("message"))));
  hook.rerender("project");
  expect(hook.result.current.drafts.message).toBeUndefined();
  await receive([], "more");
  hook.rerender("library");
  expect(hook.result.current.drafts.message?.prompt).toBe("A first pass");
  hook.rerender("project");
  await receive([]);
  hook.rerender("library");
  expect(hook.result.current.drafts.message).toBeUndefined();
});

test("a prompt for several messages is for the ones selected, as long as any of them waits", async () => {
  const { wrapper, receive } = inboxWindow();
  const [first, second, third, turn] = [
    row("first"),
    row("second"),
    row("third"),
    row("turn", "turn"),
  ];
  const hook = renderHook(
    () =>
      useInboxSelection({
        view: "inbox",
        rows: [first, second, third, turn],
        drafts: useInboxDispatchDrafts("library", "inbox"),
      }),
    { wrapper },
  );
  const press = (item: InboxItem) => act(async () => hook.result.current.toggle(item)!());
  const recipients = () => hook.result.current.draft?.basis?.map(({ pageId }) => pageId);
  await press(first);
  await press(second);
  await act(async () => hook.result.current.write(promptFor(first, second)));
  await press(third);
  await press(first);
  expect(hook.result.current.items).toEqual([second, third]);
  expect(recipients()).toEqual(["second", "third"]);
  // A Turn has no part in a prompt for messages.
  expect(hook.result.current.toggle(turn)).toBeUndefined();

  // Someone else handles one of them, and the words go on for the other.
  await receive([third]);
  expect(recipients()).toEqual(["third"]);
  expect(hook.result.current.toggle(third)).toBeUndefined();
  await act(async () => hook.result.current.write(null));
  expect(hook.result.current.items).toEqual([third]);
});
