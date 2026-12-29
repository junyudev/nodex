/** How long a returning list may take to grow back to its remembered position. */
const RESTORE_WAIT_MS = 2_000;

/** Gestures that mean the reader is choosing a position, so a restoration must let go. */
const READER_GESTURES = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

export interface ScrollRestoration {
  /** Moves toward the remembered position after the content's height changed. */
  readonly advance: () => void;
  /** Whether the current position is only this restoration waiting for its content. */
  readonly isWaiting: () => boolean;
  readonly dispose: () => void;
}

/**
 * Returns a scroller that just mounted to `top`. Content that is still arriving can be too
 * short to reach it, so the scroller rests at the end it has and follows the content down. The
 * wait ends when the position is reached, the reader or other code scrolls, or time runs out,
 * so rows that arrive later never move a list someone is reading.
 */
export function restoreScrollTop(element: HTMLElement, top: number): ScrollRestoration {
  const listeners = new AbortController();
  let waiting = true;
  let applied = element.scrollTop;

  const stop = () => {
    waiting = false;
    clearTimeout(timer);
    listeners.abort();
  };
  const timer = setTimeout(stop, RESTORE_WAIT_MS);

  // Content that shrinks under a waiting scroller also moves it, always to its new end.
  const isWaiting = () => {
    if (!waiting) return false;
    const { scrollTop, scrollHeight, clientHeight } = element;
    if (Math.abs(scrollTop - applied) >= 1 && scrollHeight - clientHeight - scrollTop >= 1) stop();
    return waiting;
  };

  const advance = () => {
    if (!isWaiting()) return;
    element.scrollTop = top;
    applied = element.scrollTop;
    if (top - applied < 1) stop();
  };

  for (const gesture of READER_GESTURES) {
    element.addEventListener(gesture, stop, { passive: true, signal: listeners.signal });
  }
  advance();

  return { advance, isWaiting, dispose: stop };
}
