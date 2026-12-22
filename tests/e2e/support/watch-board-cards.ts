import type { Page } from "@playwright/test";

export interface BoardCardFrame {
  /** Whether a drop had happened by this frame. */
  readonly dropped: boolean;
  /** Whether the Board is still the element the watch began with. */
  readonly sameBoard: boolean;
  /** Titles of the cards that stand in for Pages Core has not confirmed yet. */
  readonly predictedTitles: readonly string[];
  /** The watched cards in Board order. */
  readonly cards: ReadonlyArray<{
    readonly pageId: string;
    readonly columnId: string | null;
    /** Whether the card is still the element it first appeared as. */
    readonly sameElement: boolean;
    readonly opacity: string;
  }>;
}

/**
 * Records every distinct frame in which the given Board cards are painted, so a gesture is judged
 * by all a person saw rather than by where it settled. Call the result to stop and read the frames.
 */
export const watchBoardCards = async (
  page: Page,
  pageIds: readonly string[],
): Promise<() => Promise<readonly BoardCardFrame[]>> => {
  const watch = await page.evaluateHandle((watchedIds) => {
    const boardSelector = '[data-database-board-scroll="true"]';
    const board = document.querySelector(boardSelector);
    if (!board) throw new Error("No Board to watch");
    const elements = new Map<string, Element>();
    const frames: BoardCardFrame[] = [];
    let dropped = false;
    let last = "";
    let request = 0;
    document.addEventListener("drop", () => (dropped = true), { capture: true, once: true });
    const sample = () => {
      const shownBoard = document.querySelector(boardSelector);
      // Only the Board's own cards: a drag also paints a copy of its card outside the Board.
      const cards = [
        ...(shownBoard?.querySelectorAll<HTMLElement>("[data-board-uuid-v7]") ?? []),
      ].flatMap((card) => {
        const pageId = card.dataset.boardUuidV7;
        if (!pageId || !watchedIds.includes(pageId)) return [];
        if (!elements.has(pageId)) elements.set(pageId, card);
        const column = card.closest<HTMLElement>("[data-board-column-root]");
        return {
          pageId,
          columnId: column?.dataset.boardColumnId ?? null,
          sameElement: elements.get(pageId) === card,
          opacity: getComputedStyle(card).opacity,
        };
      });
      const frame: BoardCardFrame = {
        dropped,
        sameBoard: shownBoard === board,
        predictedTitles: [...document.querySelectorAll("[data-predicted-page]")].map(
          (card) => card.textContent?.trim() ?? "",
        ),
        cards,
      };
      const next = JSON.stringify(frame);
      if (next !== last) frames.push(frame);
      last = next;
      request = requestAnimationFrame(sample);
    };
    sample();
    return { frames, stop: () => cancelAnimationFrame(request) };
  }, pageIds);
  return async () => {
    const frames = await watch.evaluate((state) => {
      state.stop();
      return state.frames;
    });
    await watch.dispose();
    return frames;
  };
};
