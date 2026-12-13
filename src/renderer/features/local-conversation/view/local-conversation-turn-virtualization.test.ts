import { describe, expect, test } from "vite-plus/test";
import {
  buildPendingLatestTurnSubmitPlacement,
  buildVirtualizedTurnLayout,
  continueTurnRenderKeys,
  isRewindSurvivorLatestTurn,
  buildVirtualizedTurnListRestoreState,
  createThreadLatestTurnFollowState,
  resolveAnchorPreservedDistanceFromBottom,
  resolveBoundedRenderedRange,
  resolveInitialVirtualizedTurnViewportState,
  resolveMeasuredVisibleAnchorKey,
  resolveRenderedRangeForPendingScrollTarget,
  resolveRetainedContentRange,
  resolveTargetCenterDistanceFromBottom,
  resolveThreadLatestTurnFollowState,
  resolveThreadLatestTurnPhase,
  resolveTurnCenterDistanceFromBottom,
  resolveVirtualizedTurnViewportState,
  resolveVisibleTurnRangeFromBottomDistance,
  shouldFollowMeasuredTurnGrowth,
} from "./local-conversation-turn-virtualization";

function buildLayout(heightsPx: number[]) {
  return buildVirtualizedTurnLayout({
    entries: heightsPx.map((heightPx, index) => ({
      turnKey: `turn_${index + 1}`,
      estimatedHeightPx: heightPx,
    })),
    gapPx: 12,
  });
}

describe("history row retention", () => {
  test("retains resident content through a large prepend without anchoring to the unchanged gap", () => {
    const previousTurnKeys = ["gap", "a", "b", "c"];
    const layout = buildVirtualizedTurnLayout({
      entries: ["gap", "older-1", "older-2", "older-3", "a", "b", "c"].map((turnKey) => ({
        turnKey,
        type: turnKey === "gap" ? "gap" : "content",
        estimatedHeightPx: 100,
      })),
      gapPx: 12,
    });
    expect(
      resolveRetainedContentRange({
        previousTurnKeys,
        previousRange: { startIndex: 0, endIndex: 3 },
        layout,
      }),
    ).toEqual({ startIndex: 4, endIndex: 6 });
    expect(
      resolveRetainedContentRange({
        previousTurnKeys: layout.turnKeys,
        previousRange: { startIndex: 4, endIndex: 6 },
        layout,
      }),
    ).toBeNull();
  });
});

describe("measured content bottom following", () => {
  test("measurement follows only with current follow intent inside the physical bottom region", () => {
    expect(
      shouldFollowMeasuredTurnGrowth({
        shouldFollowContentGrowth: true,
        physicalDistanceFromBottomPx: 24,
      }),
    ).toBe(true);
    expect(
      shouldFollowMeasuredTurnGrowth({
        shouldFollowContentGrowth: true,
        physicalDistanceFromBottomPx: 24.001,
      }),
    ).toBe(false);
    expect(
      shouldFollowMeasuredTurnGrowth({
        shouldFollowContentGrowth: false,
        physicalDistanceFromBottomPx: 0,
      }),
    ).toBe(false);
  });
});

describe("Turn render identity", () => {
  test("keeps a mounted Turn through a Turn-key handoff and a late opening message", () => {
    const empty = new Map<string, string>();
    const outgoing = continueTurnRenderKeys(empty, [["turn:a"], ["turn:local", "opening:m1"]]);
    expect(continueTurnRenderKeys(outgoing, [["turn:a"], ["turn:local", "opening:m1"]])).toBe(
      outgoing,
    );
    // The outgoing Turn becomes canonical while an older page reveals the first Turn's opening.
    const handedOff = continueTurnRenderKeys(outgoing, [
      ["turn:a", "opening:m0"],
      ["turn:canonical", "opening:m1"],
    ]);
    expect(handedOff.get("turn:a")).toBe("turn:a");
    expect(handedOff.get("turn:canonical")).toBe("turn:local");
    // A later Turn that reuses a retired key still gets its own identity.
    const reused = continueTurnRenderKeys(handedOff, [
      ["turn:a", "opening:m0"],
      ["turn:canonical", "opening:m1"],
      ["turn:local"],
    ]);
    expect([
      ...new Set(["turn:a", "turn:canonical", "turn:local"].map((id) => reused.get(id))),
    ]).toEqual(["turn:a", "turn:local", "turn:local~1"]);
  });
});

