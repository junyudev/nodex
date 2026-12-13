import { useEffect, useEffectEvent, useRef } from "react";

const MIN_VISIBLE_MS = 8_000;
const MAX_VISIBLE_MS = 20_000;
const BASE_VISIBLE_MS = 5_000;
/** About as long as reading one character of prose takes. */
const PER_CHARACTER_MS = 50;
/** The clamped preview shows roughly this much; reading further means hovering, which pauses. */
const PREVIEW_CHARACTERS = 320;

/**
 * How long a Readback stays on screen while nobody is attending to it: long enough to read its
 * preview, 8 to 20 seconds. The clock only runs while its window is focused and the stack is
 * neither hovered nor focused.
 */
export function readbackVisibleDuration(text: string): number {
  const readable = Math.min(text.trim().length, PREVIEW_CHARACTERS);
  return Math.min(
    MAX_VISIBLE_MS,
    Math.max(MIN_VISIBLE_MS, BASE_VISIBLE_MS + readable * PER_CHARACTER_MS),
  );
}

/** Time left on the clock when attention moves away, so a card never vanishes under the eye. */
const RESUME_GRACE_MS = 2_000;

/**
 * Runs `onExpire` after `durationMs` of unpaused time. Pausing keeps the remainder, and resuming
 * leaves at least a short grace so a card does not disappear the moment attention leaves it.
 */
export function usePausableTimeout(
  durationMs: number,
  paused: boolean,
  onExpire: () => void,
): void {
  const remaining = useRef(durationMs);
  const expire = useEffectEvent(onExpire);
  useEffect(() => {
    if (paused) return;
    const startedAt = Date.now();
    const timer = setTimeout(expire, remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(RESUME_GRACE_MS, remaining.current - (Date.now() - startedAt));
    };
  }, [paused]);
}
