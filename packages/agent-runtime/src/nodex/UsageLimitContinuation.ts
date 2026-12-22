import {
  CommandId,
  RunId,
  ThreadId,
  type OrchestrationV2ServerCommand,
} from "@nodex/runtime-contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";
import { usageLimitWaitRunSql } from "../orchestration-v2/ProjectionRecoveryQueries.ts";

const service = (
  current: Effect.Effect<boolean>,
  replace: (continueAfterUsageLimits: boolean) => Effect.Effect<void>,
) => ({
  /** The Profile setting: whether a reply stopped by a usage limit waits for it to reset. */
  continueAfterUsageLimits: current,
  replace,
});

/** The Profile's usage-limit setting, replaced live as the person changes it. */
export const RuntimeUsageLimitContinuation = Context.Reference<ReturnType<typeof service>>(
  "nodex/RuntimeUsageLimitContinuation",
  { defaultValue: () => service(Effect.succeed(true), () => Effect.void) },
);

export const make = Effect.fn("RuntimeUsageLimitContinuation.make")(function* (
  continueAfterUsageLimits: boolean,
) {
  const state = yield* Ref.make(continueAfterUsageLimits);
  return service(Ref.get(state), (next) => Ref.set(state, next));
});

interface UsageLimitWaits<R> {
  readonly sql: SqlClient.SqlClient;
  readonly dispatch: (command: OrchestrationV2ServerCommand) => Effect.Effect<unknown, unknown, R>;
}

/** Reach every reply waiting out a limit. One that cannot be reached does not hold up the rest. */
const forEachUsageLimitWait = Effect.fn("forEachUsageLimitWait")(function* <R>(
  { sql, dispatch }: UsageLimitWaits<R>,
  accounts: Statement.Fragment,
  command: (wait: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly nextAttemptOrdinal: number;
    readonly at: number;
  }) => OrchestrationV2ServerCommand,
) {
  // The open statuses select the partial index of unfinished Runs.
  const waiting = yield* sql<{
    readonly thread_id: string;
    readonly run_id: string;
    readonly attempt_ordinal: number;
  }>`
    SELECT run.thread_id, run.run_id, attempt.attempt_ordinal
    FROM orchestration_v2_projection_runs AS run
    JOIN orchestration_v2_projection_run_attempts AS attempt
      ON attempt.attempt_id = json_extract(run.payload_json, '$.activeAttemptId')
    WHERE run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
      AND run.status = 'running' AND ${accounts}
      AND ${sql.literal(usageLimitWaitRunSql("run"))}`;
  const at = DateTime.toEpochMillis(yield* DateTime.now);
  for (const row of waiting) {
    const threadId = ThreadId.make(row.thread_id);
    const runId = RunId.make(row.run_id);
    yield* dispatch(
      command({ threadId, runId, nextAttemptOrdinal: row.attempt_ordinal + 1, at }),
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not reach a reply waiting for a usage limit", {
          threadId,
          runId,
          cause,
        }),
      ),
    );
  }
});

/** Continue every reply waiting out a limit on these accounts, which have room again. */
export const continueUsageLimitWaits = <R>(
  input: UsageLimitWaits<R> & { readonly providerInstanceIds: ReadonlyArray<string> },
) =>
  input.providerInstanceIds.length === 0
    ? Effect.void
    : forEachUsageLimitWait(
        input,
        input.sql`run.provider_instance_id IN ${input.sql.in(input.providerInstanceIds)}`,
        ({ threadId, runId, at }) => ({
          type: "run.recover-now",
          commandId: CommandId.make(`usage-wait:continue:${runId}:${at}`),
          threadId,
          runId,
        }),
      );

/** End every reply still waiting once the setting is off: its due attempt reads the setting first. */
export const endUsageLimitWaits = <R>(input: UsageLimitWaits<R>) =>
  forEachUsageLimitWait(input, input.sql`1 = 1`, ({ threadId, runId, nextAttemptOrdinal, at }) => ({
    type: "run.recover",
    // Never the timer's own receipt, which must stay free for the reply it still serves.
    commandId: CommandId.make(`usage-wait:end:${runId}:${at}`),
    threadId,
    runId,
    attemptOrdinal: nextAttemptOrdinal,
  }));
