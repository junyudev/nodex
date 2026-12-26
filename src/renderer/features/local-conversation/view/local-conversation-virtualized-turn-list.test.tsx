import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { act, fireEvent } from "@testing-library/react";
import {
  startTransition,
  Suspense,
  useLayoutEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { NodexTooltipProvider } from "../../../components/ui/tooltip";
import { createMaitaiStore, MaitaiProvider } from "../../../lib/maitai";
import { render } from "../../../test/dom";
import type { CodexConversationItem, CodexConversationTurn } from "../../../lib/types";
import type { CodexHistoryRow } from "../../../../shared/codex-conversation-state/codex-history-topology";
import {
  EnsureLocalConversationThreadScrollController,
  LocalConversationThreadScrollLayout,
  useLocalConversationThreadScrollController,
} from "./local-conversation-thread-scroll-controller";
import {
  LocalConversationVirtualizedTurnList,
  type LocalConversationVirtualizedTurnListEntry,
  type LocalConversationVirtualizedTurnListApi,
} from "./local-conversation-virtualized-turn-list";
import type { VisibleConversationTurnEntry } from "../selectors";
import type { CodexHistoryViewportBoundary } from "../../../../shared/codex-history-policy";
import type {
  VirtualizedLatestTurnRestoreState,
  VirtualizedTurnListRestoreState,
} from "./local-conversation-turn-virtualization";
import { LocalConversationTestQueryProvider } from "./local-conversation-test-query.test-fixtures";

const broken = vi.hoisted(() => ({
  turnKey: null as string | null,
  userMessage: null as string | null,
  turnAttempts: 0,
}));

vi.mock("./local-conversation-turn-entry", async (importOriginal) => {
  const original = await importOriginal<typeof import("./local-conversation-turn-entry")>();
  const { LocalConversationTurnEntry } = original;
  return {
    ...original,
    LocalConversationTurnEntry: (props: ComponentProps<typeof LocalConversationTurnEntry>) => {
      if (props.entry.turnKey === broken.turnKey) {
        broken.turnAttempts += 1;
        throw new Error("Turn projection failed");
      }
      return <LocalConversationTurnEntry {...props} />;
    },
  };
});
vi.mock("./blocks/local-conversation-block-leaves", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("./blocks/local-conversation-block-leaves")>();
  const { ThreadUserBubbleBlock } = original;
  return {
    ...original,
    ThreadUserBubbleBlock: (props: ComponentProps<typeof ThreadUserBubbleBlock>) => {
      if (props.block.entry.markdownText === broken.userMessage) throw new Error("Message failed");
      return <ThreadUserBubbleBlock {...props} />;
    },
  };
});

const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
const originalGetClientRects = HTMLElement.prototype.getClientRects;
const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;

function TooltipProvider({ children }: { readonly children: ReactNode }) {
  const [store] = useState(() => createMaitaiStore());
  return (
    <MaitaiProvider store={store}>
      <LocalConversationTestQueryProvider>
        <NodexTooltipProvider>{children}</NodexTooltipProvider>
      </LocalConversationTestQueryProvider>
    </MaitaiProvider>
  );
}

function MountedViewport({ children }: { readonly children: ReactNode }) {
  const { scrollElement } = useLocalConversationThreadScrollController();
  return (
    <LocalConversationThreadScrollLayout>
      {scrollElement ? children : null}
    </LocalConversationThreadScrollLayout>
  );
}

function makeRect(input: Partial<DOMRectReadOnly>): DOMRect {
  const left = input.left ?? 0;
  const top = input.top ?? 0;
  const width = input.width ?? 0;
  const height = input.height ?? 0;
  return {
    bottom: top + height,
    height,
    left,
    right: left + width,
    top,
    width,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function installQueuedRequestAnimationFrame(): void {
  let nextFrameId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();
  Object.defineProperty(globalThis, "requestAnimationFrame", {
    configurable: true,
    writable: true,
    value: ((callback: FrameRequestCallback) => {
      const frameId = nextFrameId;
      nextFrameId += 1;
      callbacks.set(frameId, callback);
      return frameId;
    }) as typeof globalThis.requestAnimationFrame,
  });
  Object.defineProperty(globalThis, "cancelAnimationFrame", {
    configurable: true,
    writable: true,
    value: ((frameId: number) => {
      callbacks.delete(frameId);
    }) as typeof globalThis.cancelAnimationFrame,
  });
}

function installTurnBlockSizes(
  heightsByTurnKey: Readonly<Record<string, number>>,
  viewportVisible = true,
): void {
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    writable: true,
    value(this: HTMLElement) {
      if (this.dataset.localConversationThreadBody === "true")
        return makeRect({ height: 600, width: 640 });
      const turnKey = this.getAttribute("data-turn-key");
      if (turnKey && Object.prototype.hasOwnProperty.call(heightsByTurnKey, turnKey)) {
        return makeRect({
          height: heightsByTurnKey[turnKey],
          width: 640,
        });
      }
      return originalGetBoundingClientRect.call(this);
    },
  });
  Object.defineProperty(HTMLElement.prototype, "getClientRects", {
    configurable: true,
    writable: true,
    value(this: HTMLElement) {
      const bounds = this.getBoundingClientRect();
      const visible =
        this.dataset.localConversationThreadBody === "true"
          ? viewportVisible
          : bounds.width > 0 && bounds.height > 0;
      const rects = visible ? [bounds] : [];
      return Object.assign(rects, { item: (index: number) => rects[index] ?? null });
    },
  });
}

