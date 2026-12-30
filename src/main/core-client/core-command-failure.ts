import type { CoreModuleError } from "./types";

type CoreErrorCode = CoreModuleError["code"];

/** Core was busy, or stopped before it could say how a command ended. */
const openOutcomes = {
  maintenance_in_progress: true,
  overloaded: true,
  deadline_exceeded: true,
  cancelled: true,
  core_unavailable: true,
} as const satisfies Partial<Record<CoreErrorCode, true>>;

type OpenOutcome = keyof typeof openOutcomes;

const isOpenOutcome = (code: CoreErrorCode): code is OpenOutcome =>
  Object.hasOwn(openOutcomes, code);

/** What one boundary calls each of Core's refusals; none of them may pass for an open outcome. */
export type CoreRefusalCodes<Code extends string> = Readonly<
  Record<Exclude<CoreErrorCode, OpenOutcome>, Exclude<Code, "unknown">>
>;

/**
 * "unknown" promises that the same request may be sent again, and whoever sent it does so until the
 * outcome is known. A refusal by that name would be repeated for good, with nobody hearing of it.
 */
export const coreCommandFailureCode = <Code extends string>(
  error: CoreModuleError,
  refusals: CoreRefusalCodes<Code>,
): Exclude<Code, "unknown"> | "unknown" | "recovery_required" => {
  if (!isOpenOutcome(error.code)) return refusals[error.code];
  // Core failed inside, and says that the same request would only fail again.
  return error.retryable ? "unknown" : "recovery_required";
};
