import { useEffect, useState } from "react";
import type { ConversationRecovery } from "../../../../../shared/conversation-recovery";

/**
 * The present for a recovery countdown: ticks each second until its next attempt is due, or once
 * at that moment for a usage wait.
 */
export function useRecoveryNow(recovery: ConversationRecovery | undefined): number {
  const [now, setNow] = useState(Date.now);
  const state = recovery?.state;
  const retryAt = recovery?.retryAt;
  const namesItsMoment = recovery?.reason === "usage_limit";
  useEffect(() => {
    if (state !== "retrying" || retryAt == null || !Number.isFinite(retryAt)) return;
    // A usage wait shows when it continues, so only reaching that moment changes the row.
    if (namesItsMoment) {
      const timeout = window.setTimeout(
        () => setNow(Date.now()),
        Math.max(0, retryAt - Date.now()),
      );
      return () => window.clearTimeout(timeout);
    }
    const update = () => {
      const currentTime = Date.now();
      setNow(currentTime);
      if (currentTime >= retryAt) window.clearInterval(interval);
    };
    const interval = window.setInterval(update, 1000);
    update();
    return () => window.clearInterval(interval);
  }, [namesItsMoment, retryAt, state]);
  return now;
}
