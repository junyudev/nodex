import type { HistoryCommandOutcome } from "./owner";

/**
 * What a command that did not succeed says about its edit. Main answers "unknown" only while the
 * outcome is open and "recovery_required" once nobody can find it out; anything else is a refusal.
 */
export const failedCommand = (error: {
  readonly code: string;
  readonly message: string;
}): Exclude<HistoryCommandOutcome<never>, { readonly kind: "committed" }> => ({
  kind:
    error.code === "unknown"
      ? "unknown"
      : error.code === "recovery_required"
        ? "unrecoverable"
        : "rejected",
  reason: error.message,
});
