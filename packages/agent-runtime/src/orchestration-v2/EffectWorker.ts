import * as Clock from "effect/Clock";
import { readModelPolicyFailure } from "../../../../src/shared/model-policy.ts";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import { rewriteBeforeDelivery, type AwaitsRewrite } from "../nodex/MessageMods.ts";
import { RetainedModelPolicyOrigin } from "../nodex/ModelPolicy.ts";
import { recoveryCommandId } from "./RunRecovery.ts";
import { CommandId, type RunId } from "@nodex/runtime-contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import {
  increment,
  metricAttributes,
  orchestrationEffectClaimsTotal,
  orchestrationEffectQueueWait,
} from "../observability/Metrics.ts";
import * as RunFinalizationService from "./RunFinalization.ts";
import * as ResourceCleanupService from "./ResourceCleanup.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "./ProviderTurnStartService.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { continueRestartedRun } from "./RestartContinuation.ts";

export class OrchestrationEffectExecutionError extends Schema.TaggedError<OrchestrationEffectExecutionError>()(
  "OrchestrationEffectExecutionError",
  {
    effectId: Schema.String,
    effectType: Schema.String,
    /** A delivery with an unknown outcome cannot safely be replayed. */
    retryable: Schema.optional(Schema.Boolean),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/**
 * Pure interrupt races with hard process teardown or a dead session produce
 * "not active" protocol errors. Retrying those only delays recovery.
 *
 * Do not apply this to `provider-turn.restart`: that compound effect also runs
 * detach and start. Swallowing a start failure that happens to mention
 * "is not active" would drop the outbox item without ever starting the
 * replacement turn.
 */
export function isNonRetryableProviderTurnControlFailure(
  effectType: string,
  errorText: string,
): boolean {
  if (effectType !== "provider-turn.interrupt") {
    return false;
  }
  return (
    /is not active/i.test(errorText) ||
    /hard teardown is already in progress/i.test(errorText) ||
    /treating as already interrupted/i.test(errorText) ||
    /treating as already stopped/i.test(errorText)
  );
}

/**
 * A delivery did nothing yet, because its message is not ready. It runs again after `until`, which
 * can take minutes and always ends.
 */
export interface DeliveryWait {
  readonly until: Effect.Effect<void>;
}

const isDeliveryWait = (outcome: unknown): outcome is DeliveryWait =>
  Predicate.hasProperty(outcome, "until");

export interface OrchestrationEffectExecutorV2Shape {
  readonly settleFailedSteer?: (effect: EffectOutbox.OrchestrationEffectV2) => Effect.Effect<void>;
  /**
   * Runs one claimed effect. `willRetry` is true when the worker will retry a
   * failure, so a step can fail and try again instead of settling the run.
   */
  readonly execute: (
    effect: EffectOutbox.OrchestrationEffectV2,
    options?: { readonly willRetry: boolean; readonly claimedAt?: bigint },
  ) => Effect.Effect<void | DeliveryWait, OrchestrationEffectExecutionError>;
}

export class OrchestrationEffectExecutorV2 extends Context.Service<
  OrchestrationEffectExecutorV2,
  OrchestrationEffectExecutorV2Shape
>()("nodex/runtime/orchestration-v2/EffectWorker/OrchestrationEffectExecutorV2") {}

export const layerExecutor: Layer.Layer<
  OrchestrationEffectExecutorV2,
  never,
  | ProviderSessionManager.ProviderSessionManagerV2
  | RunFinalizationService.RunFinalizationService
  | CheckpointRollbackService.CheckpointRollbackServiceV2
  | ProviderTurnControlService.ProviderTurnControlServiceV2
  | ProviderTurnStartService.ProviderTurnStartServiceV2
  | RuntimeRequestService.RuntimeRequestServiceV2
  | ThreadManagementService.ThreadManagementService
  | ServerSettings.ServerSettingsService
> = Layer.effect(
  OrchestrationEffectExecutorV2,
  Effect.gen(function* () {
    const runFinalization = yield* RunFinalizationService.RunFinalizationService;
    const resourceCleanup = yield* ResourceCleanupService.ResourceCleanupService;
    const checkpointRollback = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
    const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const providerTurnControl = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
    const providerTurnStart = yield* ProviderTurnStartService.ProviderTurnStartServiceV2;
    const runtimeRequests = yield* RuntimeRequestService.RuntimeRequestServiceV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const settings = yield* ServerSettings.ServerSettingsService;
    const { messageMods } = yield* ExecutionHost.ExecutionHost;
    // Deliveries whose rewrite could not be recorded, not even as skipped. They go with the checked
    // words, because asking the Mods again could go on forever.
    const withoutRewrite = new Set<string>();
    const rewriteFirst = (
      effect: EffectOutbox.OrchestrationEffectV2,
      { awaitsRewrite: messageId }: AwaitsRewrite,
    ): DeliveryWait => ({
      until: rewriteBeforeDelivery({
        host: messageMods,
        threads,
        threadId: effect.threadId,
        messageId,
        effectId: effect.id,
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.sync(() => withoutRewrite.add(effect.id)).pipe(
                Effect.andThen(
                  Effect.logWarning("A message goes to its Agent without its Mods' rewrite", {
                    threadId: effect.threadId,
                    messageId,
                    cause,
                  }),
                ),
              ),
        ),
      ),
    });
    const startTurn = (
      effect: EffectOutbox.OrchestrationEffectV2,
      runId: RunId,
      options: { readonly willRetry: boolean; readonly claimedAt?: bigint },
    ) =>
      providerTurnStart
        .start({
          threadId: effect.threadId,
          runId,
          withoutRewrite: withoutRewrite.has(effect.id),
          ...options,
        })
        .pipe(Effect.map((answer) => (answer ? rewriteFirst(effect, answer) : undefined)));
    return OrchestrationEffectExecutorV2.of({
      settleFailedSteer: (effect) =>
        Effect.gen(function* () {
          if (effect.request.type !== "provider-turn.steer") return;
          const { messageId } = effect.request;
          const { messages } = yield* threads.getThreadRecords(effect.threadId, ["messages"], {
            messageIds: [messageId],
          });
          const message = messages[0];
          if (message?.delivery !== "pending") return;
          yield* threads.dispatch({
            type: "message.delivery.update",
            commandId: CommandId.make(`command:steer-terminal:${effect.id}`),
            threadId: effect.threadId,
            messageId,
            delivery: message.steerDispatchStarted ? "unknown" : "not_sent",
          });
        }).pipe(
          Effect.catchCause((cause) => Effect.logWarning("Could not settle terminal steer", cause)),
        ),
      execute: (effect, options) => {
        const willRetry = options?.willRetry ?? false;
        switch (effect.request.type) {
          case "run.recover":
            return threads
              .dispatch({
                type: "run.recover",
                threadId: effect.threadId,
                runId: effect.request.runId,
                attemptOrdinal: effect.request.attemptOrdinal,
                commandId: recoveryCommandId(effect.request.runId, effect.request.attemptOrdinal),
              })
              .pipe(
                Effect.asVoid,
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "provider-runtime.continue": {
            const sourceRunId = effect.request.sourceRunId;
            return continueRestartedRun({ threadId: effect.threadId, sourceRunId }).pipe(
              Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
              Effect.provideService(ServerSettings.ServerSettingsService, settings),
              // A continuation that will never run still owes a delegated parent a result.
              Effect.tapError(() =>
                willRetry
                  ? Effect.void
                  : threads.recoverDelegatedTask(effect.threadId, sourceRunId),
              ),
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          }
          case "side-chat.discard-native":
            return providerSessions.discardSideChatNative(effect.threadId).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "provider-session.detach":
            return providerSessions
              .detach({
                providerSessionId: effect.request.providerSessionId,
                threadId: effect.threadId,
                ...(effect.request.detail === undefined ? {} : { detail: effect.request.detail }),
                ...(effect.request.revokeMcpCredential === undefined
                  ? {}
                  : { revokeMcpCredential: effect.request.revokeMcpCredential }),
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "provider-turn.start":
            return startTurn(effect, effect.request.runId, {
              willRetry,
              ...(options?.claimedAt === undefined ? {} : { claimedAt: options.claimedAt }),
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "provider-turn.interrupt": {
            const target = {
              threadId: effect.threadId,
              providerSessionId: effect.request.providerSessionId,
              providerThreadId: effect.request.providerThreadId,
              providerTurnId: effect.request.providerTurnId,
            };
            const { subagent } = effect.request;
            if (subagent !== undefined)
              return providerTurnControl
                .stopSubagent({ ...target, nativeTaskId: subagent.nativeTaskId })
                .pipe(
                  // A subagent told to stop reports its own end. Of one that had ended, everything
                  // known is recorded, so whatever still shows as running never will be.
                  Effect.flatMap((stop) =>
                    stop === "stopping"
                      ? Effect.void
                      : threads.dispatch({
                          type: "subagent.settle",
                          commandId: CommandId.make(`${effect.id}:subagent-settled`),
                          threadId: effect.threadId,
                          subagentId: subagent.id,
                        }),
                  ),
                  Effect.mapError(
                    (cause) =>
                      new OrchestrationEffectExecutionError({
                        effectId: effect.id,
                        effectType: effect.request.type,
                        cause,
                      }),
                  ),
                );
            return providerTurnControl.interrupt(target).pipe(
              Effect.catch((cause) =>
                isNonRetryableProviderTurnControlFailure(
                  effect.request.type,
                  Cause.pretty(Cause.fail(cause)),
                )
                  ? Effect.void
                  : Effect.fail(cause),
              ),
              // The provider has stopped what it still ran and reported it.
              // Whatever the thread still shows on that provider thread is
              // work no process will report on, so the Stop ends it too.
              // One Stop can interrupt several provider threads, so the
              // settle is keyed by effect, not by the Stop command.
              Effect.andThen(
                threads.dispatch({
                  type: "thread.background-work.settle",
                  commandId: CommandId.make(`${effect.id}:background-work-settled`),
                  threadId: effect.threadId,
                  providerThreadId: effect.request.providerThreadId,
                  providerTurnId: effect.request.providerTurnId,
                }),
              ),
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          }
          case "provider-task.stop": {
            const { taskId, providerSessionId } = effect.request;
            return providerTurnControl
              .stopBackgroundTask({
                threadId: effect.threadId,
                providerSessionId: effect.request.providerSessionId,
                providerThreadId: effect.request.providerThreadId,
                taskId: effect.request.taskId,
                kind: effect.request.kind,
              })
              .pipe(
                Effect.timeout(ProviderTurnControlService.BACKGROUND_TASK_STOP_TIMEOUT_MS),
                Effect.andThen(
                  threads.dispatch({
                    type: "background-task.settle",
                    commandId: CommandId.make(`${effect.id}:settled`),
                    threadId: effect.threadId,
                    providerThreadId: effect.request.providerThreadId,
                    providerSessionId,
                    taskId,
                    turnItemIds: effect.request.turnItemIds,
                  }),
                ),
                Effect.asVoid,
                // Stop is a single user attempt. A failed/unknown stop leaves its roster
                // visible for another explicit request, without holding later turn effects.
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.interrupt
                    : Effect.logWarning("Background task stop did not settle", {
                        effectId: effect.id,
                        taskId,
                        cause,
                      }),
                ),
              );
          }
          case "queue.wake":
            return threads
              .dispatch({
                type: "queue.wake",
                commandId: CommandId.make(`command:${effect.id}`),
                threadId: effect.threadId,
              })
              .pipe(
                Effect.asVoid,
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "pending-steer.expire":
            return threads
              .dispatch({
                type: "pending-steer.expire",
                commandId: CommandId.make(`command:expire-steer:${effect.id}`),
                threadId: effect.threadId,
                runId: effect.request.runId,
              })
              .pipe(
                Effect.asVoid,
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "provider-turn.steer": {
            const steerRequest = effect.request;
            const recordDelivery = (delivery: "accepted" | "unknown" | "not_sent") =>
              threads
                .dispatch({
                  type: "message.delivery.update",
                  commandId: CommandId.make(`command:steer-delivery:${effect.id}:${delivery}`),
                  threadId: effect.threadId,
                  messageId: steerRequest.messageId,
                  delivery,
                })
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new OrchestrationEffectExecutionError({
                        effectId: effect.id,
                        effectType: effect.request.type,
                        retryable: false,
                        cause,
                      }),
                  ),
                  Effect.asVoid,
                );
            return providerTurnControl
              .steer({
                delivery: steerRequest.delivery,
                modelPolicyOrigin: steerRequest.modelPolicyOrigin ?? "automatic",
                threadId: effect.threadId,
                providerSessionId: steerRequest.providerSessionId,
                providerThreadId: steerRequest.providerThreadId,
                providerTurnId: steerRequest.providerTurnId,
                messageId: steerRequest.messageId,
                withoutRewrite: withoutRewrite.has(effect.id),
                beginDispatch: (runId) =>
                  threads
                    .dispatch({
                      type: "message.steer-dispatch.begin",
                      commandId: CommandId.make(`command:steer-dispatch:${effect.id}`),
                      threadId: effect.threadId,
                      messageId: steerRequest.messageId,
                      runId,
                    })
                    .pipe(Effect.asVoid),
                ...(options?.claimedAt === undefined ? {} : { claimedAt: options.claimedAt }),
              })
              .pipe(
                Effect.flatMap((answer) =>
                  Effect.gen(function* () {
                    if (answer && "awaitsRewrite" in answer) return rewriteFirst(effect, answer);
                    yield* recordDelivery("accepted");
                    yield* answer?.finish ?? Effect.void;
                    const { messageId } = steerRequest;
                    const projection = yield* threads.getThreadRecords(
                      effect.threadId,
                      ["messages"],
                      { messageIds: [messageId] },
                    );
                    const message = projection.messages.find((row) => row.id === messageId);
                    if (message?.delegatedCompletion === undefined) return;
                    yield* threads.dispatch({
                      type: "notification.delivery.accept",
                      commandId: CommandId.make(`command:mailbox-accepted:${effect.id}`),
                      threadId: effect.threadId,
                      messageId: message.id,
                    });
                  }).pipe(
                    Effect.mapError((cause) =>
                      Schema.is(OrchestrationEffectExecutionError)(cause)
                        ? cause
                        : new OrchestrationEffectExecutionError({
                            effectId: effect.id,
                            effectType: effect.request.type,
                            retryable: false,
                            cause,
                          }),
                    ),
                  ),
                ),
                Effect.catch((error) =>
                  Effect.gen(function* () {
                    if (Schema.is(OrchestrationEffectExecutionError)(error)) return yield* error;
                    if (readModelPolicyFailure(error)) {
                      yield* recordDelivery("not_sent");
                      return yield* new OrchestrationEffectExecutionError({
                        effectId: effect.id,
                        effectType: effect.request.type,
                        retryable: false,
                        cause: error,
                      });
                    }
                    if (error.delivery === "unknown") return yield* recordDelivery("unknown");
                    // A definite miss admits this same message against the chat's current reply.
                    const turnCompleted = "turnCompleted" in error && error.turnCompleted === true;
                    const turnRunning = "turnRunning" in error && error.turnRunning === true;
                    if (
                      (!turnCompleted && !turnRunning) ||
                      effect.request.type !== "provider-turn.steer"
                    )
                      return yield* recordDelivery("not_sent");
                    const messageId = effect.request.messageId;
                    const { messages } = yield* threads.getThreadRecords(
                      effect.threadId,
                      ["messages"],
                      { messageIds: [messageId] },
                    );
                    const message = messages.find((item) => item.id === messageId);
                    // Read the steered message's Run by identity, never the Thread's history.
                    const run =
                      message?.runId === null || message?.runId === undefined
                        ? undefined
                        : (yield* threads.getThreadRecords(effect.threadId, ["runs"], {
                            runIds: [message.runId],
                          })).runs[0];
                    if (message?.delivery === "not_sent" || message?.delivery === "accepted")
                      return;
                    if (message === undefined || run === undefined)
                      return yield* recordDelivery("not_sent");
                    if (!turnCompleted && message.createdBy === "user")
                      return yield* recordDelivery("not_sent");
                    // Reuse the message identity and a stable command receipt so an outbox
                    // retry cannot append a duplicate message or start a second follow-up.
                    yield* threads
                      .dispatch({
                        type: "message.dispatch",
                        commandId: CommandId.make(`command:steer-follow-up:${effect.id}`),
                        continuationOfRunId: run.id,
                        ...(message.delegatedCompletion === undefined &&
                        message.notification === undefined &&
                        turnCompleted
                          ? {
                              steerMiss: {
                                runId: run.id,
                                providerTurnId: steerRequest.providerTurnId,
                              },
                              deliveryIntent: "steer" as const,
                              steerTarget: { type: "run" as const, runId: run.id },
                            }
                          : {}),
                        threadId: effect.threadId,
                        messageId: message.id,
                        text: message.text,
                        ...(message.questionReplies === undefined
                          ? {}
                          : { questionReplies: message.questionReplies }),
                        ...(message.skillInvocations === undefined
                          ? {}
                          : { skillInvocations: message.skillInvocations }),
                        ...(message.context ? { context: message.context } : {}),
                        attachments: message.attachments,
                        // A user's follow-up starts on the thread's saved selection,
                        // which already holds the steer's choice. A delegated
                        // completion stays pinned to the run it reports to.
                        ...(message.delegatedCompletion === undefined
                          ? {}
                          : { modelSelection: run.modelSelection }),
                        dispatchMode: {
                          type:
                            message.delegatedCompletion === undefined &&
                            message.notification === undefined &&
                            turnCompleted
                              ? "start_immediately"
                              : "queue_after_active",
                        },
                        createdBy: message.createdBy,
                        creationSource: message.creationSource,
                        ...(message.delegatedCompletion === undefined
                          ? {}
                          : { delegatedCompletion: message.delegatedCompletion }),
                        ...(message.delegatedQuestion === undefined
                          ? {}
                          : { delegatedQuestion: message.delegatedQuestion }),
                        ...(message.notification === undefined
                          ? {}
                          : { notification: message.notification }),
                        ...(message.scheduledTaskId === undefined
                          ? {}
                          : { scheduledTaskId: message.scheduledTaskId }),
                        ...(message.senderThreadId === undefined
                          ? {}
                          : { senderThreadId: message.senderThreadId }),
                        ...(message.respondedBy === undefined
                          ? {}
                          : { respondedBy: message.respondedBy }),
                      })
                      .pipe(
                        Effect.provideService(
                          RetainedModelPolicyOrigin,
                          effect.request.modelPolicyOrigin ?? "automatic",
                        ),
                        Effect.catch((cause) =>
                          recordDelivery("not_sent").pipe(
                            Effect.andThen(
                              readModelPolicyFailure(cause)
                                ? Effect.fail(
                                    new OrchestrationEffectExecutionError({
                                      effectId: effect.id,
                                      effectType: effect.request.type,
                                      retryable: false,
                                      cause,
                                    }),
                                  )
                                : Effect.logWarning("Steer could not be readmitted", {
                                    threadId: effect.threadId,
                                    messageId: message.id,
                                    cause,
                                  }),
                            ),
                          ),
                        ),
                      );
                  }),
                ),
                Effect.mapError((cause) =>
                  Schema.is(OrchestrationEffectExecutionError)(cause)
                    ? cause
                    : new OrchestrationEffectExecutionError({
                        effectId: effect.id,
                        effectType: effect.request.type,
                        cause,
                      }),
                ),
              );
          }
          case "provider-turn.restart":
            return providerTurnControl
              .interruptAndAwaitTerminal({
                threadId: effect.threadId,
                providerSessionId: effect.request.providerSessionId,
                providerThreadId: effect.request.providerThreadId,
                providerTurnId: effect.request.providerTurnId,
                interruptedAttemptId: effect.request.interruptedAttemptId,
                ...(effect.request.sessionTransition?.type === "replace"
                  ? {
                      replacementProviderSessionId:
                        effect.request.sessionTransition.replacementProviderSessionId,
                    }
                  : {}),
              })
              .pipe(
                Effect.andThen(
                  effect.request.sessionTransition?.type === "replace"
                    ? providerSessions.detach({
                        providerSessionId: effect.request.providerSessionId,
                        threadId: effect.threadId,
                        detail: "Selection change requires a provider session restart.",
                      })
                    : effect.request.sessionTransition?.type === "detach"
                      ? providerSessions.detach({
                          providerSessionId: effect.request.providerSessionId,
                          threadId: effect.threadId,
                          detail: "Provider thread handoff replaced this session binding.",
                        })
                      : Effect.void,
                ),
                Effect.andThen(
                  startTurn(effect, effect.request.runId, {
                    willRetry,
                    ...(options?.claimedAt === undefined ? {} : { claimedAt: options.claimedAt }),
                  }),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "runtime-request.respond":
            return runtimeRequests
              .respond({
                modelPolicyOrigin: effect.request.modelPolicyOrigin ?? "automatic",
                threadId: effect.threadId,
                ...(effect.request.providerSessionId === undefined
                  ? {}
                  : { providerSessionId: effect.request.providerSessionId }),
                requestId: effect.request.requestId,
                ...(effect.request.decision === undefined
                  ? {}
                  : { decision: effect.request.decision }),
                ...(effect.request.optionId === undefined
                  ? {}
                  : { optionId: effect.request.optionId }),
                ...(effect.request.feedback === undefined
                  ? {}
                  : { feedback: effect.request.feedback }),
                ...(effect.request.answers === undefined
                  ? {}
                  : { answers: effect.request.answers }),
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      retryable: cause.retryable !== false,
                      cause,
                    }),
                ),
              );
          case "provider-thread.rollback":
            return checkpointRollback
              .execute({
                threadId: effect.threadId,
                requestId: effect.commandId,
                providerThreadId: effect.request.providerThreadId,
                checkpointId: effect.request.checkpointId,
                scopeId: effect.request.scopeId,
                ...(effect.request.beforeRunId === undefined
                  ? {}
                  : { beforeRunId: effect.request.beforeRunId }),
                ...(effect.request.restoreFiles === undefined
                  ? {}
                  : { restoreFiles: effect.request.restoreFiles }),
              })
              .pipe(
                // The last failed attempt tells waiting clients it failed,
                // instead of leaving them to time out. Clients get a fixed
                // message; the worker logs the full cause for each attempt.
                Effect.tapCause((cause) =>
                  willRetry || Cause.hasInterruptsOnly(cause)
                    ? Effect.void
                    : threads
                        .dispatch({
                          type: "checkpoint.rollback.fail",
                          commandId: CommandId.make(`${effect.commandId}:rollback-failed`),
                          threadId: effect.threadId,
                          requestId: effect.commandId,
                          message: CheckpointRollbackService.ROLLBACK_FAILED_MESSAGE,
                        })
                        .pipe(
                          Effect.catchCause((recordCause) =>
                            Effect.logWarning("Failed to record rollback failure", {
                              effectId: effect.id,
                              cause: recordCause,
                            }),
                          ),
                        ),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "checkpoint.capture":
            return runFinalization
              .finalize({
                threadId: effect.threadId,
                runId: effect.request.runId,
                scopeId: effect.request.scopeId,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
          case "terminal.cleanup":
            return resourceCleanup.cleanupTerminals(effect.threadId).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "preview.cleanup":
            return resourceCleanup.cleanupPreviews(effect.threadId).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "attachment.cleanup":
            return resourceCleanup.cleanupAttachments(effect.request.attachmentIds).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationEffectExecutionError({
                    effectId: effect.id,
                    effectType: effect.request.type,
                    cause,
                  }),
              ),
            );
          case "delegated-tasks.stop":
            return threads
              .stopDelegatedTasks({
                threadId: effect.threadId,
                commandId: effect.commandId,
                reason: effect.request.reason,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OrchestrationEffectExecutionError({
                      effectId: effect.id,
                      effectType: effect.request.type,
                      cause,
                    }),
                ),
              );
        }
      },
    });
  }),
);

export class OrchestrationEffectWorkerError extends Schema.TaggedError<OrchestrationEffectWorkerError>()(
  "OrchestrationEffectWorkerError",
  {
    operation: Schema.String,
    effectId: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isOrchestrationEffectWorkerError = Schema.is(OrchestrationEffectWorkerError);

export interface OrchestrationEffectWorkerV2Shape {
  readonly awaitWork: Effect.Effect<void>;
  readonly runOnce: Effect.Effect<boolean, OrchestrationEffectWorkerError>;
  readonly runRecoveryOnce: Effect.Effect<boolean, OrchestrationEffectWorkerError>;
  readonly nextClaimableAt: Effect.Effect<
    Option.Option<DateTime.Utc>,
    OrchestrationEffectWorkerError
  >;
  readonly drain: (maxEffects?: number) => Effect.Effect<number, OrchestrationEffectWorkerError>;
}

export class OrchestrationEffectWorkerV2 extends Context.Service<
  OrchestrationEffectWorkerV2,
  OrchestrationEffectWorkerV2Shape
>()("nodex/runtime/orchestration-v2/EffectWorker/OrchestrationEffectWorkerV2") {}

export interface OrchestrationEffectWorkerOptions {
  readonly workerId?: string;
  readonly leaseDurationMs?: number;
  readonly maxAttempts?: number;
}

export const layerWithOptions = (
  options: OrchestrationEffectWorkerOptions = {},
): Layer.Layer<
  OrchestrationEffectWorkerV2,
  never,
  EffectOutbox.EffectOutboxV2 | OrchestrationEffectExecutorV2
> =>
  Layer.effect(
    OrchestrationEffectWorkerV2,
    Effect.gen(function* () {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const executor = yield* OrchestrationEffectExecutorV2;
      const workerId = options.workerId ?? `orchestration-v2:${process.pid}`;
      const leaseDurationMs = Math.max(1, options.leaseDurationMs ?? 30_000);
      const maxAttempts = Math.max(1, options.maxAttempts ?? 5);
      const waits = yield* FiberSet.make<void>();
      const wasCancelled = (effectId: string) =>
        outbox.get(effectId).pipe(
          Effect.map(
            Option.match({
              onNone: () => false,
              onSome: (effect) => effect.status === "cancelled",
            }),
          ),
        );
      /** A claim can end under its worker only because the effect was cancelled. */
      const endedClaim = Effect.fnUntraced(function* (effectId: string, operation: string) {
        if (yield* wasCancelled(effectId)) return true;
        return yield* new OrchestrationEffectWorkerError({
          operation,
          effectId,
          cause: "The worker no longer owns the effect lease.",
        });
      });
      const requeueClaim = (
        effect: EffectOutbox.OrchestrationEffectV2,
        cause: Cause.Cause<unknown>,
      ) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : outbox
              .retry({
                effectId: effect.id,
                workerId,
                error: `Worker failed before settling the claimed effect: ${Cause.pretty(cause)}`,
                delayMs: 0,
              })
              .pipe(
                Effect.flatMap((requeued) =>
                  requeued
                    ? Effect.logWarning("Requeued effect after unexpected worker failure", {
                        effectId: effect.id,
                        effectType: effect.request.type,
                      })
                    : Effect.logWarning("Could not requeue effect after worker lost its lease", {
                        effectId: effect.id,
                        effectType: effect.request.type,
                      }),
                ),
                Effect.catchCause((requeueCause) =>
                  Effect.logError("Failed to requeue effect after unexpected worker failure", {
                    effectId: effect.id,
                    effectType: effect.request.type,
                    error: Cause.pretty(requeueCause),
                  }),
                ),
              );
      const terminalizeClaim = (
        effect: EffectOutbox.OrchestrationEffectV2,
        cause: Cause.Cause<unknown>,
      ) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.void;
        return outbox
          .fail({
            effectId: effect.id,
            workerId,
            error: `Worker failed to settle a process-bound effect after execution started: ${Cause.pretty(cause)}`,
          })
          .pipe(
            Effect.flatMap((failed) =>
              failed
                ? (executor.settleFailedSteer?.(effect) ?? Effect.void).pipe(
                    Effect.andThen(
                      Effect.logError(
                        "Terminalized process-bound effect after settlement failure",
                        {
                          effectId: effect.id,
                          effectType: effect.request.type,
                        },
                      ),
                    ),
                  )
                : Effect.logWarning(
                    "Could not terminalize process-bound effect after worker lost its lease",
                    {
                      effectId: effect.id,
                      effectType: effect.request.type,
                    },
                  ),
            ),
            Effect.catchCause((failCause) =>
              Effect.logError(
                "Failed to terminalize process-bound effect after settlement failure",
                {
                  effectId: effect.id,
                  effectType: effect.request.type,
                  error: Cause.pretty(failCause),
                },
              ),
            ),
          );
      };
      const recoverPostSuccessSettlement = (
        effect: EffectOutbox.OrchestrationEffectV2,
        cause: Cause.Cause<unknown>,
      ) =>
        effect.request.type !== "provider-task.stop" &&
        EffectOutbox.REPLAY_SAFE_EFFECT_TYPES_AFTER_PROCESS_LOSS.some(
          (effectType) => effectType === effect.request.type,
        )
          ? requeueClaim(effect, cause)
          : terminalizeClaim(effect, cause);

      /** Gives this worker back while a message is not ready, and lets its delivery run after that. */
      const holdDelivery = (
        effect: EffectOutbox.OrchestrationEffectV2,
        wait: DeliveryWait,
        cancellation: Effect.Effect<"cancelled">,
      ) =>
        Effect.gen(function* () {
          if (!(yield* outbox.hold({ effectId: effect.id, workerId }))) {
            yield* outbox.clearCancellation(effect.id);
            return yield* endedClaim(effect.id, "hold");
          }
          yield* FiberSet.run(
            waits,
            Effect.raceFirst(wait.until.pipe(Effect.as("ready" as const)), cancellation).pipe(
              // The next claim arms a signal of its own, so this one goes before the row is free.
              Effect.tap(() => outbox.clearCancellation(effect.id)),
              Effect.flatMap((outcome) =>
                outcome === "cancelled"
                  ? Effect.void
                  : outbox.release({ effectId: effect.id, workerId }).pipe(
                      Effect.tapError((cause) =>
                        Effect.logWarning("Could not release a held delivery yet", {
                          effectId: effect.id,
                          cause,
                        }),
                      ),
                      Effect.retry(Schedule.spaced("1 second")),
                      Effect.orDie,
                    ),
              ),
            ),
          );
          return true;
        }).pipe(
          Effect.onError((cause) => requeueClaim(effect, cause)),
          Effect.uninterruptible,
        );

      const runOnce = (excludeRestartContinuations = false) =>
        Effect.gen(function* () {
          const claimExit = yield* Effect.exit(
            outbox.claimNext({ workerId, leaseDurationMs, excludeRestartContinuations }),
          );
          yield* increment(orchestrationEffectClaimsTotal, {
            result: Exit.isFailure(claimExit)
              ? "error"
              : Option.isNone(claimExit.value)
                ? "empty"
                : "claimed",
          });
          if (Exit.isFailure(claimExit)) return yield* Effect.failCause(claimExit.cause);
          const claimed = claimExit.value;
          if (Option.isNone(claimed)) {
            return false;
          }
          const effect = claimed.value;
          const claimedAt = yield* Clock.monotonicTimeNanos;
          // Arm the process-local cancellation signal before re-reading durable
          // state. A cancellation that commits after the row read has begun can
          // then still win the execution race instead of falling into the gap
          // between the read and signal registration.
          const cancellation = outbox
            .awaitCancellation(effect.id)
            .pipe(Effect.as("cancelled" as const));
          const cancelledBeforeExecution = yield* Effect.gen(function* () {
            const claimedAt = DateTime.toEpochMillis(yield* DateTime.now);
            const eligibleAt = Math.max(
              DateTime.toEpochMillis(DateTime.makeUnsafe(effect.createdAt)),
              DateTime.toEpochMillis(DateTime.makeUnsafe(effect.availableAt)),
            );
            yield* Metric.update(
              Metric.withAttributes(
                orchestrationEffectQueueWait,
                metricAttributes({ effect_type: effect.request.type }),
              ),
              Duration.millis(Math.max(0, claimedAt - eligibleAt)),
            );
            // Cancellation can commit after the durable claim but before the
            // process-local Deferred is registered. Re-read the authoritative row
            // once before starting external work; later cancellations use the
            // Deferred raced below.
            if (yield* wasCancelled(effect.id)) {
              yield* outbox.clearCancellation(effect.id);
              return true;
            }
            return false;
          }).pipe(Effect.onError((cause) => requeueClaim(effect, cause)));
          if (cancelledBeforeExecution) return true;

          const singleAttempt = effect.request.type === "provider-task.stop";
          const execution = executor
            .execute(effect, {
              willRetry: !singleAttempt && effect.attemptCount < maxAttempts,
              claimedAt,
            })
            .pipe(
              Effect.map((outcome) => (isDeliveryWait(outcome) ? outcome : ("executed" as const))),
            );
          const exit = yield* Effect.exit(Effect.raceFirst(execution, cancellation)).pipe(
            // A delivery that waits stays cancellable until its wait ends.
            Effect.onExit((settled) =>
              Exit.isSuccess(settled) &&
              Exit.isSuccess(settled.value) &&
              isDeliveryWait(settled.value.value)
                ? Effect.void
                : outbox.clearCancellation(effect.id),
            ),
          );
          if (Exit.isSuccess(exit) && exit.value === "cancelled") {
            return true;
          }
          if (Exit.isSuccess(exit) && isDeliveryWait(exit.value))
            return yield* holdDelivery(effect, exit.value, cancellation);
          if (Exit.isSuccess(exit)) {
            return yield* Effect.gen(function* () {
              const completed = yield* outbox.succeed({ effectId: effect.id, workerId });
              return completed || (yield* endedClaim(effect.id, "complete"));
            }).pipe(Effect.onError((cause) => recoverPostSuccessSettlement(effect, cause)));
          }

          const error = Cause.pretty(exit.cause);
          const failure = Cause.findErrorOption(exit.cause);
          const retryable =
            Option.isNone(failure) ||
            (readModelPolicyFailure(failure.value) === null && failure.value.retryable !== false);
          const nonRetryable =
            singleAttempt || isNonRetryableProviderTurnControlFailure(effect.request.type, error);
          yield* Effect.logWarning("Orchestration effect execution failed", {
            effectId: effect.id,
            effectType: effect.request.type,
            attemptCount: effect.attemptCount,
            nonRetryable,
            error,
          });
          // Prefer succeed for terminal interrupt races so the outbox does not
          // keep a failed interrupt around; fail only when we must not retry.
          const updated = nonRetryable
            ? yield* outbox
                .succeed({ effectId: effect.id, workerId })
                .pipe(Effect.onError((cause) => terminalizeClaim(effect, cause)))
            : !retryable || effect.attemptCount >= maxAttempts
              ? yield* outbox
                  .fail({ effectId: effect.id, workerId, error })
                  .pipe(Effect.onError((cause) => terminalizeClaim(effect, cause)))
              : yield* outbox
                  .retry({
                    effectId: effect.id,
                    workerId,
                    error,
                    delayMs: Math.min(30_000, 100 * 2 ** Math.max(0, effect.attemptCount - 1)),
                  })
                  .pipe(Effect.onError((cause) => requeueClaim(effect, cause)));
          if (!updated) return yield* endedClaim(effect.id, "reschedule");
          if (nonRetryable || !retryable || effect.attemptCount >= maxAttempts)
            yield* executor.settleFailedSteer?.(effect) ?? Effect.void;
          return true;
        }).pipe(
          Effect.mapError((cause) =>
            isOrchestrationEffectWorkerError(cause)
              ? cause
              : new OrchestrationEffectWorkerError({ operation: "run", cause }),
          ),
        );

      return OrchestrationEffectWorkerV2.of({
        awaitWork: outbox.awaitAvailable,
        runOnce: runOnce(),
        runRecoveryOnce: runOnce(true),
        nextClaimableAt: outbox.nextClaimableAt.pipe(
          Effect.mapError(
            (cause) =>
              new OrchestrationEffectWorkerError({
                operation: "next-claimable",
                cause,
              }),
          ),
        ),
        drain: (maxEffects = Number.MAX_SAFE_INTEGER) =>
          Effect.gen(function* () {
            let completed = 0;
            while (completed < maxEffects) {
              if (yield* runOnce()) completed += 1;
              else if ((yield* FiberSet.size(waits)) > 0) yield* FiberSet.awaitEmpty(waits);
              else break;
            }
            return completed;
          }),
      });
    }),
  );

export const layer = layerWithOptions();

export interface OrchestrationEffectDaemonOptions {
  readonly concurrency?: number;
  readonly livenessPollIntervalMs?: number;
}

const DEFAULT_EFFECT_WORKER_CONCURRENCY = 4;
const DEFAULT_EFFECT_WORKER_LIVENESS_POLL_INTERVAL_MS = 30_000;

export const runDaemonWithOptions = (options: OrchestrationEffectDaemonOptions = {}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const worker = yield* OrchestrationEffectWorkerV2;
      const requestedConcurrency = options.concurrency ?? DEFAULT_EFFECT_WORKER_CONCURRENCY;
      const concurrency = Number.isFinite(requestedConcurrency)
        ? Math.max(1, Math.floor(requestedConcurrency))
        : DEFAULT_EFFECT_WORKER_CONCURRENCY;
      const requestedLivenessPollIntervalMs =
        options.livenessPollIntervalMs ?? DEFAULT_EFFECT_WORKER_LIVENESS_POLL_INTERVAL_MS;
      const livenessPollIntervalMs = Number.isFinite(requestedLivenessPollIntervalMs)
        ? Math.max(1, Math.floor(requestedLivenessPollIntervalMs))
        : DEFAULT_EFFECT_WORKER_LIVENESS_POLL_INTERVAL_MS;
      // Post-commit notifications are the low-latency path. `availableAt` is the
      // durable retry schedule, and the long liveness poll only recovers from a
      // missed in-process notification or work inserted by another process.
      const runWorker = Effect.gen(function* () {
        while (true) {
          const outcome = yield* worker.runOnce.pipe(
            Effect.map((worked) => (worked ? ("worked" as const) : ("idle" as const))),
            Effect.catchCause((cause) =>
              Effect.logWarning("Orchestration effect worker failed", cause).pipe(
                Effect.as("failed" as const),
              ),
            ),
          );
          if (outcome === "worked") {
            yield* Effect.yieldNow;
            continue;
          }
          if (outcome === "failed") {
            // A due row can remain visible when a claim UPDATE fails. Do not
            // feed that past deadline back into the scheduler and retry at the
            // one-millisecond floor; let transient database failures cool off.
            yield* Effect.sleep(Duration.millis(Math.min(1_000, livenessPollIntervalMs)));
            continue;
          }

          const nextClaimableAt = yield* worker.nextClaimableAt.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "Failed to read the next orchestration effect deadline",
                cause,
              ).pipe(Effect.as(Option.none<DateTime.Utc>())),
            ),
          );
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          const sleepMs = Option.match(nextClaimableAt, {
            onNone: () => livenessPollIntervalMs,
            onSome: (availableAt) => {
              const untilAvailable = DateTime.toEpochMillis(availableAt) - now;
              return Math.min(livenessPollIntervalMs, untilAvailable > 0 ? untilAvailable : 25);
            },
          });
          yield* Effect.raceFirst(
            worker.awaitWork.pipe(Effect.as("notified" as const)),
            Effect.sleep(Duration.millis(sleepMs)).pipe(Effect.as("scheduled" as const)),
          );
        }
      });

      return yield* Effect.all(
        Array.from({ length: concurrency }, () => runWorker),
        {
          concurrency: "unbounded",
          discard: true,
        },
      );
    }),
  );

export const runDaemon = runDaemonWithOptions();
