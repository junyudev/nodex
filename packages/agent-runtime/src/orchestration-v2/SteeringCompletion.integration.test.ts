import { readRootActivity } from "./ExecutionActivity.ts";
import { readSessionAttention } from "./SessionAttention.ts";
import { seedOptionalQuestion } from "./testkit/OptionalQuestion.ts";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  EventId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderSessionId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
  RuntimeRequestId,
  type RunId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderTurn,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { ClaudeProviderCapabilitiesV2 } from "./Adapters/ClaudeAdapterV2.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import { EffectOutboxV2 } from "./EffectOutbox.ts";
import * as SessionPause from "../nodex/SessionPause.ts";
import * as EventSink from "./EventSink.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";
import { ProviderRuntimeRecoveryService } from "./ProviderRuntimeRecoveryService.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { derive } from "@nodex/provider-core/server/IdAllocator";
import { checkpointWorkspace } from "@nodex/provider-testing/replayWorkspace";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import { ExecutionHost } from "@nodex/provider-core/server/ExecutionHost";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };

it.effect.each(
  (["steering", "mailbox", "question"] as const)
    .flatMap((kind) =>
      (
        [
          "before delivery",
          "during delivery",
          "before dispatch",
          "after delivery",
          "without native steering",
          "without boundary steering",
          "settled only",
        ] as const
      ).map((timing) => ({
        mailbox: kind !== "steering",
        questionNotice: kind === "question",
        timing,
        label:
          kind === "question"
            ? "Claude-like question notice"
            : kind === "mailbox"
              ? "mailbox notification"
              : "steering",
      })),
    )
    .filter(
      ({ mailbox, timing }) =>
        mailbox ||
        (timing !== "without native steering" &&
          timing !== "without boundary steering" &&
          timing !== "settled only"),
    ),
)("delivers $label when completion wins $timing", ({ mailbox, questionNotice, timing }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`steering-completion-${timing.replaceAll(" ", "-")}`);
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
      const steerEntered = yield* Deferred.make<void>();
      const rejectSteer = yield* Deferred.make<void>();
      let steerCalls = 0;
      let interruptCalls = 0;
      const baseCapabilities = mailbox ? ClaudeProviderCapabilitiesV2 : CodexProviderCapabilitiesV2;
      const capabilities = {
        ...baseCapabilities,
        turns: {
          ...baseCapabilities.turns,
          supportsActiveSteering: timing !== "without native steering",
          supportsBoundarySteering: timing !== "without boundary steering",
        },
      };
      const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
        instanceId,
        driver,
        getCapabilities: () => Effect.succeed(capabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: (input) =>
          Effect.gen(function* () {
            const now = yield* DateTime.now;
            return {
              instanceId,
              driver,
              providerSessionId: input.providerSessionId,
              providerSession: {
                id: input.providerSessionId,
                driver,
                providerInstanceId: instanceId,
                status: "ready",
                cwd,
                model: modelSelection.model,
                capabilities,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
              events: Stream.fromQueue(events),
              ensureThread: ({ threadId }) =>
                Effect.succeed({
                  id: ProviderThreadId.make(`provider-thread:${threadId}`),
                  driver,
                  providerInstanceId: instanceId,
                  providerSessionId: input.providerSessionId,
                  appThreadId: threadId,
                  ownerNodeId: null,
                  nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
                  nativeConversationHeadRef: null,
                  status: "idle",
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                }),
              resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
              startTurn: (turn) =>
                Effect.gen(function* () {
                  started.push(turn);
                  yield* Queue.offer(events, {
                    type: "provider_turn.updated",
                    driver,
                    providerTurn: {
                      id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                      providerThreadId: turn.providerThread.id,
                      nodeId: turn.rootNodeId,
                      runAttemptId: turn.attemptId,
                      nativeTurnRef: {
                        driver,
                        nativeId: `native:${turn.attemptId}`,
                        strength: "strong",
                      },
                      ordinal: turn.providerTurnOrdinal,
                      status: "running",
                      startedAt: now,
                      completedAt: null,
                    },
                  });
                }),
              steerTurn: (turn) =>
                Effect.gen(function* () {
                  steerCalls += 1;
                  assert.equal(turn.delivery, mailbox ? "boundary" : "prompt");
                  if (timing === "after delivery") return;
                  yield* Deferred.succeed(steerEntered, undefined);
                  yield* Deferred.await(rejectSteer);
                  return yield* new ProviderAdapter.ProviderAdapterSteerRunError({
                    driver,
                    providerThreadId: turn.providerThread.id,
                    providerTurnId: turn.providerTurnId,
                    delivery: "rejected",
                    cause: "turn already completed",
                  });
                }),
              interruptTurn: () =>
                Effect.sync(() => {
                  interruptCalls += 1;
                }),
              respondToRuntimeRequest: () => Effect.void,
              readThreadSnapshot: () => Effect.die("unused"),
              rollbackThread: () => Effect.die("unused"),
              forkThread: () => Effect.die("unused"),
            };
          }),
      };
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make("thread:steering-completion");
        const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(predicate),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("project:steering-completion"),
          title: "Steering race",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("first"),
          threadId,
          messageId: MessageId.make("message:first"),
          text: "first",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const running = yield* watch(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        );
        yield* worker.drain();
        yield* Fiber.join(running);
        const first = started[0]!;
        const messageId = MessageId.make("message:steering");
        const taskId = NodeId.make("task:mailbox");
        if (mailbox) {
          const sink = yield* EventSink.EventSinkV2;
          const childThreadId = ThreadId.make("thread:question-child");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("question-child:create"),
            threadId: childThreadId,
            projectId: ProjectId.make("project:steering-completion"),
            title: "Question child",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "agent",
            creationSource: "server",
          });
          const questionNow = yield* DateTime.now;
          yield* sink.write({
            events: [
              {
                id: EventId.make("question:pending"),
                type: "runtime-request.updated",
                threadId: childThreadId,
                occurredAt: questionNow,
                payload: {
                  id: RuntimeRequestId.make("question:format"),
                  nodeId: first.rootNodeId,
                  providerTurnId: null,
                  nativeRequestRef: null,
                  kind: "user_input",
                  status: "pending",
                  responseCapability: { type: "message" },
                  createdAt: questionNow,
                  resolvedAt: null,
                },
              },
            ],
          });
          const current = yield* orchestrator.getThreadProjection(threadId);
          const parentRun = current.runs.find((run) => run.id === first.runId)!;
          const now = yield* DateTime.now;
          yield* sink.write({
            events: [
              {
                id: EventId.make("mailbox:cohort"),
                type: "run.updated",
                threadId,
                runId: first.runId,
                occurredAt: now,
                payload: {
                  ...parentRun,
                  delegatedCompletion: {
                    disposition: "open",
                    nextGeneration: 2,
                    delivery: { generation: 1, messageId, taskIds: [taskId] },
                  },
                },
              },
              {
                id: EventId.make("mailbox:task"),
                type: "subagent.updated",
                threadId,
                runId: first.runId,
                nodeId: taskId,
                occurredAt: now,
                payload: {
                  id: taskId,
                  threadId,
                  runId: first.runId,
                  parentNodeId: first.rootNodeId,
                  origin: "app_owned",
                  createdBy: "agent",
                  driver,
                  providerInstanceId: instanceId,
                  providerThreadId: null,
                  childThreadId: questionNotice ? childThreadId : null,
                  nativeTaskRef: null,
                  prompt: "Do background work",
                  title: "Background test",
                  model: null,
                  completionWake: timing === "settled only" ? "settled_only" : "always",
                  completionDelivery: { state: "claimed", observedByRunId: null },
                  status: "completed",
                  result: "done",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                },
              },
            ],
          });
        }
        const resultAccepted =
          mailbox && !questionNotice
            ? yield* watch(
                (event) =>
                  event.type === "subagent.updated" &&
                  event.payload.id === taskId &&
                  event.payload.completionDelivery?.state === "acknowledged",
              )
            : null;
        const wakeRunning =
          mailbox && timing !== "after delivery"
            ? yield* watch(
                (event) =>
                  event.type === "provider-turn.updated" &&
                  event.payload.status === "running" &&
                  event.payload.runAttemptId !== first.attemptId,
              )
            : null;
        const dispatchSteer = orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("steer"),
          threadId,
          messageId,
          text: "fix the popover",
          attachments: [
            {
              type: "image",
              id: "steering-screenshot",
              name: "image.png",
              mimeType: "image/png",
              sizeBytes: 10,
            },
          ],
          dispatchMode: mailbox
            ? { type: "queue_after_active" }
            : { type: "steer_active", targetRunId: first.runId },
          createdBy: mailbox ? "agent" : "user",
          creationSource: mailbox ? "server" : "web",
          ...(questionNotice
            ? {
                delegatedQuestion: { taskId, requestId: RuntimeRequestId.make("question:format") },
                notification: {
                  source: {
                    kind: "delegated_task" as const,
                    taskIds: [taskId],
                    childThreadId: ThreadId.make("thread:question-child"),
                  },
                  outcome: "updated" as const,
                  summary: "Delegated task has a question",
                },
                text: "Which format? task_question respond or dismiss question:format",
              }
            : mailbox
              ? {
                  delegatedCompletion: {
                    parentRunId: first.runId,
                    generation: 1,
                    taskIds: [taskId],
                  },
                }
              : {}),
        });
        if (timing !== "before dispatch") yield* dispatchSteer;
        if (timing === "after delivery") yield* worker.drain();
        const delivery =
          timing === "during delivery" ? yield* worker.runOnce.pipe(Effect.forkScoped) : null;
        if (delivery !== null) yield* Deferred.await(steerEntered);
        const completed = yield* watch(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === first.runId &&
            event.payload.status === "waiting",
        );
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const turn = projection.providerTurns[0]!;
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: first.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(completed);
        if (delivery !== null) {
          yield* Deferred.succeed(rejectSteer, undefined);
          yield* Fiber.join(delivery);
        }
        if (timing === "before dispatch") yield* dispatchSteer;
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();
        assert.equal(interruptCalls, 0);
        if (timing === "after delivery") {
          if (resultAccepted !== null) yield* Fiber.join(resultAccepted);
          assert.equal(steerCalls, 1);
          assert.equal(started.length, 1);
          if (questionNotice) {
            const delivered = yield* orchestrator.getThreadProjection(threadId);
            assert.include(
              delivered.messages.find((message) => message.id === messageId)?.text ?? "",
              "Which format?",
            );
            assert.equal(
              delivered.turnItems.filter((item) => item.type === "notification").length,
              1,
            );
          }
          if (mailbox && !questionNotice) {
            const delivered = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(delivered.subagents[0]?.completionDelivery?.state, "acknowledged");
            assert.equal(delivered.subagents[0]?.completionDelivery?.observedByRunId, first.runId);
            assert.equal(delivered.runs[0]?.delegatedCompletion?.delivery, null);
            assert.equal(
              delivered.turnItems.filter((item) => item.type === "notification").length,
              1,
            );
            yield* orchestrator.dispatch({
              type: "notification.delivery.accept",
              commandId: CommandId.make("duplicate-acceptance"),
              threadId,
              messageId,
            });
            yield* worker.drain();
            assert.equal(steerCalls, 1);
            yield* orchestrator.dispatch({
              type: "delegated_task.completion-delivery.acknowledge",
              commandId: CommandId.make("read-result"),
              parentThreadId: threadId,
              taskId,
              observedByRunId: first.runId,
            });
            const acknowledged = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(acknowledged.subagents[0]?.completionDelivery?.state, "acknowledged");
          }
          return;
        }
        assert.equal(started.length, 2);
        assert.equal(started[1]?.message.messageId, messageId);
        if (questionNotice) {
          assert.include(started[1]?.message.text ?? "", "Which format?");
          const delivered = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(
            delivered.turnItems.filter((item) => item.type === "notification").length,
            1,
          );
        }
        if (mailbox && !questionNotice) {
          assert.include(
            started[1]?.message.text ?? "",
            `Delegated task ${taskId} (Background test) [completed]:\ndone`,
          );

          if (wakeRunning !== null) yield* Fiber.join(wakeRunning);
          const admitted = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(
            admitted.messages.find((message) => message.id === messageId)?.delivery,
            "accepted",
          );
          assert.equal(admitted.subagents[0]?.completionDelivery?.state, "claimed");
          const wake = started[1]!;
          const wakeTurn = admitted.providerTurns.find(
            (turn) => turn.runAttemptId === wake.attemptId,
          )!;
          const wakeWaiting = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === wake.runId &&
              event.payload.status === "waiting",
          );
          yield* Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: { ...wakeTurn, status: "completed", completedAt: yield* DateTime.now },
          });
          yield* Queue.offer(events, {
            type: "turn.terminal",
            driver,
            providerThreadId: wakeTurn.providerThreadId,
            providerTurnId: wakeTurn.id,
            runOrdinal: wake.runOrdinal,
            status: "completed",
            failure: null,
            threadDisposition: "reusable",
          });
          yield* Fiber.join(wakeWaiting);
          yield* worker.drain();
          if (resultAccepted !== null) yield* Fiber.join(resultAccepted);
          const accepted = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(accepted.runs.find((run) => run.id === wake.runId)?.status, "completed");
          assert.deepEqual(accepted.subagents[0]?.completionDelivery, {
            state: "acknowledged",
            observedByRunId: wake.runId,
          });
        } else if (!questionNotice) assert.equal(started[1]?.message.text, "fix the popover");
        assert.deepEqual(started[1]?.message.attachments, [
          {
            type: "image",
            id: "steering-screenshot",
            name: "image.png",
            mimeType: "image/png",
            sizeBytes: 10,
          },
        ]);
        assert.equal(steerCalls, timing === "during delivery" ? 1 : 0);
        const final = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(final.messages.filter((message) => message.id === messageId).length, 1);
        assert.equal(
          final.messages.find((message) => message.id === messageId)?.runId,
          started[1]?.runId,
        );
        assert.equal(
          final.turnItems.filter((item) =>
            mailbox
              ? item.type === "notification"
              : item.type === "user_message" && item.messageId === messageId,
          ).length,
          1,
        );
        yield* worker.drain();
        assert.equal(started.length, 2);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: `steering-completion-${timing}` },
            ProviderAdapterRegistry.layerSingle(adapter),
            { runEffectWorker: false },
          ),
        ),
      );
    }),
  ),
);