describe("buildVirtualizedTurnLayout", () => {
  test("preserves measured zero, minimum height and per-row gaps with physical-pixel rounding", () => {
    const layout = buildVirtualizedTurnLayout({
      entries: [
        { turnKey: "empty", estimatedHeightPx: 200 },
        { turnKey: "second", estimatedHeightPx: 10.2, minHeightPx: 10.4, gapBeforePx: 4.2 },
        { turnKey: "gap", type: "gap", estimatedHeightPx: 3.3 },
      ],
      gapPx: 12,
      pixelScale: 1.6,
      measuredHeightsByKey: { empty: 0 },
      collapseEmptyRows: true,
    });
    expect(layout.heightsPx).toEqual([0, 10.625, 3.125]);
    expect(layout.gapsBeforePx).toEqual([0, 0, 11.875]);
    expect(layout.topOffsetsPx).toEqual([0, 0, 22.5]);
    expect(layout.totalHeightPx).toBe(25.625);
    expect(layout.gapKeys.has("gap")).toBe(true);
    expect(
      resolveVisibleTurnRangeFromBottomDistance({
        layout,
        distanceFromBottomPx: 0,
        viewportHeightPx: 100,
        overscanCount: 0,
      }),
    ).toEqual({ startIndex: 0, endIndex: 3 });
  });

  test("rounds height and gap to the same pixel grid across zoom and DPR", () => {
    for (const zoom of [0.8, 1, 1.25, 1.5])
      for (const ratio of [1, 2]) {
        const scale = zoom * ratio;
        const layout = buildVirtualizedTurnLayout({
          entries: [
            { turnKey: "one", estimatedHeightPx: 10.3 },
            { turnKey: "two", estimatedHeightPx: 11.3, gapBeforePx: 4.7 },
          ],
          gapPx: 12,
          pixelScale: scale,
        });
        expect(layout.heightsPx.map((value) => value * scale)).toEqual([
          Math.round(10.3 * scale),
          Math.round(11.3 * scale),
        ]);
        expect(layout.gapsBeforePx[1]! * scale).toBeCloseTo(Math.round(4.7 * scale));
        expect(layout.topOffsetsPx[1]).toBeCloseTo(layout.heightsPx[0]! + layout.gapsBeforePx[1]!);
      }
  });
  test("matches Codex spacer layout offsets, total height, and turn key index map", () => {
    const layout = buildLayout([100, 120, 80]);

    expect(layout.topOffsetsPx.join(",")).toBe("0,112,244");
    expect(layout.bottomOffsetsPx.join(",")).toBe("224,92,0");
    expect(layout.totalHeightPx).toBe(324);
    expect(layout.turnKeys.join(",")).toBe("turn_1,turn_2,turn_3");
    expect(layout.turnIndexByKey.get("turn_2")).toBe(1);
  });

  test("keeps a measured content anchor stable when an older page replaces the history gap", () => {
    const previousLayout = buildVirtualizedTurnLayout({
      entries: [
        { turnKey: "history-gap", estimatedHeightPx: 144 },
        { turnKey: "turn_2", estimatedHeightPx: 100 },
        { turnKey: "turn_3", estimatedHeightPx: 100 },
      ],
      gapPx: 12,
    });
    const nextLayout = buildVirtualizedTurnLayout({
      entries: [
        { turnKey: "turn_1", estimatedHeightPx: 100 },
        { turnKey: "turn_2", estimatedHeightPx: 100 },
        { turnKey: "turn_3", estimatedHeightPx: 100 },
      ],
      gapPx: 12,
    });

    expect(
      resolveAnchorPreservedDistanceFromBottom({
        anchorKey: "turn_2",
        distanceFromBottomPx: 112,
        previousLayout,
        nextLayout,
      }),
    ).toBe(112);
  });

  test("prefers measured heights over estimated heights", () => {
    const layout = buildVirtualizedTurnLayout({
      entries: [
        { turnKey: "turn_a", estimatedHeightPx: 100 },
        { turnKey: "turn_b", estimatedHeightPx: 120 },
      ],
      gapPx: 12,
      measuredHeightsByKey: { turn_a: 180 },
    });

    expect(layout.heightsPx.join(",")).toBe("180,120");
    expect(layout.bottomOffsetsPx.join(",")).toBe("132,0");
  });
});

