import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";

import type {
  ChatCatalogEntry,
  ChatSearchInput,
  ChatSearchMatch,
} from "../../../../shared/chat-search";
import { render } from "@/test/dom";
import {
  NFM_MENTION_HISTORY_DELAY_MS,
  type NfmMentionGetItemsLoaders,
  type NfmSuggestionItem,
  useNfmMentionGetItems,
} from "./nfm-slash-menu";

type GetItems = (query: string) => Promise<NfmSuggestionItem[]>;
type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

const fakeEditor = {
  insertInlineContent: () => undefined,
};

function makeMatch(chat: Partial<ChatCatalogEntry> = {}): ChatSearchMatch {
  return {
    chat: {
      sessionId: "session-1",
      threadId: "thr-1",
      projectId: "project-1",
      projectName: "Project",
      title: "Mention thread",
      cwd: "/tmp/project",
      branch: null,
      pullRequests: [],
      pinned: false,
      pinnedOrder: null,
      unread: false,
      activity: "idle",
      createdAt: 1,
      recencyAt: 2,
      ...chat,
    },
    titleRanges: [],
    hint: null,
    excerpt: null,
  };
}

function makeMessageMatch(chat: Partial<ChatCatalogEntry> = {}): ChatSearchMatch {
  return {
    ...makeMatch(chat),
    excerpt: { text: "Review context", ranges: [{ start: 0, end: 6 }], role: "user" },
  };
}

type ChatResults = { matches: readonly ChatSearchMatch[] };

function createDeferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

/** Each search phase answers from its own function; history follows the catalog answer. */
function makeLoaders(
  options: {
    catalog?: (input: ChatSearchInput) => Promise<ChatResults>;
    messages?: (input: ChatSearchInput) => Promise<ChatResults>;
  } = {},
) {
  const catalog = vi.fn(options.catalog ?? (async () => ({ matches: [makeMatch()] })));
  const messages = vi.fn(options.messages ?? (async () => ({ matches: [] })));
  const signals: AbortSignal[] = [];
  const loaders: NfmMentionGetItemsLoaders = {
    searchChats: (input, phase, signal) => {
      if (signal) signals.push(signal);
      return phase === "complete" ? messages(input) : catalog(input);
    },
  };
  return { loaders, catalog, messages, signals };
}

/** Lets typing pause long enough for message history to start. */
async function pauseTyping() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(NFM_MENTION_HISTORY_DELAY_MS);
  });
}

function MentionGetItemsHarness({
  getItemsSnapshots,
  loaders,
  activeProjectId = "project-1",
}: {
  getItemsSnapshots: GetItems[];
  loaders: NfmMentionGetItemsLoaders;
  activeProjectId?: string | null;
}) {
  const getItems = useNfmMentionGetItems({
    editor: fakeEditor,
    activeProjectId,
    loaders,
  });
  getItemsSnapshots.push(getItems);

  return <div>ready</div>;
}

async function getMentionItems(getItems: GetItems, query: string): Promise<NfmSuggestionItem[]> {
  let items: NfmSuggestionItem[] = [];
  await act(async () => {
    items = await getItems(query);
  });
  return items;
}

