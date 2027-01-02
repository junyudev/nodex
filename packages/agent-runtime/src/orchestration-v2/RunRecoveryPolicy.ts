import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderFailure,
  OrchestrationV2Run,
  OrchestrationV2RunRecovery,
  OrchestrationV2RunRecoveryKind,
  OrchestrationV2TurnItem,
} from "@nodex/runtime-contracts";
import { providerFailureCause } from "@nodex/provider-core/failureCause";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

export type RunRecoveryKind = OrchestrationV2RunRecoveryKind | "none";

/**
 * Retain across attempts (and failure-kind changes), until model output or Run settlement. A
 * usage wait is its own incident, so a failure after one starts over instead of extending it.
 */
export type RunRecoveryStreak = Pick<
  OrchestrationV2RunRecovery,
  "kind" | "streakStartedAt" | "attempt"
>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const CONNECTION_DELAYS = [5_000, 10_000, 20_000, 40_000, MINUTE];
/**
 * Bounded schedules. A busy service is retried for about an hour, because capacity
 * incidents outlast a few minutes and unattended work should outlast them too.
 */
const BOUNDED_DELAYS = {
  overloaded: [10_000, 30_000, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE],
  rate_limit: [MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE],
  process_lost: [5_000, 30_000, 2 * MINUTE, 10 * MINUTE],
} as const;

/**
 * A usage wait begins only when the window resets within a day, and a wait that comes due
 * more than a day late (the computer slept, Nodex was closed) ends the reply instead: work
 * that resumes days later surprises the person it was meant to save a trip.
 */
export const USAGE_LIMIT_WAIT_HORIZON_MS = 24 * HOUR;
/** Automatic continuations per reply. A reply that keeps outgrowing the plan stops for its person. */
export const USAGE_LIMIT_MAX_WAITS = 3;
/** Providers can refuse for a moment after a reset, and clocks drift. */
const USAGE_LIMIT_RESET_MARGIN_MS = MINUTE;
/** A refusal naming a reset that already passed waits for the provider to catch up. */
const USAGE_LIMIT_STALE_DELAYS = [MINUTE, 5 * MINUTE, 15 * MINUTE] as const;

/** The reported reset as epoch milliseconds, or null when the Agent names none. */
export function usageLimitResetMs(failure: OrchestrationV2ProviderFailure): number | null {
  if (failure.resetAt == null) return null;
  const reset = DateTime.make(failure.resetAt);
  return Option.isSome(reset) ? DateTime.toEpochMillis(reset.value) : null;
}

/**
 * Whether a failed reply may continue on its own: only a cause the evidence names as
 * transient, or a usage limit whose reset the Agent reports. An unexplained failure ends the
 * reply, so a delegating Agent or the user decides with the cause in hand instead of waiting
 * on blind retries.
 */
export function classifyRunRecovery(failure: OrchestrationV2ProviderFailure): RunRecoveryKind {
  const cause = providerFailureCause(failure);
  // A usage limit is never retryable now, only waited out until its window resets.
  if (cause === "usage_limit") return usageLimitResetMs(failure) === null ? "none" : cause;
  if (failure.retryable === false) return "none";
  switch (cause) {
    case "connection":
    case "overloaded":
    case "rate_limit":
    case "process_lost":
      return cause;
    case "unknown":
    case "authentication":
    case "context_window":
    case "model_not_applied":
    case "message_admission":
    case "refused":
    case "unrecoverable":
    case "workspace_missing":
    case "workspace_preparation":
      return "none";
  }
}

export type RunRecoveryDecision =
  | { readonly kind: "none" }
  | {
      readonly kind: OrchestrationV2RunRecoveryKind;
      readonly status: "exhausted";
      readonly streakStartedAt: DateTime.Utc;
      readonly maxAttempts: number;
    }
  | (OrchestrationV2RunRecovery & {
      readonly status: "scheduled";
      readonly delayMs: number;
    });

/** Pure scheduling: callers supply the observation time, never a wall-clock timer. */
export function nextRunRecovery(input: {
  readonly failure: OrchestrationV2ProviderFailure;
  readonly streak: RunRecoveryStreak | null;
  readonly now: DateTime.Utc;
  /** The person's choice to wait out usage limits; off ends a limited reply as before. */
  readonly continueAfterUsageLimits?: boolean;
  /** Usage waits this reply has already begun. */
  readonly usageLimitWaits?: number;
}): RunRecoveryDecision {
  const { failure, now } = input;
  const kind = classifyRunRecovery(failure);
  if (kind === "none") return { kind };
  if (kind === "usage_limit") {
    return input.continueAfterUsageLimits === false
      ? { kind: "none" }
      : nextUsageLimitWait(failure, now, input.usageLimitWaits ?? 0);
  }

  const streak = input.streak?.kind === "usage_limit" ? null : input.streak;
  const attempt = (streak?.attempt ?? 0) + 1;
  const streakStartedAt = streak?.streakStartedAt ?? now;
  const maxAttempts = kind === "connection" ? null : BOUNDED_DELAYS[kind].length;
  if (maxAttempts !== null && attempt > maxAttempts) {
    return { kind, status: "exhausted", streakStartedAt, maxAttempts };
  }

  const delayMs = recoveryDelayMs(kind, attempt, failure, streakStartedAt, now);
  return {
    kind,
    status: "scheduled",
    failure,
    streakStartedAt,
    attempt,
    maxAttempts,
    delayMs,
    nextAttemptAt: DateTime.add(now, { milliseconds: delayMs }),
  };
}