// Claude and Pi steer live but cannot interrupt-and-restart, so a changed
// selection waits for the next turn as the thread's saved selection.
const runSelection = {
  instanceId,
  model: "test-model",
  options: [{ id: "effort", value: "xhigh" }],
};
const composerSelection = {
  ...runSelection,
  options: [...runSelection.options, { id: "fastMode", value: false }],
};

const nextTurnSelectionHarness = Effect.fn("nextTurnSelectionHarness")(function* (
  name: string,
  options: {
    readonly refuseSteer?: boolean;
    readonly failStart?: boolean;
    readonly deferBinding?: boolean;
    readonly useThreadManagement?: boolean;
    readonly steer?: ProviderAdapter.ProviderAdapterV2SessionRuntime["steerTurn"];
    readonly interrupt?: ProviderAdapter.ProviderAdapterV2SessionRuntime["interruptTurn"];
    readonly runtime?: ProviderReplayHarness.OrchestratorV2ProviderReplayOptions;
  } = {},
) {
  const cwd = yield* checkpointWorkspace(name);
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
  const steered: string[] = [];
  const steers: ProviderAdapter.ProviderAdapterV2SteerInput[] = [];
  const capabilities = {
    ...CodexProviderCapabilitiesV2,
    turns: {
      ...CodexProviderCapabilitiesV2.turns,
      supportsActiveSteering: true,
      supportsSteeringByInterruptRestart: false,
    },
  };
  const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: runSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          unloadThread: () => Effect.void,
          startTurn: (turn) =>
            Effect.gen(function* () {
              started.push(turn);
              if (options.failStart && started.length === 1)
                return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver,
                  threadId: turn.threadId,
                  providerThreadId: turn.providerThread.id,
                  runId: turn.runId,
                  cause: "Provider could not start.",
                });
              if (options.deferBinding) return;
              const providerTurnId = ProviderTurnId.make(`provider-turn:${turn.attemptId}`);
              yield* Queue.offer(events, {
                type: "provider_turn.updated",
                driver,
                providerTurn: {
                  id: providerTurnId,
                  providerThreadId: turn.providerThread.id,
                  nodeId: turn.rootNodeId,
                  runAttemptId: turn.attemptId,
                  nativeTurnRef: {
                    driver,
                    nativeId: `native:${turn.attemptId}`,
                    strength: "strong",
                  },
                  ordinal: turn.providerTurnOrdinal,
                  status: "running",
                  startedAt: now,
                  completedAt: null,
                },
              });
            }),
          steerTurn:
            options.steer ??
            ((turn) =>
              options.refuseSteer
                ? Effect.sync(() => steers.push(turn)).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new ProviderAdapter.ProviderAdapterSteerRunError({
                          driver,
                          providerThreadId: turn.providerThread.id,
                          providerTurnId: turn.providerTurnId,
                          delivery: "rejected",
                          cause: "no active turn to steer",
                        }),
                      ),
                    ),
                  )
                : Effect.sync(() => {
                    steers.push(turn);
                    steered.push(turn.message.text);
                  })),
          interruptTurn: options.interrupt ?? (() => Effect.void),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerSingle(adapter),
    {
      runEffectWorker: false,
      useThreadManagement: options.useThreadManagement === true,
      ...options.runtime,
    },
  );
  const createThread = Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projectId = ProjectId.make(`project:${name}`);
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId,
      title: "Steer with changed options",
      modelSelection: runSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
      createdBy: "user",
      creationSource: "web",
    });
    return { threadId, projectId };
  });
  const submitFirstTurn = Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { threadId, projectId } = yield* createThread;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("first"),
      threadId,
      messageId: MessageId.make("message:first"),
      text: "first",
      attachments: [],
      modelSelection: runSelection,
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    return { threadId, projectId };
  });
  const startFirstTurn = Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const running = yield* orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
    const { threadId } = yield* submitFirstTurn;
    yield* worker.drain();
    yield* Fiber.join(running);
    return threadId;
  });
  return { events, started, steered, steers, layer, createThread, submitFirstTurn, startFirstTurn };
});

it.effect.each(["start", "steer", "queue", "promote"] as const)(
  "dismisses only earlier optional questions waiting on the person when a message enters the chat (%s)",
  (mode) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, createThread, startFirstTurn, started } = yield* nextTurnSelectionHarness(
          "questions-" + mode,
        );
        yield* Effect.gen(function* () {
          const writer = yield* Orchestrator.OrchestratorV2;
          const store = yield* ProjectionStoreV2;
          const threadId =
            mode === "start" ? (yield* createThread).threadId : yield* startFirstTurn;
          const root = yield* store.getThread(threadId);
          const child = ThreadId.make("child");
          const side = ThreadId.make("side");
          for (const id of [child, side]) {
            yield* store.apply({
              id: EventId.make("create:" + id),
              type: "thread.created",
              threadId: id,
              occurredAt: yield* DateTime.now,
              payload: {
                ...root,
                id,
                activeProviderThreadId: null,
                lineage:
                  id === child
                    ? {
                        rootThreadId: threadId,
                        parentThreadId: threadId,
                        relationshipToParent: "subagent",
                      }
                    : { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
                ...(id === side
                  ? { sideChat: { sourceThreadId: threadId, sourceRunId: null, nativeFork: false } }
                  : {}),
              },
            });
          }
          const own = yield* seedOptionalQuestion(threadId, "own");
          const handed = yield* seedOptionalQuestion(child, "handed");
          yield* writer.dispatch({
            type: "delegated_task.question-handoff",
            commandId: CommandId.make("handoff"),
            threadId: child,
            requestId: handed.requestId,
            reason: "unresolved",
          });
          const delegated = yield* seedOptionalQuestion(child, "agent-owned");
          const separate = yield* seedOptionalQuestion(side, "separate");
          const response = (question: typeof own) =>
            store.getRuntimeResponseContext(question.threadId, question.requestId);
          const activity = readRootActivity({ rootThreadIds: [threadId] }).pipe(
            Effect.map((page) => page.items[0]!),
          );
          yield* TestClock.adjust("1 second");
          const message = {
            type: "message.dispatch" as const,
            threadId,
            commandId: CommandId.make("continue"),
            messageId: MessageId.make("continue"),
            text: "Take another approach",
            attachments: [],
            createdBy: "user" as const,
            creationSource: "web" as const,
            dispatchMode:
              mode === "start"
                ? { type: "start_immediately" as const }
                : mode === "steer"
                  ? { type: "steer_active" as const, targetRunId: started[0]!.runId }
                  : { type: "queue_after_active" as const },
          };
          if (mode === "steer") {
            yield* writer.dispatch({
              ...message,
              commandId: CommandId.make("relay"),
              messageId: MessageId.make("relay"),
              createdBy: "agent",
              creationSource: "mcp",
            });
            yield* writer.dispatch({
              type: "runtime-request.respond",
              commandId: CommandId.make("partial"),
              threadId,
              requestId: own.requestId,
              answers: { first: "Use the screenshot" },
            });
            assert.equal((yield* response(own)).request?.status, "pending");
            assert.equal((yield* response(handed)).request?.status, "pending");
          }
          assert.deepEqual((yield* activity).activeFlags, ["waitingOnUserInput"]);
          const admitted = yield* writer.dispatch(message);
          if (mode === "queue" || mode === "promote") {
            assert.equal((yield* response(own)).request?.status, "pending");
            yield* TestClock.adjust("1 second");
            const later = yield* seedOptionalQuestion(threadId, "later");
            yield* TestClock.adjust("1 second");
            const { runs } = yield* store.getThreadRecords(threadId, ["runs"]);
            const queued = runs.find((run) => run.userMessageId === message.messageId)!;
            const running = runs.find((run) => run.id === started[0]!.runId)!;
            if (mode === "promote") {
              yield* writer.dispatch({
                type: "queued-message.promote-to-steer",
                threadId,
                commandId: CommandId.make("promote"),
                queuedRunId: queued.id,
                targetRunId: running.id,
              });
            } else {
              const now = yield* DateTime.now;
              yield* store.apply({
                type: "run.updated",
                threadId,
                id: EventId.make("finished"),
                occurredAt: now,
                payload: { ...running, status: "completed", completedAt: now },
              });
              yield* writer.resumeThreadQueue(threadId);
            }
            assert.equal((yield* response(later)).request?.status, "pending");
          } else {
            assert.sameMembers(
              admitted.storedEvents.flatMap(({ event }) =>
                event.type === "runtime-request.updated" ? [event.payload.id] : [],
              ),
              [own.requestId, handed.requestId],
            );
          }
          for (const question of [own, handed]) {
            const { request, node, item } = yield* response(question);
            assert.equal(request?.status, "resolved");
            assert.equal(request?.decision, "cancel");
            assert.equal(node?.status, "cancelled");
            assert.equal(item?.status, "cancelled");
          }
          assert.equal((yield* response(delegated)).request?.status, "pending");
          assert.equal((yield* response(separate)).request?.status, "pending");
          // The side chat still contributes attention to its source until answered there.
          yield* writer.dispatch({
            ...message,
            threadId: side,
            commandId: CommandId.make("side-message"),
            messageId: MessageId.make("side-message"),
            dispatchMode: { type: "start_immediately" },
          });
          assert.equal((yield* response(separate)).request?.decision, "cancel");
          assert.deepEqual((yield* activity).activeFlags, []);
          if (mode === "start" || mode === "steer") {
            assert.isFalse((yield* readSessionAttention([threadId])).has(threadId));
            const next = yield* seedOptionalQuestion(threadId, "after");
            yield* writer.dispatch(message);
            assert.equal((yield* response(next)).request?.status, "pending");
          }
        }).pipe(Effect.provide(Layer.merge(layer, SqlitePersistence.layerMemory)));
      }),
    ),
);