function restoreBrowserGeometry(): void {
  Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true,
    writable: true,
    value: originalGetBoundingClientRect,
  });
  Object.defineProperty(HTMLElement.prototype, "getClientRects", {
    configurable: true,
    writable: true,
    value: originalGetClientRects,
  });
  if (originalRequestAnimationFrame) {
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      configurable: true,
      writable: true,
      value: originalRequestAnimationFrame,
    });
  } else {
    Reflect.deleteProperty(
      globalThis as typeof globalThis & { requestAnimationFrame?: typeof requestAnimationFrame },
      "requestAnimationFrame",
    );
  }
  if (originalCancelAnimationFrame) {
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      configurable: true,
      writable: true,
      value: originalCancelAnimationFrame,
    });
  } else {
    Reflect.deleteProperty(
      globalThis as typeof globalThis & { cancelAnimationFrame?: typeof cancelAnimationFrame },
      "cancelAnimationFrame",
    );
  }
}

function buildAssistantEntry(input: {
  itemId: string;
  markdownText: string;
  turnId: string;
}): CodexConversationItem {
  return {
    threadId: "thread_1",
    turnId: input.turnId,
    itemId: input.itemId,
    entryId: input.itemId,
    type: "assistant_message",
    kind: "assistantMessage",
    semanticKind: "assistantMessage",
    role: "assistant",
    markdownText: input.markdownText,
    createdAt: 2,
    updatedAt: 2,
  };
}

function buildUserEntry(input: {
  itemId: string;
  markdownText: string;
  turnId: string;
}): CodexConversationItem {
  return {
    threadId: "thread_1",
    turnId: input.turnId,
    itemId: input.itemId,
    entryId: input.itemId,
    type: "user_message",
    kind: "userMessage",
    semanticKind: "userMessage",
    role: "user",
    markdownText: input.markdownText,
    createdAt: 1,
    updatedAt: 1,
  };
}

function buildTurnEntry(input: {
  assistantText: string;
  index: number;
  isMostRecentTurn: boolean;
}): VisibleConversationTurnEntry {
  const turnId = `turn_${input.index}`;
  const userItemId = `user_${input.index}`;
  const assistantItemId = `assistant_${input.index}`;
  const turn: CodexConversationTurn = {
    threadId: "thread_1",
    turnId,
    status: "completed",
    itemIds: [userItemId, assistantItemId],
    items: [
      buildUserEntry({
        itemId: userItemId,
        markdownText: `Request ${input.index}`,
        turnId,
      }),
      buildAssistantEntry({
        itemId: assistantItemId,
        markdownText: input.assistantText,
        turnId,
      }),
    ],
  };
  return {
    turn,
    turnId,
    turnKey: turnId,
    turnSearchKey: turnId,
    requests: [],
    isMostRecentTurn: input.isMostRecentTurn,
  };
}

function buildTurnEntries(texts: readonly string[]): VisibleConversationTurnEntry[] {
  return texts.map((assistantText, index) =>
    buildTurnEntry({
      assistantText,
      index: index + 1,
      isMostRecentTurn: index === texts.length - 1,
    }),
  );
}

