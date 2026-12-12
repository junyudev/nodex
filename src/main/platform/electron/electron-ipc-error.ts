import { automationRunNowErrorMessage } from "../../../shared/automation-run-now-error";
import type { AutomationFailure } from "../../../shared/automation-failure";
import { readActionableErrorMessage } from "../../actionable-error-message";

/** Electron serializes only the rejection Error message across `ipcRenderer.invoke`. */
export function toElectronIpcRendererError(cause: unknown): Error {
  if (cause instanceof AutomationRunNowError)
    return new Error(automationRunNowErrorMessage(cause.message, cause.failure), { cause });
  const message = readActionableErrorMessage(cause, {
    fallback: "The requested operation could not be completed",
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