it.effect.each([false, true])(
  "keeps messages sent before a Turn starts (start fails=%s)",
  (failStart) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { started, steered, layer, submitFirstTurn } = yield* nextTurnSelectionHarness(
          `steer-before-start-${failStart}`,
          { failStart, useThreadManagement: true },
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threads = yield* ThreadManagementService;
          const { threadId, projectId } = yield* submitFirstTurn;
          const first = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
          assert.equal(first.status, "starting");
          const send = (text: string) =>
            threads.sendToThread({
              projectId,
              threadId,
              commandId: CommandId.make(`send:${text}`),
              messageId: MessageId.make(`message:${text}`),
              text,
              attachments: [],
              mode: "steer",
              createdBy: "user",
              creationSource: "web",
            });
          const submitted = yield* Effect.forEach(["second", "third"], send);
          assert.deepEqual(
            submitted.map((result) => result.delivery),
            ["queued", "queued"],
          );
          const signal = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter((event) =>
              failStart
                ? event.type === "run.updated" &&
                  event.payload.id === first.id &&
                  event.payload.status === "failed"
                : event.type === "turn-item.updated" &&
                  event.payload.type === "user_message" &&
                  event.payload.messageId === submitted[1]!.message.id &&
                  event.payload.inputIntent === "promoted_queued_to_steer",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          yield* worker.drain();
          yield* Fiber.join(signal);
          if (failStart) yield* orchestrator.resumeThreadQueue(threadId);
          yield* worker.drain();

          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(
            started.map((turn) => turn.runId),
            [first.id],
          );
          assert.deepEqual(steered, failStart ? [] : ["second", "third"]);
          const expectedRunIds = failStart
            ? submitted.map((result) => result.run.id)
            : [first.id, first.id];
          assert.deepEqual(
            submitted.map(
              ({ message }) => projection.messages.find((row) => row.id === message.id)?.runId,
            ),
            expectedRunIds,
          );
          assert.deepEqual(
            projection.runs.filter((run) => run.status === "queued").map((run) => run.id),
            [],
          );
          if (failStart) {
            assert.deepEqual(
              submitted.map(
                ({ message }) => projection.messages.find((row) => row.id === message.id)?.delivery,
              ),
              ["not_sent", "not_sent"],
            );
          } else {
            const replay = yield* send("second");
            assert.equal(replay.delivery, "steered");
            assert.equal(replay.run.id, first.id);
          }
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect("starts a pre-live steer ahead of an earlier Queue when its Turn ends", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { started, steered, layer, submitFirstTurn } = yield* nextTurnSelectionHarness(
        "steer-before-queue",
        { useThreadManagement: true },
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threads = yield* ThreadManagementService;
        const { threadId, projectId } = yield* submitFirstTurn;
        const first = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        const send = (mode: "queue" | "steer") =>
          threads.sendToThread({
            projectId,
            threadId,
            mode,
            commandId: CommandId.make(`send:${mode}`),
            messageId: MessageId.make(`message:${mode}`),
            text: mode,
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          });
        const queued = yield* send("queue");
        const followed = yield* send("steer");
        const readUserItems = Effect.map(orchestrator.getThreadProjection(threadId), (projection) =>
          projection.turnItems.filter((item) => item.type === "user_message"),
        );
        const pending = (yield* readUserItems).find(
          (item) => item.messageId === followed.message.id,
        );
        assert.equal(pending?.runId, first.id);
        assert.equal(pending?.delivery, "pending");
        assert.equal(pending?.inputIntent, "pending_steer");
        const projections = yield* ProjectionStoreV2;
        const history = yield* projections.getHandoffHistory({
          threadId,
          scope: "local",
          budget: 8192,
        });
        assert.isFalse(history.history.messages.some((item) => item.text.includes("steer")));

        assert.isFalse((yield* readUserItems).some((item) => item.messageId === queued.message.id));

        // The provider accepted the opening and ended before a running Turn was published.
        const sink = yield* EventSink.EventSinkV2;
        const at = yield* DateTime.now;
        yield* sink.write({
          events: [
            {
              id: EventId.make("pre-live-end:opening-accepted"),
              type: "message.delivery.updated",
              threadId,
              runId: first.id,
              occurredAt: at,
              payload: { messageId: first.userMessageId, delivery: "accepted" },
            },
            {
              id: EventId.make("pre-live-end:run-completed"),
              type: "run.updated",
              threadId,
              runId: first.id,
              occurredAt: at,
              payload: { ...first, status: "completed", completedAt: at },
            },
          ],
        });
        yield* orchestrator.resumeThreadQueue(threadId);
        yield* worker.drain();
        assert.deepEqual(
          started.map((turn) => turn.runId),
          [followed.run.id],
        );
        assert.deepEqual(steered, []);
        const opened = (yield* readUserItems).filter(
          (item) => item.messageId === followed.message.id,
        );
        assert.lengthOf(opened, 1);
        assert.equal(opened[0]?.id, pending?.id);
        assert.equal(opened[0]?.runId, followed.run.id);
        assert.equal(opened[0]?.inputIntent, "turn_start");
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect.each(["completed", "failed", "interrupted", "provider-missed"] as const)(
  "settles a promoted steer before the person’s queue when its provider Turn reaches %s",
  (terminalStatus) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, started, steered, submitFirstTurn } = yield* nextTurnSelectionHarness(
          `promoted-steer-${terminalStatus}`,
          {
            ...(terminalStatus === "provider-missed"
              ? {
                  steer: (turn) =>
                    Effect.fail(
                      new ProviderAdapter.ProviderAdapterSteerRunError({
                        driver,
                        providerThreadId: turn.providerThread.id,
                        providerTurnId: turn.providerTurnId,
                        delivery: "rejected",
                        targetEnded: true,
                        cause: "The opening reply is no longer active",
                      }),
                    ),
                }
              : {}),
          },
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const { threadId } = yield* submitFirstTurn;
          const first = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
          const queuedMessageId = MessageId.make("message:person-queue");
          const steerMessageId = MessageId.make("message:targeted-steer");
          const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
            orchestrator.streamDomainEvents.pipe(
              Stream.filter(predicate),
              Stream.take(1),
              Stream.runDrain,
              Effect.forkScoped,
            );
          const message = {
            type: "message.dispatch",
            threadId,
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          } as const;
          yield* orchestrator.dispatch({
            ...message,
            commandId: CommandId.make("queue"),
            messageId: queuedMessageId,
            text: "Queued normally",
            dispatchMode: { type: "queue_after_active" },
          });
          yield* orchestrator.dispatch({
            ...message,
            commandId: CommandId.make("steer"),
            messageId: steerMessageId,
            text: "Join the opening reply",
            dispatchMode: { type: "start_immediately" },
            deliveryIntent: "steer",
            steerTarget: { type: "opening_message", messageId: first.userMessageId },
          });
          const promoted = yield* watch(
            (event) =>
              event.type === "turn-item.updated" &&
              event.payload.type === "user_message" &&
              event.payload.inputIntent === "promoted_queued_to_steer" &&
              event.payload.messageId === steerMessageId,
          );
          yield* worker.runOnce;
          yield* Fiber.join(promoted);
          const live = yield* orchestrator.getThreadProjection(threadId);
          const turn = live.providerTurns.find(
            (item) => item.runAttemptId === started[0]!.attemptId,
          )!;
          const sink = yield* EventSink.EventSinkV2;
          const at = yield* DateTime.now;
          // For the provider miss, the steer sees the rejection before the terminal notification.
          if (terminalStatus !== "provider-missed")
            yield* sink.write({
              events: [
                {
                  id: EventId.make("promotion-race:provider-terminal"),
                  type: "provider-turn.updated",
                  threadId,
                  runId: first.id,
                  occurredAt: at,
                  payload: { ...turn, status: terminalStatus, completedAt: at },
                },
                {
                  id: EventId.make("promotion-race:run-terminal"),
                  type: "run.updated",
                  threadId,
                  runId: first.id,
                  occurredAt: at,
                  payload: {
                    ...live.runs.find((run) => run.id === first.id)!,
                    status: terminalStatus,
                    completedAt: at,
                  },
                },
                ...(terminalStatus === "failed"
                  ? [
                      {
                        id: EventId.make("promotion-race:provider-failure"),
                        type: "turn-item.updated" as const,
                        threadId,
                        runId: first.id,
                        occurredAt: at,
                        payload: {
                          id: TurnItemId.make("promotion-race:provider-failure-item"),
                          type: "error" as const,
                          threadId,
                          runId: first.id,
                          nodeId: first.rootNodeId,
                          providerThreadId: turn.providerThreadId,
                          providerTurnId: turn.id,
                          nativeItemRef: null,
                          parentItemId: null,
                          ordinal: 20,
                          status: "failed" as const,
                          title: "Provider connection lost",
                          startedAt: at,
                          completedAt: at,
                          updatedAt: at,
                          failure: {
                            class: "provider_error" as const,
                            code: null,
                            message: "Provider connection lost",
                            retryable: true,
                          },
                        },
                      },
                    ]
                  : []),
              ],
            });

          yield* orchestrator.resumeThreadQueue(threadId);
          const beforeDelivery = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(
            beforeDelivery.runs.find((run) => run.userMessageId === queuedMessageId)?.status,
            "queued",
          );
          yield* worker.drain();
          assert.deepEqual(steered, []);
          assert.deepEqual(
            started.map((input) => input.message.messageId),
            [first.userMessageId, steerMessageId],
          );
          const final = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(
            final.runs.find((run) => run.userMessageId === queuedMessageId)?.status,
            "queued",
          );
          assert.equal(
            final.runs.find((run) => run.userMessageId === queuedMessageId)?.queueHeld === true,
            terminalStatus === "failed",
          );
          assert.equal(
            final.messages.find((message) => message.id === steerMessageId)?.runId,
            started[1]!.runId,
          );
          assert.notEqual(
            final.messages.find((message) => message.id === steerMessageId)?.delivery,
            "not_sent",
          );
          assert.lengthOf(
            final.turnItems.filter(
              (item) => item.type === "user_message" && item.messageId === steerMessageId,
            ),
            1,
          );
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect("uses the submitted deadline and a Turn binding committed before expiry", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { layer, started, steered, submitFirstTurn } = yield* nextTurnSelectionHarness(
        "steer-binding-deadline",
        { deferBinding: true },
      );
      yield* Effect.gen(function* () {
        const writer = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const sink = yield* EventSink.EventSinkV2;
        const { threadId } = yield* submitFirstTurn;
        const first = (yield* writer.getThreadProjection(threadId)).runs[0]!;
        const submitted = DateTime.toEpochMillis(yield* DateTime.now);
        yield* TestClock.adjust("20 seconds");
        yield* writer.dispatch({
          type: "message.dispatch",
          threadId,
          commandId: CommandId.make("steer"),
          messageId: MessageId.make("message:deadline-steer"),
          text: "Still the opening reply",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
          deliveryIntent: "steer",
          steerTarget: { type: "opening_message", messageId: first.userMessageId },
          steerSubmittedAtMs: submitted,
        });
        const outbox = yield* EffectOutboxV2;
        const expiry = (yield* outbox.listByCommandId(CommandId.make("steer"))).find(
          (effect) => effect.request.type === "pending-steer.expire",
        )!;
        assert.equal(Date.parse(expiry.availableAt), submitted + 30_000);

        yield* worker.runOnce;
        const live = yield* writer.getThreadProjection(threadId);
        const queued = live.runs.find((run) => run.steerTargetRunId === first.id)!;
        assert.equal(queued.status, "queued");
        yield* TestClock.adjust("10 seconds");
        // Commit the native binding without running the provider event reactor first.
        const at = yield* DateTime.now;
        yield* sink.write({
          events: [
            {
              id: EventId.make("expiry-binding-committed"),
              type: "provider-turn.updated",
              threadId,
              occurredAt: at,
              payload: {
                id: ProviderTurnId.make("expiry-live-turn"),
                providerThreadId: first.providerThreadId!,
                runAttemptId: first.activeAttemptId!,
                nodeId: first.rootNodeId!,
                nativeTurnRef: { driver, nativeId: "bound-at-deadline", strength: "strong" },
                ordinal: 1,
                status: "running",
                startedAt: at,
                completedAt: null,
              },
            },
          ],
        });
        yield* writer.dispatch({
          type: "pending-steer.expire",
          commandId: CommandId.make("expire-at-submission-deadline"),
          threadId,
          runId: queued.id,
        });
        const admitted = yield* writer.getThreadProjection(threadId);
        assert.equal(
          admitted.messages.find((message) => message.id === "message:deadline-steer")?.runId,
          first.id,
        );
        assert.isTrue(
          admitted.turnItems.some(
            (item) =>
              item.type === "user_message" &&
              item.messageId === "message:deadline-steer" &&
              item.providerTurnId === "expiry-live-turn" &&
              item.inputIntent === "promoted_queued_to_steer",
          ),
        );
        assert.deepEqual(
          started.map((turn) => turn.message.messageId),
          [first.userMessageId],
        );
        assert.deepEqual(steered, []);
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect.each([false, true])(
  "Stop cancels a steer before native dispatch (promoted=%s)",
  (promote) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, started, steered, submitFirstTurn } = yield* nextTurnSelectionHarness(
          `stop-pending-steer-${promote}`,
          {},
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const { threadId } = yield* submitFirstTurn;
          const first = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
          const steerId = MessageId.make("message:cancel-steer");
          const queuedId = MessageId.make("message:ordinary-queue");
          for (const [mode, messageId] of [
            ["queue", queuedId],
            ["steer", steerId],
          ] as const) {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(mode),
              threadId,
              messageId,
              text: mode,
              attachments: [],
              createdBy: "user",
              creationSource: "web",
              ...(mode === "steer"
                ? {
                    deliveryIntent: "steer" as const,
                    steerTarget: { type: "run" as const, runId: first.id },
                  }
                : {}),
              dispatchMode: { type: mode === "queue" ? "queue_after_active" : "start_immediately" },
            });
          }
          if (promote) {
            const promoted = yield* orchestrator.streamDomainEvents.pipe(
              Stream.filter(
                (event) =>
                  event.type === "turn-item.updated" &&
                  event.payload.type === "user_message" &&
                  event.payload.messageId === steerId &&
                  event.payload.inputIntent === "promoted_queued_to_steer",
              ),
              Stream.take(1),
              Stream.runDrain,
              Effect.forkScoped,
            );
            yield* worker.runOnce;
            yield* Fiber.join(promoted);
          }
          yield* orchestrator.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("stop"),
            threadId,
            runId: first.id,
            holdQueue: true,
          });
          yield* worker.drain();
          const stopped = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(stopped.runs.find((run) => run.userMessageId === queuedId)?.queueHeld, true);
          assert.isFalse(
            stopped.runs.some((run) => run.userMessageId === steerId && run.status === "queued"),
          );
          assert.equal(stopped.messages.find((msg) => msg.id === steerId)?.delivery, "not_sent");
          const projections = yield* ProjectionStoreV2;
          const handoff = yield* projections.getHandoffHistory({
            threadId,
            scope: "local",
            budget: 8192,
          });
          assert.isFalse(handoff.history.messages.some((message) => message.text === "steer"));
          assert.deepEqual(steered, []);
          assert.isFalse(started.some((turn) => turn.message.messageId === steerId));
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect("Stop reaches the provider while a dispatched steer is awaiting its receipt", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const settle = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<void>();
      const { layer, startFirstTurn } = yield* nextTurnSelectionHarness("stop-in-flight-steer", {
        steer: () =>
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(settle))),
        interrupt: () => Deferred.succeed(interrupted, undefined).pipe(Effect.asVoid),
      });
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const first = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        const messageId = MessageId.make("in-flight-steer");
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("in-flight-steer"),
          threadId,
          messageId,
          text: "already dispatched",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          deliveryIntent: "steer",
          steerTarget: { type: "run", runId: first.id },
          createdBy: "user",
          creationSource: "web",
        });
        const delivering = yield* worker.runOnce.pipe(Effect.forkScoped);
        yield* Deferred.await(entered);
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("stop-in-flight-steer"),
          threadId,
          runId: first.id,
          holdQueue: true,
        });
        const stopping = yield* worker.runOnce.pipe(Effect.forkScoped);
        yield* Deferred.await(interrupted);
        const readDelivery = orchestrator
          .getThreadProjection(threadId)
          .pipe(
            Effect.map(
              (view) => view.messages.find((message) => message.id === messageId)?.delivery,
            ),
          );
        assert.equal(yield* readDelivery, "pending");
        yield* Deferred.succeed(settle, undefined);
        yield* Fiber.join(delivering);
        yield* Fiber.join(stopping);
        assert.equal(yield* readDelivery, "accepted");
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect.each(["automatic", "reorder-and-send-now"] as const)(
  "a late opening-targeted steer joins the queue entry that already started (%s)",
  (selection) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, started, steered, submitFirstTurn } = yield* nextTurnSelectionHarness(
          `late-steer-after-queue-${selection}`,
        );
        yield* Effect.gen(function* () {
          const writer = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const sink = yield* EventSink.EventSinkV2;
          const { threadId } = yield* submitFirstTurn;
          const read = writer.getThreadProjection(threadId);
          const first = (yield* read).runs[0]!;
          const submit = (id: string) =>
            writer.dispatch({
              type: "message.dispatch",
              threadId,
              commandId: CommandId.make(id),
              messageId: MessageId.make(id),
              text: id,
              attachments: [],
              createdBy: "user",
              creationSource: "web",
              dispatchMode: { type: "queue_after_active" },
            });
          const getRun = (messageId: string) =>
            read.pipe(
              Effect.map((projection) =>
                projection.runs.find((run) => run.userMessageId === messageId)!,
              ),
            );
          const finish = (runId: RunId) =>
            Effect.gen(function* () {
              const projection = yield* read;
              const run = projection.runs.find((candidate) => candidate.id === runId)!;
              const turn = projection.providerTurns.find(
                (candidate) => candidate.runAttemptId === run.activeAttemptId,
              )!;
              const at = yield* DateTime.now;
              yield* sink.write({
                events: [
                  {
                    id: EventId.make(`turn-ended:${runId}`),
                    type: "provider-turn.updated",
                    threadId,
                    runId,
                    occurredAt: at,
                    payload: { ...turn, status: "completed", completedAt: at },
                  },
                  {
                    id: EventId.make(`run-ended:${runId}`),
                    type: "run.updated",
                    threadId,
                    runId,
                    occurredAt: at,
                    payload: { ...run, status: "completed", completedAt: at },
                  },
                ],
              });
            });
          const flushStart = (runId: RunId) =>
            Effect.gen(function* () {
              const bound = yield* writer.streamDomainEvents.pipe(
                Stream.filter(
                  (event) =>
                    event.type === "provider-turn.updated" &&
                    event.runId === runId &&
                    event.payload.status === "running",
                ),
                Stream.take(1),
                Stream.runDrain,
                Effect.forkScoped,
              );
              yield* worker.drain();
              assert.equal(started.at(-1)?.runId, runId);
              yield* Fiber.join(bound);
            });
          const moveAhead = (runId: RunId, beforeRunId: RunId) =>
            writer.dispatch({
              type: "queued-run.reorder",
              commandId: CommandId.make(`move:${runId}`),
              threadId,
              runId,
              beforeRunId,
            });

          yield* submit("earlier-queue");
          const queued = yield* getRun("earlier-queue");
          const wasSubmittedAt = DateTime.toEpochMillis(yield* DateTime.now);
          assert.lengthOf((yield* read).providerTurns, 0);
          let opening = first;

          if (selection === "reorder-and-send-now") {
            yield* submit("other-queue");
            yield* submit("reordered-opening");
            const other = yield* getRun("other-queue");
            opening = yield* getRun("reordered-opening");
            yield* moveAhead(opening.id, queued.id);
            yield* flushStart(first.id);
            yield* finish(first.id);
            yield* writer.resumeThreadQueue(threadId);
            yield* flushStart(opening.id);
            yield* moveAhead(other.id, queued.id);
            // Hold ordinary queue delivery so Send Now can select a specific row.
            const at = yield* DateTime.now;
            yield* sink.write({
              events: (yield* read).runs
                .filter((run) => run.status === "queued")
                .map((run) => ({
                  id: EventId.make(`hold:${run.id}`),
                  type: "run.updated" as const,
                  threadId,
                  runId: run.id,
                  occurredAt: at,
                  payload: { ...run, queueHeld: true },
                })),
            });
            yield* finish(opening.id);
            yield* writer.dispatch({
              type: "queue.resume",
              commandId: CommandId.make("send-now"),
              threadId,
              runId: queued.id,
            });
            assert.isBelow(queued.ordinal, opening.ordinal);
            assert.equal((yield* getRun("other-queue")).status, "queued");
          } else {
            yield* flushStart(first.id);
            yield* finish(first.id);
            yield* writer.resumeThreadQueue(threadId);
          }
          yield* flushStart(queued.id);
          // The gesture targeted the opening, but its IPC admission only reaches Runtime now.
          const steer = (id: string) =>
            writer.dispatch({
              type: "message.dispatch",
              threadId,
              commandId: CommandId.make(id),
              messageId: MessageId.make("late-steer"),
              text: "late-steer",
              attachments: [],
              createdBy: "user",
              creationSource: "web",
              dispatchMode: { type: "start_immediately" },
              deliveryIntent: "steer",
              steerTarget: { type: "opening_message", messageId: opening.userMessageId },
              steerSubmittedAtMs: wasSubmittedAt,
            });
          yield* steer("late-admission");
          yield* worker.drain();
          yield* steer("late-admission");
          yield* worker.drain();

          assert.deepEqual(steered, ["late-steer"]);
          assert.equal(started.length, selection === "automatic" ? 2 : 3);
          const received = yield* read;
          assert.deepInclude(
            received.messages.find((message) => message.id === "late-steer")!,
            {
              runId: queued.id,
              delivery: "accepted",
            },
          );
          assert.lengthOf(
            received.turnItems.filter(
              (item) => item.type === "user_message" && item.messageId === "late-steer",
            ),
            1,
          );
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect.each([false, true])(
  "process loss settles the steer while preserving the restart queue hold (dispatched=%s)",
  (dispatched) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, submitFirstTurn } = yield* nextTurnSelectionHarness(
          `abandoned-steer-${dispatched}`,
          {},
        );
        yield* Effect.gen(function* () {
          const orchestration = yield* Orchestrator.OrchestratorV2;
          const sink = yield* EventSink.EventSinkV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const recovery = yield* ProviderRuntimeRecoveryService;
          const { threadId } = yield* submitFirstTurn;
          const live = yield* orchestration.getThreadProjection(threadId);
          const run = live.runs[0]!;
          const opening = live.messages.find((message) => message.id === run.userMessageId)!;
          const openingItem = live.turnItems.find((item) => item.type === "user_message")!;
          assert(openingItem.type === "user_message");
          const steerId = MessageId.make("abandoned-steer");
          const queuedId = MessageId.make("queued-after-abandoned");
          const providerTurnId = ProviderTurnId.make("abandoned-provider-turn");
          yield* orchestration.dispatch({
            type: "message.dispatch",
            threadId,
            commandId: CommandId.make(queuedId),
            messageId: queuedId,
            text: queuedId,
            attachments: [],
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "queue_after_active" },
          });
          // Persist the state left by a lost worker. No live adapter participates in reconciliation.
          const at = yield* DateTime.now;
          const commandId = CommandId.make("abandoned-steer-fixture");
          yield* sink.writeWithEffects({
            commandId,
            events: [
              {
                id: EventId.make("abandoned:message"),
                type: "message.updated",
                threadId,
                runId: run.id,
                occurredAt: at,
                payload: {
                  ...opening,
                  id: steerId,
                  text: steerId,
                  delivery: "pending",
                  ...(dispatched ? { steerDispatchStarted: true as const } : {}),
                },
              },
              {
                id: EventId.make("abandoned:item"),
                type: "turn-item.updated",
                threadId,
                runId: run.id,
                occurredAt: at,
                payload: {
                  ...openingItem,
                  id: derive.userTurnItem({ messageId: steerId }),
                  messageId: steerId,
                  providerTurnId,
                  text: steerId,
                  ordinal: openingItem.ordinal + 1,
                  inputIntent: "steer",
                  delivery: "pending",
                },
              },
              {
                id: EventId.make("abandoned:run-ended"),
                type: "run.updated",
                threadId,
                runId: run.id,
                occurredAt: at,
                payload: { ...run, status: "completed", completedAt: at },
              },
            ],
            effects: [
              {
                id: "abandoned:effect",
                threadId,
                commandId,
                request: {
                  type: "provider-turn.steer",
                  delivery: "prompt",
                  messageId: steerId,
                  providerTurnId,
                  providerThreadId: run.providerThreadId!,
                  providerSessionId: ProviderSessionId.make("abandoned-session"),
                },
              },
            ],
          });
          yield* recovery.reconcile("startup");
          const settled = yield* orchestration.getThreadProjection(threadId);
          assert.equal(
            settled.messages.find((message) => message.id === steerId)?.delivery,
            dispatched ? "unknown" : "not_sent",
          );
          yield* worker.runOnce;
          const woken = yield* orchestration.getThreadProjection(threadId);
          const queued = woken.runs.find((candidate) => candidate.userMessageId === queuedId)!;
          assert.equal(queued.status, "queued");
          assert.isTrue(queued.queueHeld);
          yield* orchestration.dispatch({
            type: "queue.resume",
            commandId: CommandId.make("resume-after-recovery"),
            threadId,
            runId: queued.id,
          });
          assert.equal(
            (yield* orchestration.getThreadProjection(threadId)).runs.find(
              (candidate) => candidate.id === queued.id,
            )?.status,
            "starting",
          );
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect.each([false, true])(
  "live Pause settles pending steering and lets Resume detach the session (dispatched=%s)",
  (dispatched) =>
    Effect.scoped(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const { layer, startFirstTurn } = yield* nextTurnSelectionHarness(
          `live-pause-steer-${dispatched}`,
          {
            steer: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
          },
        );
        yield* Effect.gen(function* () {
          const writer = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const outbox = yield* EffectOutboxV2;
          const pause = yield* SessionPause.make;
          const threadId = yield* startFirstTurn;
          const first = (yield* writer.getThreadProjection(threadId)).runs[0]!;
          const messageId = MessageId.make("live-paused-steer");
          const commandId = CommandId.make("live-paused-steer");
          yield* writer.dispatch({
            type: "message.dispatch",
            threadId,
            commandId,
            messageId,
            text: "Steer before pause",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
            deliveryIntent: "steer",
            steerTarget: { type: "run", runId: first.id },
          });
          const steering = dispatched ? yield* worker.runOnce.pipe(Effect.forkScoped) : undefined;
          if (steering) yield* Deferred.await(entered);
          assert.deepEqual(yield* pause.pause({ threadId, revision: "live-pause" }), {
            status: "requested",
          });
          const effect = (yield* outbox.listByCommandId(commandId)).find(
            (item) => item.request.type === "provider-turn.steer",
          );
          assert.equal(effect?.status, "cancelled");
          const paused = yield* writer.getThreadProjection(threadId);
          assert.equal(
            paused.messages.find((message) => message.id === messageId)?.delivery,
            dispatched ? "unknown" : "not_sent",
          );
          if (steering) yield* Fiber.join(steering);
          yield* worker.drain();
          assert.deepEqual(yield* pause.resume({ threadId }), { status: "resumed" });
          assert.equal(yield* Deferred.isDone(entered), dispatched);
        }).pipe(Effect.provide(Layer.merge(layer, SqlitePersistence.layerMemory)));
      }),
    ),
);

it.effect("paused recovery settles a dispatched steer so detach and Resume can finish", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { layer, startFirstTurn } = yield* nextTurnSelectionHarness("recover-paused-steer");
      yield* Effect.gen(function* () {
        const writer = yield* Orchestrator.OrchestratorV2;
        const recovery = yield* ProviderRuntimeRecoveryService;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const outbox = yield* EffectOutboxV2;
        const sql = yield* SqlClient.SqlClient;
        const pause = yield* SessionPause.make;
        const threadId = yield* startFirstTurn;
        const first = (yield* writer.getThreadProjection(threadId)).runs[0]!;
        const steerId = MessageId.make("paused-steer");
        const commandId = CommandId.make("paused-steer-dispatch");
        yield* writer.dispatch({
          type: "message.dispatch",
          threadId,
          commandId,
          messageId: steerId,
          text: "An unacknowledged steer",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
          deliveryIntent: "steer",
          steerTarget: { type: "run", runId: first.id },
        });
        const steer = (yield* outbox.listByCommandId(commandId)).find(
          (effect) => effect.request.type === "provider-turn.steer",
        )!;
        // Persist the exact state left when the owner exits after dispatching the request.
        yield* sql`UPDATE orchestration_v2_effect_outbox SET status='running' WHERE effect_id=${steer.id}`;
        const projection = yield* writer.getThreadProjection(threadId);
        const pending = projection.messages.find((message) => message.id === steerId)!;
        const at = yield* DateTime.now;
        const sink = yield* EventSink.EventSinkV2;
        yield* sink.write({
          events: [
            {
              id: EventId.make("paused-steer-wire-dispatched"),
              type: "message.updated",
              threadId,
              runId: first.id,
              occurredAt: at,
              payload: { ...pending, steerDispatchStarted: true },
            },
          ],
        });
        // The process can exit after committing the pause fence and before settling its steers.
        yield* sql`INSERT INTO orchestration_v2_execution_pauses VALUES(${threadId},'pause-before-process-loss',datetime('now'))`;
        assert.equal((yield* pause.read(threadId))?.fenced, true);

        yield* recovery.reconcile("startup");
        const settled = yield* writer.getThreadProjection(threadId);
        assert.equal(
          settled.messages.find((message) => message.id === steerId)?.delivery,
          "unknown",
        );
        assert.equal(Option.getOrThrow(yield* outbox.get(steer.id)).status, "cancelled");
        yield* pause.pause({ threadId, revision: "pause-before-process-loss" });
        yield* worker.drain();
        assert.deepEqual(yield* pause.resume({ threadId }), { status: "resumed" });
      }).pipe(Effect.provide(Layer.merge(layer, SqlitePersistence.layerMemory)));
    }),
  ),
);