describe("resolveVisibleTurnRangeFromBottomDistance", () => {
  test("returns visible turns from a bottom-origin viewport", () => {
    const layout = buildLayout([100, 120, 80, 90]);

    const range = resolveVisibleTurnRangeFromBottomDistance({
      distanceFromBottomPx: 0,
      layout,
      viewportHeightPx: 160,
      overscanCount: 1,
    });

    expect(`${range.startIndex}:${range.endIndex}`).toBe("1:4");
  });

  test("resolves older visible turns as distance from bottom increases", () => {
    const layout = buildLayout([100, 120, 80, 90]);

    const range = resolveVisibleTurnRangeFromBottomDistance({
      distanceFromBottomPx: 250,
      layout,
      viewportHeightPx: 100,
      overscanCount: 0,
    });

    expect(`${range.startIndex}:${range.endIndex}`).toBe("0:2");
  });
});

describe("virtualized viewport restore state", () => {
  test("restores the rendered window from an anchor key", () => {
    const layout = buildLayout([100, 120, 80, 90]);
    const state = resolveInitialVirtualizedTurnViewportState({
      distanceFromBottomPx: 0,
      initialRestoreState: {
        renderedWindow: { anchorKey: "turn_2", count: 2 },
        turnHeightsByKey: { turn_2: 120 },
      },
      layout,
      viewportHeightPx: 160,
    });

    expect(`${state.renderedRange.startIndex}:${state.renderedRange.endIndex}`).toBe("1:3");
  });

  test("keeps an existing rendered range when it already covers the next visible range", () => {
    const layout = buildLayout([100, 120, 80, 90]);
    const current = {
      distanceFromBottomPx: 0,
      renderedRange: { startIndex: 0, endIndex: 4 },
      turnKeys: layout.turnKeys,
      viewportHeightPx: 160,
    };
    const state = resolveVirtualizedTurnViewportState({
      current,
      distanceFromBottomPx: 0,
      layout,
      viewportHeightPx: 160,
    });

    expect(`${state.renderedRange.startIndex}:${state.renderedRange.endIndex}`).toBe("0:4");
  });

  test("mounts one row beyond the visible rows on each side", () => {
    const layout = buildLayout(Array.from({ length: 20 }, () => 100));
    const range = resolveBoundedRenderedRange({
      current: null,
      distanceFromBottomPx: 1_000,
      layout,
      viewportHeightPx: 300,
    });
    const visible = resolveVisibleTurnRangeFromBottomDistance({
      distanceFromBottomPx: 1_000,
      layout,
      overscanCount: 0,
      viewportHeightPx: 300,
    });
    expect(range).toEqual({
      startIndex: visible.startIndex - 1,
      endIndex: visible.endIndex + 1,
    });
  });

  test("keeps a wider mounted window only within one viewport of the visible rows", () => {
    const layout = buildLayout(Array.from({ length: 20 }, () => 100));
    const range = resolveBoundedRenderedRange({
      current: { startIndex: 0, endIndex: 20 },
      distanceFromBottomPx: 1_000,
      layout,
      viewportHeightPx: 300,
    });
    const pixels = resolveVisibleTurnRangeFromBottomDistance({
      distanceFromBottomPx: 700,
      layout,
      overscanCount: 0,
      viewportHeightPx: 900,
    });
    expect(range).toEqual(pixels);
    expect(range.endIndex - range.startIndex).toBeLessThan(12);
  });

  test("keeps the rows above a growing last row while following the bottom", () => {
    const before = buildLayout([...Array.from({ length: 8 }, () => 100), 200]);
    const mounted = resolveBoundedRenderedRange({
      current: null,
      distanceFromBottomPx: 0,
      layout: before,
      viewportHeightPx: 400,
    });
    const grown = buildLayout([...Array.from({ length: 8 }, () => 100), 380]);
    const following = resolveBoundedRenderedRange({
      current: mounted,
      distanceFromBottomPx: 0,
      layout: grown,
      viewportHeightPx: 400,
    });
    const fresh = resolveBoundedRenderedRange({
      current: null,
      distanceFromBottomPx: 0,
      layout: grown,
      viewportHeightPx: 400,
    });
    expect(fresh.startIndex).toBeGreaterThan(mounted.startIndex);
    expect(following).toEqual({ startIndex: mounted.startIndex, endIndex: grown.turnKeys.length });
  });

  test("serializes rendered window and measured heights for known keys", () => {
    const restoreState = buildVirtualizedTurnListRestoreState({
      measuredHeightsByKey: { turn_1: 100, turn_2: 120, missing: 999 },
      renderedRange: { startIndex: 1, endIndex: 3 },
      turnKeys: ["turn_1", "turn_2", "turn_3"],
    });

    expect(restoreState?.renderedWindow.anchorKey ?? "").toBe("turn_2");
    expect(restoreState?.renderedWindow.count ?? 0).toBe(2);
    expect(Object.keys(restoreState?.turnHeightsByKey ?? {}).join(",")).toBe("turn_1,turn_2");
  });

  test("preserves distance from bottom through layout changes by measured visible anchor", () => {
    const previousLayout = buildLayout([100, 120, 80]);
    const nextLayout = buildLayout([100, 200, 80]);
    const anchorKey = resolveMeasuredVisibleAnchorKey({
      distanceFromBottomPx: 100,
      layout: previousLayout,
      measuredHeightsByKey: { turn_2: 120 },
      nextLayout,
      viewportHeightPx: 180,
    });

    const distance = anchorKey
      ? resolveAnchorPreservedDistanceFromBottom({
          anchorKey,
          distanceFromBottomPx: 100,
          previousLayout,
          nextLayout,
        })
      : null;

    expect(anchorKey ?? "").toBe("turn_2");
    expect(distance).toBe(180);
  });
});

