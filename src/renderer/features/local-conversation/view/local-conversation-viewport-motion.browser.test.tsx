import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { useLayoutEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, type TestContext } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { NodexTooltipProvider } from "@/components/ui/tooltip";
import { createMaitaiStore, disposeMaitaiStore, MaitaiProvider } from "@/lib/maitai";
import { REDUCED_MOTION_STORAGE_KEY } from "@/lib/reduced-motion";
import { ReducedMotionProvider } from "@/lib/use-reduced-motion";
import type { CodexConversationItem } from "@/lib/types";
import type { VisibleConversationTurnEntry } from "../selectors";
import { LocalConversationTestQueryProvider } from "./local-conversation-test-query.test-fixtures";
import {
  EnsureLocalConversationThreadScrollController,
  getThreadScrollDistanceFromBottomPx,
  LocalConversationThreadScrollLayout,
  resolveNativeScrollTopForDistanceFromBottomPx,
  useLocalConversationThreadScrollController,
  type LocalConversationThreadScrollControllerValue,
} from "./local-conversation-thread-scroll-controller";
import { LocalConversationVirtualizedTurnList } from "./local-conversation-virtualized-turn-list";
import {
  normalizeThreadRestoreDistanceFromBottomPx,
  type LocalConversationThreadRestoreSnapshot,
} from "./local-conversation-thread-view-state";
import "../../../globals.css";

const originalApi = window.api;
beforeEach(() => {
  // Geometry runs real transcript components against an inert synthetic transport.
  window.api = {
    on: () => () => {},
    invoke: async (channel, ...args) =>
      channel === "persisted-atom:sync-request"
        ? { revision: 0, values: {} }
        : channel === "codex:app-server:request"
          ? { type: "result", result: undefined }
          : channel === "workspace-path-states"
            ? {
                states: (args[0] as { paths: string[] }).paths.map((path) => ({
                  path,
                  exists: true,
                  isGitSourcePath: null,
                })),
              }
            : undefined,
  };
});
afterEach(() => {
  window.api = originalApi;
});

function entry(index: number, pending = false): VisibleConversationTurnEntry {
  const turnId = `viewport-turn-${index}`;
  const user: CodexConversationItem = {
    threadId: "viewport-thread",
    turnId,
    itemId: `${turnId}:input`,
    // Native opening identity makes these messages eligible as reading anchors.
    rawItemId: `${turnId}:input`,
    rawItemType: "userMessage",
    type: "user_message",
    kind: "userMessage",
    semanticKind: "userMessage",
    role: "user",
    markdownText: `Viewport request ${index}`,
    createdAt: 1,
    updatedAt: 1,
  };
  const assistant: CodexConversationItem = {
    threadId: "viewport-thread",
    turnId,
    itemId: `${turnId}:answer`,
    type: "assistant_message",
    kind: "assistantMessage",
    semanticKind: "assistantMessage",
    role: "assistant",
    markdownText:
      `Viewport answer ${index}.\n\n` +
      "A bounded line of readable transcript content. ".repeat(12),
    createdAt: 2,
    updatedAt: 2,
  };
  return {
    turnKey: turnId,
    turnSearchKey: turnId,
    turnId,
    requests: [],
    isMostRecentTurn: true,
    turn: {
      threadId: "viewport-thread",
      turnId,
      status: pending ? "inProgress" : "completed",
      itemIds: pending ? [] : [assistant.itemId],
      items: pending ? [user] : [user, assistant],
    },
  };
}

