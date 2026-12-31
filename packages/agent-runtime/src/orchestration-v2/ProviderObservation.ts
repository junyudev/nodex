import type { ProviderTurnId, RunAttemptId } from "@nodex/runtime-contracts";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import * as BoundedQueue from "@nodex/runtime-shared/BoundedQueue";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schedule from "effect/Schedule";
import { isSqlError } from "effect/sql/SqlError";
import { inSharedCommit } from "./ProviderCommitBatch.ts";

/** Only transport/reader/lock/I/O SQL faults are retryable; malformed data and SQL are not. */
export function isTransientObservationFailure(error: unknown): boolean {
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 16 && error != null && !seen.has(error); depth++) {
    seen.add(error);
    if (Cause.isCause(error)) {
      error = Cause.squash(error);
      continue;
    }
    if (isSqlError(error)) {
      if (error.isRetryable) return true;
      const reason = error.reason;
      if (reason._tag !== "UnknownError") return false;
      const cause = reason.cause as { code?: unknown; errcode?: unknown; message?: unknown } | null;
      return (
        /SQLITE_(?:INTERRUPT|IOERR|BUSY|LOCKED)/u.test(String(cause?.code ?? "")) ||
        (typeof cause?.errcode === "number" && [5, 6, 9, 10].includes(cause.errcode & 0xff)) ||
        /(?:Database reader query was interrupted|database is (?:locked|busy)|disk I\/O error)/iu.test(
          `${reason.message ?? ""} ${cause?.message ?? ""}`,
        )
      );
    }
    if (typeof error !== "object") return false;
    error = (error as { cause?: unknown }).cause;
  }
  return false;
}

/** Whether an observer fell behind and lost output of an Agent that is still there. */
export const isOutputOverflow = (cause: Cause.Cause<unknown>): boolean => {
  const error = Cause.squash(cause);
  return (
    error instanceof ProviderAdapter.ProviderAdapterEventStreamError &&
    error.cause instanceof BoundedQueue.BufferOverflow
  );
};

/**
 * Seventeen retries: 100 ms doubling to 5 s, about one minute in total. Inside a shared provider
 * commit a failure rolls back with its snapshot and fails its stream instead, since retrying in
 * place could not undo what the failed attempt wrote.
 */
export const retryObservation = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  // Each incoming item goes through several independent observation steps. Only a failed
  // one needs to check the transaction boundary or start a retry schedule.
  Effect.catchCause(effect, (initial) =>
    Effect.gen(function* () {
      if (yield* inSharedCommit) return yield* Effect.failCause(initial);
      let cause = initial;
      for (let retry = 0; retry < 17; retry++) {
        if (Cause.hasInterruptsOnly(cause) || !isTransientObservationFailure(cause)) break;
        yield* Effect.sleep(Math.min(100 * 2 ** retry, 5_000));
        const result = yield* Effect.exit(effect);
        if (Exit.isSuccess(result)) return result.value;
        cause = result.cause;
      }
      return yield* Effect.failCause(cause);
    }),
  );

const unknownTurn: ProviderAdapter.ProviderAdapterV2TurnReconciliation = {
  status: "unknown",
  events: [],
};
const ANSWER_TIMEOUT = "15 seconds";
/** An Agent that has sent neither an event nor an answer for this long cannot be reached. */
export const UNREACHABLE_AGENT_MS = 10 * 60_000;

export const reconcileProviderTurn = (
  session: ProviderAdapter.ProviderAdapterV2SessionRuntime,
  input: Parameters<
    NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["reconcileTurn"]>
  >[0],
) =>
  (session.reconcileTurn?.(input) ?? Effect.succeed(unknownTurn)).pipe(
    Effect.timeout(ANSWER_TIMEOUT),
    Effect.retry(Schedule.spaced("1 second").pipe(Schedule.upTo({ times: 3 }))),
  );

/**
 * What the Agent says became of an attempt, or undefined when it did not say. No answer is
 * not an outcome: a busy Agent answers late, so the reply stays observed and asks again.
 */
export const askAboutAttempt = (
  session: ProviderAdapter.ProviderAdapterV2SessionRuntime,
  input: Parameters<
    NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["reconcileTurnByAttempt"]>
  >[0] & { readonly providerTurnId: ProviderTurnId | null },
): Effect.Effect<ProviderAdapter.ProviderAdapterV2TurnReconciliation | undefined> => {
  const { providerTurnId, ...attempt } = input;
  return answerInTime(
    session.reconcileTurnByAttempt?.(attempt) ??
      (providerTurnId === null
        ? undefined
        : session.reconcileTurn?.({ ...attempt, providerTurnId })) ??
      Effect.succeed(unknownTurn),
    attempt.attemptId,
  );
};

/** What the Agent answers, or undefined when it fails to in time. */
export const answerInTime = <A, E>(
  answer: Effect.Effect<A, E>,
  attemptId: RunAttemptId,
): Effect.Effect<A | undefined> =>
  answer.pipe(
    Effect.timeout(ANSWER_TIMEOUT),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("The Agent did not say what became of a reply", {
            attemptId,
            cause,
          }).pipe(Effect.as(undefined)),
    ),
  );
