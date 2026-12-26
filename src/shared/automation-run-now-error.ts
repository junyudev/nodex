import type { AutomationFailure } from "./automation-failure";

/**
 * Electron keeps only the message of an invoke rejection, adding its own prefix, so the failure
 * travels behind this marker. Main loads this module before its first window: the wording and the
 * reader stay in `automation-failure`.
 */
export const AUTOMATION_RUN_NOW_FAILURE_MARKER = "\nNodexAutomationFailure=";

export const automationRunNowErrorMessage = (message: string, failure: AutomationFailure) =>
  message + AUTOMATION_RUN_NOW_FAILURE_MARKER + JSON.stringify(failure);
