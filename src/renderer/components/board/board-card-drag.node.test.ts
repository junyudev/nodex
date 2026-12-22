import { describe, expect, test } from "vite-plus/test";
import type { BoardSummary } from "@/lib/types";
import { plainTextToPortableRichText } from "../../../shared/block-documents/portable-rich-text";
import { resolveDropIndicatorPlacement } from "./drop-indicator-placement";
import { computeNativeDropIndex, computeNativeDropIndexFromSurface } from "./native-drop-index";
import { emptyCardSelection } from "./card-selection";
import { buildBoardCardDragData } from "./pragmatic-drag-data";

describe("resolveDropIndicatorPlacement", () => {
  const cards = [{ id: "a" }, { id: "b" }, { id: "c" }];

  test("renders before the first remaining card instead of the dragged source ghost", () => {
    const placement = resolveDropIndicatorPlacement(cards, new Set(["a"]), 0);

    expect(placement.beforePageId).toBe("b");
    expect(placement.atEnd).toBe(false);
  });

  test("renders before the matching remaining card in an unfiltered list", () => {
    const placement = resolveDropIndicatorPlacement(cards, new Set<string>(), 1);

    expect(placement.beforePageId).toBe("b");
    expect(placement.atEnd).toBe(false);
  });

  test("renders at the end when the indicator targets the final slot", () => {
    const placement = resolveDropIndicatorPlacement(cards, new Set(["a"]), 2);

    expect(placement.beforePageId).toBe(null);
    expect(placement.atEnd).toBe(true);
  });
});

describe("native drop index", () => {
  test("returns 0 for empty columns", () => {
    expect(computeNativeDropIndex([], 100)).toBe(0);
  });

  test("returns top insertion index when pointer is above first midpoint", () => {
    const index = computeNativeDropIndex(
      [
        { top: 100, bottom: 140 },
        { top: 150, bottom: 190 },
      ],
      110,
    );
    expect(index).toBe(0);
  });

  test("returns middle insertion index when pointer is between midpoints", () => {
    const index = computeNativeDropIndex(
      [
        { top: 100, bottom: 140 },
        { top: 150, bottom: 190 },
      ],
      160,
    );
    expect(index).toBe(1);
  });

  test("returns the next insertion index when the pointer is in the visual gap between cards", () => {
    const index = computeNativeDropIndex(
      [
        { top: 100, bottom: 140 },
        { top: 150, bottom: 190 },
      ],
      145,
    );
    expect(index).toBe(1);
  });

  test("returns end insertion index when pointer is below all cards", () => {
    const index = computeNativeDropIndex(
      [
        { top: 100, bottom: 140 },
        { top: 150, bottom: 190 },
      ],
      220,
    );
    expect(index).toBe(2);
  });

  test("reads card rects from DOM surface", () => {
    const cardA = {
      getBoundingClientRect: () => ({ top: 100, bottom: 140 }),
    } as unknown as HTMLElement;
    const cardB = {
      getBoundingClientRect: () => ({ top: 150, bottom: 190 }),
    } as unknown as HTMLElement;
    const surface = {
      querySelectorAll: () => [cardA, cardB],
    } as unknown as HTMLElement;

    expect(computeNativeDropIndexFromSurface(surface, 169)).toBe(1);
  });

  test("ignores dragged cards that remain rendered in the source column", () => {
    const cardA = {
      dataset: { boardUuidV7: "a" },
      getBoundingClientRect: () => ({ top: 100, bottom: 140 }),
    } as unknown as HTMLElement;
    const cardB = {
      dataset: { boardUuidV7: "b" },
      getBoundingClientRect: () => ({ top: 150, bottom: 190 }),
    } as unknown as HTMLElement;
    const surface = {
      querySelectorAll: () => [cardA, cardB],
    } as unknown as HTMLElement;

    expect(
      computeNativeDropIndexFromSurface(surface, 160, {
        ignoredPageIds: new Set(["a"]),
      }),
    ).toBe(0);
  });
});

describe("pragmatic drag data", () => {
  const board: BoardSummary = {
    columns: [
      {
        id: "doing",
        name: "Doing",
        cards: [
          {
            id: "card-1",
            pageKey: null,
            status: "doing",
            archived: false,
            title: "Task",
            richTitle: plainTextToPortableRichText("Task"),
            descriptionPreview: "Persisted body",
            descriptionLength: "Persisted body".length,
            hasDescription: true,
            priority: "p2-medium",
            tags: [],
            created: new Date("2026-03-01T00:00:00.000Z"),
            order: 0,
          },
          {
            id: "card-2",
            pageKey: null,
            status: "doing",
            archived: false,
            title: "Peer",
            richTitle: plainTextToPortableRichText("Peer"),
            descriptionPreview: "Peer body",
            descriptionLength: "Peer body".length,
            hasDescription: true,
            priority: "p2-medium",
            tags: [],
            created: new Date("2026-03-01T00:00:00.000Z"),
            order: 1,
          },
        ],
      },
    ],
  };

  describe("pragmatic drag data", () => {
    test("uses the summary card snapshot for drag payload construction", () => {
      const result = buildBoardCardDragData({
        board,
        selection: emptyCardSelection(),
        instanceId: Symbol("test-instance"),
        projectId: "default",
        databaseBlockId: "database-default",
        dataSourceId: "source-default",
        storeEpoch: "epoch-default",
        activePage: board.columns[0]!.cards[0]!,
        columnId: "doing",
      });

      expect(result.sourcePage.descriptionPreview).toBe("Persisted body");
      expect(result.dragItems[0]?.card.descriptionPreview).toBe("Persisted body");
    });
  });
});