function renderVirtualizedTurnList(input: {
  entries: LocalConversationVirtualizedTurnListEntry[];
  pendingQuestionTurnIds?: ReadonlySet<string>;
  withViewport?: boolean;
  historyRows?: readonly CodexHistoryRow[];
  initialScrollOffset?: number;
  initialLatestTurnRestoreState?: VirtualizedLatestTurnRestoreState;
  onLatestTurnRestoreStateChange?: (
    state: VirtualizedLatestTurnRestoreState | null,
    distanceFromBottomPx: number,
  ) => void;
  onRestoreStateChange?: (state: VirtualizedTurnListRestoreState | null) => void;
  onApiChange?: (api: LocalConversationVirtualizedTurnListApi | null) => void;
  onHistoryRetentionBoundaryChange?: (
    boundary: CodexHistoryViewportBoundary | null | undefined,
  ) => void;
}) {
  const list = (
    <LocalConversationVirtualizedTurnList
      entries={input.entries}
      pendingQuestionTurnIds={input.pendingQuestionTurnIds}
      historyRows={input.historyRows}
      conversationId="thread_1"
      threadCwd="/tmp/project"
      editableTurnIds={new Set()}
      canForkFromTurn={true}
      initialScrollOffset={input.initialScrollOffset}
      initialLatestTurnRestoreState={input.initialLatestTurnRestoreState}
      onLatestTurnRestoreStateChange={input.onLatestTurnRestoreStateChange}
      onRestoreStateChange={input.onRestoreStateChange}
      onApiChange={input.onApiChange}
      onHistoryRetentionBoundaryChange={input.onHistoryRetentionBoundaryChange}
      scrollElement={null}
    />
  );
  return render(
    <TooltipProvider>
      <EnsureLocalConversationThreadScrollController>
        {input.withViewport ? <MountedViewport>{list}</MountedViewport> : list}
      </EnsureLocalConversationThreadScrollController>
    </TooltipProvider>,
  );
}