it.effect("recovery cancels a steer whose opening Turn never bound", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { layer, submitFirstTurn } = yield* nextTurnSelectionHarness("recover-unbound-steer");
      yield* Effect.gen(function* () {
        const orchestration = yield* Orchestrator.OrchestratorV2;
        const recovery = yield* ProviderRuntimeRecoveryService;
        const { threadId } = yield* submitFirstTurn;
        const first = (yield* orchestration.getThreadProjection(threadId)).runs[0]!;
        const steerId = MessageId.make("unbound-steer");
        yield* orchestration.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(steerId),
          threadId,
          messageId: steerId,
          text: "Waiting to steer",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          deliveryIntent: "steer",
          dispatchMode: { type: "start_immediately" },
          steerTarget: { type: "run", runId: first.id },
        });
        yield* recovery.reconcile("startup");
        const recovered = yield* orchestration.getThreadProjection(threadId);
        assert.equal(
          recovered.messages.find((message) => message.id === steerId)?.delivery,
          "not_sent",
        );
        assert.isFalse(
          recovered.runs.some((run) => run.userMessageId === steerId && run.status === "queued"),
        );
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect(
  "a deferred delegated Steer replays against the receiving task without a second task",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, submitFirstTurn, steered } = yield* nextTurnSelectionHarness(
          "delegated-steer-before-start",
          { useThreadManagement: true },
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threads = yield* ThreadManagementService;
          const { threadId: parent, projectId } = yield* submitFirstTurn;
          const owner = (yield* orchestrator.getThreadProjection(parent)).runs[0]!;
          yield* orchestrator.dispatch({
            type: "delegated_task.request",
            commandId: CommandId.make("delegate:steer"),
            parentThreadId: parent,
            parentRunId: owner.id,
            parentNodeId: owner.rootNodeId!,
            task: "Investigate",
            modelSelection: owner.modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            createdBy: "agent",
            creationSource: "mcp",
          });
          const task = (yield* orchestrator.getThreadProjection(parent)).subagents[0]!;
          const child = task.childThreadId!;
          const receivingRun = (yield* orchestrator.getThreadProjection(child)).runs[0]!;
          const messageId = MessageId.make("message:deferred-delegated-steer");
          const send = () =>
            threads.sendToThread({
              projectId,
              threadId: child,
              commandId: CommandId.make("command:deferred-delegated-steer"),
              messageId,
              senderThreadId: parent,
              senderRunId: owner.id,
              text: "Check with updated input",
              attachments: [],
              mode: "steer",
              createdBy: "agent",
              creationSource: "mcp",
            });
          const queued = yield* send();
          assert.equal(queued.delivery, "queued");
          assert.equal(queued.steerTargetTaskId, task.id);
          assert.isUndefined(queued.run.delegatedTaskId);

          const promoted = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "turn-item.updated" &&
                event.payload.type === "user_message" &&
                event.payload.messageId === messageId &&
                event.payload.inputIntent === "promoted_queued_to_steer",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          yield* worker.drain();
          yield* Fiber.join(promoted);
          yield* worker.drain();
          const replay = yield* send();
          assert.equal(replay.delivery, "steered");
          assert.equal(replay.run.id, receivingRun.id);
          assert.equal(replay.run.delegatedTaskId, task.id);
          assert.deepEqual(steered, ["Check with updated input"]);
          const after = yield* orchestrator.getThreadProjection(parent);
          assert.deepEqual(
            after.subagents.map((row) => row.id),
            [task.id],
          );
          assert.deepEqual(
            after.turnItems.flatMap((row) => (row.type === "subagent" ? [row.subagentId] : [])),
            [task.id],
          );
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect.each(["/compact", "/logout", "/goal Finish the work"])(
  "queues %s for its own Turn while an Agent is running",
  (text) =>
    Effect.scoped(
      Effect.gen(function* () {
        const name = "separate-turn";
        const { layer, startFirstTurn, steered } = yield* nextTurnSelectionHarness(name, {
          useThreadManagement: true,
        });
        yield* Effect.gen(function* () {
          const threadId = yield* startFirstTurn;
          const threads = yield* ThreadManagementService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const active = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
          const send = (mode: "auto" | "steer" | "restart") =>
            threads.sendToThread({
              projectId: ProjectId.make(`project:${name}`),
              threadId,
              commandId: CommandId.make(`separate-turn:${mode}`),
              messageId: MessageId.make(`message:separate-turn:${mode}`),
              text,
              attachments: [],
              mode,
              createdBy: "user",
              creationSource: "web",
            });
          const queued = yield* send("auto");
          assert.equal(queued.delivery, "queued");
          assert.notEqual(queued.run.id, active.id);
          assert.isUndefined(queued.run.steerTargetRunId);
          const promoted = yield* orchestrator
            .dispatch({
              type: "queued-message.promote-to-steer",
              commandId: CommandId.make("promote:auto"),
              threadId,
              queuedRunId: queued.run.id,
              targetRunId: active.id,
            })
            .pipe(Effect.result);
          assert.equal(promoted._tag, "Failure");
          for (const mode of ["steer", "restart"] as const)
            assert.equal((yield* send(mode).pipe(Effect.result))._tag, "Failure");
          assert.deepEqual(steered, []);
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect("steers a changed turn-scoped selection into a provider that cannot restart", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        "steering-selection-change",
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const steer = (id: string, selection: ModelSelection) =>
          orchestrator
            .dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(id),
              threadId,
              messageId: MessageId.make(`message:${id}`),
              text: id,
              attachments: [],
              modelSelection: selection,
              dispatchMode: { type: "steer_active", targetRunId: started[0]!.runId },
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(Effect.andThen(worker.drain()));

        yield* steer("steer-changed", composerSelection);
        const changed = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, ["steer-changed"]);
        assert.equal(started.length, 1);
        assert.lengthOf(changed.attempts, 1);
        assert.equal(changed.runs[0]?.status, "running");
        assert.deepEqual(changed.runs[0]?.modelSelection, runSelection);
        assert.deepEqual(changed.thread.modelSelection, composerSelection);

        // Choosing the running run's selection again replaces the saved choice.
        yield* steer("steer-reverted", runSelection);
        const reverted = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, ["steer-changed", "steer-reverted"]);
        assert.lengthOf(reverted.attempts, 1);
        assert.deepEqual(reverted.thread.modelSelection, runSelection);

        // The saved choice moves to another instance while the run keeps going.
        // Steering with the run's selection brings the thread's instance back too.
        const otherSelection = {
          instanceId: ProviderInstanceId.make("codex-work"),
          model: "other",
        };
        const sink = yield* EventSink.EventSinkV2;
        yield* sink.write({
          events: [
            {
              id: EventId.make("switched-away"),
              type: "thread.provider-switched",
              threadId,
              providerInstanceId: otherSelection.instanceId,
              occurredAt: yield* DateTime.now,
              payload: {
                ...reverted.thread,
                providerInstanceId: otherSelection.instanceId,
                modelSelection: otherSelection,
              },
            },
          ],
        });
        yield* steer("steer-back", runSelection);
        const back = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, ["steer-changed", "steer-reverted", "steer-back"]);
        assert.equal(back.thread.providerInstanceId, instanceId);
        assert.deepEqual(back.thread.modelSelection, runSelection);
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect("starts a steer that missed the turn on the saved next-turn selection", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { events, started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        "steering-selection-follow-up",
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("steer"),
          threadId,
          messageId: MessageId.make("message:steer"),
          text: "late steer",
          attachments: [],
          modelSelection: composerSelection,
          dispatchMode: { type: "steer_active", targetRunId: first.runId },
          createdBy: "user",
          creationSource: "web",
        });
        // The turn ends before the worker delivers the steer, so the steer
        // becomes a follow-up turn.
        const settled = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === first.runId &&
              event.payload.status === "waiting",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: first.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(settled);
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();

        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, []);
        assert.equal(started.length, 2);
        assert.equal(started[1]?.message.messageId, MessageId.make("message:steer"));
        assert.deepEqual(started[1]?.modelSelection, composerSelection);
        assert.deepEqual(projection.thread.modelSelection, composerSelection);
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect("keeps a refused Agent answer as the next message with its provenance", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { events, started, steered, layer, startFirstTurn } = yield* nextTurnSelectionHarness(
        "steering-refused-while-running",
        { refuseSteer: true },
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        const respondedBy = {
          kind: "agent" as const,
          senderThreadId: ThreadId.make("answering-thread"),
          senderSessionId: "answering-session",
        };
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("refused-steer"),
          threadId,
          messageId: MessageId.make("message:refused-steer"),
          text: "refused steer",
          attachments: [],
          dispatchMode: { type: "steer_active", targetRunId: first.runId },
          createdBy: "agent",
          creationSource: "mcp",
          senderThreadId: respondedBy.senderThreadId,
          respondedBy,
        });
        yield* worker.drain();
        // The running turn keeps going; the message waits instead of starting new work now.
        const waiting = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(steered, []);
        assert.equal(started.length, 1);
        assert.isTrue(
          waiting.runs.some((run) => run.status === "queued" && run.id !== first.runId),
        );
        const turn = waiting.providerTurns[0]!;
        const settled = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === first.runId &&
              event.payload.status === "waiting",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: first.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(settled);
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();
        assert.equal(started.length, 2);
        assert.equal(started[1]?.message.messageId, MessageId.make("message:refused-steer"));
        const finished = yield* orchestrator.getThreadProjection(threadId);
        const answer = finished.messages.find((message) => message.id === "message:refused-steer");
        assert.equal(answer?.createdBy, "agent");
        assert.equal(answer?.creationSource, "mcp");
        assert.equal(answer?.senderThreadId, respondedBy.senderThreadId);
        assert.deepEqual(answer?.respondedBy, respondedBy);
        const answerItem = finished.turnItems.find(
          (item) => item.type === "user_message" && item.messageId === "message:refused-steer",
        );
        assert.ok(answerItem?.type === "user_message");
        assert.deepEqual(answerItem.respondedBy, respondedBy);
      }).pipe(Effect.provide(layer));
    }),
  ),
);