describe("measured visible anchor selection", () => {
  const threeRows = () =>
    buildVirtualizedTurnLayout({
      entries: ["older", "middle", "latest"].map((turnKey) => ({
        turnKey,
        estimatedHeightPx: 100,
      })),
      gapPx: 0,
    });

  test("uses the first top-contained row after a partially clipped older row", () => {
    const layout = threeRows();
    expect(
      resolveMeasuredVisibleAnchorKey({
        distanceFromBottomPx: 50,
        layout,
        nextLayout: layout,
        measuredHeightsByKey: { older: 100, middle: 100, latest: 100 },
        viewportHeightPx: 200,
      }),
    ).toBe("middle");
  });

  test("retains the first partial candidate when no top-contained row is measured", () => {
    const layout = threeRows();
    expect(
      resolveMeasuredVisibleAnchorKey({
        distanceFromBottomPx: 50,
        layout,
        nextLayout: layout,
        measuredHeightsByKey: { older: 100 },
        viewportHeightPx: 200,
      }),
    ).toBe("older");
  });

  test("excludes gaps and collapsed zero-height rows from the anchor", () => {
    const layout = buildVirtualizedTurnLayout({
      entries: [
        { turnKey: "gap", type: "gap", estimatedHeightPx: 120 },
        { turnKey: "empty", estimatedHeightPx: 0 },
        { turnKey: "content", estimatedHeightPx: 100 },
      ],
      measuredHeightsByKey: { gap: 120, empty: 0, content: 100 },
      gapPx: 0,
      collapseEmptyRows: true,
    });
    expect(
      resolveMeasuredVisibleAnchorKey({
        distanceFromBottomPx: 0,
        layout,
        nextLayout: layout,
        measuredHeightsByKey: { gap: 120, empty: 0, content: 100 },
        viewportHeightPx: 400,
      }),
    ).toBe("content");
  });

  test("ignores unmeasured rows and candidates removed from the next layout", () => {
    const layout = threeRows();
    const nextLayout = buildVirtualizedTurnLayout({
      entries: [{ turnKey: "latest", estimatedHeightPx: 100 }],
      gapPx: 0,
    });
    expect(
      resolveMeasuredVisibleAnchorKey({
        distanceFromBottomPx: 50,
        layout,
        nextLayout,
        measuredHeightsByKey: { older: 100, latest: 100 },
        viewportHeightPx: 200,
      }),
    ).toBe("latest");
  });

  test("empty space below the list reduces its visible anchor region", () => {
    const layout = threeRows();
    expect(
      resolveMeasuredVisibleAnchorKey({
        distanceFromBottomPx: -80,
        layout,
        nextLayout: layout,
        measuredHeightsByKey: { older: 100 },
        viewportHeightPx: 220,
      }),
    ).toBeNull();
  });

  test.each([
    { distanceFromBottomPx: 100, viewportHeightPx: 0 },
    { distanceFromBottomPx: -120, viewportHeightPx: 100 },
    { distanceFromBottomPx: 1_000, viewportHeightPx: 100 },
  ])("requires a strict content overlap at $distanceFromBottomPx/$viewportHeightPx", (position) => {
    const layout = threeRows();
    expect(
      resolveMeasuredVisibleAnchorKey({
        ...position,
        layout,
        nextLayout: layout,
        measuredHeightsByKey: { older: 100, middle: 100, latest: 100 },
      }),
    ).toBeNull();
  });
});