function renderThread(
  initial: VisibleConversationTurnEntry[],
  reducedMotion: boolean,
  initialRestoreSnapshot?: LocalConversationThreadRestoreSnapshot,
  editing?: {
    onHistoryBoundary: (
      boundary:
        | import("../../../../shared/codex-history-policy").CodexHistoryViewportBoundary
        | null
        | undefined,
    ) => void;
  },
) {
  localStorage.setItem(REDUCED_MOTION_STORAGE_KEY, reducedMotion ? "on" : "off");
  const store = createMaitaiStore();
  let controller: LocalConversationThreadScrollControllerValue | null = null;
  function Thread({
    entries,
    footerHeight = 60,
  }: {
    readonly entries: VisibleConversationTurnEntry[];
    readonly footerHeight?: number;
  }) {
    const scroll = useLocalConversationThreadScrollController();
    useLayoutEffect(() => {
      controller = scroll;
    });
    return (
      <div style={{ width: 700, height: 600 }}>
        <LocalConversationThreadScrollLayout
          footer={<div style={{ height: footerHeight }} />}
          initialRestoreSnapshot={initialRestoreSnapshot}
        >
          <LocalConversationVirtualizedTurnList
            entries={entries.map((value, index) => ({
              ...value,
              isMostRecentTurn: index === entries.length - 1,
            }))}
            conversationId="viewport-thread"
            threadCwd={null}
            editableTurnIds={
              new Set(
                editing ? initial.flatMap((value) => (value.turnId ? [value.turnId] : [])) : [],
              )
            }
            onEditUserTurn={editing ? async () => {} : undefined}
            onHistoryRetentionBoundaryChange={editing?.onHistoryBoundary}
            canForkFromTurn={false}
            initialScrollOffset={normalizeThreadRestoreDistanceFromBottomPx(
              initialRestoreSnapshot?.distanceFromBottomPx ?? 0,
            )}
            initialLatestTurnRestoreState={initialRestoreSnapshot?.latestTurn}
            latestTurnSynchronousMeasurementKey={entries.at(-1)?.turnKey}
            scrollElement={scroll.scrollElement}
          />
        </LocalConversationThreadScrollLayout>
      </div>
    );
  }
  function Providers({ children }: { readonly children: ReactNode }) {
    return (
      <MaitaiProvider store={store}>
        <ReducedMotionProvider>
          <LocalConversationTestQueryProvider>
            <NodexTooltipProvider>
              <EnsureLocalConversationThreadScrollController>
                {children}
              </EnsureLocalConversationThreadScrollController>
            </NodexTooltipProvider>
          </LocalConversationTestQueryProvider>
        </ReducedMotionProvider>
      </MaitaiProvider>
    );
  }
  const view = render(
    <Providers>
      <Thread entries={initial} />
    </Providers>,
  );
  return {
    ...view,
    readController: () => {
      if (!controller) throw new Error("missing scroll controller");
      return controller;
    },
    update: (entries: VisibleConversationTurnEntry[], footerHeight = 60) =>
      view.rerender(
        <Providers>
          <Thread entries={entries} footerHeight={footerHeight} />
        </Providers>,
      ),
    dispose: () => {
      view.unmount();
      disposeMaitaiStore(store);
    },
  };
}

const settleFrames = async (count = 2) => {
  for (let index = 0; index < count; index += 1)
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
};

async function recordGeometry(
  context: TestContext,
  scenario: string,
  values: Record<string, number | undefined>,
) {
  Object.assign(context.task.meta, { viewportGeometry: { scenario, ...values } });
  await act(async () => {
    await context.annotate(scenario, "viewport geometry", {
      body: JSON.stringify({ scenario, ...values }),
      bodyEncoding: "utf-8",
      contentType: "application/json",
    });
    await settleFrames(3);
  });
}

