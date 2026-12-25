import { useEffect, useState } from "react";

const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 60_000;

/**
 * A remote picture whose fallback stands in only while the picture cannot load. Surfaces that stay
 * mounted as long as the window, such as the rail, would otherwise keep one failure for good: Nodex
 * can open at login before the network or the system proxy is up. Retries load off screen, so the
 * fallback holds still until the picture is ready.
 */
export function useRecoveringImage(source: string | null) {
  const [failed, setFailed] = useState<string | null>(null);
  const unavailable = source !== null && source === failed;

  useEffect(() => {
    if (!unavailable) return;
    let delay = FIRST_RETRY_MS;
    let timer: ReturnType<typeof setTimeout>;
    const mounted = new AbortController();
    const schedule = () => {
      timer = setTimeout(() => {
        const probe = new Image();
        probe.referrerPolicy = "no-referrer";
        probe.addEventListener("load", () => setFailed(null), { signal: mounted.signal });
        probe.addEventListener("error", schedule, { signal: mounted.signal });
        probe.src = source;
      }, delay);
      delay = Math.min(delay * 2, LONGEST_RETRY_MS);
    };
    schedule();
    return () => {
      clearTimeout(timer);
      mounted.abort();
    };
  }, [source, unavailable]);

  return { src: unavailable ? null : source, onError: () => setFailed(source) };
}
