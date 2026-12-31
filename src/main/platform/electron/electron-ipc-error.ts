import { automationRunNowErrorMessage } from "../../../shared/automation-run-now-error";
import type { AutomationFailure } from "../../../shared/automation-failure";
import { readActionableErrorMessage } from "../../actionable-error-message";

// A tagged failure can inherit a blank message even when it wraps a validation report.
function hasEmptyReason(cause: unknown): boolean {
  if (typeof cause === "string") return !cause.trim();
  if (!cause || typeof cause !== "object" || "_tag" in cause) return false;
  return "message" in cause && typeof cause.message === "string" && !cause.message.trim();
}

/** Give Electron a plain Error even for a non-Error rejection. */
export function toElectronIpcRendererError(cause: unknown): Error {
  if (cause instanceof AutomationRunNowError)
    return new Error(automationRunNowErrorMessage(cause.message, cause.failure), { cause });
  // An explicitly empty reason lets the caller supply an action-specific fallback.
  const message = readActionableErrorMessage(cause, {
    fallback: hasEmptyReason(cause) ? "" : "The requested operation could not be completed",
    maximumLength: 1_000,
  });
  return new Error(message, { cause });
}

export class AutomationRunNowError extends Error {
  constructor(
    message: string,
    readonly failure: AutomationFailure,
  ) {
    super(message);
  }
}