describe("transcript viewport motion in Chromium", () => {
  test.each([0, 24])(
    "restores completed history at bottom when its saved distance is %spx",
    async (distanceFromBottomPx) => {
      const turns = Array.from({ length: 10 }, (_, index) => entry(index));
      const latest = turns.at(-1)!;
      const view = renderThread(turns, true, {
        distanceFromBottomPx,
        latestTurn: {
          followMode: "static",
          isLatestTurnInProgress: false,
          latestTurnFollowContentHeightPx: null,
          latestTurnHeightPx: null,
          latestTurnPhase: "idle",
          turnKey: latest.turnKey,
        },
        virtualizedTurnList: null,
      });
      try {
        await act(async () => {
          await settleFrames(8);
        });
        expect(view.readController().getScrollDistanceFromBottomPx()).toBeLessThanOrEqual(1);
        expect(view.readController().shouldFollowContentGrowth()).toBe(true);
        await act(async () => {
          view.update(
            turns.map((value) =>
              value === latest
                ? {
                    ...value,
                    turn: {
                      ...value.turn,
                      items: value.turn.items.map((item) =>
                        item.kind === "assistantMessage"
                          ? {
                              ...item,
                              markdownText:
                                item.markdownText + "\n\n" + "The report was expanded. ".repeat(50),
                            }
                          : item,
                      ),
                    },
                  }
                : value,
            ),
          );
          await settleFrames(8);
        });
        expect(view.readController().getScrollDistanceFromBottomPx()).toBeLessThanOrEqual(1);
      } finally {
        view.dispose();
      }
    },
  );
  test("a measured resize respects the physical viewport after programmatic departure from bottom", async (context) => {
    const turns = Array.from({ length: 10 }, (_, index) => entry(index));
    const view = renderThread(turns, true);
    const growLatest = (values: VisibleConversationTurnEntry[]) =>
      values.map((value, index) =>
        index === values.length - 1
          ? {
              ...value,
              turn: {
                ...value.turn,
                items: value.turn.items.map((item) =>
                  item.kind === "assistantMessage"
                    ? {
                        ...item,
                        markdownText:
                          item.markdownText +
                          "\n\n" +
                          "A newly measured paragraph changes the final reply height. ".repeat(12),
                      }
                    : item,
                ),
              },
            }
          : value,
      );
    try {
      await act(async () => {
        await settleFrames(6);
      });
      const scroll = view.readController().getScrollElement()!;
      await act(async () => {
        // A native navigation scroll does not manufacture a wheel/user intent.
        scroll.scrollTop = resolveNativeScrollTopForDistanceFromBottomPx(scroll, 300);
        fireEvent.scroll(scroll);
        await settleFrames(3);
      });
      expect(view.readController().getScrollMode()).toBe("stickToBottom");
      const clip = scroll.getBoundingClientRect();
      const anchor = [...view.container.querySelectorAll<HTMLElement>("[data-turn-key]")].find(
        (row) => {
          const rect = row.getBoundingClientRect();
          return rect.top > clip.top && rect.bottom < clip.bottom;
        },
      )!;
      expect(anchor).toBeDefined();
      const before = anchor.getBoundingClientRect().top;
      const latest = view.container.querySelector<HTMLElement>(
        '[data-turn-key="viewport-turn-9"]',
      )!;
      const beforeHeight = latest.getBoundingClientRect().height;
      const grown = growLatest(turns);
      await act(async () => {
        view.update(grown);
        await settleFrames(8);
      });
      const heightGrowth = latest.getBoundingClientRect().height - beforeHeight;
      expect(heightGrowth).toBeGreaterThan(40);
      expect(getThreadScrollDistanceFromBottomPx(scroll)).toBeGreaterThan(24);
      const anchorError = Math.abs(anchor.getBoundingClientRect().top - before);
      expect(anchorError).toBeLessThanOrEqual(1);
      await act(async () => {
        view.readController().jumpToBottom();
        await settleFrames(3);
        view.update(growLatest(grown));
        await settleFrames(8);
      });
      expect(getThreadScrollDistanceFromBottomPx(scroll)).toBeLessThanOrEqual(1);
      await recordGeometry(context, "measured physical bottom gate", {
        heightGrowth,
        anchorError,
        bottomDistanceAfterGrowth: getThreadScrollDistanceFromBottomPx(scroll),
      });
    } finally {
      view.dispose();
    }
  });
  test("resource expansion retains bottom follow and the current history anchor", async (context) => {
    const withResources = (index: number): VisibleConversationTurnEntry => {
      const value = entry(index);
      const items = value.turn.items.map((item) =>
        item.kind === "assistantMessage"
          ? {
              ...item,
              markdownText: `${item.markdownText}\n\n${Array.from({ length: 5 }, (_, number) => `[file](output-${number}.pdf)`).join(" ")}`,
            }
          : item,
      );
      return { ...value, turn: { ...value.turn, items } };
    };
    const bottomView = renderThread(
      Array.from({ length: 10 }, (_, index) => (index === 9 ? withResources(index) : entry(index))),
      true,
    );
    let heightGrowth = 0;
    let bottomTopDelta = 0;
    try {
      await bottomView.findByRole("button", { name: "Show 2 more" });
      await act(async () => {
        await settleFrames(6);
      });
      const row = bottomView.container.querySelector<HTMLElement>(
        '[data-turn-key="viewport-turn-9"]',
      )!;
      const before = row.getBoundingClientRect();
      await act(async () => {
        fireEvent.click(bottomView.getByRole("button", { name: "Show 2 more" }));
        await settleFrames(6);
      });
      const after = row.getBoundingClientRect();
      heightGrowth = after.height - before.height;
      bottomTopDelta = after.top - before.top;
      expect(heightGrowth).toBeGreaterThan(30);
      expect(
        Math.abs(bottomView.readController().getLastScrollDistanceFromBottomPx()),
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(bottomTopDelta + heightGrowth)).toBeLessThanOrEqual(1);
    } finally {
      bottomView.dispose();
    }
    const historyView = renderThread(
      Array.from({ length: 12 }, (_, index) => (index === 7 ? withResources(index) : entry(index))),
      true,
    );
    try {
      await act(async () => {
        await settleFrames(6);
        historyView.readController().holdViewport();
        historyView.readController().scrollToDistanceFromBottomPx(650, "instant");
        await settleFrames(6);
      });
      const button = await historyView.findByRole("button", { name: "Show 2 more" });
      const scroll = historyView.readController().getScrollElement()!;
      const anchor = [
        ...historyView.container.querySelectorAll<HTMLElement>("[data-turn-key]"),
      ].find((row) => {
        const rectangle = row.getBoundingClientRect();
        return (
          rectangle.top > scroll.getBoundingClientRect().top &&
          rectangle.bottom < scroll.getBoundingClientRect().bottom
        );
      })!;
      expect(anchor).toBeDefined();
      const before = anchor.getBoundingClientRect().top;
      await act(async () => {
        fireEvent.click(button);
        await settleFrames(6);
      });
      const anchorError = Math.abs(anchor.getBoundingClientRect().top - before);
      expect(anchorError).toBeLessThanOrEqual(1);
      await recordGeometry(context, "resource expansion", {
        heightGrowth,
        bottomTopDelta,
        historyAnchorError: anchorError,
      });
    } finally {
      historyView.dispose();
    }
  });
  test("releasing the reading anchor retains a fallback moved by intervening content growth", async (context) => {
    const turns = Array.from({ length: 12 }, (_, index) => entry(index));
    const view = renderThread(turns, true);
    try {
      await act(async () => {
        await settleFrames(6);
        view.readController().holdViewport();
        view.readController().scrollToDistanceFromBottomPx(610, "instant");
        await settleFrames(6);
      });
      const primary = view.container.querySelector<HTMLElement>(
        '[data-content-search-unit-key="viewport-turn-8:user:0"]',
      )!;
      const backup = () =>
        view.container.querySelector<HTMLElement>(
          '[data-content-search-unit-key="viewport-turn-9:user:0"]',
        )!;
      const primaryBefore = primary.getBoundingClientRect().top;
      const backupBefore = backup().getBoundingClientRect().top;
      const grown = turns.map((value) =>
        value.turnKey !== "viewport-turn-8"
          ? value
          : {
              ...value,
              turn: {
                ...value.turn,
                items: value.turn.items.map((item) =>
                  item.kind !== "assistantMessage"
                    ? item
                    : {
                        ...item,
                        markdownText: `${item.markdownText}\n\nAnother measured paragraph.`,
                      },
                ),
              },
            },
      );
      await act(async () => {
        view.update(grown);
        await settleFrames(6);
      });
      const primaryError = Math.abs(primary.getBoundingClientRect().top - primaryBefore);
      const backupAfterGrowth = backup().getBoundingClientRect().top;
      expect(primaryError).toBeLessThanOrEqual(1);
      expect(backupAfterGrowth - backupBefore).toBeGreaterThan(20);
      await act(async () => {
        view.update(grown.filter((value) => value.turnKey !== "viewport-turn-8"));
        await settleFrames(6);
      });
      const backupError = Math.abs(backup().getBoundingClientRect().top - backupAfterGrowth);
      expect(backupError).toBeLessThanOrEqual(1);
      await recordGeometry(context, "reading anchor release after content growth", {
        primaryError,
        fallbackGrowth: backupAfterGrowth - backupBefore,
        fallbackError: backupError,
      });
    } finally {
      view.dispose();
    }
  });
  test("a clamped history anchor uses its reachable position when earlier content returns", async (context) => {
    const turns = Array.from({ length: 12 }, (_, index) => entry(index));
    const view = renderThread(turns, true);
    try {
      await act(async () => {
        await settleFrames(6);
        view.readController().holdViewport();
        view.readController().scrollToDistanceFromBottomPx(650, "instant");
        await settleFrames(6);
      });
      const anchor = () =>
        view.container.querySelector<HTMLElement>(
          '[data-content-search-unit-key="viewport-turn-8:user:0"]',
        )!;
      await act(async () => {
        view.update(turns.slice(8));
        await settleFrames(6);
      });
      const clampedTop = anchor().getBoundingClientRect().top;
      const nativeTop = view.readController().getScrollElement()!.scrollTop;
      expect(nativeTop).toBe(0);
      await act(async () => {
        view.update(turns.slice(7));
        await settleFrames(6);
      });
      const anchorError = Math.abs(anchor().getBoundingClientRect().top - clampedTop);
      expect(anchorError).toBeLessThanOrEqual(1);
      await recordGeometry(context, "history anchor at the native scroll boundary", {
        clampedTop,
        anchorError,
      });
    } finally {
      view.dispose();
    }
  });
  test.each([false, true])(
    "sending from the bottom immediately follows the new turn and its reply (held: %s)",
    async (held) => {
      const turns = Array.from({ length: 10 }, (_, index) => entry(index));
      const view = renderThread(turns, false);
      try {
        await act(async () => settleFrames(4));
        const controller = view.readController();
        const viewport = controller.getScrollElement()!;
        const before = viewport.scrollTop;
        if (held) controller.holdViewport();
        const confirmed = entry(10, true);
        const clientUserMessageId = "bottom-send";
        const pending = {
          ...confirmed,
          turnId: null,
          turnKey: "bottom-send-pending",
          turn: { ...confirmed.turn, turnId: null, clientUserMessageId },
        };
        await act(async () => {
          const placement = controller.prepareLatestTurnSubmitPlacement();
          view.update([...turns, pending]);
          controller.finishLatestTurnSubmitPlacement(placement);
        });
        expect(viewport.scrollTop).toBeGreaterThan(before);
        expect(getThreadScrollDistanceFromBottomPx(viewport)).toBeLessThanOrEqual(0.5);
        const thinkingDistances: number[] = [];
        await act(async () => {
          await settleFrames(1);
          thinkingDistances.push(getThreadScrollDistanceFromBottomPx(viewport));
          view.update([
            ...turns,
            { ...confirmed, turn: { ...confirmed.turn, clientUserMessageId } },
          ]);
        });
        await act(async () => {
          await settleFrames(1);
          thinkingDistances.push(getThreadScrollDistanceFromBottomPx(viewport));
        });
        expect(thinkingDistances.every((distance) => distance <= 0.5)).toBe(true);
        const submittedTop = viewport.scrollTop;

        await act(async () => {
          view.update([...turns, entry(10)]);
          await settleFrames(6);
        });
        expect(viewport.scrollTop).toBeGreaterThan(submittedTop);
        expect(getThreadScrollDistanceFromBottomPx(viewport)).toBeLessThanOrEqual(1);
      } finally {
        view.dispose();
      }
    },
  );

  test("an opening message that fits stays at the top of the new conversation", async () => {
    const pending = entry(0, true);
    pending.turnId = null;
    pending.turn = { ...pending.turn, turnId: null, clientUserMessageId: "opening-message" };
    const view = renderThread([pending], false);
    try {
      await act(async () => settleFrames(4));
      const viewport = view.readController().getScrollElement()!;
      expect(viewport.scrollHeight).toBe(viewport.clientHeight);
      expect(viewport.scrollTop).toBe(0);
      expect(view.readController().shouldFollowContentGrowth()).toBe(false);
      const row = view.container.querySelector<HTMLElement>('[data-turn-key="viewport-turn-0"]')!;
      expect(row.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        viewport.getBoundingClientRect().top,
      );
    } finally {
      view.dispose();
    }
  });

  test("opening an already active conversation starts at the bottom", async () => {
    const turns = Array.from({ length: 10 }, (_, index) => entry(index, index === 9));
    const view = renderThread(turns, false);
    try {
      await act(async () => settleFrames(4));
      const controller = view.readController();
      expect(controller.getScrollElement()!.scrollTop).toBeGreaterThan(0);
      expect(controller.getScrollDistanceFromBottomPx()).toBeLessThanOrEqual(1);
      expect(controller.shouldFollowContentGrowth()).toBe(true);
    } finally {
      view.dispose();
    }
  });

  test.each([false, true])(
    "nearby send reveals the submitted turn immediately (tall: %s)",
    async (tall) => {
      const turns = Array.from({ length: 10 }, (_, index) => entry(index));
      const height = document.createElement("style");
      if (tall) {
        height.textContent = '[data-turn-key="viewport-turn-10"] { min-height: 900px }';
        document.head.append(height);
      }
      const view = renderThread(turns, false);
      try {
        await act(async () => settleFrames(4));
        const controller = view.readController();
        const viewport = controller.getScrollElement()!;
        await act(async () => {
          controller.scrollToDistanceFromBottomPx(180, "instant");
          await settleFrames();
        });
        const before = viewport.scrollTop;
        const submitted = entry(10, !tall);
        if (tall) submitted.turn.items[1]!.markdownText = "A long reply.\n\n".repeat(38);
        await act(async () => {
          const placement = controller.prepareLatestTurnSubmitPlacement();
          view.update([...turns, submitted]);
          controller.finishLatestTurnSubmitPlacement(placement);
        });
        const row = viewport.querySelector<HTMLElement>('[data-turn-key="viewport-turn-10"]')!;
        const visible = viewport.getBoundingClientRect();
        const padding = Number.parseFloat(
          viewport.style.getPropertyValue("--thread-scroll-padding-bottom"),
        );
        const rowBounds = row.getBoundingClientRect();
        expect(rowBounds.height > viewport.clientHeight).toBe(tall);
        const placedTop = viewport.scrollTop;
        expect(placedTop).toBeGreaterThan(before);
        expect(rowBounds.top).toBeGreaterThanOrEqual(visible.top - 1);
        if (tall) {
          expect(rowBounds.top).toBeLessThanOrEqual(visible.top + 1);
          expect(rowBounds.bottom).toBeGreaterThan(visible.bottom - padding);
        } else {
          expect(rowBounds.bottom).toBeLessThanOrEqual(visible.bottom - padding + 1);
        }
        await act(async () => settleFrames(5));
        expect(viewport.scrollTop).toBeCloseTo(placedTop, 0);
      } finally {
        height.remove();
        view.dispose();
      }
    },
  );

  test("a nearby submit follows when new prework first overflows the visible viewport", async () => {
    const turns = Array.from({ length: 10 }, (_, index) => entry(index));
    const view = renderThread(turns, true);
    const pending = entry(10, true);
    const withPrework = (text: string): VisibleConversationTurnEntry => ({
      ...pending,
      turn: {
        ...pending.turn,
        firstTurnWorkItemStartedAtMs: 10,
        items: [
          ...pending.turn.items,
          {
            ...entry(10).turn.items[1]!,
            assistantPhase: "commentary",
            markdownText: text,
          },
        ],
      },
    });
    try {
      await act(async () => settleFrames(4));
      const controller = view.readController();
      await act(async () => {
        controller.scrollToDistanceFromBottomPx(180, "instant");
        await settleFrames();
        const placement = controller.prepareLatestTurnSubmitPlacement();
        view.update([...turns, pending]);
        controller.finishLatestTurnSubmitPlacement(placement);
        await settleFrames(4);
      });
      expect(controller.shouldFollowContentGrowth()).toBe(false);
      const text = "Checking one part of the workspace.\n\n".repeat(17);
      await act(async () => {
        view.update([...turns, withPrework(text)]);
        await settleFrames(6);
      });
      expect(controller.shouldFollowContentGrowth()).toBe(true);
      expect(controller.getScrollDistanceFromBottomPx()).toBeLessThanOrEqual(1);
      await act(async () => {
        view.update([...turns, withPrework(text + "Still checking.\n\n".repeat(8))]);
        await settleFrames(6);
      });
      expect(controller.getScrollDistanceFromBottomPx()).toBeLessThanOrEqual(1);
    } finally {
      view.dispose();
    }
  });

  test.each(["peer append", "local send"])("%s keeps an older reading position", async (source) => {
    const turns = Array.from({ length: 10 }, (_, index) => entry(index));
    const view = renderThread(turns, true);
    try {
      await act(async () => settleFrames());
      const controller = view.readController();
      await act(async () => {
        controller.holdViewport();
        controller.scrollToDistanceFromBottomPx(400, "instant");
        await settleFrames();
      });
      const scroll = controller.getScrollElement()!;
      const before = scroll.scrollTop;
      const height = scroll.scrollHeight;
      await act(async () => {
        const placement =
          source === "local send" ? controller.prepareLatestTurnSubmitPlacement() : null;
        view.update([...turns, entry(10, true)]);
        if (placement) controller.finishLatestTurnSubmitPlacement(placement);
        await settleFrames();
      });
      expect(scroll.scrollHeight).toBeGreaterThan(height);
      expect(scroll.scrollTop).toBeCloseTo(before, 0);
    } finally {
      view.dispose();
    }
  });

  test("the canonical echo leaves another submission's placement pending", async () => {
    const turns = Array.from({ length: 10 }, (_, index) => entry(index));
    const view = renderThread(turns, false);
    try {
      await act(async () => settleFrames(4));
      const controller = view.readController();
      const viewport = controller.getScrollElement()!;
      const pending = entry(10, true);
      pending.turnId = null;
      pending.turnKey = "pending-message";
      pending.turn = { ...pending.turn, turnId: null, clientUserMessageId: "message-10" };
      await act(async () => {
        controller.scrollToDistanceFromBottomPx(160, "instant");
        const first = controller.prepareLatestTurnSubmitPlacement();
        view.update([...turns, pending]);
        controller.finishLatestTurnSubmitPlacement(first);
        await settleFrames(4);
      });
      const canonical = entry(10, true);
      canonical.turn = { ...canonical.turn, clientUserMessageId: "message-10" };
      const other = controller.prepareLatestTurnSubmitPlacement();
      const before = viewport.scrollTop;
      await act(async () => {
        view.update([...turns, canonical]);
        await settleFrames(4);
      });
      expect(viewport.scrollTop).toBeCloseTo(before, 0);
      expect(controller.consumePendingLatestTurnSubmitPlacement()).toBe(other);
      controller.finishLatestTurnSubmitPlacement(other);
    } finally {
      view.dispose();
    }
  });

  test.each(["wheel", "PageUp"] as const)(
    "%s interrupts a captured send and lets the reader scroll away",
    async (input) => {
      const turns = Array.from({ length: 10 }, (_, index) => entry(index));
      const view = renderThread(turns, false);
      try {
        await act(async () => settleFrames(4));
        const controller = view.readController();
        const viewport = controller.getScrollElement()!;
        const previousBottom = viewport.scrollTop;
        const placement = controller.prepareLatestTurnSubmitPlacement();
        await act(async () => {
          if (input === "wheel") {
            fireEvent.wheel(viewport, { deltaY: -120 });
            viewport.scrollBy({ top: -120, behavior: "smooth" });
          } else {
            viewport.focus({ preventScroll: true });
            await userEvent.keyboard("{PageUp}");
          }
          let stableFrames = 0;
          let previous = previousBottom;
          for (let frame = 0; frame < 90 && stableFrames < 4; frame += 1) {
            await settleFrames(1);
            const current = viewport.scrollTop;
            stableFrames =
              current < previousBottom - 100 && current === previous ? stableFrames + 1 : 0;
            previous = current;
          }
        });
        expect(viewport.scrollTop).toBeLessThan(previousBottom - 100);
        expect(controller.getPendingLatestTurnSubmitPlacement()).toBeNull();
        const held = viewport.scrollTop;
        await act(async () => {
          view.update([...turns, entry(10, true)]);
          controller.finishLatestTurnSubmitPlacement(placement);
          await settleFrames(6);
        });
        expect(viewport.scrollTop).toBeCloseTo(held, 0);
        expect(controller.shouldFollowContentGrowth()).toBe(false);
      } finally {
        view.dispose();
      }
    },
  );

  test("expanding completed tool work preserves an older visible anchor through every measured frame", async (context) => {
    const turns = Array.from({ length: 10 }, (_, index) => entry(index));
    const latest = turns.at(-2)!;
    const command: CodexConversationItem = {
      threadId: "viewport-thread",
      turnId: latest.turnId,
      itemId: "geometry-command",
      type: "command_execution",
      kind: "commandExecution",
      semanticKind: "exec",
      createdAt: 1_000,
      updatedAt: 3_000,
      status: "completed",
      command: "printf 'viewport output'",
      commandActions: [{ type: "unknown", command: "printf 'viewport output'" }],
      aggregatedOutput: "A measured command output line.\n".repeat(80),
      exitCode: 0,
      toolCall: { subtype: "command", toolName: "exec_command", args: {} },
    };
    latest.turn = {
      ...latest.turn,
      durationMs: 2_000,
      firstTurnWorkItemStartedAtMs: 1_000,
      completedAt: 3_000,
      items: [latest.turn.items[0]!, command, latest.turn.items[1]!],
      itemIds: [command.itemId, latest.turn.items[1]!.itemId],
    };
    const view = renderThread(turns, false);
    try {
      await act(async () => {
        await settleFrames(4);
        view.readController().holdViewport();
        view.readController().scrollToDistanceFromBottomPx(500, "instant");
        await settleFrames(3);
      });
      const scroll = view.readController().getScrollElement()!;
      const viewport = scroll.getBoundingClientRect();
      const anchor = [...view.container.querySelectorAll<HTMLElement>("[data-turn-key]")].find(
        (row) =>
          row.getBoundingClientRect().top > viewport.top &&
          row.getBoundingClientRect().bottom < viewport.bottom,
      )!;
      expect(anchor).toBeDefined();
      const before = anchor.getBoundingClientRect().top;
      const work = view.getByRole("button", { name: "Ran printf 'viewport output'" });
      const samples: number[] = [];
      await act(async () => {
        fireEvent.click(work);
        for (let index = 0; index < 25; index += 1) {
          await settleFrames(1);
          samples.push(anchor.getBoundingClientRect().top);
        }
      });
      expect(work.getAttribute("aria-expanded")).toBe("true");
      expect(Math.max(...samples.map((top) => Math.abs(top - before)))).toBeLessThanOrEqual(1);
      await recordGeometry(context, "tool expansion", {
        anchorBefore: before,
        sampledFrames: samples.length,
        maxAnchorError: Math.max(...samples.map((top) => Math.abs(top - before))),
      });
    } finally {
      view.dispose();
    }
  });
  test("composer resize preserves old content while its controls stay outside the scrolling content", async (context) => {
    const turns = Array.from({ length: 10 }, (_, index) => entry(index));
    const view = renderThread(turns, true);
    try {
      await act(async () => {
        await settleFrames(4);
        view.readController().holdViewport();
        view.readController().scrollToDistanceFromBottomPx(450, "instant");
        await settleFrames(3);
      });
      const scroll = view.readController().getScrollElement()!;
      const viewport = scroll.getBoundingClientRect();
      const anchor = [...view.container.querySelectorAll<HTMLElement>("[data-turn-key]")].find(
        (row) =>
          row.getBoundingClientRect().top > viewport.top &&
          row.getBoundingClientRect().bottom < viewport.bottom,
      )!;
      const before = anchor.getBoundingClientRect().top;
      const footer = view.container.querySelector<HTMLElement>("[data-thread-scroll-footer]")!;
      expect(scroll.contains(footer)).toBe(false);
      await act(async () => {
        view.update(turns, 180);
        await settleFrames(5);
      });
      expect(Math.abs(anchor.getBoundingClientRect().top - before)).toBeLessThanOrEqual(1);
      expect(
        Number.parseFloat(scroll.style.getPropertyValue("--thread-scroll-padding-bottom")),
      ).toBe(212);
      await recordGeometry(context, "composer resize", {
        anchorBefore: before,
        anchorAfter: anchor.getBoundingClientRect().top,
        footerPadding: Number.parseFloat(
          scroll.style.getPropertyValue("--thread-scroll-padding-bottom"),
        ),
      });
    } finally {
      view.dispose();
    }
  });
  test("a steering send reveals its own message inside the running turn", async () => {
    const active = entry(9);
    active.turn = { ...active.turn, status: "inProgress" };
    active.turn.items[1]!.markdownText = "Work before steering.\n\n".repeat(35);
    const turns = [...Array.from({ length: 9 }, (_, index) => entry(index)), active];
    const view = renderThread(turns, true);
    try {
      await act(async () => settleFrames(4));
      const controller = view.readController();
      const scroll = controller.getScrollElement()!;
      const steer: CodexConversationItem = {
        ...active.turn.items[0]!,
        itemId: "native-steer",
        rawItemId: "native-steer",
        rawItemType: "steeringUserMessage",
        type: "steeringUserMessage",
        markdownText: "A steering request in the same Turn",
        steeringStatus: "pending",
      };
      const trailing = {
        ...active.turn.items[1]!,
        itemId: "after-steering",
        markdownText: "Work after steering.\n\n".repeat(18),
      };
      const steered = {
        ...active,
        turn: {
          ...active.turn,
          items: [...active.turn.items, steer, trailing],
          itemIds: [...active.turn.itemIds, steer.itemId, trailing.itemId],
        },
      };
      await act(async () => {
        controller.scrollToDistanceFromBottomPx(290, "instant");
        await settleFrames();
      });
      const before = scroll.scrollTop;
      const placement = controller.prepareLatestTurnSubmitPlacement();
      await act(async () => {
        view.update([...turns.slice(0, -1), steered]);
        controller.finishLatestTurnSubmitPlacement(placement);
        await settleFrames(4);
      });
      const bounds = scroll.getBoundingClientRect();
      const padding = Number.parseFloat(
        scroll.style.getPropertyValue("--thread-scroll-padding-bottom"),
      );
      const message = view.getByText(steer.markdownText!);
      const rect = message.getBoundingClientRect();
      expect(
        scroll.scrollTop,
        JSON.stringify({
          before,
          after: scroll.scrollTop,
          steering: rect.toJSON(),
          viewport: bounds.toJSON(),
          padding,
          placement,
          pending: controller.getPendingLatestTurnSubmitPlacement() !== null,
          anchorKey: message
            .closest("[data-conversation-item-key]")
            ?.getAttribute("data-conversation-item-key"),
          turnKey: message.closest("[data-turn-key]")?.getAttribute("data-turn-key"),
        }),
      ).toBeGreaterThan(before);
      expect(rect.top).toBeGreaterThan(bounds.top);
      expect(rect.bottom).toBeLessThanOrEqual(bounds.bottom - padding + 1);
      expect(controller.getScrollDistanceFromBottomPx()).toBeGreaterThan(100);
    } finally {
      view.dispose();
    }
  });
});

