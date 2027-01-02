import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  MessageId,
  NodeId,
  PositiveInt,
  ProviderApprovalDecision,
  ProviderSessionId,
  RunAttemptId,
  ProviderUserInputAnswers,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@nodex/runtime-contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ExecutionPause from "./ExecutionPauseState.ts";
import * as RunAdmission from "./RunAdmission.ts";

import { forkParked } from "../serverActivation.ts";
import * as PlanLiterals from "../persistence/PlanLiterals.ts";

export const OrchestrationEffectRequestV2 = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("run.recover"),
    runId: RunId,
    /** Next RunAttempt ordinal: never reuse an effect identity when a streak resets. */
    attemptOrdinal: PositiveInt,
  }),
  Schema.Struct({ type: Schema.Literal("side-chat.discard-native") }),
  Schema.Struct({
    type: Schema.Literal("provider-runtime.continue"),
    sourceRunId: RunId,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-session.detach"),
    providerSessionId: ProviderSessionId,
    detail: Schema.optional(Schema.String),
    /** Set on terminal detaches (thread archive/delete): revoke the thread's MCP credentials. */
    revokeMcpCredential: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.start"),
    runId: RunId,
    activationClass: Schema.optional(Schema.Literals(["person", "continuation"])),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.interrupt"),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    subagent: Schema.optional(Schema.Struct({ id: NodeId, nativeTaskId: Schema.String })),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-task.stop"),
    providerSessionId: Schema.NullOr(ProviderSessionId),
    providerThreadId: ProviderThreadId,
    taskId: Schema.String,
    kind: Schema.Literals(["subagent", "command", "monitor", "background_task"]),
    turnItemIds: Schema.Array(TurnItemId),
  }),
  Schema.Struct({ type: Schema.Literal("queue.wake") }),
  Schema.Struct({
    type: Schema.Literal("pending-steer.expire"),
    runId: RunId,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.steer"),
    delivery: Schema.Literals(["prompt", "boundary"]),
    runId: Schema.optional(RunId),
    activationClass: Schema.optional(Schema.Literals(["person", "continuation"])),
    modelPolicyOrigin: Schema.optional(
      Schema.Literals(["person", "nodex-agent", "agent", "automatic"]),
    ),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    messageId: MessageId,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-turn.restart"),
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
    interruptedAttemptId: RunAttemptId,
    runId: RunId,
    activationClass: Schema.optional(Schema.Literals(["person", "continuation"])),
    sessionTransition: Schema.optional(
      Schema.Union([
        Schema.Struct({
          type: Schema.Literal("replace"),
          replacementProviderSessionId: ProviderSessionId,
        }),
        Schema.Struct({ type: Schema.Literal("detach") }),
      ]),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("runtime-request.respond"),
    runId: Schema.optional(RunId),
    activationClass: Schema.optional(Schema.Literals(["person", "continuation"])),
    modelPolicyOrigin: Schema.optional(
      Schema.Literals(["person", "nodex-agent", "agent", "automatic"]),
    ),
    // An absent provider session targets the Runtime's own approval waiter.
    providerSessionId: Schema.optional(ProviderSessionId),
    requestId: RuntimeRequestId,
    decision: Schema.optional(ProviderApprovalDecision),
    optionId: Schema.optional(Schema.String),
    feedback: Schema.optional(Schema.String),
    answers: Schema.optional(ProviderUserInputAnswers),
  }),
  Schema.Struct({
    type: Schema.Literal("provider-thread.rollback"),
    beforeRunId: Schema.optional(RunId),
    restoreFiles: Schema.optional(Schema.Boolean),
    providerThreadId: ProviderThreadId,
    checkpointId: CheckpointId,
    scopeId: CheckpointScopeId,
  }),
  Schema.Struct({
    type: Schema.Literal("checkpoint.capture"),
    runId: RunId,
    scopeId: CheckpointScopeId,
  }),
  Schema.Struct({
    type: Schema.Literal("terminal.cleanup"),
  }),
  /** Closes a deleted thread's preview sessions, ending their server browser tabs. */
  Schema.Struct({
    type: Schema.Literal("preview.cleanup"),
  }),
  Schema.Struct({
    type: Schema.Literal("attachment.cleanup"),
    attachmentIds: Schema.Array(Schema.String),
  }),
  /** Follows a Stop: sends `thread.stop` to every delegated task under the stopped thread. */
  Schema.Struct({
    type: Schema.Literal("delegated-tasks.stop"),
    reason: Schema.optional(Schema.String),
  }),
]);
export type OrchestrationEffectRequestV2 = typeof OrchestrationEffectRequestV2.Type;

