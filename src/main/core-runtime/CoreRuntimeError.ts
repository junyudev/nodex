import * as Schema from "effect/Schema";
import { CoreCodecError } from "../core-client/codec";
import { CoreModuleResponseError } from "../core-client/core-client";
import {
  CoreEventCompatibilityError,
  CoreHttpError,
  CoreRateLimitError,
  CoreTransportError,
  isDefinitiveCoreGenerationLoss,
  isRetryableCoreTransportError,
} from "../core-client/local-http";

export const CoreRuntimeFailureReason = Schema.Literals([
  "launch",
  "health",
  "transport-loss",
  "unresponsive",
  "stream-ended",
  "delivery",
  "resync",
  "authority-drift",
  "protocol",
  "request",
  "closed",
  "operation",
]);

export type CoreRuntimeFailureReason = typeof CoreRuntimeFailureReason.Type;

/** Policy classification with the exact cause retained for diagnostics. */
export class CoreRuntimeError extends Schema.TaggedError<CoreRuntimeError>()("CoreRuntimeError", {
  message: Schema.String,
  operation: Schema.String,
  reason: CoreRuntimeFailureReason,
  retryable: Schema.Boolean,
  generation: Schema.optionalKey(Schema.String),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export const coreRuntimeError = (input: {
  readonly operation: string;
  readonly reason: CoreRuntimeFailureReason;
  readonly retryable: boolean;
  readonly generation?: string;
  readonly cause?: unknown;
  readonly message?: string;
}): CoreRuntimeError =>
  new CoreRuntimeError({
    message: input.message ?? `Native Core ${input.operation} failed`,
    operation: input.operation,
    reason: input.reason,
    retryable: input.retryable,
    ...(input.generation === undefined ? {} : { generation: input.generation }),
    ...(input.cause === undefined ? {} : { cause: input.cause }),
  });

export const isRecoverableCoreTransportFailure = (cause: unknown): boolean =>
  isDefinitiveCoreGenerationLoss(cause) ||
  (cause instanceof CoreHttpError &&
    cause.status === 503 &&
    (!cause.coreError || cause.coreError.code === "core_unavailable"));

export const classifyCoreOperationFailure = (
  operation: string,
  cause: unknown,
  generation?: string,
): CoreRuntimeError => {
  if (Schema.is(CoreRuntimeError)(cause)) return cause;
  if (
    (cause instanceof CoreModuleResponseError && cause.coreError.code === "invalid_input") ||
    (cause instanceof CoreHttpError &&
      (cause.coreError?.code === "invalid_input" ||
        (!cause.coreError && [400, 405, 413, 415, 422].includes(cause.status))))
  ) {
    return coreRuntimeError({
      operation,
      reason: "request",
      retryable: false,
      generation,
      cause,
      message: cause.message,
    });
  }
  if (cause instanceof CoreEventCompatibilityError || cause instanceof CoreCodecError) {
    return coreRuntimeError({ operation, reason: "protocol", retryable: false, generation, cause });
  }
  if (cause instanceof CoreRateLimitError)
    return coreRuntimeError({
      operation,
      reason: "operation",
      retryable: true,
      generation,
      cause,
      message: cause.message,
    });
  if (isRecoverableCoreTransportFailure(cause)) {
    return coreRuntimeError({
      operation,
      reason: "transport-loss",
      retryable: true,
      generation,
      cause,
    });
  }
  // Core is still running; it answered late. Retry the request, never replace or abandon Core.
  if (cause instanceof CoreTransportError && isRetryableCoreTransportError(cause)) {
    return coreRuntimeError({
      operation,
      reason: "unresponsive",
      retryable: true,
      generation,
      cause,
    });
  }
  return coreRuntimeError({ operation, reason: "operation", retryable: false, generation, cause });
};

const MAX_CORE_CAUSE_DEPTH = 8;

/**
 * Whether Core, or the transport to it, said the same request can succeed when sent again.
 * A refusal Core marks permanent stays permanent however many layers wrap it, whichever Module
 * they belong to, so a caller that retries on this answer never loops on a request Core will
 * always refuse. Without an answer from Core, the runtime that owns its process decides.
 */
export const isTransientCoreFailure = (error: unknown): boolean => {
  let cause = error;
  let runtimeVerdict = false;
  for (let depth = 0; depth < MAX_CORE_CAUSE_DEPTH; depth += 1) {
    if (cause instanceof CoreModuleResponseError) return cause.coreError.retryable;
    if (cause instanceof CoreRateLimitError) return true;
    if (cause instanceof CoreTransportError) return isRetryableCoreTransportError(cause);
    if (Schema.is(CoreRuntimeError)(cause)) runtimeVerdict = cause.retryable;
    if (typeof cause !== "object" || cause === null || !("cause" in cause)) break;
    cause = cause.cause;
  }
  return runtimeVerdict;
};

export const CoreTruthLossEvidence = Schema.Literals([
  "canonical-delivery",
  "protocol",
  "authority-drift",
]);

/**
 * Positive evidence that this runtime can no longer trust canonical Core truth. It is the only
 * failure that may end the application: slowness, unavailability and rejected requests degrade
 * and recover instead.
 */
export class CoreTruthLoss extends Schema.TaggedError<CoreTruthLoss>()("CoreTruthLoss", {
  evidence: CoreTruthLossEvidence,
  error: CoreRuntimeError,
}) {}

export const coreTruthLoss = (error: CoreRuntimeError): CoreTruthLoss | null => {
  const evidence =
    error.reason === "protocol"
      ? "protocol"
      : error.reason === "authority-drift"
        ? "authority-drift"
        : error.reason === "delivery" && !error.retryable
          ? "canonical-delivery"
          : null;
  return evidence === null ? null : new CoreTruthLoss({ evidence, error });
};