describe("useNfmMentionGetItems", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("keeps getItems stable until history refreshes and reuses the fast answer", async () => {
    const getItemsSnapshots: GetItems[] = [];
    const catalog = createDeferred<ChatResults>();
    const messages = createDeferred<ChatResults>();
    const search = makeLoaders({
      catalog: () => catalog.promise,
      messages: () => messages.promise,
    });
    const view = render(
      <MentionGetItemsHarness getItemsSnapshots={getItemsSnapshots} loaders={search.loaders} />,
    );
    const firstGetItems = getItemsSnapshots.at(-1)!;

    view.rerender(
      <MentionGetItemsHarness getItemsSnapshots={getItemsSnapshots} loaders={search.loaders} />,
    );
    expect(getItemsSnapshots.at(-1)).toBe(firstGetItems);

    let firstRequest!: ReturnType<GetItems>;
    let secondRequest!: ReturnType<GetItems>;
    await act(async () => {
      firstRequest = firstGetItems("review");
      secondRequest = firstGetItems("review");
      await Promise.resolve();
    });
    const input = {
      query: "review",
      limit: 24,
      startedOnly: true,
      preferredProjectId: "project-1",
    };
    expect(search.catalog).toHaveBeenCalledExactlyOnceWith(input);

    await act(async () => {
      catalog.resolve({ matches: [makeMatch()] });
      await Promise.all([firstRequest, secondRequest]);
    });
    expect((await firstRequest).map((item) => item.title)).toEqual(["Mention thread"]);
    expect((await secondRequest).map((item) => item.title)).toEqual(["Mention thread"]);
    expect(getItemsSnapshots.at(-1)).toBe(firstGetItems);
    // History waits for typing to pause.
    expect(search.messages).not.toHaveBeenCalled();
    await pauseTyping();
    expect(search.messages).toHaveBeenCalledExactlyOnceWith(input);

    await act(async () => {
      messages.resolve({
        matches: [
          makeMatch(),
          makeMessageMatch({ sessionId: "session-2", threadId: "thr-2", title: "History match" }),
        ],
      });
      await Promise.resolve();
    });

    const refreshedGetItems = getItemsSnapshots.at(-1)!;
    expect(refreshedGetItems).not.toBe(firstGetItems);
    const refreshedItems = await getMentionItems(refreshedGetItems, "review");
    expect(refreshedItems.map((item) => item.title)).toEqual(["Mention thread", "History match"]);
    expect(search.catalog).toHaveBeenCalledTimes(1);
    expect(search.messages).toHaveBeenCalledTimes(1);
  });

  test("@now returns the date affordance while message history is still loading", async () => {
    const getItemsSnapshots: GetItems[] = [];
    const messages = createDeferred<ChatResults>();
    const search = makeLoaders({
      catalog: async () => ({ matches: [] }),
      messages: () => messages.promise,
    });
    render(
      <MentionGetItemsHarness getItemsSnapshots={getItemsSnapshots} loaders={search.loaders} />,
    );

    const items = await getMentionItems(getItemsSnapshots.at(-1)!, "now");
    expect(items.map((item) => item.title)).toEqual(["Now"]);
    expect(items[0]?.group).toBe("Date");
    await pauseTyping();
    expect(search.messages).toHaveBeenCalledTimes(1);
  });

  test("a newer query cancels the older one's searches and only it supplements", async () => {
    const getItemsSnapshots: GetItems[] = [];
    const nowMessages = createDeferred<ChatResults>();
    const search = makeLoaders({
      catalog: async () => ({ matches: [] }),
      messages: () => nowMessages.promise,
    });
    render(
      <MentionGetItemsHarness getItemsSnapshots={getItemsSnapshots} loaders={search.loaders} />,
    );
    const getItems = getItemsSnapshots.at(-1)!;

    await getMentionItems(getItems, "old");
    const [oldSignal] = search.signals;
    expect((await getMentionItems(getItems, "now")).map((item) => item.title)).toEqual(["Now"]);
    expect(oldSignal?.aborted).toBe(true);
    await pauseTyping();
    // Typing on before the pause leaves no history search for the older text.
    expect(search.messages.mock.calls.map(([input]) => input.query)).toEqual(["now"]);

    await act(async () => {
      nowMessages.resolve({ matches: [makeMessageMatch({ title: "Async search thread" })] });
      await Promise.resolve();
    });
    const refreshedGetItems = getItemsSnapshots.at(-1)!;
    expect((await getMentionItems(refreshedGetItems, "now")).map((item) => item.title)).toEqual([
      "Async search thread",
      "Now",
    ]);
    expect(search.catalog).toHaveBeenCalledTimes(2);
  });

  test("changing Projects invalidates the cached request and ignores the old history", async () => {
    const getItemsSnapshots: GetItems[] = [];
    const messages = createDeferred<ChatResults>();
    const search = makeLoaders({ messages: () => messages.promise });
    const view = render(
      <MentionGetItemsHarness getItemsSnapshots={getItemsSnapshots} loaders={search.loaders} />,
    );
    const getItems = getItemsSnapshots.at(-1)!;
    await getMentionItems(getItems, "review");
    await pauseTyping();

    view.rerender(
      <MentionGetItemsHarness
        getItemsSnapshots={getItemsSnapshots}
        loaders={search.loaders}
        activeProjectId="project-2"
      />,
    );
    await act(async () => {
      messages.resolve({ matches: [makeMessageMatch({ title: "Old Project history" })] });
      await Promise.resolve();
    });
    expect(getItemsSnapshots.at(-1)).toBe(getItems);

    const items = await getMentionItems(getItems, "review");
    expect(search.catalog).toHaveBeenCalledTimes(2);
    expect(items[0]?.mentionRank?.activeContext).toBe(false);
  });

  test("uses the ordering returned by Find", async () => {
    const getItemsSnapshots: GetItems[] = [];
    const messages = createDeferred<ChatResults>();
    const match = (sessionId: string, projectId: string, threadId: string | null = sessionId) =>
      makeMatch({ sessionId, threadId, projectId, title: sessionId });
    const catalog = [
      match("other-1", "project-2"),
      match("active-1", "project-1"),
      match("other-2", "project-2"),
      match("active-2", "project-1"),
    ];
    const search = makeLoaders({
      catalog: async () => ({ matches: catalog }),
      messages: () => messages.promise,
    });
    render(
      <MentionGetItemsHarness getItemsSnapshots={getItemsSnapshots} loaders={search.loaders} />,
    );
    const items = await getMentionItems(getItemsSnapshots.at(-1)!, "review");
    expect(items.map((item) => item.title)).toEqual(["other-1", "active-1", "other-2", "active-2"]);

    await pauseTyping();
    await act(async () => {
      messages.resolve({
        matches: [
          makeMatch({ sessionId: "other-1", title: "other-1", projectId: "project-2" }),
          makeMatch({ sessionId: "active-1", title: "active-1" }),
          makeMatch({ sessionId: "other-2", title: "other-2", projectId: "project-2" }),
          makeMatch({ sessionId: "active-2", title: "active-2" }),
          makeMessageMatch({ sessionId: "other-3", title: "other-3", projectId: "project-2" }),
          makeMessageMatch({ sessionId: "active-3", title: "active-3" }),
        ],
      });
      await Promise.resolve();
    });
    const refreshedItems = await getMentionItems(getItemsSnapshots.at(-1)!, "review");
    expect(refreshedItems.map((item) => item.title)).toEqual([
      "other-1",
      "active-1",
      "other-2",
      "active-2",
      "other-3",
      "active-3",
    ]);
    expect(refreshedItems.map((item) => item.mentionRank?.activeContext)).toEqual([
      false,
      true,
      false,
      true,
      false,
      true,
    ]);
  });

  test.each([
    { query: "", searchesHistory: false },
    { query: "ab", searchesHistory: true },
    { query: "中", searchesHistory: true },
  ])("routes short and empty chat queries %j", async ({ query, searchesHistory }) => {
    const getItemsSnapshots: GetItems[] = [];
    const search = makeLoaders();
    render(
      <MentionGetItemsHarness getItemsSnapshots={getItemsSnapshots} loaders={search.loaders} />,
    );

    await getMentionItems(getItemsSnapshots.at(-1)!, query);
    await pauseTyping();
    if (searchesHistory) {
      expect(search.messages).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ query, limit: 24 }),
      );
    } else {
      expect(search.messages).not.toHaveBeenCalled();
    }
    expect(search.catalog).toHaveBeenCalledExactlyOnceWith({
      query,
      limit: 24,
      startedOnly: true,
      preferredProjectId: "project-1",
    });
  });
});