export const REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS = [
  "run.recover",
  "pending-steer.expire",
  "queue.wake",
  "provider-runtime.continue",
  "provider-session.detach",
  "side-chat.discard-native",
  "provider-thread.rollback",
  "checkpoint.capture",
  "terminal.cleanup",
  "preview.cleanup",
  "attachment.cleanup",
  "delegated-tasks.stop",
  // Replays after process loss settle the vanished owner; ordinary Stop attempts never retry.
  "provider-task.stop",
] as const satisfies ReadonlyArray<OrchestrationEffectRequestV2["type"]>;

export const PROCESS_BOUND_EFFECT_TYPES = [
  "provider-turn.start",
  "provider-turn.interrupt",
  "provider-turn.steer",
  "provider-turn.restart",
  "runtime-request.respond",
] as const satisfies ReadonlyArray<OrchestrationEffectRequestV2["type"]>;

export const OrchestrationEffectStatusV2 = Schema.Literals([
  "pending",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);
export type OrchestrationEffectStatusV2 = typeof OrchestrationEffectStatusV2.Type;

/**
 * How long a succeeded or ordinarily cancelled effect row is kept after it completes.
 * Claiming, recovery, the orchestrator and storage cleanup only ask whether a
 * row is pending, running or failed, so a missing succeeded or cancelled row
 * reads the same as a present one. Its one other use is deduplication: `enqueue`
 * ignores an id that already exists, and ids are deterministic per command or
 * run. Command retries are deduplicated by their receipts first, and a run's
 * effects are re-enqueued only around one server restart, so a week is far
 * longer than either and leaves recent history for debugging.
 * Failed rows and cancelled provider detach rows are kept: failed cleanup protects
 * worktrees, and native retirement remains a barrier until explicitly retried.
 */
export const SETTLED_EFFECT_RETENTION = Duration.days(7);
const PRUNE_BATCH_SIZE = 500;

export interface OrchestrationEffectV2 {
  readonly id: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly request: OrchestrationEffectRequestV2;
  readonly status: OrchestrationEffectStatusV2;
  readonly attemptCount: number;
  readonly availableAt: string;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly lastError: string | null;
}

export interface PendingOrchestrationEffectV2 {
  readonly id: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly request: OrchestrationEffectRequestV2;
  readonly availableAt?: DateTime.Utc;
}

export class EffectOutboxError extends Schema.TaggedError<EffectOutboxError>()(
  "EffectOutboxError",
  {
    operation: Schema.String,
    effectId: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Orchestration effect outbox ${this.operation} failed${this.effectId === undefined ? "" : ` for ${this.effectId}`}.`;
  }
}

const isEffectOutboxError = Schema.is(EffectOutboxError);

export interface EffectOutboxV2Shape {
  readonly awaitAvailable: Effect.Effect<void>;
  readonly notifyAvailable: (count?: number) => Effect.Effect<void>;
  /** Persist rows only. Notify workers after the surrounding transaction commits. */
  readonly enqueue: (
    effects: ReadonlyArray<PendingOrchestrationEffectV2>,
  ) => Effect.Effect<void, EffectOutboxError>;
  readonly get: (
    effectId: string,
  ) => Effect.Effect<Option.Option<OrchestrationEffectV2>, EffectOutboxError>;
  readonly listByCommandId: (
    commandId: CommandId,
  ) => Effect.Effect<ReadonlyArray<OrchestrationEffectV2>, EffectOutboxError>;
  readonly unsettledSteerMessageIds: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<MessageId>, EffectOutboxError>;
  readonly cancelUnsettled: (input: {
    readonly threadId: ThreadId;
    readonly effectTypes: ReadonlyArray<OrchestrationEffectRequestV2["type"]>;
    readonly reason: string;
  }) => Effect.Effect<ReadonlyArray<string>, EffectOutboxError>;
  readonly signalCancellations: (effectIds: ReadonlyArray<string>) => Effect.Effect<void>;
  readonly awaitSettled: (effectId: string) => Effect.Effect<void, EffectOutboxError>;
  readonly awaitCancellation: (effectId: string) => Effect.Effect<void>;
  readonly clearCancellation: (effectId: string) => Effect.Effect<void>;
  readonly reconcileAfterProcessLoss: Effect.Effect<
    {
      readonly requeued: number;
      readonly cancelled: number;
      readonly steerDeliveries?: ReadonlyArray<{
        readonly threadId: ThreadId;
        readonly messageId: MessageId;
        readonly delivery: "unknown" | "not_sent";
      }>;
    },
    EffectOutboxError
  >;
  readonly claimNext: (input: {
    readonly workerId: string;
    readonly leaseDurationMs: number;
    readonly excludeRestartContinuations?: boolean;
  }) => Effect.Effect<Option.Option<OrchestrationEffectV2>, EffectOutboxError>;
  readonly nextClaimableAt: Effect.Effect<Option.Option<DateTime.Utc>, EffectOutboxError>;
  /**
   * Puts a claimed delivery back until its message is ready, which can take minutes. The worker
   * keeps the row and gives up its slot, and this does not count as an attempt. Later deliveries
   * of the Thread stay behind it; every other effect passes them. A process that ends forgets it.
   */
  readonly hold: (input: {
    readonly effectId: string;
    readonly workerId: string;
  }) => Effect.Effect<boolean, EffectOutboxError>;
  /** Lets a held effect be claimed again, unless it was cancelled meanwhile. */
  readonly release: (input: {
    readonly effectId: string;
    readonly workerId: string;
  }) => Effect.Effect<void, EffectOutboxError>;
  readonly succeed: (input: {
    readonly effectId: string;
    readonly workerId: string;
  }) => Effect.Effect<boolean, EffectOutboxError>;
  readonly retry: (input: {
    readonly effectId: string;
    readonly workerId: string;
    readonly error: string;
    readonly delayMs: number;
  }) => Effect.Effect<boolean, EffectOutboxError>;
  /**
   * Make pending effects available now. Persist rows only: callers notify workers after the
   * surrounding transaction commits. Returns how many moved.
   */
  readonly advance: (effectIds: ReadonlyArray<string>) => Effect.Effect<number, EffectOutboxError>;
  /** Explicit retry of one terminal replay-safe effect; successful receipts stay immutable. */
  readonly retryReplaySafe: (input: {
    readonly effectId: string;
    readonly effectType: (typeof REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS)[number];
    readonly expectedStatus: "failed" | "cancelled";
  }) => Effect.Effect<boolean, EffectOutboxError>;
  readonly fail: (input: {
    readonly effectId: string;
    readonly workerId: string;
    readonly error: string;
  }) => Effect.Effect<boolean, EffectOutboxError>;
  /** Prunes settled rows except cancelled native retirement barriers. Returns the count. */
  readonly pruneSettled: Effect.Effect<number, EffectOutboxError>;
}

export class EffectOutboxV2 extends Context.Service<EffectOutboxV2, EffectOutboxV2Shape>()(
  "nodex/runtime/orchestration-v2/EffectOutbox/EffectOutboxV2",
) {}

type EffectRow = {
  readonly effect_id: string;
  readonly command_id: string;
  readonly thread_id: string;
  readonly effect_type: string;
  readonly payload_json: string;
  readonly status: string;
  readonly attempt_count: number;
  readonly available_at: string;
  readonly lease_owner: string | null;
  readonly lease_expires_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly completed_at: string | null;
  readonly last_error: string | null;
};

const encodeRequest = Schema.encodeSync(Schema.fromJsonString(OrchestrationEffectRequestV2));
const decodeRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationEffectRequestV2),
);

const rowToEffect = (row: EffectRow) =>
  decodeRequest(row.payload_json).pipe(
    Effect.map((request): OrchestrationEffectV2 => ({
      id: row.effect_id,
      commandId: CommandId.make(row.command_id),
      threadId: ThreadId.make(row.thread_id),
      request,
      status: row.status as OrchestrationEffectStatusV2,
      attemptCount: row.attempt_count,
      availableAt: row.available_at,
      leaseOwner: row.lease_owner,
      leaseExpiresAt: row.lease_expires_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
      lastError: row.last_error,
    })),
  );

export const layer: Layer.Layer<EffectOutboxV2, never, SqlClient.SqlClient> = Layer.effect(
  EffectOutboxV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Availability is only a bounded latency hint; durable rows remain
    // authoritative. Retaining a small burst lets multiple worker slots wake
    // for distinct threads without allowing notifications to grow unbounded.
    const available = yield* Queue.dropping<void>(64);
    const cancellationSignals = new Map<string, Deferred.Deferred<void>>();
    const settlementWaiters = new Map<string, Set<Deferred.Deferred<void>>>();
    const signalSettled = (effectIds: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        for (const effectId of effectIds) {
          const waiters = settlementWaiters.get(effectId);
          settlementWaiters.delete(effectId);
          if (waiters) for (const waiter of waiters) yield* Deferred.succeed(waiter, undefined);
        }
      });
    const notifyAvailable = (count = 1) =>
      Queue.offerAll(
        available,
        Array.from({ length: Math.min(64, Math.max(0, Math.floor(count))) }, () => undefined),
      ).pipe(Effect.asVoid);
    // Each thread runs its effects one at a time, in enqueue (rowid) order. An earlier
    // effect waiting out a retry backoff still blocks later ones, so a turn
    // cannot start while a failed rollback is about to restore files. A claim
    // that skips restart continuations is not blocked by them either.
    // Title generation is correlated metadata work, so it has its own
    // per-thread lane and cannot delay provider lifecycle effects. Runtime
    // answers only wake a local waiter, which a provider effect may depend on.
    // A pending row with an owner is held: a delivery whose message is not ready. It
    // keeps its place among deliveries, and a rollback still waits for what came before
    // it, while everything else passes that whole line.
    const claimableCandidatePredicate = (
      availableBefore?: string,
      excludeRestartContinuations = false,
      deadlineNow?: string,
    ) =>
      sql`
        ${
          availableBefore === undefined
            ? sql`1 = 1`
            : sql`candidate.available_at <= ${availableBefore}`
        }
        AND candidate.status = 'pending' AND candidate.lease_owner IS NULL
        AND (
          candidate.effect_type = 'pending-steer.expire'
          OR (candidate.effect_type = 'runtime-request.respond'
            AND json_extract(candidate.payload_json, '$.providerSessionId') IS NULL)
          OR (
            (candidate.effect_type IN ('provider-turn.interrupt','provider-task.stop','provider-session.detach','delegated-tasks.stop','checkpoint.capture','side-chat.discard-native') OR NOT ${ExecutionPause.heldSql(sql, sql`candidate.thread_id`)})
            AND (${deadlineNow === undefined ? sql`0` : sql`candidate.available_at > ${deadlineNow}`} OR candidate.effect_type <> 'provider-turn.start'
              OR NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs run
                WHERE run.run_id = json_extract(candidate.payload_json, '$.runId')
                  AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting'))
              OR NOT EXISTS (SELECT 1 FROM orchestration_v2_run_activations activation
                WHERE activation.run_id = json_extract(candidate.payload_json, '$.runId') AND activation.state = 'waiting'))
            AND NOT EXISTS (
              SELECT 1
              FROM orchestration_v2_effect_outbox AS active
              WHERE active.thread_id = candidate.thread_id
                AND active.effect_type <> 'pending-steer.expire'
                AND NOT (candidate.effect_type = 'provider-turn.interrupt'
                  AND active.effect_type = 'provider-turn.steer')
                AND NOT (active.effect_type = 'runtime-request.respond'
                  AND json_extract(active.payload_json, '$.providerSessionId') IS NULL)
                AND NOT (active.status = 'pending'
                  AND active.effect_type IN ${sql.in(RunAdmission.DELIVERY_EFFECT_TYPES)}
                  AND candidate.effect_type NOT IN ${sql.in([...RunAdmission.DELIVERY_EFFECT_TYPES, "provider-thread.rollback"])}
                  AND EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox AS held
                    WHERE held.thread_id = active.thread_id AND held.status = 'pending'
                      AND held.lease_owner IS NOT NULL AND held.rowid <= active.rowid))
                AND (
                  active.status = 'running'
                  OR (
                    active.status = 'pending'
                    AND active.rowid < candidate.rowid
                    AND (candidate.effect_type NOT IN ${sql.in(RunAdmission.CONTROL_EFFECT_TYPES)}
                      OR active.effect_type NOT IN ${sql.in(RunAdmission.START_EFFECT_TYPES)})
                    AND ${
                      excludeRestartContinuations
                        ? sql`active.effect_type != 'provider-runtime.continue'`
                        : sql`1 = 1`
                    }
                  )
                )
            )
          )
        )
      `;

    const cancellationSignal = (effectId: string) => {
      const existing = cancellationSignals.get(effectId);
      if (existing !== undefined) return existing;
      const created = Deferred.makeUnsafe<void>();
      cancellationSignals.set(effectId, created);
      return created;
    };

    const decodeRows = (operation: string, rows: ReadonlyArray<EffectRow>) =>
      Effect.forEach(rows, rowToEffect).pipe(
        Effect.mapError((cause) => new EffectOutboxError({ operation, cause })),
      );

    const service: EffectOutboxV2Shape = {
      enqueue: (effects) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);
          yield* Effect.forEach(
            effects,
            (effect) => sql`
              INSERT INTO orchestration_v2_effect_outbox (
                effect_id,
                command_id,
                thread_id,
                effect_type,
                payload_json,
                status,
                attempt_count,
                available_at,
                created_at,
                updated_at
              )
              VALUES (
                ${effect.id},
                ${effect.commandId},
                ${effect.threadId},
                ${effect.request.type},
                ${encodeRequest(effect.request)},
                'pending',
                0,
                ${DateTime.formatIso(effect.availableAt ?? now)},
                ${nowIso},
                ${nowIso}
              )
              ON CONFLICT(effect_id) DO NOTHING
            `,
            { concurrency: 1, discard: true },
          );
          for (const effect of effects) {
            if (
              !RunAdmission.EXECUTION_EFFECT_TYPES.includes(effect.request.type) ||
              !("runId" in effect.request) ||
              effect.request.runId === undefined
            )
              continue;
            yield* RunAdmission.enqueue(
              effect.request.runId,
              "activationClass" in effect.request
                ? effect.request.activationClass
                : effect.request.type !== "provider-turn.start"
                  ? "continuation"
                  : undefined,
            ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
          }
          // Enqueuing activates the tree; a usage wait's timer must leave its capacity free.
          if (effects.some((effect) => effect.request.type === "run.recover"))
            yield* RunAdmission.reconcile().pipe(Effect.provideService(SqlClient.SqlClient, sql));
          // Do not signal here: callers enqueue inside a larger transaction,
          // and workers must only observe availability after that transaction
          // commits. EventSink owns the corresponding post-commit notification.
        }).pipe(Effect.mapError((cause) => new EffectOutboxError({ operation: "enqueue", cause }))),
      get: (effectId) =>
        sql<EffectRow>`
          SELECT *
          FROM orchestration_v2_effect_outbox
          WHERE effect_id = ${effectId}
          LIMIT 1
        `.pipe(
          Effect.flatMap((rows) => {
            const row = rows[0];
            return row === undefined
              ? Effect.succeed(Option.none())
              : rowToEffect(row).pipe(Effect.map(Option.some));
          }),
          Effect.mapError((cause) => new EffectOutboxError({ operation: "get", effectId, cause })),
        ),
      awaitAvailable: Queue.take(available),
      notifyAvailable,
      listByCommandId: (commandId) =>
        sql<EffectRow>`
          SELECT *
          FROM orchestration_v2_effect_outbox
          WHERE command_id = ${commandId}
          ORDER BY created_at ASC, effect_id ASC
        `.pipe(
          Effect.flatMap((rows) => decodeRows("list", rows)),
          Effect.mapError((cause) =>
            isEffectOutboxError(cause)
              ? cause
              : new EffectOutboxError({ operation: "list", cause }),
          ),
        ),
      unsettledSteerMessageIds: (threadId) =>
        sql<{ message_id: string }>`
          SELECT DISTINCT json_extract(payload_json, '$.messageId') AS message_id
          FROM orchestration_v2_effect_outbox
          WHERE thread_id = ${threadId} AND effect_type = 'provider-turn.steer'
            AND status IN ('pending', 'running')
        `.pipe(
          Effect.map((rows) => rows.map((row) => MessageId.make(row.message_id))),
          Effect.mapError(
            (cause) => new EffectOutboxError({ operation: "unsettled-steers", cause }),
          ),
        ),
      cancelUnsettled: ({ threadId, effectTypes, reason }) =>
        Effect.gen(function* () {
          if (effectTypes.length === 0) return [];
          const now = DateTime.formatIso(yield* DateTime.now);
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET
              status = 'cancelled',
              lease_owner = NULL,
              lease_expires_at = NULL,
              completed_at = ${now},
              updated_at = ${now},
              last_error = ${reason}
            WHERE thread_id = ${threadId}
              AND status IN ('pending', 'running')
              AND effect_type IN ${sql.in(effectTypes)}
            RETURNING effect_id
          `;
          return rows.map(({ effect_id }) => effect_id);
        }).pipe(
          Effect.mapError(
            (cause) => new EffectOutboxError({ operation: "cancel-unsettled", cause }),
          ),
        ),
      signalCancellations: (effectIds) =>
        Effect.gen(function* () {
          yield* Effect.forEach(
            effectIds,
            (effectId) => {
              const signal = cancellationSignals.get(effectId);
              return signal === undefined ? Effect.void : Deferred.succeed(signal, undefined);
            },
            { discard: true },
          );
          yield* signalSettled(effectIds);
          // Cancellation can unblock other pending work on the same thread.
          // This method is deliberately post-commit, so it is also the safe
          // place to wake claimers after the durable status change.
          if (effectIds.length > 0) yield* notifyAvailable(effectIds.length);
        }),
      awaitSettled: (effectId) =>
        Effect.gen(function* () {
          const waiter = yield* Deferred.make<void>();
          // Register before the durable read. Both settlement races are safe, and interrupted
          // clients release their waiter rather than retaining one entry per timed-out request.
          const waiters = settlementWaiters.get(effectId) ?? new Set();
          waiters.add(waiter);
          settlementWaiters.set(effectId, waiters);
          return yield* Effect.gen(function* () {
            const current = yield* service.get(effectId);
            if (Option.isSome(current) && ["pending", "running"].includes(current.value.status))
              yield* Deferred.await(waiter);
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                waiters.delete(waiter);
                if (waiters.size === 0 && settlementWaiters.get(effectId) === waiters)
                  settlementWaiters.delete(effectId);
              }),
            ),
          );
        }),
      awaitCancellation: (effectId) => Deferred.await(cancellationSignal(effectId)),
      clearCancellation: (effectId) =>
        Effect.sync(() => {
          cancellationSignals.delete(effectId);
        }),
      reconcileAfterProcessLoss: Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        const cancelledRows = yield* sql<{ readonly effect_id: string }>`
          UPDATE orchestration_v2_effect_outbox
          SET
            status = 'cancelled',
            lease_owner = NULL,
            lease_expires_at = NULL,
            completed_at = ${now},
            updated_at = ${now},
            last_error = 'Cancelled because the server process ended before the effect completed.'
          WHERE status IN ('pending', 'running')
            AND effect_type IN ${sql.in(PROCESS_BOUND_EFFECT_TYPES)}
            AND (effect_type = 'provider-turn.steer'
              OR NOT ${ExecutionPause.heldSql(sql, sql`orchestration_v2_effect_outbox.thread_id`)})
          RETURNING effect_id
        `;
        const requeuedRows = yield* sql<{ readonly effect_id: string }>`
          UPDATE orchestration_v2_effect_outbox
          SET
            status = 'pending',
            lease_owner = NULL,
            lease_expires_at = NULL,
            available_at = ${now},
            updated_at = ${now},
            last_error = 'Requeued after the previous server process ended.'
          WHERE (status = 'running'
              AND (effect_type IN ${sql.in(REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS)} OR ${ExecutionPause.heldSql(sql, sql`orchestration_v2_effect_outbox.thread_id`)}))
            OR (status = 'pending' AND lease_owner IS NOT NULL)
          RETURNING effect_id
        `;
        yield* signalSettled(cancelledRows.map((row) => row.effect_id));
        if (requeuedRows.length > 0) yield* notifyAvailable(requeuedRows.length);
        // Cancellation may have been committed while reconciling an individual Run. Match its
        // exact provider Turn so a retired earlier attempt cannot settle a redirected steer.
        const steers = yield* sql<{
          thread_id: string;
          message_id: string;
          dispatched: number | null;
        }>`
          SELECT DISTINCT effect.thread_id, message.message_id,
            json_extract(message.payload_json, '$.steerDispatchStarted') AS dispatched
          FROM orchestration_v2_effect_outbox AS effect
          JOIN orchestration_v2_projection_messages AS message
            ON message.thread_id = effect.thread_id
            AND message.message_id = json_extract(effect.payload_json, '$.messageId')
          JOIN orchestration_v2_projection_turn_items AS item
            ON item.thread_id = effect.thread_id
            AND item.type = 'user_message'
            AND item.provider_turn_id = json_extract(effect.payload_json, '$.providerTurnId')
            AND json_extract(item.payload_json, '$.messageId') = message.message_id
          WHERE effect.effect_type = 'provider-turn.steer' AND effect.status IN ('failed', 'cancelled')
            AND json_extract(message.payload_json, '$.delivery') = 'pending'
        `;
        return {
          requeued: requeuedRows.length,
          cancelled: cancelledRows.length,
          ...(steers.length === 0
            ? {}
            : {
                steerDeliveries: steers.map((row) => ({
                  threadId: ThreadId.make(row.thread_id),
                  messageId: MessageId.make(row.message_id),
                  delivery: row.dispatched === 1 ? ("unknown" as const) : ("not_sent" as const),
                })),
              }),
        };
      }).pipe(
        Effect.mapError(
          (cause) => new EffectOutboxError({ operation: "reconcile-process-loss", cause }),
        ),
      ),
      claimNext: ({ workerId, leaseDurationMs, excludeRestartContinuations = false }) =>
        Effect.gen(function* () {
          yield* RunAdmission.admitReady().pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.withTracerEnabled(false),
          );
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);
          const leaseExpiresAt = DateTime.formatIso(
            DateTime.add(now, { milliseconds: Math.max(1, leaseDurationMs) }),
          );
          // Empty safety claims are expected while the daemon is idle. Tracing
          // this query records the full SQL text on every poll and can dominate
          // the local trace without adding actionable information.
          const claimStatement = sql<EffectRow>`
            UPDATE orchestration_v2_effect_outbox
            SET
              status = 'running',
              attempt_count = attempt_count + 1,
              lease_owner = ${workerId},
              lease_expires_at = ${leaseExpiresAt},
              updated_at = ${nowIso},
              last_error = NULL
            WHERE effect_id = (
              SELECT candidate.effect_id
              FROM orchestration_v2_effect_outbox AS candidate
              WHERE ${claimableCandidatePredicate(nowIso, excludeRestartContinuations)}
                AND ${excludeRestartContinuations ? sql`candidate.effect_type != 'provider-runtime.continue'` : sql`1 = 1`}
              ORDER BY candidate.available_at ASC, candidate.created_at ASC, candidate.rowid ASC
              LIMIT 1
            )
            RETURNING *
          `;
          const rows = yield* claimStatement.pipe(Effect.withTracerEnabled(false));
          const row = rows[0];
          if (row === undefined) return Option.none();
          cancellationSignals.set(row.effect_id, Deferred.makeUnsafe<void>());
          return Option.some(yield* rowToEffect(row));
        }).pipe(
          sql.withTransaction,
          Effect.mapError((cause) => new EffectOutboxError({ operation: "claim", cause })),
        ),
      nextClaimableAt: Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        const rows = yield* sql<{ readonly available_at: string | null }>`
          SELECT MIN(candidate.available_at) AS available_at
          FROM orchestration_v2_effect_outbox AS candidate
          WHERE ${claimableCandidatePredicate(undefined, false, now)}
        `.pipe(Effect.withTracerEnabled(false));
        const availableAt = rows[0]?.available_at;
        if (availableAt === undefined || availableAt === null) return Option.none();
        const parsed = DateTime.make(availableAt);
        if (Option.isNone(parsed)) {
          return yield* new EffectOutboxError({
            operation: "next-claimable",
            cause: `Invalid available_at timestamp: ${availableAt}`,
          });
        }
        return parsed;
      }).pipe(
        Effect.mapError((cause) =>
          isEffectOutboxError(cause)
            ? cause
            : new EffectOutboxError({ operation: "next-claimable", cause }),
        ),
      ),
      hold: ({ effectId, workerId }) =>
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET
              status = 'pending',
              attempt_count = attempt_count - 1,
              lease_expires_at = NULL,
              updated_at = ${now}
            WHERE effect_id = ${effectId}
              AND status = 'running'
              AND lease_owner = ${workerId}
            RETURNING effect_id
          `;
          // What waited for this claim in the same Thread can run now.
          if (rows.length === 1) yield* notifyAvailable();
          return rows.length === 1;
        }).pipe(
          Effect.mapError((cause) => new EffectOutboxError({ operation: "hold", effectId, cause })),
        ),
      release: ({ effectId, workerId }) =>
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET lease_owner = NULL, available_at = ${now}, updated_at = ${now}
            WHERE effect_id = ${effectId}
              AND status = 'pending'
              AND lease_owner = ${workerId}
            RETURNING effect_id
          `;
          if (rows.length === 1) yield* notifyAvailable();
        }).pipe(
          Effect.mapError(
            (cause) => new EffectOutboxError({ operation: "release", effectId, cause }),
          ),
        ),
      succeed: ({ effectId, workerId }) =>
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET
              status = 'succeeded',
              lease_owner = NULL,
              lease_expires_at = NULL,
              completed_at = ${now},
              updated_at = ${now},
              last_error = NULL
            WHERE effect_id = ${effectId}
              AND status = 'running'
              AND lease_owner = ${workerId}
            RETURNING effect_id
          `;
          if (rows.length === 1) {
            cancellationSignals.delete(effectId);
            yield* signalSettled([effectId]);
            yield* notifyAvailable();
          }
          return rows.length === 1;
        }).pipe(
          Effect.mapError(
            (cause) => new EffectOutboxError({ operation: "succeed", effectId, cause }),
          ),
        ),
      retry: ({ effectId, workerId, error, delayMs }) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(now);
          const availableAt = DateTime.formatIso(
            DateTime.add(now, { milliseconds: Math.max(0, delayMs) }),
          );
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET
              status = 'pending',
              available_at = ${availableAt},
              lease_owner = NULL,
              lease_expires_at = NULL,
              updated_at = ${nowIso},
              last_error = ${error}
            WHERE effect_id = ${effectId}
              AND status = 'running'
              AND lease_owner = ${workerId}
            RETURNING effect_id
          `;
          if (rows.length === 1) {
            cancellationSignals.delete(effectId);
            yield* notifyAvailable();
          }
          return rows.length === 1;
        }).pipe(
          sql.withTransaction,
          Effect.mapError(
            (cause) => new EffectOutboxError({ operation: "retry", effectId, cause }),
          ),
        ),
      advance: (effectIds) =>
        Effect.gen(function* () {
          if (effectIds.length === 0) return 0;
          const now = DateTime.formatIso(yield* DateTime.now);
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET available_at = ${now}, updated_at = ${now}
            WHERE effect_id IN ${sql.in(effectIds)} AND status = 'pending'
              AND available_at > ${now}
            RETURNING effect_id
          `;
          return rows.length;
        }).pipe(Effect.mapError((cause) => new EffectOutboxError({ operation: "advance", cause }))),
      retryReplaySafe: ({ effectId, effectType, expectedStatus }) =>
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET status = 'pending', available_at = ${now}, lease_owner = NULL,
              lease_expires_at = NULL, completed_at = NULL, updated_at = ${now}
            WHERE effect_id = ${effectId} AND effect_type = ${effectType}
              AND status = ${expectedStatus}
            RETURNING effect_id
          `;
          if (rows.length === 1) {
            cancellationSignals.delete(effectId);
            yield* notifyAvailable();
          }
          return rows.length === 1;
        }).pipe(
          Effect.mapError(
            (cause) => new EffectOutboxError({ operation: "retry-replay-safe", effectId, cause }),
          ),
        ),
      fail: ({ effectId, workerId, error }) =>
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          const rows = yield* sql<{ readonly effect_id: string }>`
            UPDATE orchestration_v2_effect_outbox
            SET
              status = 'failed',
              lease_owner = NULL,
              lease_expires_at = NULL,
              completed_at = ${now},
              updated_at = ${now},
              last_error = ${error}
            WHERE effect_id = ${effectId}
              AND status = 'running'
              AND lease_owner = ${workerId}
            RETURNING effect_id
          `;
          if (rows.length === 1) {
            cancellationSignals.delete(effectId);
            yield* signalSettled([effectId]);
            yield* notifyAvailable();
          }
          return rows.length === 1;
        }).pipe(
          Effect.mapError((cause) => new EffectOutboxError({ operation: "fail", effectId, cause })),
        ),
      pruneSettled: Effect.gen(function* () {
        const cutoff = DateTime.formatIso(
          DateTime.subtractDuration(yield* DateTime.now, SETTLED_EFFECT_RETENTION),
        );
        // Each batch is its own statement, so a large backlog never holds the
        // write lock for long and writers can commit between batches.
        const deleteBatch = sql<{ readonly effect_id: string }>`
          DELETE FROM orchestration_v2_effect_outbox
          WHERE rowid IN (
            SELECT rowid
            FROM orchestration_v2_effect_outbox
            WHERE status IN ('succeeded', 'cancelled')
              AND NOT (status = 'cancelled' AND effect_type = 'provider-session.detach')
              AND completed_at < ${cutoff}
            LIMIT ${PlanLiterals.limit(sql, PRUNE_BATCH_SIZE)}
          )
          RETURNING effect_id
        `;
        let pruned = 0;
        while (true) {
          const deleted = (yield* deleteBatch).length;
          pruned += deleted;
          if (deleted < PRUNE_BATCH_SIZE) return pruned;
          yield* Effect.yieldNow;
        }
      }).pipe(
        Effect.mapError((cause) => new EffectOutboxError({ operation: "prune-settled", cause })),
      ),
    };

    return service;
  }),
);

/** Prunes settled effect rows once the server is active, then every hour. */
export const layerPruneWorker = Layer.effectDiscard(
  Effect.gen(function* () {
    const outbox = yield* EffectOutboxV2;
    yield* forkParked(
      outbox.pruneSettled.pipe(
        Effect.catch((cause) => Effect.logWarning("Failed to prune settled effects", { cause })),
        Effect.repeat(Schedule.spaced(Duration.hours(1))),
      ),
    );
  }),
);