describe("turn reveal distances", () => {
  test("centers a turn using bottom-origin distance", () => {
    const layout = buildLayout([100, 120, 80]);

    expect(
      resolveTurnCenterDistanceFromBottom({
        layout,
        turnIndex: 0,
        viewportHeightPx: 200,
      }),
    ).toBe(174);
    expect(
      resolveTurnCenterDistanceFromBottom({
        layout,
        turnKey: "turn_3",
        viewportHeightPx: 200,
      }),
    ).toBe(0);
  });

  test("centers a target inside a turn and normalizes rect deltas by window zoom", () => {
    const layout = buildLayout([100, 120, 80]);

    expect(
      resolveTargetCenterDistanceFromBottom({
        layout,
        targetHeightPx: 40,
        targetTopWithinTurnPx: 40,
        turnIndex: 0,
        viewportHeightPx: 200,
        windowZoom: 2,
      }),
    ).toBe(194);
  });

  test("uses pending target to render the target turn range before DOM reveal", () => {
    const layout = buildLayout([100, 120, 80, 90, 70]);
    const range = resolveRenderedRangeForPendingScrollTarget({
      currentRange: { startIndex: 3, endIndex: 5 },
      layout,
      overscanCount: 1,
      pendingTurnKey: "turn_1",
      viewportHeightPx: 160,
    });

    expect(`${range.startIndex}:${range.endIndex}`).toBe("0:3");
  });
});