describe("LocalConversationVirtualizedTurnList", () => {
  test("groups consecutive quiet beats and opens the targeted beat on message navigation", async () => {
    const entries = buildTurnEntries([
      "Checked first",
      "Checked second",
      "Needs an answer",
      "Checked fourth",
    ]);
    for (const [index, entry] of entries.entries()) {
      entry.turn.turnStartedAtMs = index + 1;
      entry.turn.items[0]!.heartbeatPrompt = true;
      entry.turn.items[1]!.heartbeatReply = {
        decision: "DONT_NOTIFY",
        body: entry.turn.items[1]!.markdownText!,
        message: `Result ${index + 1}`,
      };
    }
    installQueuedRequestAnimationFrame();
    installTurnBlockSizes({ turn_1: 28, turn_2: 28, turn_3: 160, turn_4: 28 });
    let api: LocalConversationVirtualizedTurnListApi | null = null;
    const view = renderVirtualizedTurnList({
      entries,
      pendingQuestionTurnIds: new Set(["turn_3"]),
      withViewport: true,
      onApiChange: (value) => {
        api = value;
      },
    });
    const group = view.getByRole("button", { name: /2 quiet checks.*Result 2/ });
    expect(group.getAttribute("aria-expanded")).toBe("false");
    expect(view.queryByText("Request 2")).toBeNull();
    expect(view.getByText("Needs an answer")).toBeTruthy();
    expect(view.getByRole("button", { name: /Result 4/ })).toBeTruthy();
    await act(async () => {
      fireEvent.click(group);
    });
    expect(view.getByRole("button", { name: /Result 1/ })).toBeTruthy();
    expect(view.queryByText("Request 2")).toBeNull();
    await act(async () => {
      fireEvent.click(group);
    });

    const currentApi = api as LocalConversationVirtualizedTurnListApi | null;
    if (!currentApi) throw new Error("missing virtualizer API");
    const request = new AbortController();
    let pending: Promise<void> | undefined;
    await act(async () => {
      pending = currentApi.scrollToKey(
        "turn_2",
        (element) => element.querySelector("[data-user-message-bubble]"),
        {
          signal: request.signal,
        },
      );
    });
    expect(view.getByText("Request 2")).toBeTruthy();
    expect(view.queryByText("Request 1")).toBeNull();
    await act(async () => {
      request.abort();
      await pending;
    });
  });

  test("keeps the rest of the chat readable around a message or Turn that cannot render", async () => {
    const failed = "This part of the chat couldn’t be shown";
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    broken.userMessage = "Request 1";
    broken.turnKey = "turn_2";
    const [first, second, third] = buildTurnEntries(["Answer 1", "Answer 2", "Answer 3"]);
    const list = (entry: VisibleConversationTurnEntry) => (
      <TooltipProvider>
        <EnsureLocalConversationThreadScrollController>
          <LocalConversationVirtualizedTurnList
            entries={[first!, entry, third!]}
            conversationId="thread_1"
            threadCwd="/tmp/project"
            editableTurnIds={new Set()}
            canForkFromTurn={true}
            scrollElement={null}
          />
        </EnsureLocalConversationThreadScrollController>
      </TooltipProvider>
    );
    const streaming = (): VisibleConversationTurnEntry => ({
      ...second!,
      turn: { ...second!.turn, status: "inProgress" },
    });
    const view = render(list(streaming()));
    expect(view.getAllByText(failed)).toHaveLength(2);
    for (const text of ["Answer 1", "Request 3", "Answer 3"])
      expect(view.getByText(text)).toBeTruthy();
    expect(view.queryByText("Answer 2")).toBeNull();

    // Content that streams in does not retry a failed Turn; the settled Turn does.
    broken.turnKey = null;
    const attempts = broken.turnAttempts;
    await act(async () => view.rerender(list(streaming())));
    expect(view.getAllByText(failed)).toHaveLength(2);
    expect(broken.turnAttempts).toBe(attempts);
    await act(async () => view.rerender(list({ ...second! })));
    expect(view.getByText("Answer 2")).toBeTruthy();

    broken.userMessage = null;
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Try again" }));
    });
    expect(view.getByText("Request 1")).toBeTruthy();
    expect(view.queryByText(failed)).toBeNull();
  });

  test("cancels pending navigation without waiting for a frame and releases viewer protection", async () => {
    installQueuedRequestAnimationFrame();
    installTurnBlockSizes({ turn_1: 300 });
    let api: LocalConversationVirtualizedTurnListApi | null = null;
    const boundaries: Array<CodexHistoryViewportBoundary | null | undefined> = [];
    const view = renderVirtualizedTurnList({
      entries: buildTurnEntries(["Answer"]),
      onApiChange: (value) => {
        api = value;
      },
      onHistoryRetentionBoundaryChange: (boundary) => boundaries.push(boundary),
    });
    const currentApi = api as LocalConversationVirtualizedTurnListApi | null;
    if (!currentApi) throw new Error("missing virtualizer API");
    const alreadyCancelled = new AbortController();
    alreadyCancelled.abort();
    await currentApi.scrollToKey("turn_1", undefined, { signal: alreadyCancelled.signal });
    const controller = new AbortController();
    await act(async () => {
      const pending = currentApi.scrollToKey("turn_1", undefined, { signal: controller.signal });
      controller.abort();
      await pending;
      await Promise.resolve();
    });
    expect(boundaries).toContain(null);
    view.unmount();
    expect(boundaries.at(-1)).toBeUndefined();
  });
  afterEach(() => {
    restoreBrowserGeometry();
    Object.assign(broken, { turnKey: null, userMessage: null, turnAttempts: 0 });
    vi.restoreAllMocks();
  });

  test.each([true, false])(
    "accepts native viewport measurements only while its rendered box is visible: %s",
    (visible) => {
      installQueuedRequestAnimationFrame();
      installTurnBlockSizes({ turn_1: 96 }, visible);
      let restored: VirtualizedTurnListRestoreState | null = null;
      const view = renderVirtualizedTurnList({
        entries: buildTurnEntries(["Measured answer"]),
        withViewport: true,
        onRestoreStateChange: (state) => {
          restored = state;
        },
      });
      view.unmount();
      const snapshot = restored as VirtualizedTurnListRestoreState | null;
      expect(snapshot?.turnHeightsByKey.turn_1).toBe(visible ? 96 : undefined);
    },
  );

  test("captures the complete running latest-turn restore state during layout cleanup", () => {
    installQueuedRequestAnimationFrame();
    installTurnBlockSizes({ turn_1: 480 });
    const entries = buildTurnEntries(["Working on the task."]);
    const latestEntry = entries[0];
    if (!latestEntry) throw new Error("expected latest entry");
    latestEntry.turn = {
      ...latestEntry.turn,
      status: "inProgress",
      firstTurnWorkItemStartedAtMs: 10,
      items: latestEntry.turn.items.map((item) =>
        item.kind === "assistantMessage" ? { ...item, assistantPhase: "commentary" } : item,
      ),
    };
    let captured: {
      state: VirtualizedLatestTurnRestoreState | null;
      distanceFromBottomPx: number;
    } | null = null;
    const view = renderVirtualizedTurnList({
      entries,
      initialScrollOffset: 120,
      initialLatestTurnRestoreState: {
        followMode: "prework_watch",
        isLatestTurnInProgress: true,
        latestTurnFollowContentHeightPx: 320,
        latestTurnHeightPx: 480,
        latestTurnPhase: "prework",
        turnKey: "turn_1",
      },
      onLatestTurnRestoreStateChange: (state, distanceFromBottomPx) => {
        captured = { state, distanceFromBottomPx };
      },
    });

    view.unmount();

    expect(captured).toEqual({
      distanceFromBottomPx: 0,
      state: {
        followMode: "prework_watch",
        isLatestTurnInProgress: true,
        latestTurnFollowContentHeightPx: 320,
        latestTurnHeightPx: 480,
        latestTurnPhase: "prework",
        turnKey: "turn_1",
      },
    });
  });

  test("keeps restore metadata on the committed turn when a later render suspends", async () => {
    installQueuedRequestAnimationFrame();
    installTurnBlockSizes({ turn_1: 480, turn_2: 480 });
    const initial = buildTurnEntry({
      assistantText: "Committed answer",
      index: 1,
      isMostRecentTurn: true,
    });
    initial.turn = {
      ...initial.turn,
      status: "inProgress",
      firstTurnWorkItemStartedAtMs: 10,
      items: initial.turn.items.map((item) =>
        item.kind === "assistantMessage" ? { ...item, assistantPhase: "commentary" } : item,
      ),
    };
    const pending = buildTurnEntry({
      assistantText: "Suspended answer",
      index: 2,
      isMostRecentTurn: true,
    });
    const forever = new Promise<never>(() => {});
    let attempted = false;
    function PendingSibling({ suspend }: { readonly suspend: boolean }) {
      if (!suspend) return null;
      attempted = true;
      throw forever;
    }
    let update: (() => void) | null = null;
    let captured: VirtualizedLatestTurnRestoreState | null = null;
    function Fixture() {
      const [suspend, setSuspend] = useState(false);
      useLayoutEffect(() => {
        update = () => setSuspend(true);
        return () => {
          update = null;
        };
      }, []);
      return (
        <Suspense fallback={<div>Loading pending render</div>}>
          <LocalConversationVirtualizedTurnList
            entries={[suspend ? pending : initial]}
            conversationId="thread_1"
            threadCwd="/tmp/project"
            editableTurnIds={new Set()}
            canForkFromTurn={true}
            initialLatestTurnRestoreState={{
              followMode: "prework_watch",
              isLatestTurnInProgress: true,
              latestTurnFollowContentHeightPx: 320,
              latestTurnHeightPx: 480,
              latestTurnPhase: "prework",
              turnKey: "turn_1",
            }}
            onLatestTurnRestoreStateChange={(state) => {
              captured = state;
            }}
            scrollElement={null}
          />
          <PendingSibling suspend={suspend} />
        </Suspense>
      );
    }
    const view = render(
      <TooltipProvider>
        <EnsureLocalConversationThreadScrollController>
          <Fixture />
        </EnsureLocalConversationThreadScrollController>
      </TooltipProvider>,
    );
    await act(async () => {
      if (!update) throw new Error("missing fixture control");
      startTransition(update);
      await Promise.resolve();
    });
    expect(attempted).toBe(true);
    expect(view.queryByText("Loading pending render")).toBeNull();
    expect(view.getByText("Committed answer")).toBeTruthy();
    view.unmount();
    expect(captured).toMatchObject({
      turnKey: "turn_1",
      isLatestTurnInProgress: true,
      latestTurnPhase: "prework",
    });
  });

  test("restores running native follow state when a realtime row remains at the list tail", () => {
    installQueuedRequestAnimationFrame();
    installTurnBlockSizes({ turn_1: 480, "realtime:closed": 80 });
    const native = buildTurnEntries(["Working on the task."])[0]!;
    native.turn = {
      ...native.turn,
      status: "inProgress",
      firstTurnWorkItemStartedAtMs: 10,
      items: native.turn.items.map((item) =>
        item.kind === "assistantMessage" ? { ...item, assistantPhase: "commentary" } : item,
      ),
    };
    let captured: VirtualizedLatestTurnRestoreState | null = null;
    const view = renderVirtualizedTurnList({
      entries: [
        native,
        {
          type: "realtime",
          itemId: "closed",
          itemType: "realtimeSessionClosed",
          turnKey: "realtime:closed",
          turnSearchKey: "realtime:closed",
          turnId: null,
        },
      ],
      initialScrollOffset: 120,
      initialLatestTurnRestoreState: {
        followMode: "prework_watch",
        isLatestTurnInProgress: true,
        latestTurnFollowContentHeightPx: 320,
        latestTurnHeightPx: 480,
        latestTurnPhase: "prework",
        turnKey: "turn_1",
      },
      onLatestTurnRestoreStateChange: (state) => {
        captured = state;
      },
    });
    view.unmount();
    expect(captured).toMatchObject({
      turnKey: "turn_1",
      isLatestTurnInProgress: true,
      latestTurnPhase: "prework",
      followMode: "prework_watch",
    });
  });
});
