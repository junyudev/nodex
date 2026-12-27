export const REMINDER_SCHEDULER_INTERVAL_MS = 30_000;
export const REMINDER_SCHEDULER_MAX_PER_TICK = 100;
export const REMINDER_LEASE_DURATION_MS = 2 * 60_000;
export const REMINDER_RETRY_DELAY_MS = 30_000;
const REMINDER_LONGEST_RETRY_DELAY_MS = 60 * 60_000;

/** A notification the system refuses is usually refused again, so each try waits twice as long. */
export const reminderRetryDelay = (first: number, attempt: number): number =>
  Math.min(first * 2 ** Math.max(0, attempt - 1), Math.max(first, REMINDER_LONGEST_RETRY_DELAY_MS));