const waitNotice = (id: string) =>
  ({
    type: "message.dispatch",
    commandId: CommandId.make(`notice:${id}`),
    messageId: MessageId.make(`message:notice:${id}`),
    text: "Nodex · Wait over: CI on PR #7",
    notification: {
      source: { kind: "wait", condition: "checks" },
      outcome: "completed",
      summary: "Wait over: CI on PR #7",
    },
    attachments: [],
    dispatchMode: { type: "queue_after_active" },
    createdBy: "system",
    creationSource: "server",
  }) as const;

const runOfMessage = (threadId: ThreadId, messageId: MessageId) =>
  Effect.gen(function* () {
    const projection = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(threadId);
    const message = projection.messages.find((candidate) => candidate.id === messageId);
    return projection.runs.find((run) => run.id === message?.runId);
  });

/** Reports a provider Turn update, then gives the Runtime's reactions time to run. */
const reportTurn = (
  events: Queue.Queue<ProviderAdapter.ProviderAdapterV2Event>,
  providerTurn: OrchestrationV2ProviderTurn,
) =>
  Effect.gen(function* () {
    const recorded = yield* (yield* Orchestrator.OrchestratorV2).streamDomainEvents.pipe(
      Stream.filter(
        (event) =>
          event.type === "provider-turn.updated" &&
          event.payload.id === providerTurn.id &&
          event.payload.status === providerTurn.status,
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
    yield* Queue.offer(events, { type: "provider_turn.updated", driver, providerTurn });
    yield* Fiber.join(recorded);
    yield* TestClock.adjust("1 second");
    yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
  });

/** The running Turn declines the first steer as busy; `acceptLater` decides the rest. */
const declineFirstSteer =
  (
    offered: ProviderAdapter.ProviderAdapterV2SteerInput[],
    acceptLater: boolean,
  ): ProviderAdapter.ProviderAdapterV2SessionRuntime["steerTurn"] =>
  (turn) =>
    Effect.sync(() => offered.push(turn)).pipe(
      Effect.flatMap((count) =>
        acceptLater && count > 1
          ? Effect.void
          : Effect.fail(
              new ProviderAdapter.ProviderAdapterSteerRunError({
                driver,
                providerThreadId: turn.providerThread.id,
                providerTurnId: turn.providerTurnId,
                delivery: "rejected",
                cause: "The Turn is busy.",
              }),
            ),
      ),
    );

/** Waits for a queued message to join `runId`, the Run whose live Turn takes it. */
const joinsRun = (messageId: MessageId, runId: RunId) =>
  Effect.gen(function* () {
    return yield* (yield* Orchestrator.OrchestratorV2).streamDomainEvents.pipe(
      Stream.filter(
        (event) =>
          event.type === "message.updated" &&
          event.payload.id === messageId &&
          event.payload.runId === runId,
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkScoped,
    );
  });

it.effect(
  "a notice enters the running reply at its next boundary; other automatic input still queues",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, started, steers, startFirstTurn } = yield* nextTurnSelectionHarness(
          "notice-enters-running-reply",
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threadId = yield* startFirstTurn;
          const first = started[0]!;
          const notice = waitNotice("running");
          yield* orchestrator.dispatch({ ...notice, threadId });
          // A Host message that is not a notice keeps the queue's semantics.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("host-input"),
            threadId,
            messageId: MessageId.make("message:host-input"),
            text: "Sent by Nodex",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "system",
            creationSource: "server",
          });
          // The Agent's own buffered output is not a notice: its CLI already has it.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("provider-wake"),
            threadId,
            messageId: MessageId.make("message:provider-wake"),
            text: "Background command finished",
            notification: {
              source: { kind: "command" },
              outcome: "completed",
              summary: "Command finished",
            },
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "agent",
            creationSource: "provider",
          });
          yield* worker.drain();
          assert.deepEqual(
            steers.map((steer) => [steer.message.messageId, steer.delivery, steer.message.notice]),
            [[notice.messageId, "boundary", { source: "wait" }]],
          );
          assert.equal(started.length, 1);
          assert.equal((yield* runOfMessage(threadId, notice.messageId))?.id, first.runId);
          for (const queued of ["message:host-input", "message:provider-wake"])
            assert.equal((yield* runOfMessage(threadId, MessageId.make(queued)))?.status, "queued");
          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.isTrue(
            projection.turnItems.some(
              (item) =>
                item.type === "notification" &&
                item.runId === first.runId &&
                item.summary === "Wait over: CI on PR #7",
            ),
          );
          // Agents never author Wait notices.
          const spoofed = yield* orchestrator
            .dispatch({
              ...waitNotice("spoofed"),
              threadId,
              createdBy: "agent",
              creationSource: "mcp",
            })
            .pipe(Effect.flip);
          assert.include(String(spoofed.cause), "server-created system messages");
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect("a notice that arrives while the reply starts joins it once its Turn is live", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { layer, events, started, steers, submitFirstTurn } = yield* nextTurnSelectionHarness(
        "notice-joins-started-reply",
        { deferBinding: true },
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const { threadId } = yield* submitFirstTurn;
        yield* worker.drain();
        const first = started[0]!;
        const notice = waitNotice("starting");
        yield* orchestrator.dispatch({ ...notice, threadId });
        yield* worker.drain();
        assert.equal((yield* runOfMessage(threadId, notice.messageId))?.status, "queued");
        assert.deepEqual(steers, []);
        const joined = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "message.updated" &&
              event.payload.id === notice.messageId &&
              event.payload.runId === first.runId,
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: {
            id: ProviderTurnId.make(`provider-turn:${first.attemptId}`),
            providerThreadId: first.providerThread.id,
            nodeId: first.rootNodeId,
            runAttemptId: first.attemptId,
            nativeTurnRef: { driver, nativeId: `native:${first.attemptId}`, strength: "strong" },
            ordinal: first.providerTurnOrdinal,
            status: "running",
            startedAt: yield* DateTime.now,
            completedAt: null,
          },
        });
        yield* Fiber.join(joined);
        yield* worker.drain();
        assert.deepEqual(
          steers.map((steer) => [steer.message.messageId, steer.delivery, steer.message.notice]),
          [[notice.messageId, "boundary", { source: "wait" }]],
        );
        assert.equal(started.length, 1);
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect.each(["next-turn", "own-reply"] as const)(
  "a notice the running Turn declines is not offered to it again and waits for the %s",
  (path) =>
    Effect.scoped(
      Effect.gen(function* () {
        const offered: ProviderAdapter.ProviderAdapterV2SteerInput[] = [];
        const { layer, events, started, startFirstTurn } = yield* nextTurnSelectionHarness(
          `notice-declined-${path}`,
          { steer: declineFirstSteer(offered, true) },
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const threadId = yield* startFirstTurn;
          const first = started[0]!;
          const notice = waitNotice(`declined-${path}`);
          yield* orchestrator.dispatch({ ...notice, threadId });
          yield* worker.drain();
          const waiting = (yield* runOfMessage(threadId, notice.messageId))!;
          assert.equal(waiting.status, "queued");
          const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
          // Codex and Claude Code report the running Turn again on every usage update.
          yield* reportTurn(events, turn);
          yield* reportTurn(events, turn);
          assert.deepEqual(
            offered.map((steer) => steer.providerTurnId),
            [turn.id],
          );
          const still = (yield* runOfMessage(threadId, notice.messageId))!;
          assert.deepEqual([still.id, still.status], [waiting.id, "queued"]);
          yield* reportTurn(events, {
            ...turn,
            status: "completed",
            completedAt: yield* DateTime.now,
          });
          if (path === "next-turn") {
            // A goal reply continues in a new Turn of the same Attempt.
            const next = {
              ...turn,
              id: ProviderTurnId.make("provider-turn:goal-next"),
              nativeTurnRef: { driver, nativeId: "native:goal-next", strength: "strong" },
              ordinal: turn.ordinal + 1,
              startedAt: yield* DateTime.now,
            } as const;
            const joined = yield* joinsRun(notice.messageId, first.runId);
            yield* Queue.offer(events, {
              type: "provider_turn.updated",
              driver,
              providerTurn: next,
            });
            yield* Fiber.join(joined);
            yield* worker.drain();
            assert.deepEqual(
              offered.map((steer) => [steer.providerTurnId, steer.message.messageId]),
              [
                [turn.id, notice.messageId],
                [next.id, notice.messageId],
              ],
            );
            assert.equal((yield* runOfMessage(threadId, notice.messageId))?.id, first.runId);
            assert.equal(started.length, 1);
            return;
          }
          const settled = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "run.updated" &&
                event.payload.id === first.runId &&
                event.payload.status === "waiting",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          yield* Queue.offer(events, {
            type: "turn.terminal",
            driver,
            providerThreadId: turn.providerThreadId,
            providerTurnId: turn.id,
            runOrdinal: first.runOrdinal,
            status: "completed",
            failure: null,
            threadDisposition: "reusable",
          });
          yield* Fiber.join(settled);
          yield* worker.drain();
          yield* orchestrator.resumeQueuedRuns;
          yield* worker.drain();
          assert.equal(offered.length, 1);
          assert.deepEqual(
            started.map((turn) => [turn.message.messageId, turn.message.notice]),
            [
              [first.message.messageId, undefined],
              [notice.messageId, { source: "wait" }],
            ],
          );
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect("a Host notice sent through the chat's front door reports that it joined the reply", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { layer, steers, startFirstTurn } = yield* nextTurnSelectionHarness(
        "notice-thread-send",
        { useThreadManagement: true },
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threads = yield* ThreadManagementService;
        const threadId = yield* startFirstTurn;
        const { projectId } = (yield* orchestrator.getThreadProjection(threadId)).thread;
        const { notification, text, messageId } = waitNotice("thread-send");
        const sent = yield* threads.sendToThread({
          projectId,
          threadId,
          mode: "queue",
          commandId: CommandId.make("send:notice"),
          messageId,
          text,
          attachments: [],
          notification,
          createdBy: "system",
          creationSource: "server",
        });
        // The receipt reads the notice's transcript event, not a person's message bubble.
        assert.equal(sent.delivery, "steered");
        yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
        assert.deepEqual(
          steers.map((steer) => [steer.message.messageId, steer.delivery, steer.message.notice]),
          [[messageId, "boundary", { source: "wait" }]],
        );
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect(
  "a followed-thread update waits for a reply of its own so the chat can hand it back",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { layer, events, steers, startFirstTurn } =
          yield* nextTurnSelectionHarness("notice-followed-thread");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const threadId = yield* startFirstTurn;
          const update = {
            ...waitNotice("followed-thread"),
            text: "GitHub update · comment by bob on PR #7: Please fix the docs.",
            notification: {
              source: { kind: "followed_thread" },
              outcome: "updated",
              summary: "Comment by bob on PR #7",
            },
          } as const;
          yield* orchestrator.dispatch({ ...update, threadId });
          yield* reportTurn(
            events,
            (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!,
          );
          assert.deepEqual(steers, []);
          const own = yield* runOfMessage(threadId, update.messageId);
          assert.deepEqual([own?.status, own?.userMessageId], ["queued", update.messageId]);
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect("a held queue stays held while a new notice joins the reply started after it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { layer, events, steers, startFirstTurn } =
        yield* nextTurnSelectionHarness("notice-held-queue");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const sink = yield* EventSink.EventSinkV2;
        const threadId = yield* startFirstTurn;
        const heldId = MessageId.make("message:held-queue");
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("held-queue"),
          threadId,
          messageId: heldId,
          text: "Queued before Stop",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
        // A Stop held this message for the person; the reply now running started after it.
        const held = (yield* runOfMessage(threadId, heldId))!;
        yield* sink.write({
          events: [
            {
              id: EventId.make("hold:held-queue"),
              type: "run.updated",
              threadId,
              runId: held.id,
              occurredAt: yield* DateTime.now,
              payload: { ...held, queueHeld: true },
            },
          ],
        });
        const notice = waitNotice("held-queue");
        yield* orchestrator.dispatch({ ...notice, threadId });
        yield* reportTurn(
          events,
          (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!,
        );
        // The reply running now is the person's; what it waits on reaches it.
        assert.deepEqual(
          steers.map((steer) => [steer.message.messageId, steer.delivery]),
          [[notice.messageId, "boundary"]],
        );
        const stillHeld = yield* runOfMessage(threadId, heldId);
        assert.deepEqual([stillHeld?.status, stillHeld?.queueHeld], ["queued", true]);
      }).pipe(Effect.provide(layer));
    }),
  ),
);

it.effect.each(["joins-the-turn", "starts-its-own-reply"] as const)(
  "a command notice in a delegated child that %s reports through one task each",
  (path) =>
    Effect.scoped(
      Effect.gen(function* () {
        const declinedSteers: ProviderAdapter.ProviderAdapterV2SteerInput[] = [];
        const { layer, events, started, steers, submitFirstTurn } = yield* nextTurnSelectionHarness(
          `child-command-notice-${path}`,
          path === "joins-the-turn" ? {} : { steer: declineFirstSteer(declinedSteers, false) },
        );
        const offered = path === "joins-the-turn" ? steers : declinedSteers;
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const { threadId: parent } = yield* submitFirstTurn;
          const owner = (yield* orchestrator.getThreadProjection(parent)).runs[0]!;
          yield* orchestrator.dispatch({
            type: "delegated_task.request",
            commandId: CommandId.make("delegate:command-notice"),
            parentThreadId: parent,
            parentRunId: owner.id,
            parentNodeId: owner.rootNodeId!,
            task: "Build the app",
            modelSelection: owner.modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            createdBy: "agent",
            creationSource: "mcp",
          });
          const task = (yield* orchestrator.getThreadProjection(parent)).subagents[0]!;
          const child = task.childThreadId!;
          const receiving = (yield* orchestrator.getThreadProjection(child)).runs[0]!;
          const taskIds = () =>
            orchestrator
              .getThreadProjection(parent)
              .pipe(Effect.map((view) => view.subagents.map((row) => [row.id, row.status])));
          const messageId = MessageId.make("message:child-command-notice");
          // A background command finished while the child's reply was still starting.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("child-command-notice"),
            threadId: child,
            messageId,
            text: "The build finished.",
            notification: {
              source: { kind: "command" },
              outcome: "completed",
              summary: "Build completed",
              detail: "pnpm build",
            },
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "agent",
            creationSource: "server",
          });
          assert.equal((yield* runOfMessage(child, messageId))?.status, "queued");
          const joined = yield* joinsRun(messageId, receiving.id);
          yield* worker.drain();
          yield* Fiber.join(joined);
          yield* worker.drain();
          assert.deepEqual(
            offered.map((steer) => [steer.message.messageId, steer.delivery, steer.message.notice]),
            [[messageId, "boundary", { source: "command" }]],
          );
          if (path === "joins-the-turn") {
            // The output joined the reply its task already carries: no second, cancelled task.
            assert.equal((yield* runOfMessage(child, messageId))?.id, receiving.id);
            yield* TestClock.adjust("1 second");
            yield* worker.drain();
            assert.deepEqual(yield* taskIds(), [[task.id, "running"]]);
            return;
          }
          assert.equal((yield* runOfMessage(child, messageId))?.status, "queued");
          const turn = (yield* orchestrator.getThreadProjection(child)).providerTurns.find(
            (row) => row.runAttemptId === receiving.activeAttemptId,
          )!;
          const settled = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "run.updated" &&
                event.payload.id === receiving.id &&
                event.payload.status !== "running",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          yield* Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
          });
          yield* Queue.offer(events, {
            type: "turn.terminal",
            driver,
            providerThreadId: turn.providerThreadId,
            providerTurnId: turn.id,
            runOrdinal: receiving.ordinal,
            status: "completed",
            failure: null,
            threadDisposition: "reusable",
          });
          yield* Fiber.join(settled);
          yield* worker.drain();
          yield* orchestrator.resumeQueuedRuns;
          yield* worker.drain();
          // Its own reply is a follow-up with a task of its own, owned by the original delegator.
          assert.isTrue(
            started.some(
              (turn) =>
                turn.message.messageId === messageId && turn.message.notice?.source === "command",
            ),
          );
          const followup = (yield* runOfMessage(child, messageId))!;
          assert.isDefined(followup.delegatedTaskId);
          const tasks = (yield* orchestrator.getThreadProjection(parent)).subagents;
          assert.sameMembers(
            tasks.map((row) => row.id),
            [task.id, followup.delegatedTaskId!],
          );
          const followupTask = tasks.find((row) => row.id === followup.delegatedTaskId)!;
          assert.deepEqual(
            [followupTask.runId, followupTask.prompt, followupTask.status],
            [owner.id, "Build completed\npnpm build", "running"],
          );
          assert.equal(offered.length, 1);
        }).pipe(Effect.provide(layer));
      }),
    ),
);