describe("latest turn follow helpers", () => {
  test("derives latest turn phase from in-progress turn items", () => {
    expect(
      resolveThreadLatestTurnPhase({
        status: "inProgress",
        firstTurnWorkItemStartedAtMs: 1,
        finalAssistantStartedAtMs: null,
        items: [],
      }),
    ).toBe("prework");
    expect(
      resolveThreadLatestTurnPhase({
        status: "inProgress",
        firstTurnWorkItemStartedAtMs: 1,
        finalAssistantStartedAtMs: 2,
        items: [{ type: "assistantMessage", assistantPhase: "final_answer" }],
      }),
    ).toBe("final_answer");
    expect(
      resolveThreadLatestTurnPhase({
        status: "completed",
        items: [{ type: "assistantMessage", assistantPhase: "final_answer" }],
      }),
    ).toBe("idle");
  });

  test("follows overflowing prework through the final answer until the reader leaves the bottom region", () => {
    let state = resolveThreadLatestTurnFollowState(createThreadLatestTurnFollowState(), {
      type: "latest_turn_phase_changed",
      previousLatestTurnPhase: "idle",
      latestTurnPhase: "prework",
    });
    expect(state.followMode).toBe("prework_watch");
    expect(
      resolveThreadLatestTurnFollowState(state, {
        type: "latest_turn_follow_content_changed",
        latestTurnPhase: "prework",
        followContentOverflowPx: 0,
        heightDeltaPx: 0,
      }),
    ).toBe(state);
    expect(
      resolveThreadLatestTurnFollowState(state, {
        type: "latest_turn_follow_content_changed",
        latestTurnPhase: "prework",
        followContentOverflowPx: 11,
        heightDeltaPx: 10,
      }),
    ).toBe(state);
    state = resolveThreadLatestTurnFollowState(state, {
      type: "latest_turn_follow_content_changed",
      latestTurnPhase: "prework",
      followContentOverflowPx: 10,
      heightDeltaPx: 10,
    });
    expect(state.followMode).toBe("prework_follow");
    state = resolveThreadLatestTurnFollowState(state, {
      type: "latest_turn_phase_changed",
      previousLatestTurnPhase: "prework",
      latestTurnPhase: "final_answer",
    });
    expect(state.followMode).toBe("user_follow");
    state = resolveThreadLatestTurnFollowState(state, {
      type: "scroll_distance_changed",
      distanceFromBottomPx: 40,
      latestTurnPhase: "final_answer",
    });
    expect(state.followMode).toBe("static");
  });

  test("retains the response follow mode inside the 24px bottom region", () => {
    const prework = createThreadLatestTurnFollowState({ followMode: "prework_follow" });
    const answer = createThreadLatestTurnFollowState({ followMode: "user_follow" });
    for (const distanceFromBottomPx of [0, 0.125, 24]) {
      expect(
        resolveThreadLatestTurnFollowState(prework, {
          type: "scroll_distance_changed",
          distanceFromBottomPx,
          latestTurnPhase: "prework",
        }),
      ).toBe(prework);
      expect(
        resolveThreadLatestTurnFollowState(answer, {
          type: "scroll_distance_changed",
          distanceFromBottomPx,
          latestTurnPhase: "final_answer",
        }),
      ).toBe(answer);
    }
  });

  test.each([
    ["prework_follow", "prework", "prework_watch"],
    ["user_follow", "prework", "prework_watch"],
    ["user_follow", "final_answer", "static"],
    ["user_follow", "idle", "static"],
  ] as const)(
    "leaving the bottom region changes %s during %s to %s",
    (followMode, latestTurnPhase, expected) => {
      const state = resolveThreadLatestTurnFollowState(
        createThreadLatestTurnFollowState({ followMode }),
        { type: "scroll_distance_changed", distanceFromBottomPx: 24.001, latestTurnPhase },
      );
      expect(state.followMode).toBe(expected);
    },
  );

  test("an explicit hold stays static for the current response and watches the next work phase", () => {
    const held = resolveThreadLatestTurnFollowState(
      createThreadLatestTurnFollowState({ followMode: "user_follow" }),
      { type: "hold_viewport" },
    );
    expect(held.followMode).toBe("static");
    expect(
      resolveThreadLatestTurnFollowState(held, {
        type: "latest_turn_follow_content_changed",
        latestTurnPhase: "prework",
        followContentOverflowPx: 100,
        heightDeltaPx: 100,
      }),
    ).toBe(held);
    expect(
      resolveThreadLatestTurnFollowState(held, {
        type: "latest_turn_phase_changed",
        previousLatestTurnPhase: "prework",
        latestTurnPhase: "final_answer",
      }),
    ).toBe(held);
    const nextWork = resolveThreadLatestTurnFollowState(held, {
      type: "latest_turn_phase_changed",
      previousLatestTurnPhase: "idle",
      latestTurnPhase: "prework",
    });
    expect(nextWork.followMode).toBe("prework_watch");
  });

  test.each(["latest_turn_placed", "latest_turn_removed"] as const)(
    "%s resets response following before the next work phase",
    (type) => {
      let state = resolveThreadLatestTurnFollowState(
        createThreadLatestTurnFollowState({ followMode: "user_follow" }),
        { type },
      );
      expect(state.followMode).toBe("static");
      state = resolveThreadLatestTurnFollowState(state, {
        type: "latest_turn_phase_changed",
        previousLatestTurnPhase: "idle",
        latestTurnPhase: "prework",
      });
      expect(state.followMode).toBe("prework_watch");
      state = resolveThreadLatestTurnFollowState(state, {
        type: "latest_turn_follow_content_changed",
        latestTurnPhase: "prework",
        followContentOverflowPx: 100,
        heightDeltaPx: 100,
      });
      expect(state.followMode).toBe("prework_follow");
    },
  );

  test.each([
    [2, true, true],
    [2.1, false, true],
    [300, false, true],
    [301, false, false],
  ])(
    "captures a submission %dpx from the bottom",
    (distanceFromBottomPx, followFromBottom, shouldPlaceLatestTurn) => {
      expect(
        buildPendingLatestTurnSubmitPlacement({
          distanceFromBottomPx,
          shouldFollowContentGrowth: true,
          scrollHeightPx: 8_000,
        }),
      ).toEqual({
        distanceFromBottomPx,
        followFromBottom,
        scrollHeightPx: 8_000,
        shouldPlaceLatestTurn,
      });
    },
  );

  test("seeds an opening submission for reveal and respects held follow intent", () => {
    const position = { distanceFromBottomPx: 0, shouldFollowContentGrowth: true };
    expect(
      buildPendingLatestTurnSubmitPlacement({ ...position, scrollHeightPx: null }),
    ).toMatchObject({ followFromBottom: false, shouldPlaceLatestTurn: true });
    expect(
      buildPendingLatestTurnSubmitPlacement({
        ...position,
        shouldFollowContentGrowth: false,
        scrollHeightPx: 800,
      }),
    ).toMatchObject({ followFromBottom: false, shouldPlaceLatestTurn: true });
  });

  test("an edit places its rebuilt Turn even when submitted while reading history", () => {
    const reading = {
      distanceFromBottomPx: 4_000,
      shouldFollowContentGrowth: false,
      scrollHeightPx: 9_000,
    };
    expect(buildPendingLatestTurnSubmitPlacement(reading).shouldPlaceLatestTurn).toBe(false);
    expect(
      buildPendingLatestTurnSubmitPlacement({ ...reading, placeLatestTurn: true })
        .shouldPlaceLatestTurn,
    ).toBe(true);
  });

  test("an edit's placement waits past the Turn its rewind leaves latest", () => {
    const previousTurnKeys = new Set(["first", "second", "third"]);
    expect(
      isRewindSurvivorLatestTurn({
        latestTurnKey: "first",
        previousLatestTurnKey: "third",
        previousTurnKeys,
      }),
    ).toBe(true);
    // The rebuilt Turn and a steer on the same latest Turn both keep the placement.
    expect(
      isRewindSurvivorLatestTurn({
        latestTurnKey: "rebuilt",
        previousLatestTurnKey: "first",
        previousTurnKeys,
      }),
    ).toBe(false);
    expect(
      isRewindSurvivorLatestTurn({
        latestTurnKey: "third",
        previousLatestTurnKey: "third",
        previousTurnKeys,
      }),
    ).toBe(false);
  });

  test("keeps explicit user follow through prework and idle, and holds it on interaction", () => {
    const state = resolveThreadLatestTurnFollowState(createThreadLatestTurnFollowState(), {
      type: "scroll_to_bottom",
    });
    expect(state.followMode).toBe("user_follow");
    expect(
      resolveThreadLatestTurnFollowState(state, {
        type: "latest_turn_phase_changed",
        previousLatestTurnPhase: "idle",
        latestTurnPhase: "prework",
      }),
    ).toBe(state);
    expect(
      resolveThreadLatestTurnFollowState(state, {
        type: "latest_turn_phase_changed",
        previousLatestTurnPhase: "prework",
        latestTurnPhase: "idle",
      }),
    ).toBe(state);
    expect(resolveThreadLatestTurnFollowState(state, { type: "hold_viewport" }).followMode).toBe(
      "static",
    );
  });
});
