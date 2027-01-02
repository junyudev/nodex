import { MessageDeliveryTiming, type DeliveryAttempt } from "./MessageDeliveryTiming.ts";
import { readModelPolicyFailure } from "../../../../src/shared/model-policy.ts";
import { awaitsRewrite, type AwaitsRewrite } from "../nodex/MessageMods.ts";
import { providerMessageDelivery } from "./MessageDelivery.ts";
import {
  MessageId,
  ProviderSessionId,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2ProviderThread,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  type RunId,
  ThreadId,
} from "@nodex/runtime-contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";

import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

const yieldToRuntime = Effect.yieldNow.pipe(
  Effect.andThen(
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          setImmediate(resolve);
        }),
    ),
  ),
);

export class ProviderTurnControlError extends Schema.TaggedError<ProviderTurnControlError>()(
  "ProviderTurnControlError",
  {
    threadId: ThreadId,
    operation: Schema.Literals(["interrupt", "restart", "steer"]),
    providerTurnId: ProviderTurnId,
    turnCompleted: Schema.optional(Schema.Boolean),
    /** The Turn is still running; this observation alone does not prove rejection. */
    turnRunning: Schema.optional(Schema.Boolean),
    delivery: Schema.optional(Schema.Literals(["not_dispatched", "rejected", "unknown"])),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isProviderTurnControlError = Schema.is(ProviderTurnControlError);

export const BACKGROUND_TASK_STOP_TIMEOUT_MS = 15_000;

export class ProviderBackgroundWorkError extends Schema.TaggedError<ProviderBackgroundWorkError>()(
  "ProviderBackgroundWorkError",
  { threadId: ThreadId, taskId: Schema.String, cause: Schema.Defect() },
) {}

export interface ProviderTurnControlServiceV2Shape {
  readonly stopBackgroundTask: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId | null;
    readonly providerThreadId: ProviderThreadId;
    readonly taskId: string;
    readonly kind: OrchestrationV2PendingBackgroundTask["kind"];
  }) => Effect.Effect<void, ProviderBackgroundWorkError>;
  /**
   * Stops one native child while its owner keeps working. A child that is `stopping` reports its
   * own end. Of one that had `ended`, what its runtime knows is recorded by the time this returns.
   */
  readonly stopSubagent: (input: {
    readonly nativeTaskId: string;
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly providerThreadId: ProviderThreadId;
    readonly providerTurnId: ProviderTurnId;
  }) => Effect.Effect<
    ProviderAdapter.ProviderAdapterV2SubagentStop["type"],
    ProviderTurnControlError
  >;
  readonly interrupt: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly providerThreadId: ProviderThreadId;
    readonly providerTurnId: ProviderTurnId;
  }) => Effect.Effect<void, ProviderTurnControlError>;
  /**
   * Adds a message to the running provider turn. Hands over nothing while Mods still have to
   * rewrite it, unless the caller gave up on them (`withoutRewrite`).
   */
  readonly steer: (input: {
    readonly claimedAt?: bigint;
    readonly withoutRewrite?: boolean;
    readonly beginDispatch?: (runId: RunId) => Effect.Effect<void, unknown>;
    readonly delivery: "prompt" | "boundary";
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly providerThreadId: ProviderThreadId;
    readonly providerTurnId: ProviderTurnId;
    readonly messageId: MessageId;
    readonly modelPolicyOrigin?: "person" | "nodex-agent" | "agent" | "automatic";
  }) => Effect.Effect<DeliveryAttempt | AwaitsRewrite | void, ProviderTurnControlError>;
  readonly interruptAndAwaitTerminal: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly replacementProviderSessionId?: ProviderSessionId;
    readonly providerThreadId: ProviderThreadId;
    readonly providerTurnId: ProviderTurnId;
    readonly interruptedAttemptId: RunAttemptId;
  }) => Effect.Effect<void, ProviderTurnControlError>;
}

export class ProviderTurnControlServiceV2 extends Context.Service<
  ProviderTurnControlServiceV2,
  ProviderTurnControlServiceV2Shape