it.effect("Pause keeps a notice out of the running reply", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { layer, started, steers, startFirstTurn } =
        yield* nextTurnSelectionHarness("notice-held-by-pause");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const pause = yield* SessionPause.make;
        const threadId = yield* startFirstTurn;
        yield* pause.pause({ threadId, revision: "notice-pause" });
        const notice = waitNotice("paused");
        yield* orchestrator.dispatch({ ...notice, threadId });
        yield* worker.drain();
        assert.deepEqual(steers, []);
        assert.equal(started.length, 1);
        assert.notEqual((yield* runOfMessage(threadId, notice.messageId))?.id, started[0]!.runId);
      }).pipe(Effect.provide(Layer.merge(layer, SqlitePersistence.layerMemory)));
    }),
  ),
);

it.effect("a delegated result queued while the reply starts is delivered once into its Turn", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { layer, events, started, steers, submitFirstTurn } = yield* nextTurnSelectionHarness(
        "delegated-result-joins-started-reply",
        { deferBinding: true },
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const sink = yield* EventSink.EventSinkV2;
        const { threadId } = yield* submitFirstTurn;
        yield* worker.drain();
        const first = started[0]!;
        const messageId = MessageId.make("message:delegated-result");
        const taskId = NodeId.make("task:delegated-result");
        const parentRun = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        const now = yield* DateTime.now;
        yield* sink.write({
          events: [
            {
              id: EventId.make("delegated-result:cohort"),
              type: "run.updated",
              threadId,
              runId: first.runId,
              occurredAt: now,
              payload: {
                ...parentRun,
                delegatedCompletion: {
                  disposition: "open",
                  nextGeneration: 2,
                  delivery: { generation: 1, messageId, taskIds: [taskId] },
                },
              },
            },
            {
              id: EventId.make("delegated-result:task"),
              type: "subagent.updated",
              threadId,
              runId: first.runId,
              nodeId: taskId,
              occurredAt: now,
              payload: {
                id: taskId,
                threadId,
                runId: first.runId,
                parentNodeId: first.rootNodeId,
                origin: "app_owned",
                createdBy: "agent",
                driver,
                providerInstanceId: instanceId,
                providerThreadId: null,
                childThreadId: null,
                nativeTaskRef: null,
                prompt: "Do background work",
                title: "Background test",
                model: null,
                completionWake: "always",
                completionDelivery: { state: "claimed", observedByRunId: null },
                status: "completed",
                result: "done",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("delegated-result"),
          threadId,
          messageId,
          text: "",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
          delegatedCompletion: { parentRunId: first.runId, generation: 1, taskIds: [taskId] },
        });
        const placeholder = (yield* runOfMessage(threadId, messageId))!;
        assert.equal(placeholder.status, "queued");
        const retired = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === placeholder.id &&
              event.payload.status === "cancelled",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: {
            id: ProviderTurnId.make(`provider-turn:${first.attemptId}`),
            providerThreadId: first.providerThread.id,
            nodeId: first.rootNodeId,
            runAttemptId: first.attemptId,
            nativeTurnRef: { driver, nativeId: `native:${first.attemptId}`, strength: "strong" },
            ordinal: first.providerTurnOrdinal,
            status: "running",
            startedAt: yield* DateTime.now,
            completedAt: null,
          },
        });
        yield* Fiber.join(retired);
        // The retired placeholder's terminal reaction must not reoffer the result.
        yield* TestClock.adjust("1 second");
        yield* worker.drain();
        assert.deepEqual(
          steers.map((steer) => [steer.message.messageId, steer.delivery, steer.message.notice]),
          [[messageId, "boundary", { source: "delegated_task" }]],
        );
        const delivered = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(delivered.subagents[0]?.completionDelivery, {
          state: "acknowledged",
          observedByRunId: first.runId,
        });
        assert.equal(
          delivered.runs.find((run) => run.id === first.runId)?.delegatedCompletion?.delivery,
          null,
        );
        assert.isFalse(delivered.runs.some((run) => run.status === "queued"));
        assert.equal(started.length, 1);
      }).pipe(Effect.provide(layer));
    }),
  ),
);

