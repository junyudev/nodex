import { useEffect, useState } from "react";

/** True once `active` has held without a break for `delayMs`. */
export function useElapsed(active: boolean, delayMs: number): boolean {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setElapsed(true), delayMs);
    return () => {
      clearTimeout(timer);
      setElapsed(false);
    };
  }, [active, delayMs]);
  return active && elapsed;
}

/**
 * True once `delayMs` has passed since the moment `since` (epoch milliseconds), so a view that
 * remounts keeps counting from the same moment instead of starting over; false while null.
 */
export function useElapsedSince(since: number | null, delayMs: number): boolean {
  const [elapsedSince, setElapsedSince] = useState<number | null>(null);
  useEffect(() => {
    if (since === null) return;
    const timer = setTimeout(
      () => setElapsedSince(since),
      Math.max(0, since + delayMs - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [since, delayMs]);
  return since !== null && elapsedSince === since;
}
