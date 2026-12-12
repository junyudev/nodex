import { SessionQueueError } from "../../shared/nodex-app-tools/session-queue";
import { makeQueueOwner, queueOwnerRequestSchema } from "./CodexSessionControls";
import { CodexQueuedFollowUps } from "./CodexQueuedFollowUps";
import { parseCodexQueuedMessageState } from "../../shared/codex-queued-message";
import { parseCodexQueuedMessageFollowerRequest } from "../../shared/codex-queued-message-follower-request";
import { CodexMainConversationEdit } from "./CodexMainConversationEdit";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ScopedCallbackRuntime } from "../app/ScopedCallbackRuntime";
import { ConversationEntityMap } from "./internal/ConversationEntityMap";
import { CodexApplicationEventHub } from "./CodexApplicationEventHub";
import { runCanonicalOwnerSteer } from "../../shared/codex-conversation-state/codex-owner-steer";
import { CodexTurnDeliveryError } from "../../shared/codex-conversation-state/codex-turn-delivery";
import { encodeCodexNativeRequestFailure } from "../../shared/codex-native-request-outcome";
import { parseSteerTurnMismatchActualTurnId } from "../../shared/codex-steer-errors";
import { selectCanonicalThreadSettingsControlPatch } from "../../shared/codex-conversation-state/codex-thread-settings-update";
import { projectCodexGatewayThreadSettingsUpdateParams } from "../codex-runtime/CodexGatewayProtocolProjection";
import { CodexMainConversationInterrupt } from "./CodexMainConversationInterrupt";
import { CodexMainConversationSettings } from "./CodexMainConversationSettings";
import { CodexMainConversationHistory } from "./CodexMainConversationHistory";
import type {
  TurnStartParams,
  McpServerElicitationRequestResponse,
} from "@nodex/codex-app-server-protocol/v2";
import {
  CLIENT_REQUEST_PARAMS,
  SERVER_REQUEST_RESPONSES,
} from "@nodex/effect-codex-app-server/rpc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as RcMap from "effect/RcMap";
import * as Semaphore from "effect/Semaphore";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import { latestConversationTurn } from "../../shared/codex-conversation-state/codex-turn-selectors";
import type { RequestId } from "@nodex/codex-app-server-protocol";
import {
  CodexMainConversationManagers,
  MainConversationManagerError,
} from "./CodexMainConversationManagers";
import { CodexTurnCommands } from "./CodexTurnCommands";
import { CodexManualCompactionRuntime } from "./CodexManualCompactionRuntime";
import { CodexServerRequestResponses } from "./CodexServerRequestResponses";

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Installs authorized application actions on the ordinary Main peer after command construction. */
export const install = Effect.gen(function* () {
  const managers = yield* CodexMainConversationManagers;
  const controlQueue = yield* makeQueueOwner;
  const turns = yield* CodexTurnCommands;
  const queued = yield* CodexQueuedFollowUps;
  const entities = yield* ConversationEntityMap;
  const callbacks = yield* ScopedCallbackRuntime;
  const events = yield* CodexApplicationEventHub;
  const history = yield* CodexMainConversationHistory;
  const settings = yield* CodexMainConversationSettings;
  const interrupts = yield* CodexMainConversationInterrupt;
  const edits = yield* CodexMainConversationEdit;
  const compaction = yield* CodexManualCompactionRuntime;
  const responses = yield* CodexServerRequestResponses;
  const startLanes = yield* RcMap.make({ lookup: (_threadId: string) => Semaphore.make(1) });
  const admit = <A, E>(
    threadId: string,
    operation: (onAdmitted: () => void) => Effect.Effect<A, E>,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const lane = yield* RcMap.get(startLanes, threadId);
        const delivery = yield* lane.withPermit(
          Effect.gen(function* () {
            const admitted = yield* Deferred.make<void>();
            // Canonical mutations arrive on a synchronous callback; it re-enters through the
            // scoped callback runtime so admission keeps Effect lifecycle and interruption.
            const onAdmitted = () => {
              callbacks.fork(Deferred.succeed(admitted, undefined));
            };
            const delivery = yield* Effect.suspend(() => operation(onAdmitted)).pipe(
              Effect.ensuring(Deferred.succeed(admitted, undefined)),
              Effect.forkScoped,
            );
            yield* Deferred.await(admitted);
            return delivery;
          }),
        );
        return yield* Fiber.join(delivery);
      }),
    );
  const admitStart = <A, E>(
    threadId: string,
    clientUserMessageId: string | null | undefined,
    operation: Effect.Effect<A, E>,
  ) =>
    admit(threadId, (onAdmitted) =>
      Effect.gen(function* () {
        using _observation = entities.subscribeCanonicalMutations((event) => {
          if (
            event.threadId === threadId &&
            clientUserMessageId &&
            latestConversationTurn(entities.current(threadId)?.readCanonicalState())?.params
              .clientUserMessageId === clientUserMessageId
          )
            onAdmitted();
        });
        return yield* operation;
      }),
    );
  const subscription = managers.registerFollowerHandler((hostId, request) =>
    Effect.gen(function* () {
      const params = record(request.params);
      if (!params || typeof params.conversationId !== "string")
        return yield* new MainConversationManagerError({
          hostId,
          cause: new Error("Invalid follower conversation"),
        });
      const threadId = params.conversationId;
      const requestId = params.requestId;
      const requireRequestId = (): Effect.Effect<RequestId, MainConversationManagerError> =>
        typeof requestId === "string" ||
        (typeof requestId === "number" && Number.isSafeInteger(requestId))
          ? Effect.succeed(requestId)
          : Effect.fail(
              new MainConversationManagerError({
                hostId,
                cause: new Error("Invalid follower request identity"),
              }),
            );
      switch (request.method) {
        case "thread-follower-session-queue": {
          const queue = yield* Effect.try(() => queueOwnerRequestSchema.parse(params));
          return yield* admit(threadId, () => controlQueue(hostId, threadId, queue.input)).pipe(
            Effect.map((value) => ({ value })),
            Effect.catch((cause) =>
              cause instanceof SessionQueueError
                ? Effect.succeed({ error: { reason: cause.reason, message: cause.message } })
                : Effect.fail(new MainConversationManagerError({ hostId, cause })),
            ),
          );
        }
        case "thread-follower-edit-last-user-turn": {
          const options = yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              turnId: Schema.String,
              message: Schema.String,
              images: Schema.Array(
                Schema.Struct({
                  source: Schema.String,
                  caption: Schema.optionalKey(Schema.String),
                }),
              ),
              writtenImages: Schema.optionalKey(
                Schema.Array(
                  Schema.Struct({
                    source: Schema.String,
                    caption: Schema.optionalKey(Schema.String),
                  }),
                ),
              ),

              serviceTier: Schema.optionalKey(Schema.NullOr(Schema.String)),
              additionalContext: Schema.optionalKey(Schema.Unknown),
              writingBlockContextPrepared: Schema.optionalKey(Schema.Boolean),
            }),
          )(params);
          const validated = yield* Schema.decodeUnknownEffect(CLIENT_REQUEST_PARAMS["turn/start"])({
            threadId,
            input: [],
            ...(options.additionalContext === undefined
              ? {}
              : { additionalContext: options.additionalContext }),
          });
          yield* edits.edit(hostId, threadId, {
            ...options,
            additionalContext:
              validated.additionalContext as import("@nodex/codex-app-server-protocol/v2").TurnStartParams["additionalContext"],
          });
          return { ok: true };
        }
        case "thread-follower-set-queued-follow-ups-state": {
          const state = yield* Effect.try(() => parseCodexQueuedMessageState(params.state));
          yield* admit(threadId, () => queued.acceptFromFollower(threadId, state[threadId] ?? []));
          return { ok: true };
        }
        case "thread-follower-remove-queued-message": {
          const target = yield* Effect.try(() =>
            parseCodexQueuedMessageFollowerRequest(request.method, params),
          );
          if (target.method !== "thread-follower-remove-queued-message")
            return yield* new MainConversationManagerError({
              hostId,
              cause: new Error("Invalid queue removal method"),
            });
          return {
            applied: yield* queued.removeAsOwner(hostId, threadId, target.params.messageId),
          };
        }
        case "thread-follower-clear-queued-messages": {
          yield* Effect.try(() => parseCodexQueuedMessageFollowerRequest(request.method, params));
          return { applied: yield* queued.clearAsOwner(hostId, threadId) };
        }
        case "thread-follower-steer-turn": {
          const clientUserMessageId = yield* Schema.decodeUnknownEffect(Schema.String)(
            params.clientUserMessageId,
          );
          const prepared = yield* turns.inspectPreparedNativeSteer(clientUserMessageId);
          if (
            prepared.conversationId !== threadId ||
            !isDeepStrictEqual(params.input, prepared.input) ||
            !isDeepStrictEqual(params.restoreMessage, prepared.restoreMessage) ||
            !isDeepStrictEqual(params.attachments ?? [], prepared.attachments ?? []) ||
            !isDeepStrictEqual(params.additionalContext, prepared.additionalContext) ||
            !isDeepStrictEqual(params.serviceTier, prepared.serviceTier) ||
            !isDeepStrictEqual(params.toolOutput, prepared.toolOutput) ||
            !isDeepStrictEqual(params.serverQueuedSubmission, prepared.serverQueuedSubmission)
          )
            return yield* new MainConversationManagerError({
              hostId,
              cause: new Error("Steer request does not match its application admission"),
            });
          const manager = yield* managers.get(hostId);
          const nativeGeneration = manager.generation;
          const entity = entities.current(threadId);
          const owner = manager.stream.getRole(threadId);
          const assertOwner = () => {
            manager.assertCurrent(nativeGeneration);
            if (
              !entity ||
              entities.current(threadId) !== entity ||
              entity.readCanonicalState()?.hostId !== hostId ||
              owner?.role !== "owner" ||
              manager.stream.getRole(threadId) !== owner
            )
              throw new Error("Conversation owner changed during steering");
          };
          const result = yield* Effect.tryPromise({
            try: () =>
              runCanonicalOwnerSteer(
                {
                  read: () => {
                    assertOwner();
                    return entity?.readCanonicalState() ?? null;
                  },
                  update: (recipe) => {
                    assertOwner();
                    entity?.mutateCanonicalState(recipe, Date.now());
                  },
                  subscribe: (listener) =>
                    entities.subscribeCanonicalMutations((event) => {
                      if (event.threadId === threadId) listener();
                    }),
                  onDispose: (listener) => {
                    const reset = manager.onConnectionReset(listener);
                    const retired = entities.subscribeRetired((id, generation) => {
                      if (id === threadId && generation === entity?.generation) listener();
                    });
                    return {
                      [Symbol.dispose]() {
                        reset[Symbol.dispose]();
                        retired[Symbol.dispose]();
                      },
                    };
                  },
                  createId: randomUUID,
                  admitFallback: (start) =>
                    callbacks.runPromise(
                      admitStart(
                        threadId,
                        clientUserMessageId,
                        Effect.tryPromise({ try: () => start(), catch: (cause) => cause }),
                      ),
                    ),
                  sendNative: (native, options) => {
                    assertOwner();
                    return callbacks
                      .runPromise(
                        turns
                          .executePreparedNativeSteer(native, clientUserMessageId, undefined, {
                            timeoutMs: options.timeoutMs,
                            onOutcomeUnknown: (delivery) =>
                              Effect.sync(() => {
                                assertOwner();
                                options.onOutcomeUnknown(delivery);
                              }),
                          })
                          .pipe(
                            Effect.mapError((error) => {
                              const failure = encodeCodexNativeRequestFailure(error);
                              return failure.delivery
                                ? new CodexTurnDeliveryError(failure.message, failure.delivery, {
                                    cause: error,
                                  })
                                : error;
                            }),
                          ),
                      )
                      .then((result) => {
                        assertOwner();
                        return result;
                      });
                  },
                  outcomeUnknown: (error) =>
                    error instanceof CodexTurnDeliveryError &&
                    error.delivery.stage === "outcome-unknown"
                      ? error.delivery
                      : null,
                  mismatchTurnId: parseSteerTurnMismatchActualTurnId,
                  isLocalHost: hostId === "local",
                  emitSteered: () => {
                    assertOwner();
                    events.publish({ kind: "conversationTurnSteered", value: threadId });
                  },
                },
                prepared,
                prepared.freshTurnFallback &&
                  (async (_onAdmitted, beforeStart) => {
                    const captured = prepared.restoreMessage.queueRow;
                    if (!captured) throw new Error("Steer fallback input is unavailable");
                    assertOwner();
                    const turn = await callbacks.runPromise(
                      turns.start(
                        threadId,
                        captured.prompt,
                        {
                          clientUserMessageId,
                          promptInput: captured.promptInput,
                          collaborationMode: captured.collaborationMode ?? undefined,
                          serviceTier: captured.serviceTier ?? undefined,
                          summary: captured.summary,
                          expectedExecution: { hostId, generation: nativeGeneration },
                        },
                        beforeStart,
                      ),
                    );
                    if (!turn?.turnId) throw new Error("Steer fallback could not start");
                    return { turnId: turn.turnId };
                  }),
              ),
            catch: (cause) => new MainConversationManagerError({ hostId, cause }),
          });
          if (prepared.serverQueuedSubmission)
            yield* queued
              .reconcileAcceptedAsOwner(hostId, threadId)
              .pipe(
                Effect.catch((error) =>
                  Effect.logWarning("Accepted queued steer could not be removed", error),
                ),
              );
          return { result };
        }
        case "thread-follower-interrupt-turn": {
          const mode = yield* Schema.decodeUnknownEffect(
            Schema.Literals(["system", "user-stop", "descendant-cleanup"]),
          )(params.mode);
          const expectedTurnId =
            params.expectedTurnId === undefined
              ? undefined
              : yield* Schema.decodeUnknownEffect(Schema.String)(params.expectedTurnId);
          return {
            ...(yield* admit(threadId, (onAdmitted) =>
              interrupts.interrupt(hostId, threadId, mode, expectedTurnId, onAdmitted),
            )),
            ok: true,
          };
        }
        case "thread-follower-update-thread-settings": {
          const native = yield* Schema.decodeUnknownEffect(
            CLIENT_REQUEST_PARAMS["thread/settings/update"],
          )({ ...record(params.threadSettings), threadId });
          const condition =
            params.condition === undefined
              ? undefined
              : yield* Schema.decodeUnknownEffect(
                  Schema.Struct({
                    ifEffortEquals: Schema.NullOr(Schema.String),
                    ifModelEquals: Schema.optionalKey(Schema.NullOr(Schema.String)),
                  }),
                )(params.condition);
          return {
            applied: yield* settings.update(
              hostId,
              threadId,
              selectCanonicalThreadSettingsControlPatch(
                projectCodexGatewayThreadSettingsUpdateParams(native),
              ),
              condition,
            ),
          };
        }
        case "thread-follower-load-complete-history":
          return { revision: yield* history.loadComplete(hostId, threadId) };
        case "thread-follower-start-turn": {
          const native = yield* Schema.decodeUnknownEffect(CLIENT_REQUEST_PARAMS["turn/start"])(
            record(params.turnStart)?.request,
          );
          if (native.threadId !== threadId)
            return yield* new MainConversationManagerError({
              hostId,
              cause: new Error("Native turn targets another conversation"),
            });
          const { expectedFailedTurnId } = yield* Schema.decodeUnknownEffect(
            Schema.Struct({ expectedFailedTurnId: Schema.optionalKey(Schema.String) }),
          )(params.turnStart);
          const operation = {
            request: native as TurnStartParams,
            expectedFailedTurnId,
            context: record(params.turnStart)
              ?.context as import("../../shared/codex-thread-follower-request").ConversationFollowerTurnStart["context"],
          };
          const result = yield* admitStart(
            threadId,
            native.clientUserMessageId,
            turns
              .inspectPreparedNativeStart(operation)
              .pipe(
                Effect.flatMap((prepared) =>
                  turns.executePreparedNativeStart(
                    prepared.request,
                    undefined,
                    expectedFailedTurnId,
                  ),
                ),
              ),
          );
          if (operation.context?.serverQueuedSubmission)
            yield* queued
              .reconcileAcceptedAsOwner(hostId, threadId)
              .pipe(
                Effect.catch((error) =>
                  Effect.logWarning("Accepted queued start could not be removed", error),
                ),
              );
          return { result };
        }
        case "thread-follower-compact-thread": {
          yield* compaction.startAsOwner(hostId, threadId);
          return { ok: true };
        }
        case "thread-follower-submit-mcp-server-elicitation-response": {
          const id = yield* requireRequestId();
          const response = yield* Schema.decodeUnknownEffect(
            SERVER_REQUEST_RESPONSES["mcpServer/elicitation/request"],
          )(params.response);
          yield* responses.mcpElicitation({
            threadId,
            requestId: id,
            response: response as McpServerElicitationRequestResponse,
          });
          return { ok: true };
        }
        case "thread-follower-submit-user-input": {
          const id = yield* requireRequestId();
          const response = yield* Schema.decodeUnknownEffect(
            SERVER_REQUEST_RESPONSES["item/tool/requestUserInput"],
          )(params.response);
          const answers = Object.fromEntries(
            Object.entries(response.answers).flatMap(([key, value]) =>
              value ? [[key, value.answers]] : [],
            ),
          );
          // An absent attribution stays absent rather than becoming an explicit `undefined`.
          const attribution = yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              questionResponse: Schema.optionalKey(
                Schema.Struct({
                  operationId: Schema.String,
                  respondedBy: Schema.Struct({
                    kind: Schema.Literal("agent"),
                    senderThreadId: Schema.String,
                    senderSessionId: Schema.NullOr(Schema.String),
                  }),
                }),
              ),
            }),
          )(params);
          return {
            ok: yield* responses.userInput({ threadId, requestId: id, answers, ...attribution }),
          };
        }
        default:
          return yield* new MainConversationManagerError({
            hostId,
            cause: new Error(`Unsupported follower method '${request.method}'`),
          });
      }
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof MainConversationManagerError
          ? cause
          : new MainConversationManagerError({ hostId, cause }),
      ),
    ),
  );
  yield* Effect.addFinalizer(() => Effect.sync(() => subscription[Symbol.dispose]()));
});