/** A Host whose one Mod rewrites what starts with "Rewrite", and answers when the test says so. */
const rewritingHost = Effect.gen(function* () {
  const writer = { modId: "writer", name: "Plain words" };
  const asked = yield* Queue.unbounded<Deferred.Deferred<string>>();
  const ended = yield* Queue.unbounded<string>();
  const layer = Layer.succeed(ExecutionHost, {
    prepareTurn: () => Effect.succeed({}),
    messageMods: {
      checkMessage: ({ text, parts }) =>
        Effect.succeed({
          text,
          parts,
          ...(text.startsWith("Rewrite") ? { mods: { changes: [], rewriting: [writer] } } : {}),
        }),
      rewriteMessage: ({ text }) =>
        Effect.gen(function* () {
          const answer = yield* Deferred.make<string>();
          yield* Queue.offer(asked, answer);
          return {
            text: yield* Deferred.await(answer),
            notes: [],
            changes: [{ ...writer, kind: "rewrote" as const }],
          };
        }).pipe(Effect.onInterrupt(() => Queue.offer(ended, text))),
    },
  });
  return { asked, ended, layer };
});

/** Runs every effect that can run now. Unlike `drain`, it does not wait for a Mod. */
const runDue = Effect.gen(function* () {
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  yield* worker.runOnce.pipe(Effect.tap(Effect.yieldNow), Effect.repeat({ while: (ran) => ran }));
});