>()("nodex/runtime/orchestration-v2/ProviderTurnControlService/ProviderTurnControlServiceV2") {}

export const layer: Layer.Layer<
  ProviderTurnControlServiceV2,
  never,
  | ProjectionStore.ProjectionStoreV2
  | ProviderEventIngestor.ProviderEventIngestorV2
  | ProviderSessionManager.ProviderSessionManagerV2
> = Layer.effect(
  ProviderTurnControlServiceV2,
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;

    /**
     * Stops a native child through its runtime. The end of one that is no longer at work may never
     * have been recorded, as when its notification was lost, so what the runtime knows of it is.
     */
    const stopSubagentIn = Effect.fnUntraced(function* (
      session: ProviderAdapter.ProviderAdapterV2SessionRuntime,
      stop: NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["stopSubagent"]>,
      input: {
        readonly threadId: ThreadId;
        readonly providerThread: OrchestrationV2ProviderThread;
        readonly nativeTaskId: string;
      },
    ) {
      const stopped = yield* stop({
        providerThread: input.providerThread,
        nativeTaskId: input.nativeTaskId,
      }).pipe(Effect.timeout(BACKGROUND_TASK_STOP_TIMEOUT_MS));
      if (stopped.type === "stopping") return stopped.type;
      for (const read of stopped.output)
        for (const event of (yield* read).events)
          yield* ingestor.ingestNormalized({
            providerSessionId: session.providerSessionId,
            providerInstanceId: session.instanceId,
            threadId: input.threadId,
            recovered: true,
            event,
          });
      return stopped.type;
    });

    const load = (input: {
      readonly threadId: ThreadId;
      readonly providerSessionId: ProviderSessionId;
      readonly replacementProviderSessionId?: ProviderSessionId;
      readonly providerThreadId: ProviderThreadId;
      readonly providerTurnId: ProviderTurnId;
      readonly operation: "interrupt" | "restart" | "steer";
      readonly messageId?: MessageId;
    }) =>
      Effect.gen(function* () {
        const context = yield* projections.getProviderControlContext(input.threadId, input);
        const { providerThread, providerTurn } = context;
        if (input.operation === "steer" && context.message?.delivery === "not_sent")
          return yield* new ProviderTurnControlError({
            threadId: input.threadId,
            operation: "steer",
            providerTurnId: input.providerTurnId,
            delivery: "not_dispatched",
            cause: "The steer was cancelled.",
          });
        if (
          input.operation === "steer" &&
          providerTurn?.providerThreadId === input.providerThreadId &&
          providerTurn.status !== "running"
        )
          return yield* new ProviderTurnControlError({
            threadId: input.threadId,
            operation: "steer",
            providerTurnId: input.providerTurnId,
            turnCompleted: true,
            delivery: "not_dispatched",
            cause: "The provider turn ended before the steering message was delivered.",
          });
        const targetsRecordedSession =
          providerThread?.providerSessionId === input.providerSessionId;
        const targetsCommittedReplacement =
          input.operation === "restart" &&
          input.replacementProviderSessionId !== undefined &&
          providerThread?.providerSessionId === input.replacementProviderSessionId;
        if (
          providerThread === undefined ||
          providerTurn === undefined ||
          (!targetsRecordedSession && !targetsCommittedReplacement) ||
          providerTurn.providerThreadId !== providerThread.id
        ) {
          return yield* new ProviderTurnControlError({
            threadId: input.threadId,
            operation: input.operation,
            providerTurnId: input.providerTurnId,
            delivery: "not_dispatched",
            cause: "The recorded provider execution target is no longer valid.",
          });
        }
        // A restart-session command commits the replacement binding before its
        // process-bound effect runs. The old live runtime must still receive
        // the interrupt, but only when the projection matches the exact
        // replacement captured by that same durable effect.
        const interruptProviderThread = targetsRecordedSession
          ? providerThread
          : { ...providerThread, providerSessionId: input.providerSessionId };
        if (providerTurn.status !== "running") {
          return {
            context,
            providerThread: interruptProviderThread,
            providerTurn,
            session: Option.none(),
          };
        }
        const session = yield* sessions.get(input.providerSessionId);
        if (Option.isNone(session)) {
          // Interrupt/restart against a already-released session must not fail
          // the durable effect (and retry 5x). The turn may still look running
          // in projection until recovery/finalization; there is no live adapter
          // to interrupt.
          if (input.operation === "interrupt" || input.operation === "restart") {
            yield* Effect.logWarning(
              "Provider interrupt/restart found no live session; treating as already stopped",
              {
                threadId: input.threadId,
                operation: input.operation,
                providerSessionId: input.providerSessionId,
                providerTurnId: input.providerTurnId,
                providerTurnStatus: providerTurn.status,
              },
            );
            return {
              context,
              providerThread: interruptProviderThread,
              providerTurn,
              session: Option.none(),
            };
          }
          return yield* new ProviderTurnControlError({
            threadId: input.threadId,
            operation: input.operation,
            providerTurnId: input.providerTurnId,
            cause: `Provider session ${input.providerSessionId} is not active.`,
            delivery: "not_dispatched",
          });
        }
        return { context, providerThread: interruptProviderThread, providerTurn, session };
      });

    return ProviderTurnControlServiceV2.of({
      stopBackgroundTask: Effect.fn("ProviderTurnControlServiceV2.stopBackgroundTask")(
        function* (input) {
          if (input.providerSessionId === null) return;
          const records = yield* projections.getThreadRecords(input.threadId, ["providerThreads"]);
          const providerThread = records.providerThreads.find(
            (thread) => thread.id === input.providerThreadId,
          );
          // A replacement runtime cannot own a previous incarnation's background work.
          if (providerThread?.providerSessionId !== input.providerSessionId) return;
          if (providerThread.appThreadId !== input.threadId)
            return yield* Effect.fail(new Error("Background task belongs to a different thread."));
          if (
            providerThread.nativeThreadRef?.nativeId == null ||
            !providerThread.pendingBackgroundTasks?.some((task) => task.taskId === input.taskId)
          )
            return;
          const session = yield* sessions.get(input.providerSessionId);
          if (Option.isNone(session)) return;
          if (input.kind === "subagent" && session.value.stopSubagent !== undefined) {
            yield* stopSubagentIn(session.value, session.value.stopSubagent, {
              threadId: input.threadId,
              providerThread,
              nativeTaskId: input.taskId,
            });
            return;
          }
          if (session.value.stopTask === undefined)
            return yield* Effect.fail(
              new Error("This provider cannot stop an individual background task."),
            );
          yield* session.value.stopTask({ providerThread, taskId: input.taskId, kind: input.kind });
        },
        Effect.timeout(BACKGROUND_TASK_STOP_TIMEOUT_MS),
        (effect, input) =>
          effect.pipe(
            Effect.mapError((cause) => new ProviderBackgroundWorkError({ ...input, cause })),
          ),
      ),
      stopSubagent: (input) =>
        Effect.gen(function* () {
          const loaded = yield* load({ ...input, operation: "interrupt" });
          const session = Option.isSome(loaded.session)
            ? loaded.session
            : yield* sessions.get(input.providerSessionId);
          // Without the session that ran it, nothing will report how the child ended.
          if (Option.isNone(session)) return "ended" as const;
          if (session.value.stopSubagent === undefined)
            return yield* new ProviderTurnControlError({
              threadId: input.threadId,
              operation: "interrupt",
              providerTurnId: input.providerTurnId,
              cause: "The provider does not support stopping a native subagent.",
            });
          return yield* stopSubagentIn(session.value, session.value.stopSubagent, {
            threadId: input.threadId,
            providerThread: loaded.providerThread,
            nativeTaskId: input.nativeTaskId,
          });
        }).pipe(
          Effect.mapError((cause) =>
            isProviderTurnControlError(cause)
              ? cause
              : new ProviderTurnControlError({
                  threadId: input.threadId,
                  operation: "interrupt",
                  providerTurnId: input.providerTurnId,
                  cause,
                }),
          ),
        ),
      interrupt: (input) =>
        Effect.gen(function* () {
          const loaded = yield* load({ ...input, operation: "interrupt" });
          const session = Option.isSome(loaded.session)
            ? loaded.session
            : yield* sessions.get(input.providerSessionId);
          if (Option.isNone(session)) return;
          // A settled turn reaches its adapter too: only the adapter knows
          // whether it still runs work for the thread, and each one either
          // stops it or reports there is nothing left to stop. Background work
          // the projection still shows is settled by the orchestrator after.
          yield* session.value.interruptTurn({
            providerThread: loaded.providerThread,
            providerTurnId: loaded.providerTurn.id,
            requestRuntimeRestart: true,
          });
          // Give native terminal ingestion time to finish before the Stop
          // follow-up repairs a run whose provider no longer reports on it.
          // The wait is real time: ingestion runs on other fibers and never
          // advances a test clock, so a test clock would hold Stop forever.
          yield* Effect.gen(function* () {
            const deadline = (yield* Clock.currentTimeMillis) + 2_000;
            while (
              loaded.providerTurn.status === "running" &&
              (yield* Clock.currentTimeMillis) < deadline
            ) {
              const current = yield* projections.getProviderControlContext(input.threadId, input);
              if (
                current.providerTurn?.status !== "running" &&
                current.attempt?.status !== "running"
              ) {
                return;
              }
              yield* Effect.sleep("10 millis");
            }
          }).pipe(Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()));
        }).pipe(
          Effect.mapError((cause) =>
            isProviderTurnControlError(cause)
              ? cause
              : new ProviderTurnControlError({
                  threadId: input.threadId,
                  operation: "interrupt",
                  providerTurnId: input.providerTurnId,
                  cause,
                }),
          ),
        ),
      interruptAndAwaitTerminal: (input) =>
        Effect.gen(function* () {
          const loaded = yield* load({ ...input, operation: "restart" });
          if (Option.isNone(loaded.session)) {
            // No live adapter: nothing can emit a terminal provider-turn update
            // from interrupt. Do not poll for projection terminalization or the
            // restart effect stalls; let detach/start proceed.
            if (loaded.providerTurn.status === "running") {
              yield* Effect.logWarning(
                "Provider restart interrupt skipped; no live session for a still-projected running turn",
                {
                  threadId: input.threadId,
                  providerSessionId: input.providerSessionId,
                  providerTurnId: input.providerTurnId,
                },
              );
            }
            return;
          }

          yield* loaded.session.value.interruptTurn({
            providerThread: loaded.providerThread,
            providerTurnId: loaded.providerTurn.id,
          });

          for (let remaining = 1_000; remaining > 0; remaining -= 1) {
            const { providerTurn, attempt } = yield* projections.getProviderControlContext(
              input.threadId,
              {
                providerThreadId: input.providerThreadId,
                providerTurnId: input.providerTurnId,
                attemptId: input.interruptedAttemptId,
              },
            );
            if (
              providerTurn !== undefined &&
              providerTurn.status !== "running" &&
              attempt !== undefined &&
              attempt.status !== "running"
            ) {
              return;
            }
            // Provider terminal events are projected on a detached ingestion
            // fiber. Yield through the Node event loop instead of sleeping on
            // Effect's clock so deterministic runtimes cannot deadlock a
            // command that is waiting for that projection.
            yield* yieldToRuntime;
          }
          return yield* new ProviderTurnControlError({
            threadId: input.threadId,
            operation: "restart",
            providerTurnId: input.providerTurnId,
            cause: `Provider turn ${input.providerTurnId} did not terminalize before restart.`,
          });
        }).pipe(
          Effect.mapError((cause) =>
            isProviderTurnControlError(cause)
              ? cause
              : new ProviderTurnControlError({
                  threadId: input.threadId,
                  operation: "restart",
                  providerTurnId: input.providerTurnId,
                  cause,
                }),
          ),
        ),
      steer: (input) =>
        Effect.gen(function* () {
          const context = yield* projections.getProviderControlContext(input.threadId, input);
          const ownership = context.message?.delegatedCompletion;
          if (ownership !== undefined) {
            const projection = yield* projections.getThreadRecords(input.threadId, ["runs"], {
              runIds: [ownership.parentRunId],
            });
            const cohort = projection.runs.find(
              (run) => run.id === ownership.parentRunId,
            )?.delegatedCompletion;
            if (
              cohort?.disposition !== "open" ||
              cohort.delivery?.messageId !== input.messageId ||
              cohort.delivery.generation !== ownership.generation ||
              cohort.delivery.taskIds.length === 0
            )
              return;
          }
          const loaded = yield* load({ ...input, operation: "steer" });
          if (Option.isNone(loaded.session)) return;
          const { message, run } = loaded.context;
          if (message?.delivery === "accepted") return;
          if (message === undefined || run === undefined) {
            return yield* new ProviderTurnControlError({
              threadId: input.threadId,
              operation: "steer",
              providerTurnId: input.providerTurnId,
              cause: "The persisted steering message or target run is missing.",
              delivery: "not_dispatched",
            });
          }
          if (input.withoutRewrite !== true && awaitsRewrite(message))
            return { awaitsRewrite: message.id };
          const timing = yield* MessageDeliveryTiming;
          const timeline =
            input.claimedAt === undefined
              ? undefined
              : timing?.attempt(input.threadId, input.messageId, input.claimedAt);
          yield* timeline?.markEntered ?? Effect.void;
          yield* (
            input.beginDispatch?.(run.id).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderTurnControlError({
                    threadId: input.threadId,
                    operation: "steer",
                    providerTurnId: input.providerTurnId,
                    delivery: "not_dispatched",
                    cause,
                  }),
              ),
            ) ?? Effect.void
          );
          yield* loaded.session.value
            .steerTurn({
              delivery: input.delivery,
              modelPolicyOrigin: input.modelPolicyOrigin ?? "automatic",
              threadId: input.threadId,
              runId: run.id,
              providerThread: loaded.providerThread,
              providerTurnId: loaded.providerTurn.id,
              message: {
                ...providerMessageDelivery(message, loaded.providerThread.driver),
                ...(message.skillInvocations === undefined
                  ? {}
                  : { skillInvocations: message.skillInvocations }),
                createdBy: message.createdBy,
                creationSource: message.creationSource,
                ...(message.scheduledTaskId === undefined
                  ? {}
                  : { scheduledTaskId: message.scheduledTaskId }),
                ...(message.senderThreadId === undefined
                  ? {}
                  : { senderThreadId: message.senderThreadId }),
              },
            })
            .pipe(
              Effect.catch((cause) =>
                Effect.gen(function* () {
                  if (readModelPolicyFailure(cause))
                    return yield* new ProviderTurnControlError({
                      threadId: input.threadId,
                      operation: "steer",
                      providerTurnId: input.providerTurnId,
                      delivery: "not_dispatched",
                      cause,
                    });
                  const current = yield* projections.getProviderControlContext(
                    input.threadId,
                    input,
                  );
                  return yield* new ProviderTurnControlError({
                    threadId: input.threadId,
                    operation: "steer",
                    providerTurnId: input.providerTurnId,
                    turnCompleted:
                      (Schema.is(ProviderAdapter.ProviderAdapterSteerRunError)(cause) &&
                        cause.targetEnded === true) ||
                      (current.providerTurn !== undefined &&
                        current.providerTurn.status !== "running"),
                    turnRunning: current.providerTurn?.status === "running",
                    delivery: Schema.is(ProviderAdapter.ProviderAdapterSteerRunError)(cause)
                      ? (cause.delivery ?? "unknown")
                      : Schema.is(ProviderAdapter.ProviderAdapterSteerRunUnsupportedError)(cause)
                        ? "not_dispatched"
                        : "unknown",
                    cause,
                  });
                }),
              ),
            );
          yield* timeline?.markAccepted(loaded.providerThread.driver) ?? Effect.void;
          return timeline;
        }).pipe(
          Effect.mapError((cause) =>
            isProviderTurnControlError(cause)
              ? cause
              : new ProviderTurnControlError({
                  threadId: input.threadId,
                  operation: "steer",
                  providerTurnId: input.providerTurnId,
                  cause,
                }),
          ),
        ),
    });
  }),
);