test("an earlier message editor keeps its DOM, focus and selection outside the virtual window, then releases on cancel", async () => {
  let boundary:
    | import("../../../../shared/codex-history-policy").CodexHistoryViewportBoundary
    | null
    | undefined;
  const entries = Array.from({ length: 40 }, (_, index) => entry(index));
  const view = renderThread(entries, true, undefined, {
    onHistoryBoundary: (next) => {
      boundary = next;
    },
  });
  try {
    await waitFor(() => expect(view.readController().getScrollElement()?.clientHeight).toBe(600));
    await act(async () => {
      await settleFrames(10);
    });
    const viewport = view.readController().getScrollElement()!;
    const row = () =>
      view.container.querySelector<HTMLElement>('[data-turn-key="viewport-turn-0"]');
    expect(view.readController().getScrollDistanceFromBottomPx()).toBe(0);
    expect(row()).toBeNull();
    expect(view.container.querySelector('[data-turn-key="viewport-turn-39"]')).not.toBeNull();
    await act(async () => {
      view.readController().scrollToDistanceFromBottomPx(viewport.scrollHeight, "instant", "user");
      await settleFrames(8);
    });
    await waitFor(() => expect(row()).not.toBeNull());
    expect(view.container.querySelector('[data-turn-key="viewport-turn-39"]')).toBeNull();
    const edit = row()!.querySelector<HTMLButtonElement>('button[aria-label="Edit message"]')!;
    expect(edit).not.toBeNull();
    await act(async () => {
      fireEvent.click(edit);
      await settleFrames();
    });
    const editor = view.getByRole("textbox", { name: "Edit message" }) as HTMLTextAreaElement;
    await act(async () => {
      fireEvent.change(editor, { target: { value: "Edited request with a preserved selection" } });
      editor.setSelectionRange(7, 14, "backward");
      await settleFrames();
    });
    expect(document.activeElement).toBe(editor);
    await act(async () => {
      view.readController().scrollToDistanceFromBottomPx(0, "auto", "user");
      await settleFrames(8);
    });
    expect(editor.isConnected).toBe(true);
    expect(document.activeElement).toBe(editor);
    expect([editor.selectionStart, editor.selectionEnd, editor.selectionDirection]).toEqual([
      7,
      14,
      "backward",
    ]);
    expect(editor.value).toBe("Edited request with a preserved selection");
    expect(view.container.querySelectorAll("[data-turn-key]").length).toBeLessThan(12);
    await waitFor(() => expect(boundary?.oldestProtectedTurnId).toBe("viewport-turn-0"));
    await act(async () => {
      view.readController().scrollToDistanceFromBottomPx(viewport.scrollHeight, "auto", "user");
      await settleFrames(8);
    });
    expect(view.getByRole("textbox", { name: "Edit message" })).toBe(editor);
    expect([editor.selectionStart, editor.selectionEnd, editor.selectionDirection]).toEqual([
      7,
      14,
      "backward",
    ]);
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: /^Cancel$/ }));
      view.readController().scrollToDistanceFromBottomPx(0, "auto", "user");
      await settleFrames(8);
    });
    await waitFor(() => expect(row()).toBeNull());
    await waitFor(() => expect(boundary?.oldestProtectedTurnId).not.toBe("viewport-turn-0"));
  } finally {
    view.dispose();
  }
});

test("a history replacement can remove the entire rendered window", async () => {
  const entries = Array.from({ length: 40 }, (_, index) => entry(index));
  const view = renderThread(entries, true);
  try {
    await act(async () => {
      await settleFrames(8);
    });
    expect(view.container.querySelector('[data-turn-key="viewport-turn-39"]')).not.toBeNull();
    await act(async () => {
      view.update([]);
      await settleFrames(8);
    });
    expect(view.container.querySelectorAll("[data-turn-key]")).toHaveLength(0);
    expect(view.readController().getScrollDistanceFromBottomPx()).toBe(0);
  } finally {
    view.dispose();
  }
});
