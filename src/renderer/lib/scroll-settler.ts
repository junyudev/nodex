/** How long a list may take to load the rows a move is headed for. */
const SETTLE_MS = 2_000;

/** Gestures that mean the reader is choosing a position, so a move in progress must let go. */
const READER_GESTURES = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/** A row this many of its own heights away is a step along the list. Farther is another place. */
const STEP_ROWS = 3;

export interface ScrollSettler {
  /** Returns to a position the reader left. */
  readonly restore: (top: number) => void;
  /**
   * Brings a row into view: by the smallest move when it is a few rows away, and to the middle,
   * among its neighbours, when it is farther. `find` may answer null until the row mounts.
   * `onSettled` runs once, when the row is in view or the reveal ends without it.
   */
  readonly reveal: (find: () => HTMLElement | null, onSettled: (inView: boolean) => void) => void;
  /** Forgets the row, without giving up a position still being returned to. */
  readonly stopRevealing: () => void;
  /** Continues the move after the content changed. */
  readonly advance: () => void;
  /** Whether the scroller rests short of the position it is returning to. */
  readonly isShort: () => boolean;
  readonly dispose: () => void;
}

const readPadding = (value: string): number => Number.parseFloat(value) || 0;

/** Where to scroll from `from` so `row` clears the scroller's own scroll padding. */
function scrollTopShowing(element: HTMLElement, row: HTMLElement, from: number): number {
  const style = getComputedStyle(element);
  const area = element.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  const offset = element.scrollTop - area.top;
  const highest = box.top + offset - readPadding(style.scrollPaddingTop);
  const lowest =
    box.bottom + offset + readPadding(style.scrollPaddingBottom) - element.clientHeight;
  const nearest = Math.min(highest, Math.max(lowest, from));
  const top = Math.abs(nearest - from) > STEP_ROWS * box.height ? (highest + lowest) / 2 : nearest;
  return Math.max(0, top);
}

/**
 * Moves a scroller whose content may still be arriving. It goes as far as the content allows and
 * follows it from there. The move ends when it arrives, the reader takes over, or time runs out,
 * so rows that load later never move a list someone is reading. A revealed row is held in view
 * for the same time, because rows loading above it would push it out again.
 */
export function createScrollSettler(element: HTMLElement): ScrollSettler {
  const listeners = new AbortController();
  let target: number | null = null;
  let find: (() => HTMLElement | null) | null = null;
  let settled: ((inView: boolean) => void) | null = null;
  let applied = element.scrollTop;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const settle = (inView: boolean) => {
    const report = settled;
    settled = null;
    report?.(inView);
  };
  const stopRevealing = () => {
    find = null;
    settled = null;
  };
  const release = () => {
    clearTimeout(timer);
    target = null;
    find = null;
    settle(false);
  };
  const start = () => {
    clearTimeout(timer);
    timer = setTimeout(release, SETTLE_MS);
    advance();
  };

  // Content that shrinks under a waiting scroller also moves it, always to its new end.
  const isShort = () => {
    if (target === null) return false;
    const { scrollTop, scrollHeight, clientHeight } = element;
    if (Math.abs(scrollTop - applied) >= 1 && scrollHeight - clientHeight - scrollTop >= 1) {
      target = null;
    }
    return target !== null;
  };

  const advance = () => {
    const returning = isShort() ? target : null;
    const row = find?.() ?? null;
    if (row) {
      target = null;
      element.scrollTop = scrollTopShowing(element, row, returning ?? element.scrollTop);
      applied = element.scrollTop;
      settle(true);
      return;
    }
    if (returning === null) return;
    element.scrollTop = returning;
    applied = element.scrollTop;
    if (returning - applied < 1) target = null;
  };

  for (const gesture of READER_GESTURES) {
    element.addEventListener(gesture, release, { passive: true, signal: listeners.signal });
  }

  return {
    restore: (top) => {
      stopRevealing();
      target = top;
      applied = element.scrollTop;
      start();
    },
    reveal: (nextFind, onSettled) => {
      find = nextFind;
      settled = onSettled;
      start();
    },
    stopRevealing,
    advance,
    isShort,
    dispose: () => {
      stopRevealing();
      clearTimeout(timer);
      listeners.abort();
    },
  };
}
