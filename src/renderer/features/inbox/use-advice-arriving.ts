import { useEffect, useState } from "react";

/** Longer than it takes to notice that what was aimed at is gone, shorter than deciding anew. */
const ARRIVAL_GUARD_MS = 500;

/**
 * True for the first half second after advice lands, or replaces other advice, in a row already on
 * screen. Its decision then stands where the row's icons or spinner were, and can start a chat, so
 * a click that was on its way to one of them must not confirm it. Advice the row opened with is
 * never arriving.
 */
export function useAdviceArriving(adviceId: string | null): boolean {
  const [settledId, setSettledId] = useState(adviceId);
  const arriving = adviceId !== null && adviceId !== settledId;
  useEffect(() => {
    if (!arriving) return;
    const timer = setTimeout(() => setSettledId(adviceId), ARRIVAL_GUARD_MS);
    return () => clearTimeout(timer);
  }, [adviceId, arriving]);
  return arriving;
}