/**
 * A usage wait lasts until the window resets, plus a margin. Its count belongs to the reply
 * rather than the streak, so a long task that works between limits still stops after three.
 * Each wait starts a fresh streak: failures after hours of waiting are a new incident.
 */
function nextUsageLimitWait(
  failure: OrchestrationV2ProviderFailure,
  now: DateTime.Utc,
  waits: number,
): RunRecoveryDecision {
  const streakStartedAt = now;
  if (waits >= USAGE_LIMIT_MAX_WAITS)
    return {
      kind: "usage_limit",
      status: "exhausted",
      streakStartedAt,
      maxAttempts: USAGE_LIMIT_MAX_WAITS,
    };
  const untilResetMs = usageLimitResetMs(failure)! - DateTime.toEpochMillis(now);
  if (untilResetMs > USAGE_LIMIT_WAIT_HORIZON_MS) return { kind: "none" };
  const delayMs =
    untilResetMs > 0
      ? untilResetMs + USAGE_LIMIT_RESET_MARGIN_MS
      : USAGE_LIMIT_STALE_DELAYS[Math.min(waits, USAGE_LIMIT_STALE_DELAYS.length - 1)]!;
  return {
    kind: "usage_limit",
    status: "scheduled",
    failure,
    streakStartedAt,
    attempt: waits + 1,
    maxAttempts: USAGE_LIMIT_MAX_WAITS,
    delayMs,
    nextAttemptAt: DateTime.add(now, { milliseconds: delayMs }),
  };
}

/** A usage wait that came due more than a day ago ends its reply instead of continuing. */
export function isUsageLimitWaitOverdue(
  recovery: Pick<OrchestrationV2RunRecovery, "kind" | "nextAttemptAt">,
  now: DateTime.Utc,
): boolean {
  return (
    recovery.kind === "usage_limit" &&
    DateTime.toEpochMillis(now) - DateTime.toEpochMillis(recovery.nextAttemptAt) >
      USAGE_LIMIT_WAIT_HORIZON_MS
  );
}

function recoveryDelayMs(
  kind: Exclude<OrchestrationV2RunRecoveryKind, "usage_limit">,
  attempt: number,
  failure: OrchestrationV2ProviderFailure,
  streakStartedAt: DateTime.Utc,
  now: DateTime.Utc,
): number {
  if (kind === "connection") {
    if (DateTime.toEpochMillis(now) - DateTime.toEpochMillis(streakStartedAt) >= HOUR) {
      return 5 * MINUTE;
    }
    return CONNECTION_DELAYS[Math.min(attempt, CONNECTION_DELAYS.length) - 1]!;
  }
  if (kind === "rate_limit") {
    const reset = failure.resetAt == null ? Option.none() : DateTime.make(failure.resetAt);
    if (Option.isSome(reset)) {
      return Math.min(
        HOUR,
        Math.max(0, DateTime.toEpochMillis(reset.value) - DateTime.toEpochMillis(now)),
      );
    }
    if (failure.retryAfterMs !== undefined) return Math.min(HOUR, failure.retryAfterMs);
  }
  return BOUNDED_DELAYS[kind][attempt - 1]!;
}

/** Only model work resets a streak; provider status, retries and user input do not. */
export function recoveryStreakAfterItem(
  streak: RunRecoveryStreak | null,
  item: Pick<OrchestrationV2TurnItem, "type">,
): RunRecoveryStreak | null {
  switch (item.type) {
    case "assistant_message":
    case "reasoning":
    case "proposed_plan":
    case "todo_list":
    case "command_execution":
    case "file_change":
    case "file_search":
    case "web_search":
    case "dynamic_tool":
    case "subagent":
    case "user_input_request":
      return null;
    default:
      return streak;
  }
}

/** Resolve these facts from the authoritative Run/thread/turn under the dispatch lock. */
export interface RunRecoveryEligibility {
  readonly runStatus: OrchestrationV2Run["status"];
  readonly isRootTurn: boolean;
  readonly isNativeSubagentTurn: boolean;
  readonly isMaintenanceCommand: boolean;
  readonly threadArchived: boolean;
  readonly threadDeleted: boolean;
  readonly interruptRequested: boolean;
  readonly messageDelivery: NonNullable<OrchestrationV2ConversationMessage["delivery"]>;
  readonly hasNewerUserWork: boolean;
  readonly providerSelectionChanged: boolean;
}

export function isRunRecoveryEligible(input: RunRecoveryEligibility): boolean {
  return (
    (input.runStatus === "running" || input.runStatus === "starting") &&
    input.isRootTurn &&
    !input.isNativeSubagentTurn &&
    !input.isMaintenanceCommand &&
    !input.threadArchived &&
    !input.threadDeleted &&
    !input.interruptRequested &&
    input.messageDelivery !== "unknown" &&
    !input.hasNewerUserWork &&
    !input.providerSelectionChanged
  );
}
