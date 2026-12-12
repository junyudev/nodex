import * as Data from "effect/Data";
import { readModelPolicyFailure } from "../../shared/model-policy";
import { readActionableErrorMessage } from "../../main/actionable-error-message";
import { getMainIntl } from "../../main/i18n/main-intl";
import {
  AUTOMATION_FAILURE_CATALOG,
  formatAutomationFailure,
  type AutomationFailure,
  type AutomationFailureCode,
  type AutomationFailureStage,
} from "../../shared/automation-failure";

export class AutomationExecutionError extends Data.TaggedError("AutomationExecutionError")<{
  readonly failure: AutomationFailure;
  readonly message: string;
  readonly cause?: unknown;
}> {}

// Only the provider's message may cross into history. Drop credentials, stacks and
// command payloads, and fit the Core byte bound without splitting a UTF-8 character.
export function failureDetail(error: unknown): string | null {
  const message = readActionableErrorMessage(error, { fallback: "" });
  if (
    !message ||
    /(?:authorization|bearer\s|api[_-]?key|password|secret|token\s*[:=]|sk-[\w-]{10}|gh[pousr]_|github_pat_|:\/\/[^/\s]+@|-----BEGIN|[?&]\w+=)/iu.test(
      message,
    )
  )
    return null;
  const bytes = new Uint8Array(2000);
  const { written } = new TextEncoder().encodeInto(message, bytes);
  return new TextDecoder().decode(bytes.subarray(0, written));
}

export const refusal = (failure: AutomationFailure) =>
  new AutomationExecutionError({
    failure,
    message: formatAutomationFailure(getMainIntl(), failure),
  });

export const fail = (
  code: AutomationFailureCode,
  params: AutomationFailure["params"] = {},
  detail?: unknown,
  stage: AutomationFailureStage = AUTOMATION_FAILURE_CATALOG[code].stage,
) => {
  return refusal({ code, stage, params, detail: failureDetail(detail) });
};

export const launchFailure =
  (params: { agent: string; model: string }) => (error: { operation: string }) => {
    if (error.operation === "automation-execution") return fail("automation_changed");
    if (readModelPolicyFailure(error)?.code === "model_off") return fail("model_off", params);
    return fail("workspace_failed", {}, error);
  };