const sendText = Effect.fnUntraced(function* (
  threadId: ThreadId,
  text: string,
  steerRunId?: RunId,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`send:${text}`),
    threadId,
    messageId: MessageId.make(text),
    text,
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "start_immediately" },
    ...(steerRunId === undefined
      ? {}
      : {
          deliveryIntent: "steer" as const,
          steerTarget: { type: "run" as const, runId: steerRunId },
        }),
  });
});

it.effect("a rewrite holds back neither another chat nor Stop, and Stop ends it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const host = yield* rewritingHost;
      const { layer, createThread, started } = yield* nextTurnSelectionHarness("rewrite-stop", {
        useThreadManagement: true,
      });
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const { threadId, projectId } = yield* createThread;
        const other = ThreadId.make("thread:rewrite-stop:other");
        const { thread } = yield* orchestrator.getThreadProjection(threadId);
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-other"),
          threadId: other,
          projectId,
          title: "Another chat",
          modelSelection: runSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: thread.worktreePath,
          createdBy: "user",
          creationSource: "web",
        });
        yield* sendText(threadId, "Rewrite this");
        yield* runDue;
        const answer = yield* Queue.take(host.asked);

        yield* sendText(other, "Go on");
        yield* runDue;
        assert.deepEqual(
          started.map((turn) => turn.message.text),
          ["Go on"],
        );

        const waiting = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        assert.equal(waiting.status, "starting");
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("stop"),
          threadId,
          runId: waiting.id,
        });
        assert.equal(yield* Queue.take(host.ended), "Rewrite this");
        yield* Deferred.succeed(answer, "Too late");
        yield* worker.drain();
        const stopped = yield* orchestrator.getThreadProjection(threadId);
        assert.notEqual(stopped.runs[0]?.status, "starting");
        assert.equal(stopped.messages[0]?.text, "Rewrite this");
        assert.equal(started.length, 1);
      }).pipe(Effect.provide(layer.pipe(Layer.provide(host.layer))));
    }),
  ),
);

it.effect("an approval passes a steer that waits for its Mods, and a later steer does not", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const host = yield* rewritingHost;
      const { layer, started, startFirstTurn, steered } = yield* nextTurnSelectionHarness(
        "rewrite-approval",
        { useThreadManagement: true },
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const outbox = yield* EffectOutboxV2;
        const sink = yield* EventSink.EventSinkV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        yield* sendText(threadId, "Rewrite this", first.runId);
        yield* runDue;
        const answer = yield* Queue.take(host.asked);

        const requestId = RuntimeRequestId.make("approval");
        const now = yield* DateTime.now;
        yield* sink.write({
          events: [
            {
              id: EventId.make("approval:pending"),
              type: "runtime-request.updated",
              threadId,
              occurredAt: now,
              payload: {
                id: requestId,
                nodeId: first.rootNodeId,
                providerTurnId: null,
                nativeRequestRef: null,
                kind: "command",
                status: "pending",
                responseCapability: {
                  type: "live",
                  providerSessionId: first.providerThread.providerSessionId!,
                },
                createdAt: now,
                resolvedAt: null,
              },
            },
          ],
        });
        const approve = CommandId.make("approve");
        yield* orchestrator.dispatch({
          type: "runtime-request.respond",
          commandId: approve,
          threadId,
          requestId,
          decision: "accept",
        });
        yield* sendText(threadId, "And then this", first.runId);
        yield* runDue;
        assert.deepEqual(
          (yield* outbox.listByCommandId(approve)).map(({ request, status }) => [
            request.type,
            status,
          ]),
          [["runtime-request.respond", "succeeded"]],
        );
        assert.deepEqual(steered, []);

        yield* Deferred.succeed(answer, "Rewritten");
        yield* worker.drain();
        assert.deepEqual(steered, ["Rewritten", "And then this"]);
        assert.equal(yield* Queue.size(host.asked), 0);
      }).pipe(Effect.provide(layer.pipe(Layer.provide(host.layer))));
    }),
  ),
);

it.effect("a steer whose reply ends during its rewrite opens the next one, rewritten once", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const host = yield* rewritingHost;
      const { events, layer, started, startFirstTurn, steered } = yield* nextTurnSelectionHarness(
        "rewrite-missed-steer",
        { useThreadManagement: true },
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startFirstTurn;
        const first = started[0]!;
        yield* sendText(threadId, "Rewrite this", first.runId);
        yield* runDue;
        const answer = yield* Queue.take(host.asked);

        const settled = yield* orchestrator.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === first.runId &&
              event.payload.status === "waiting",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
        const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns[0]!;
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
        });
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThreadId,
          providerTurnId: turn.id,
          runOrdinal: first.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* Fiber.join(settled);
        // The reply settles without waiting for the Mod.
        yield* runDue;
        assert.equal(
          (yield* orchestrator.getThreadProjection(threadId)).runs[0]?.status,
          "completed",
        );

        yield* Deferred.succeed(answer, "Rewritten");
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();
        assert.deepEqual(steered, []);
        assert.deepEqual(
          started.map((entry) => entry.message.text),
          ["first", "Rewritten"],
        );
        assert.equal(yield* Queue.size(host.asked), 0);
      }).pipe(Effect.provide(layer.pipe(Layer.provide(host.layer))));
    }),
  ),
);

it.effect("a steer waits with the message it follows for as long as Mods rewrite that one", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const host = yield* rewritingHost;
      const { layer, createThread, started, steered } = yield* nextTurnSelectionHarness(
        "rewrite-slow-opening",
        { useThreadManagement: true },
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const { threadId } = yield* createThread;
        yield* sendText(threadId, "Rewrite this");
        yield* runDue;
        const answer = yield* Queue.take(host.asked);
        const opening = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        yield* sendText(threadId, "And then this", opening.id);
        for (let checks = 0; checks < 3; checks++) {
          yield* TestClock.adjust("31 seconds");
          yield* runDue;
        }
        const waiting = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(
          waiting.runs.map(({ status }) => status),
          ["starting", "queued"],
        );

        yield* Deferred.succeed(answer, "Rewritten");
        yield* worker.drain();
        yield* TestClock.adjust("31 seconds");
        yield* worker.drain();
        assert.deepEqual(
          started.map((turn) => turn.message.text),
          ["Rewritten"],
        );
        assert.deepEqual(steered, ["And then this"]);
      }).pipe(Effect.provide(layer.pipe(Layer.provide(host.layer))));
    }),
  ),
);

it.effect.each(["during", "after"] as const)(
  "a restart %s the rewrite hands over the rewritten words, once",
  (moment) =>
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* rewritingHost;
        const database = Layer.succeedContext(yield* Layer.build(SqlitePersistence.layerMemory));
        const { layer, createThread, started } = yield* nextTurnSelectionHarness(
          `rewrite-restart-${moment}`,
          { useThreadManagement: true, runtime: { databaseLayer: database } },
        );
        const runtime = Layer.merge(layer.pipe(Layer.provide(host.layer)), database);
        const threadId = yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const pause = yield* SessionPause.make;
          const { threadId } = yield* createThread;
          yield* sendText(threadId, "Rewrite this");
          yield* runDue;
          const answer = yield* Queue.take(host.asked);
          if (moment === "after") {
            const kept = yield* orchestrator.streamDomainEvents.pipe(
              Stream.filter(
                (event) => event.type === "message.updated" && event.payload.text === "Rewritten",
              ),
              Stream.take(1),
              Stream.runDrain,
              Effect.forkScoped({ startImmediately: true }),
            );
            yield* Deferred.succeed(answer, "Rewritten");
            yield* Fiber.join(kept);
          }
          // Only paused work survives the process that had it.
          yield* pause.pause({ threadId, revision: "restart" });
          return threadId;
        }).pipe(Effect.scoped, Effect.provide(Layer.fresh(runtime)));
        assert.deepEqual(started, []);

        yield* Effect.gen(function* () {
          const recovery = yield* ProviderRuntimeRecoveryService;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const pause = yield* SessionPause.make;
          yield* recovery.reconcile("startup");
          yield* runDue;
          assert.deepEqual(started, []);
          assert.deepEqual(yield* pause.resume({ threadId }), { status: "resumed" });
          yield* runDue;
          if (moment === "during")
            yield* Deferred.succeed(yield* Queue.take(host.asked), "Rewritten");
          yield* worker.drain();
          assert.deepEqual(
            started.map((turn) => turn.message.text),
            ["Rewritten"],
          );
          assert.equal(yield* Queue.size(host.asked), 0);
        }).pipe(Effect.provide(Layer.fresh(runtime)));
      }),
    ),
);
