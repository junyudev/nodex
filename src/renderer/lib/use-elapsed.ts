import { useEffect, useState } from "react";

/** True once the clock has passed `atMs`; already true on the first render when it had. */
export function useTimeReached(atMs: number | null): boolean {
  const [reached, setReached] = useState(() => atMs !== null && Date.now() >= atMs);
  useEffect(() => {
    if (atMs === null) return;
    const timer = setTimeout(() => setReached(true), Math.max(0, atMs - Date.now()));
    return () => {
      clearTimeout(timer);
      setReached(false);
    };
  }, [atMs]);
  return atMs !== null && reached;
}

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
