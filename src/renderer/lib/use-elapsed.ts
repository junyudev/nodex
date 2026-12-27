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

/** A value that outlasts its end by `lingerMs`, so a short gap before what follows never shows. */
export function useLingering<T>(value: T | null, lingerMs: number): T | null {
  const [last, setLast] = useState(value);
  if (value !== null && value !== last) setLast(value);
  useEffect(() => {
    if (value !== null || last === null) return;
    const timer = setTimeout(() => setLast(null), lingerMs);
    return () => clearTimeout(timer);
  }, [last, lingerMs, value]);
  return value ?? last;
}
