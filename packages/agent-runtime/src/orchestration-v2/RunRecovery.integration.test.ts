import { NODEX_FAILURE_CODES } from "@nodex/provider-core/failureCause";
import * as SessionPause from "../nodex/SessionPause.ts";
import {
  continueUsageLimitWaits,
  endUsageLimitWaits,
  make as makeUsageLimitContinuation,
  RuntimeUsageLimitContinuation,
} from "../nodex/UsageLimitContinuation.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as RuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";
import { RuntimeModelPolicy, make as makeModelPolicy } from "../nodex/ModelPolicy.ts";
import { DEFAULT_MODEL_POLICY, setModelOn } from "../../../../src/shared/model-policy.ts";
import { assert, it, vi } from "@effect/vitest";
import {
  ChatAttachmentId,
  ChatFileAttachment,
  EnvironmentId,
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderFailure,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Threads from "./ThreadManagementService.ts";
import * as ServerConfig from "../config.ts";
import * as Tasks from "../mcp/OrchestratorMcpService.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import { taskView } from "../mcp/toolkits/task/handlers.ts";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { SqlError, UnknownError } from "effect/sql/SqlError";
import { checkpointWorkspace } from "@nodex/provider-testing/replayWorkspace";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import { makeProviderRetryTurnItem } from "@nodex/provider-core/server/failure";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderRuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { recoveryEffectId, hasPendingRunRecovery } from "./RunRecovery.ts";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import { endsTaskWait } from "./DelegatedTaskState.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };
type Turn = ProviderAdapter.ProviderAdapterV2TurnInput;
type Services =
  | ProviderSessionManagerV2
  | Orchestrator.OrchestratorV2
  | EffectWorker.OrchestrationEffectWorkerV2
  | EffectOutbox.EffectOutboxV2
  | EventSink.EventSinkV2
  | ProjectionStore.ProjectionStoreV2
  | Tasks.OrchestratorMcpService
  | SqlClient.SqlClient;

const withRecovery = <A, E>(
  test: (input: {
    readonly started: Turn[];
    readonly cwd: string;
    readonly interruptCalls: () => number;
    readonly emit: (event: ProviderAdapter.ProviderAdapterV2Event) => Effect.Effect<boolean>;
    readonly threadId: ThreadId;
  }) => Effect.Effect<A, E, Services | Scope.Scope>,
  options: {
    readonly empty?: boolean;
    readonly interrupt?: boolean;
    readonly restartSession?: boolean;
    readonly automatic?: boolean;
    readonly automation?: boolean;
    readonly restart?: boolean;
    readonly missingWorkspace?: boolean;
    readonly unanswered?: boolean;
  } = {},
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const workspace = yield* checkpointWorkspace("run-recovery");
      const cwd = options.missingWorkspace ? `${workspace}/missing` : workspace;
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      const started: Turn[] = [];
      let interrupts = 0;
      const capabilities = {
        ...CodexProviderCapabilitiesV2,
        turns: {
          ...CodexProviderCapabilitiesV2.turns,
          supportsEmptyContinuation: options.empty ?? true,
          supportsInterrupt: options.interrupt ?? true,
          supportsSteeringByInterruptRestart: options.interrupt ?? true,
        },
      };
      const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
        instanceId,
        driver,
        getCapabilities: () => Effect.succeed(capabilities),
        planSelectionTransition: () =>
          Effect.succeed(
            options.restartSession ? { type: "restart_session" } : { type: "apply_on_next_turn" },
          ),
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
                  nativeThreadRef: { driver, nativeId: `native:${threadId}`, strength: "strong" },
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
                      startedAt: yield* DateTime.now,
                      completedAt: null,
                    },
                  });
                }),
              steerTurn: () => Effect.die("Recovery must not steer a failed native turn"),
              interruptTurn: () =>
                Effect.sync(() => {
                  interrupts++;
                }),
              ...(options.unanswered
                ? {
                    reconcileTurnByAttempt: () =>
                      Effect.fail(
                        new ProviderAdapter.ProviderAdapterProtocolError({
                          driver,
                          detail: "Too busy to answer",
                        }),
                      ),
                  }
                : {}),
              respondToRuntimeRequest: () => Effect.void,
              readThreadSnapshot: () => Effect.die("unused"),
              rollbackThread: () => Effect.die("unused"),
              forkThread: () => Effect.die("unused"),
            };
          }),
      };
      const database = options.restart
        ? yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const directory = yield* fs.makeTempDirectoryScoped({ prefix: "nodex-run-restart-" });
            return Sqlite.layerFromPath(path.join(directory, "runtime.sqlite")).pipe(
              Layer.provide(NodeServices.layer),
            );
          }).pipe(Effect.provide(NodeServices.layer))
        : Sqlite.layerMemory;
      const registry = ProviderAdapterRegistry.layerFromAdapters([adapter]);
      const runtime = ProviderReplayHarness.layerWithRegistry(
        { name: "run-recovery", runtimePolicyOverride: { cwd } },
        registry,
        { runEffectWorker: false, runContinuationWorker: true, databaseLayer: database },
      );
      const threads = Layer.unwrap(
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          return Layer.mock(Threads.ThreadManagementService)({
            dispatch: orchestrator.dispatch,
            getTaskOwner: orchestrator.getTaskOwner,
            getThreadRecords: orchestrator.getThreadRecords,
            getDelegatedTaskResultRun: orchestrator.getDelegatedTaskResultRun,
          });
        }),
      ).pipe(Layer.provide(runtime));
      const tasks = Tasks.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            threads,
            registry,
            database,
            ProviderRegistryMock.layer(),
            ServerConfig.layerTest(process.cwd(), { prefix: "nodex-task-config-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
            ServerSettings.layerTest(),
            NodeServices.layer,
          ),
        ),
      );
      const layer = Layer.mergeAll(runtime, tasks, database).pipe(
        Layer.provideMerge(
          Layer.effect(RuntimeUsageLimitContinuation, makeUsageLimitContinuation(true)),
        ),
      );
      const threadId = ThreadId.make("thread:recovery");
      const initialize = Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId: ProjectId.make("project:recovery"),
          title: "Recovery",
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
          text: "Original request",
          attachments: [
            ChatFileAttachment.make({
              type: "file",
              id: ChatAttachmentId.make("recovery-file-12345678-1234-1234-1234-123456789abc"),
              name: "notes.txt",
              mimeType: "text/plain",
              sizeBytes: 1,
            }),
          ],
          dispatchMode: { type: "start_immediately" },
          createdBy: options.automatic ? "system" : "user",
          creationSource: options.automatic ? "server" : "web",
          ...(options.automation
            ? { scheduledTaskId: ScheduledTaskId.make("automation:definition") }
            : {}),
        });
        yield* worker.drain();
        if (options.missingWorkspace) return;
        yield* waitEvent(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        );
        // The Runtime restarts while the Run waits to recover. Recording that first keeps the
        // restart deterministic instead of racing the closing store with a lost observation.
        if (options.restart) {
          yield* failTurn((event) => Queue.offer(events, event), started[0]!);
          yield* waitRecovery(started[0]!);
        }
      });
      if (options.restart) yield* initialize.pipe(Effect.provide(layer));
      return yield* Effect.gen(function* () {
        if (!options.restart) yield* initialize;
        if (options.restart) {
          yield* reconcileRestart;
          yield* recover(started[0]!);
          assert.equal(started.length, 2, "restart must keep and run the pending recovery");
        }
        return yield* test({
          started,
          cwd,
          interruptCalls: () => interrupts,
          emit: (event) => Queue.offer(events, event),
          threadId,
        });
      }).pipe(Effect.provide(layer));
    }),
  );

it.effect("sends the same Run and message once when its missing directory is restored", () =>
  withRecovery(
    ({ started, cwd, threadId }) =>
      Effect.gen(function* () {
        const writer = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const failed = yield* store.getThreadRecords(threadId, ["runs", "messages", "turnItems"]);
        const run = failed.runs[0]!;
        const message = failed.messages[0]!;
        const item = failed.turnItems.find((item) => item.type === "error");
        assert.lengthOf(started, 0);
        assert.equal(run.status, "failed");
        assert.isNull(run.startedAt);
        assert.isUndefined(run.recovery);
        assert.equal(message.delivery, "pending");
        assert.equal(item?.status, "failed");
        assert.equal(item?.failure.code, NODEX_FAILURE_CODES.workspaceMissing);
        assert.equal(item?.failure.message, "This chat’s working directory no longer exists");
        assert.include(item?.failure.diagnostic ?? "", cwd);
        assert.isTrue(item?.failure.retryable);

        const retry = {
          type: "run.workspace-missing.retry" as const,
          threadId,
          commandId: CommandId.make("missing-directory"),
        };
        assert.isEmpty((yield* writer.dispatch(retry)).storedEvents);
        const fs = yield* FileSystem.FileSystem;
        yield* fs.makeDirectory(cwd);
        const restored = { ...retry, commandId: CommandId.make("restored-directory") };
        const accepted = yield* writer.dispatch(restored);
        assert.equal((yield* writer.dispatch(restored)).sequence, accepted.sequence);
        assert.isEmpty(
          (yield* writer.dispatch({ ...retry, commandId: CommandId.make("repeat-restore") }))
            .storedEvents,
        );
        yield* worker.drain();
        assert.lengthOf(started, 1);
        assert.equal(started[0]?.runId, run.id);
        assert.notEqual(started[0]?.attemptId, run.activeAttemptId);
        assert.equal(started[0]?.message.messageId, message.id);
        assert.equal(started[0]?.message.text, message.providerText ?? message.text);
        assert.deepEqual(started[0]?.message.attachments, message.attachments);
        assert.equal(started[0]?.runtimePolicy.cwd, cwd);

        const retried = yield* store.getThreadRecords(threadId, ["runs", "messages", "turnItems"]);
        assert.deepEqual(
          retried.runs.map((run) => run.id),
          [run.id],
        );
        assert.deepEqual(
          retried.messages.map((message) => message.id),
          [message.id],
        );
        assert.equal(
          retried.turnItems.find((candidate) => candidate.id === item?.id)?.status,
          "cancelled",
        );
      }).pipe(Effect.provide(NodeServices.layer)),
    { missingWorkspace: true },
  ),
);

const reconcileRestart = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  const sink = yield* EventSink.EventSinkV2;
  yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService.use(
    (service) => service.recover,
  ).pipe(
    Effect.provide(
      ProviderRuntimeRecovery.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ProjectionStore.ProjectionStoreV2, store),
            Layer.succeed(EffectOutbox.EffectOutboxV2, outbox),
            Layer.succeed(EventSink.EventSinkV2, sink),
            IdAllocator.layer,
            ServerSettings.layerTest(),
          ),
        ),
      ),
    ),
  );
});

const waitEvent = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
  EventSink.EventSinkV2.use((sink) =>
    sink.stream({ afterSequence: 0 }).pipe(
      Stream.filter(({ event }) => predicate(event)),
      Stream.take(1),
      Stream.runDrain,
    ),
  );

const failTurn = (
  emit: (event: ProviderAdapter.ProviderAdapterV2Event) => Effect.Effect<boolean>,
  turn: Turn,
  code = "serverOverloaded",
  failure: Partial<OrchestrationV2ProviderFailure> = {},
) =>
  Effect.gen(function* () {
    yield* waitEvent(
      (event) =>
        event.type === "provider-turn.updated" &&
        event.payload.runAttemptId === turn.attemptId &&
        event.payload.status === "running",
    );
    const projection = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(
      turn.threadId,
    );
    const providerTurn = projection.providerTurns.find(
      (candidate) => candidate.runAttemptId === turn.attemptId,
    )!;
    yield* emit({
      type: "provider_turn.updated",
      driver,
      providerTurn: { ...providerTurn, status: "failed", completedAt: yield* DateTime.now },
    });
    yield* emit({
      type: "turn.terminal",
      driver,
      providerThreadId: turn.providerThread.id,
      providerTurnId: providerTurn.id,
      runOrdinal: turn.runOrdinal,
      failureItemOrdinal: turn.providerTurnOrdinal * 100 + 99,
      status: "failed",
      failure: {
        class: "provider_error",
        message: "Service busy",
        code,
        retryable: true,
        ...failure,
      },
      threadDisposition: "reusable",
    });
  });
const failUsageLimit = (
  emit: (event: ProviderAdapter.ProviderAdapterV2Event) => Effect.Effect<boolean>,
  turn: Turn,
  resetInMs: number,
) =>
  Effect.gen(function* () {
    const resetAt = DateTime.formatIso(
      DateTime.add(yield* DateTime.now, { milliseconds: resetInMs }),
    );
    yield* failTurn(emit, turn, "usageLimitExceeded", {
      class: "usage_limit",
      message: "Codex usage limit reached.",
      code: "usageLimitExceeded",
      retryable: false,
      resetAt,
    });
  });
const activeEpisodes = SqlClient.SqlClient.use(
  (sql) =>
    sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM orchestration_v2_work_episodes WHERE active = 1`,
).pipe(Effect.map((rows) => rows[0]?.count ?? 0));
const waitRecovery = (turn: Turn) =>
  EventSink.EventSinkV2.use((sink) =>
    sink.stream({ afterSequence: 0, eventType: "run.updated" }).pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "run.updated" &&
          event.payload.id === turn.runId &&
          event.payload.activeAttemptId === turn.attemptId &&
          event.payload.recovery !== undefined,
      ),
      Stream.filterEffect(() =>
        ProjectionStore.ProjectionStoreV2.use((store) =>
          store
            .getThreadRecords(turn.threadId, ["runs", "attempts"])
            .pipe(
              Effect.map(
                (projection) =>
                  projection.runs.some(
                    (run) => run.id === turn.runId && run.recovery !== undefined,
                  ) &&
                  projection.attempts.some(
                    (attempt) => attempt.id === turn.attemptId && attempt.status === "failed",
                  ),
              ),
            ),
        ),
      ),
      Stream.take(1),
      Stream.runDrain,
    ),
  );
const recover = (turn: Turn) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(turn.threadId);
    const run = projection.runs.find((run) => run.id === turn.runId)!;
    assert.isDefined(run.recovery);
    yield* TestClock.adjust(
      DateTime.toEpochMillis(run.recovery!.nextAttemptAt) -
        DateTime.toEpochMillis(yield* DateTime.now),
    );
    yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
  });
const output = (
  emit: (event: ProviderAdapter.ProviderAdapterV2Event) => Effect.Effect<boolean>,
  turn: Turn,
) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const messageId = MessageId.make(`message:answer:${turn.runId}`);
    yield* emit({
      type: "message.updated",
      driver,
      message: {
        id: messageId,
        threadId: turn.threadId,
        runId: turn.runId,
        nodeId: turn.rootNodeId,
        role: "assistant",
        text: "Recovered answer",
        attachments: [],
        streaming: false,
        createdBy: "agent",
        creationSource: "provider",
        createdAt: now,
        updatedAt: now,
      },
    });
    yield* emit({
      type: "turn_item.updated",
      driver,
      turnItem: {
        id: TurnItemId.make(`item:answer:${turn.attemptId}`),
        threadId: turn.threadId,
        runId: turn.runId,
        nodeId: turn.rootNodeId,
        providerThreadId: turn.providerThread.id,
        providerTurnId: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
        nativeItemRef: null,
        parentItemId: null,
        ordinal: turn.providerTurnOrdinal * 100 + 1,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "assistant_message",
        streaming: false,
        messageId,
        text: "Recovered answer",
      },
    });
  });
const complete = (
  emit: (event: ProviderAdapter.ProviderAdapterV2Event) => Effect.Effect<boolean>,
  turn: Turn,
) =>
  Effect.gen(function* () {
    yield* waitEvent(
      (event) =>
        event.type === "provider-turn.updated" &&
        event.payload.runAttemptId === turn.attemptId &&
        event.payload.status === "running",
    );
    const projection = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(
      turn.threadId,
    );
    const providerTurn = projection.providerTurns.find(
      (candidate) => candidate.runAttemptId === turn.attemptId,
    )!;
    yield* emit({
      type: "provider_turn.updated",
      driver,
      providerTurn: { ...providerTurn, status: "completed", completedAt: yield* DateTime.now },
    });
    yield* output(emit, turn);
    yield* emit({
      type: "turn.terminal",
      driver,
      providerThreadId: turn.providerThread.id,
      providerTurnId: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
      runOrdinal: turn.runOrdinal,
      status: "completed",
      failure: null,
      threadDisposition: "reusable",
    });
    yield* waitEvent(
      (event) =>
        event.type === "run.updated" &&
        event.payload.id === turn.runId &&
        event.payload.status === "waiting",
    );
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    yield* worker.drain();
    const queued = projection.runs.filter((run) => run.status === "queued" && !run.queueHeld);
    if (queued.length === 0) return;
    // The end of a Run moves the queue on in a fiber of its own.
    yield* waitEvent(
      (event) =>
        event.type === "run.updated" &&
        event.payload.status !== "queued" &&
        queued.some((run) => run.id === event.payload.id),
    );
    yield* worker.drain();
  });

it.effect("recovers an overloaded root inside one reply with an empty native continuation", () =>
  withRecovery(({ started, emit, threadId }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const first = started[0]!;
      const original = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      yield* failTurn(emit, first);
      yield* waitRecovery(first);
      const waiting = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(waiting.runs[0]!.status, "running");
      const retry = waiting.turnItems.find((item) => item.type === "error");
      assert.equal(retry?.status, "running");
      assert.ok(retry?.type === "error");
      assert.deepEqual(retry.retry, { attempt: 1, maxAttempts: 7, retryDelayMs: 10_000 });
      assert.equal(waiting.attempts[0]!.status, "failed");
      yield* recover(first);
      assert.equal(started.length, 2);
      const next = started[1]!;
      assert.equal(next.runId, first.runId);
      assert.equal(next.continuation, "empty");
      assert.equal(next.message.text, "");
      assert.deepEqual(next.message.attachments, []);
      assert.equal(next.restartContinuationOfRunId, undefined);
      yield* complete(emit, next);
      const finished = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(finished.runs.length, 1);
      assert.equal(finished.runs[0]!.status, "completed");
      assert.deepEqual(finished.runs[0]!.startedAt, original.startedAt);
      assert.equal(finished.runs[0]!.recovery, undefined);
      assert.equal(finished.turnItems.find((item) => item.id === retry.id)?.status, "completed");
      assert.equal(finished.turnItems.filter((item) => item.type === "user_message").length, 1);
      assert.equal(finished.messages.filter((message) => message.role === "assistant").length, 1);
    }),
  ),
);

it.effect("leaves the turn of an Agent that does not answer to the reply's next attempt", () =>
  withRecovery(
    ({ started, emit, threadId, interruptCalls }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* TestClock.adjust("11 minutes");
        yield* waitRecovery(started[0]!);
        yield* recover(started[0]!);
        assert.equal(started.length, 2);
        assert.equal(interruptCalls(), 0, "the next attempt takes the turn back");
        yield* complete(emit, started[1]!);
        const finished = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(finished.runs[0]!.status, "completed");
      }),
    { unanswered: true },
  ),
);

it.effect("waits out a usage limit without holding automatic capacity, then continues", () =>
  withRecovery(
    ({ started, emit, threadId }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const first = started[0]!;
        const twoHours = 2 * 3_600_000;
        assert.equal(yield* activeEpisodes, 1);
        yield* failUsageLimit(emit, first, twoHours);
        yield* waitRecovery(first);
        const waiting = yield* orchestrator.getThreadProjection(threadId);
        const run = waiting.runs[0]!;
        assert.equal(run.status, "running");
        assert.equal(run.recovery?.kind, "usage_limit");
        assert.equal(run.usageLimitWaits, 1);
        const row = waiting.turnItems.find((item) => item.type === "error");
        assert.ok(row?.type === "error" && row.status === "running");
        assert.deepEqual(row.retry, {
          attempt: 1,
          maxAttempts: 3,
          retryDelayMs: twoHours + 60_000,
        });
        // Hours of waiting must not keep other automatic work out.
        assert.equal(yield* activeEpisodes, 0);
        yield* TestClock.adjust(twoHours);
        yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
        assert.equal(started.length, 1, "the wait lasts past the reset by its margin");
        yield* recover(first);
        assert.equal(started.length, 2);
        const next = started[1]!;
        assert.equal(next.runId, first.runId);
        assert.equal(next.continuation, "empty");
        assert.equal(yield* activeEpisodes, 1);
        yield* complete(emit, next);
        const finished = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        assert.equal(finished.status, "completed");
        assert.equal(finished.recovery, undefined);
        assert.equal(finished.usageLimitWaits, 1);
      }),
    { automatic: true },
  ),
);

it.effect("Continue now starts a usage wait's attempt at once", () =>
  withRecovery(({ started, emit, threadId }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const first = started[0]!;
      yield* failUsageLimit(emit, first, 3 * 3_600_000);
      yield* waitRecovery(first);
      const continueNow = (id: string) =>
        orchestrator.dispatch({
          type: "run.recover-now",
          commandId: CommandId.make(id),
          threadId,
          runId: first.runId,
        });
      yield* continueNow("continue-now");
      const now = yield* DateTime.now;
      const advanced = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(advanced.runs[0]!.recovery?.nextAttemptAt, now);
      const row = advanced.turnItems.find((item) => item.type === "error");
      assert.ok(row?.type === "error");
      assert.equal(row.retry?.retryDelayMs, 0);
      const timer = Option.getOrThrow(
        yield* (yield* EffectOutbox.EffectOutboxV2).get(recoveryEffectId(first.runId, 2)),
      );
      assert.equal(timer.availableAt, DateTime.formatIso(now));
      yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
      assert.equal(started.length, 2);
      // A reply that already continued is left alone.
      yield* continueNow("continue-now-again");
      yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
      assert.equal(started.length, 2);
      // Trying early spends none of the reply's waits: a limit still in force waits as the first.
      const next = started[1]!;
      yield* failUsageLimit(emit, next, 3_600_000);
      yield* waitRecovery(next);
      const again = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(again.runs[0]!.usageLimitWaits, 1);
      // With no output in between it is the same interruption, so the chat keeps its one row.
      const rows = again.turnItems.filter((item) => item.type === "error");
      assert.deepEqual(
        rows.map(({ id, ordinal, status }) => ({ id, ordinal, status })),
        [{ id: row.id, ordinal: row.ordinal, status: "running" }],
      );
      assert.equal(rows[0]!.retry?.attempt, 1);
      assert.equal(rows[0]!.retry?.retryDelayMs, 3_600_000 + 60_000);
    }),
  ),
);

it.effect.each(["recovers", "fails", "fails after output"] as const)(
  "keeps one row while a continued attempt retries by itself and then %s",
  (outcome) =>
    withRecovery(({ started, emit, threadId }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const errors = orchestrator
          .getThreadProjection(threadId)
          .pipe(Effect.map(({ turnItems }) => turnItems.filter((item) => item.type === "error")));
        const first = started[0]!;
        yield* failUsageLimit(emit, first, 3_600_000);
        yield* waitRecovery(first);
        const [row] = yield* errors;
        yield* recover(first);
        const next = started[1]!;
        const now = yield* DateTime.now;
        const ownRetry = (status: "running" | "completed") =>
          emit({
            type: "turn_item.updated",
            driver,
            turnItem: makeProviderRetryTurnItem({
              driver,
              threadId,
              runId: next.runId,
              nodeId: next.rootNodeId,
              providerThreadId: next.providerThread.id,
              providerTurnId: ProviderTurnId.make(`provider-turn:${next.attemptId}`),
              itemOrdinal: next.providerTurnOrdinal * 100 + 2,
              failure: {
                class: "provider_error",
                message: "Service busy",
                code: "serverOverloaded",
                retryable: true,
              },
              retry: { attempt: 2, maxAttempts: 10, retryDelayMs: 1_500 },
              status,
              startedAt: now,
              updatedAt: now,
            }),
          });
        yield* ownRetry("running");
        yield* waitEvent(
          (event) =>
            event.type === "turn-item.updated" &&
            event.payload.type === "error" &&
            event.payload.retry?.maxAttempts === 10,
        );
        const [retrying, ...others] = yield* errors;
        assert.lengthOf(others, 0);
        assert.equal(retrying!.id, row!.id);
        assert.equal(retrying!.ordinal, row!.ordinal);
        assert.equal(retrying!.status, "running");
        assert.equal(retrying!.failure.code, "serverOverloaded");
        if (outcome === "recovers") {
          yield* output(emit, next);
          // The Agent settles its own retry after the output that already resolved the row.
          yield* ownRetry("completed");
          yield* complete(emit, next);
        } else {
          if (outcome === "fails after output") {
            yield* output(emit, next);
            yield* ownRetry("completed");
          }
          yield* failTurn(emit, next, "invalidRequest", {
            class: "provider_error",
            message: "Invalid request",
            code: "invalidRequest",
            retryable: false,
          });
          yield* waitEvent(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === next.runId &&
              event.payload.status === "failed",
          );
        }
        const settled = yield* errors;
        const resolved = settled.find((item) => item.id === row!.id)!;
        if (outcome === "fails after output") {
          // The output ended that interruption, so its row stands and the new failure has its own.
          assert.equal(resolved.status, "completed");
          assert.equal(resolved.failure.code, "serverOverloaded");
          const failures = settled.filter((item) => item !== resolved);
          assert.deepEqual(
            failures.map(({ status, failure }) => ({ status, code: failure.code })),
            [{ status: "failed", code: "invalidRequest" }],
          );
          assert.isAbove(failures[0]!.ordinal, resolved.ordinal);
          return;
        }
        assert.lengthOf(settled, 1);
        assert.equal(resolved.status, outcome === "recovers" ? "completed" : "failed");
        if (outcome === "fails") assert.equal(resolved.failure.code, "invalidRequest");
      }),
    ),
);

it.effect("continues the waiting replies of an account that has room again", () =>
  withRecovery(({ started, emit, threadId }) =>
    Effect.gen(function* () {
      const { dispatch } = yield* Orchestrator.OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      const roomFor = (account: string) =>
        continueUsageLimitWaits({ sql, dispatch, providerInstanceIds: [account] });
      const drain = (yield* EffectWorker.OrchestrationEffectWorkerV2).drain;
      const first = started[0]!;
      yield* failUsageLimit(emit, first, 3 * 3_600_000);
      yield* waitRecovery(first);
      yield* roomFor("claudeAgent");
      yield* drain();
      assert.equal(started.length, 1);
      yield* roomFor(instanceId);
      yield* drain();
      assert.equal(started.length, 2);
      assert.equal(started[1]!.threadId, threadId);
      // The attempt under way is no longer waiting.
      yield* roomFor(instanceId);
      yield* drain();
      assert.equal(started.length, 2);
    }),
  ),
);

it.effect.each(["at once", "when it comes due"] as const)(
  "ends a waiting reply %s after the person turns continuing off",
  (when) =>
    withRecovery(({ started, emit, threadId }) =>
      Effect.gen(function* () {
        const { dispatch, getThreadProjection } = yield* Orchestrator.OrchestratorV2;
        const sql = yield* SqlClient.SqlClient;
        const setting = yield* RuntimeUsageLimitContinuation;
        const first = started[0]!;
        yield* failUsageLimit(emit, first, 3 * 3_600_000);
        yield* waitRecovery(first);
        // While the setting is on, nothing ends and the wait keeps its timer.
        yield* endUsageLimitWaits({ sql, dispatch });
        assert.equal((yield* getThreadProjection(threadId)).runs[0]!.status, "running");
        yield* setting.replace(false);
        yield* TestClock.adjust("1 minute");
        if (when === "at once") yield* endUsageLimitWaits({ sql, dispatch });
        else yield* recover(first);
        const ended = yield* getThreadProjection(threadId);
        assert.equal(ended.runs[0]!.status, "failed");
        assert.equal(ended.runs[0]!.recovery, undefined);
        const row = ended.turnItems.find((item) => item.type === "error");
        assert.ok(row?.type === "error");
        assert.equal(row.status, "failed");
        assert.equal(row.failure.class, "usage_limit");
        const timer = Option.getOrThrow(
          yield* (yield* EffectOutbox.EffectOutboxV2).get(recoveryEffectId(first.runId, 2)),
        );
        assert.equal(timer.status, when === "at once" ? "cancelled" : "succeeded");
        // Turning it back on revives nothing.
        yield* setting.replace(true);
        yield* TestClock.adjust("4 hours");
        yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
        assert.equal(started.length, 1);
      }),
    ),
);

it.effect("keeps a notice queued while the reply waits out a usage limit", () =>
  withRecovery(({ started, emit, threadId }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const first = started[0]!;
      yield* failUsageLimit(emit, first, 3 * 3_600_000);
      yield* waitRecovery(first);
      const messageId = MessageId.make("message:wait-over");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("wait-over"),
        threadId,
        messageId,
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
      });
      yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
      assert.equal(started.length, 1);
      const { runs } = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(runs.find((run) => run.userMessageId === messageId)?.status, "queued");
      assert.equal(runs.find((run) => run.id === first.runId)?.recovery?.kind, "usage_limit");
      // The limit's own reset still continues the reply, on time.
      yield* recover(first);
      assert.equal(started.length, 2);
      assert.equal(started[1]!.runId, first.runId);
      assert.equal(started[1]!.continuation, "empty");
    }),
  ),
);

it.effect("ends a usage wait that comes due more than a day late", () =>
  withRecovery(({ started, emit, threadId }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const first = started[0]!;
      yield* failUsageLimit(emit, first, 3_600_000);
      yield* waitRecovery(first);
      // The computer slept through the reset and a day past it.
      yield* TestClock.adjust(3_600_000 + 60_000 + 24 * 3_600_000 + 1);
      yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
      assert.equal(started.length, 1);
      const ended = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(ended.runs[0]!.status, "failed");
      assert.equal(ended.runs[0]!.recovery, undefined);
      assert.equal(ended.turnItems.find((item) => item.type === "error")?.status, "failed");
    }),
  ),
);

it.effect("Stop interrupts a recovery wait synchronously and cancels its timer", () =>
  withRecovery(({ started, emit, interruptCalls, threadId }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const first = started[0]!;
      yield* failTurn(emit, first);
      yield* waitRecovery(first);
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("stop"),
        threadId,
        runId: first.runId,
      });
      const stopped = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(stopped.runs[0]!.status, "interrupted");
      assert.equal(stopped.attempts[0]!.status, "failed");
      assert.equal(stopped.turnItems.find((item) => item.type === "error")?.status, "cancelled");
      const effect = yield* (yield* EffectOutbox.EffectOutboxV2).get(
        recoveryEffectId(first.runId, 2),
      );
      assert.ok(Option.isSome(effect));
      assert.equal(effect.value.status, "cancelled");
      yield* TestClock.adjust("1 hour");
      yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
      assert.equal(started.length, 1);
      assert.equal(interruptCalls(), 0);
    }),
  ),
);

it.effect("user work wins immediately over a future recovery deadline", () =>
  withRecovery(
    ({ started, emit, interruptCalls, threadId }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const first = started[0]!;
        yield* failTurn(emit, first);
        yield* waitRecovery(first);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("replacement"),
          threadId,
          messageId: MessageId.make("message:replacement"),
          text: "Do this instead",
          attachments: [],
          deliveryIntent: "auto",
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const replacement = Option.getOrThrow(
          yield* (yield* EffectOutbox.EffectOutboxV2).get(
            `effect:provider-turn.start:${first.runId}:2`,
          ),
        );
        assert.equal(replacement.request.type, "provider-turn.start");
        if (replacement.request.type === "provider-turn.start")
          assert.equal(replacement.request.activationClass, "person");
        yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
        assert.equal(started.length, 2);
        assert.equal(started[1]!.message.text, "Do this instead");
        assert.equal(started[1]!.message.messageId, "message:replacement");
        assert.equal(started[1]!.continuation, undefined);
        assert.equal(interruptCalls(), 0);
        assert.equal(
          (yield* orchestrator.getThreadProjection(threadId)).attempts[0]!.status,
          "failed",
        );
      }),
    { interrupt: false, automatic: true },
  ),
);

it.effect.each(["pending", "unknown"] as const)(
  "handles %s delivery without inventing acceptance",
  (delivery) =>
    withRecovery(({ started, emit, threadId }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const sink = yield* EventSink.EventSinkV2;
        const first = started[0]!;
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const message = projection.messages.find(
          (message) => message.id === first.message.messageId,
        )!;
        // Seed the boundary state before an unconfirmed start; accepted receipts otherwise cannot regress.
        yield* sink.write({
          events: [
            {
              id: EventId.make(`delivery:${delivery}`),
              type: "message.updated",
              threadId,
              occurredAt: yield* DateTime.now,
              payload: { ...message, delivery },
            },
          ],
        });
        yield* failTurn(emit, first);
        if (delivery === "unknown") {
          yield* waitEvent(
            (event) => event.type === "run.updated" && event.payload.status === "failed",
          );
          assert.isTrue(
            Option.isNone(
              yield* (yield* EffectOutbox.EffectOutboxV2).get(recoveryEffectId(first.runId, 2)),
            ),
          );
          return;
        }
        yield* waitRecovery(first);
        yield* recover(first);
        assert.equal(started[1]!.continuation, "resend");
        assert.equal(started[1]!.message.text, first.message.text);
        assert.equal(started[1]!.message.messageId, first.message.messageId);
        assert.deepEqual(started[1]!.message.attachments, first.message.attachments);
      }),
    ),
);

it.effect("uses the continuation prompt when empty turns are unsupported", () =>
  withRecovery(
    ({ started, emit }) =>
      Effect.gen(function* () {
        yield* failTurn(emit, started[0]!);
        yield* waitRecovery(started[0]!);
        yield* recover(started[0]!);
        assert.equal(started[1]!.continuation, "prompt");
        assert.equal(started[1]!.message.text, "Continue where you left off.");
      }),
    { empty: false },
  ),
);

it.effect("tells the Agent to continue when a reply woken by background work fails", () =>
  withRecovery(
    ({ started, emit, threadId }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* complete(emit, started[0]!);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("wake"),
          threadId,
          messageId: MessageId.make("message:wake"),
          text: "Background activity updated",
          notification: {
            source: { kind: "background_task" },
            outcome: "updated",
            summary: "Background activity updated",
          },
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "provider",
        });
        yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
        const wake = started[1]!;
        assert.isTrue(ProviderAdapter.attachesToAgentWake(wake));
        yield* failTurn(emit, wake);
        yield* waitRecovery(wake);
        yield* recover(wake);
        const recovery = started[2]!;
        assert.isFalse(ProviderAdapter.attachesToAgentWake(recovery));
        assert.equal(recovery.message.text, "Continue where you left off.");
      }),
    { empty: false },
  ),
);

it.effect(
  "resets the streak on current model output and gives later streaks distinct effect ids",
  () =>
    withRecovery(({ started, emit, threadId }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* failTurn(emit, started[0]!);
        yield* waitRecovery(started[0]!);
        yield* recover(started[0]!);
        const second = started[1]!;
        yield* output(emit, second);
        yield* waitEvent(
          (event) =>
            event.type === "run.updated" &&
            event.payload.activeAttemptId === second.attemptId &&
            event.payload.status === "running" &&
            event.payload.recovery === undefined,
        );
        yield* failTurn(emit, second);
        yield* waitRecovery(second);
        const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        assert.equal(run.recovery!.attempt, 1);
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        assert.isTrue(Option.isSome(yield* outbox.get(recoveryEffectId(run.id, 2))));
        assert.isTrue(Option.isSome(yield* outbox.get(recoveryEffectId(run.id, 3))));
        yield* recover(second);
        assert.equal(started.length, 3);
      }),
    ),
);

it.effect("retries a transient recovery-clear write without losing the model output", () =>
  withRecovery(({ started, emit, threadId }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* failTurn(emit, started[0]!);
      yield* waitRecovery(started[0]!);
      yield* recover(started[0]!);
      const second = started[1]!;
      const sink = yield* EventSink.EventSinkV2;
      const write = sink.writeIfRunCurrent;
      const failed = yield* Deferred.make<void>();
      let clearingWrites = 0;
      const spy = vi.spyOn(sink, "writeIfRunCurrent").mockImplementation((input) => {
        const clearsRetry = input.events.some(
          (event) =>
            event.type === "turn-item.updated" &&
            event.payload.type === "error" &&
            event.payload.retry !== undefined &&
            event.payload.status === "completed",
        );
        if (!clearsRetry || ++clearingWrites > 1) return write(input);
        return Deferred.succeed(failed, undefined).pipe(
          Effect.andThen(
            Effect.fail(
              new EventSink.EventSinkWriteError({
                eventCount: input.events.length,
                cause: new SqlError({
                  reason: new UnknownError({ cause: { code: "SQLITE_BUSY" } }),
                }),
              }),
            ),
          ),
        );
      });
      try {
        yield* output(emit, second);
        yield* Deferred.await(failed);
        yield* TestClock.adjust("100 millis");
        yield* waitEvent(
          (event) =>
            event.type === "run.updated" &&
            event.payload.activeAttemptId === second.attemptId &&
            event.payload.status === "running" &&
            event.payload.recovery === undefined,
        );
        const state = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(clearingWrites, 2);
        assert.equal(state.runs[0]!.recovery, undefined);
        assert.equal(state.turnItems.find((item) => item.type === "error")?.status, "completed");
        assert.equal(state.attempts.at(-1)!.status, "running");
      } finally {
        spy.mockRestore();
      }
    }),
  ),
);

it.effect.each([false, true])(
  "preserves scheduled recovery through startup with restart continuations %s",
  (enabled) =>
    withRecovery(({ started, emit, threadId }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const sink = yield* EventSink.EventSinkV2;
        const first = started[0]!;
        yield* failTurn(emit, first);
        yield* waitRecovery(first);
        const recoveryLayer = ProviderRuntimeRecovery.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(ProjectionStore.ProjectionStoreV2, projections),
              Layer.succeed(EffectOutbox.EffectOutboxV2, outbox),
              Layer.succeed(EventSink.EventSinkV2, sink),
              IdAllocator.layer,
              ServerSettings.layerTest({ continueThreadsAfterServerUpdate: enabled }),
            ),
          ),
        );
        yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService.use((service) =>
          service.prepareForShutdown.pipe(Effect.andThen(service.recover)),
        ).pipe(Effect.provide(recoveryLayer));
        const state = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(state.runs[0]!.status, "running");
        assert.equal(state.attempts[0]!.status, "failed");
        assert.equal(state.turnItems.find((item) => item.type === "error")?.status, "running");
        assert.isTrue(yield* hasPendingRunRecovery(state.runs[0]!, state.attempts, outbox));
        assert.equal((yield* projections.getRunLivenessCandidates()).runs.length, 0);
        assert.isTrue(
          Option.isNone(yield* outbox.get(`effect:restart-continuation:${first.runId}`)),
        );
        yield* recover(first);
        assert.equal(started.length, 2);
        assert.equal(started[1]!.continuation, "empty");
        const inFlight = yield* orchestrator.getThreadProjection(threadId);
        assert.isFalse(yield* hasPendingRunRecovery(inFlight.runs[0]!, inFlight.attempts, outbox));
        assert.equal((yield* projections.getRunLivenessCandidates()).runs.length, 1);
      }),
    ),
);

it.effect(
  "exhausts one delegated recovery budget, reporting recovery and waking its parent only once",
  () =>
    withRecovery(({ started, emit, threadId }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const parent = started[0]!;
        yield* orchestrator.dispatch({
          type: "delegated_task.request",
          commandId: CommandId.make("delegate"),
          parentThreadId: threadId,
          parentRunId: parent.runId,
          parentNodeId: parent.rootNodeId,
          task: "Finish the child work",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          completionWake: "always",
          createdBy: "agent",
          creationSource: "mcp",
        });
        yield* worker.drain();
        const child = started[1]!;
        const task = (yield* orchestrator.getThreadProjection(threadId)).subagents[0]!;
        yield* failTurn(emit, child);
        yield* waitRecovery(child);
        yield* waitEvent(
          (event) =>
            event.type === "subagent.updated" &&
            event.payload.id === task.id &&
            event.payload.recovery != null,
        );
        const tasks = yield* Tasks.OrchestratorMcpService;
        const status = yield* tasks.taskStatus(
          {
            environmentId: EnvironmentId.make("environment:recovery"),
            requestNamespace: "recovery",
            issuedAt: 0,
            capabilities: new Set(["orchestration"]),
            client: undefined,
            thread: {
              threadId,
              providerInstanceId: instanceId,
              providerSessionId: "session:parent",
            },
          },
          task.id,
        );
        assert.equal(status.status, "running");
        assert.equal(status.workState, "recovering");
        assert.equal(status.recovery?.kind, "overloaded");
        assert.equal(status.recovery?.failureMessage, "Service busy");
        assert.isFalse(endsTaskWait(status, yield* DateTime.now));
        assert.equal(taskView(status).workState, "recovering");
        const before = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(before.subagents[0]!.status, "running");
        assert.isNull(before.subagents[0]!.result);
        const card = before.turnItems.find(
          (item) => item.type === "subagent" && item.subagentId === task.id,
        );
        assert.ok(card?.type === "subagent");
        assert.equal(card.status, "running");
        assert.equal(card.recovery?.attempt, 1);
        const overview =
          yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadSubagentOverview({ threadId });
        assert.equal(overview.active.items[0]!.recovery?.attempt, 1);
        const maxAttempts = card.recovery!.maxAttempts!;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          const current = started.at(-1)!;
          const parentState = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(
            parentState.messages.filter((message) => message.delegatedCompletion !== undefined)
              .length,
            0,
          );
          yield* recover(current);
          const next = started.at(-1)!;
          assert.equal(next.runId, child.runId);
          yield* failTurn(emit, next);
          if (attempt < maxAttempts) yield* waitRecovery(next);
        }
        yield* waitEvent(
          (event) =>
            event.type === "subagent.updated" &&
            event.payload.id === task.id &&
            event.payload.status === "failed",
        );
        const exhausted = yield* orchestrator.getThreadProjection(child.threadId);
        assert.equal(exhausted.runs.length, 1);
        assert.equal(exhausted.runs[0]!.status, "failed");
        assert.equal(exhausted.attempts.length, maxAttempts + 1);
        assert.isTrue(exhausted.attempts.every((attempt) => attempt.status === "failed"));
        assert.deepEqual(
          exhausted.turnItems.flatMap((item) => (item.type === "error" ? [item.status] : [])),
          ["failed"],
        );
        const settled = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(settled.subagents[0]!.status, "failed");
        assert.isNull(settled.subagents[0]!.recovery);
        assert.equal(
          settled.contextTransfers.filter((transfer) => transfer.type === "subagent_result").length,
          1,
        );
        yield* waitEvent(
          (event) =>
            event.type === "message.updated" &&
            event.threadId === threadId &&
            event.payload.delegatedCompletion !== undefined,
        );
        yield* orchestrator.recoverDelegatedTasks;
        const final = yield* orchestrator.getThreadProjection(threadId);
        const wakeMessage = final.messages.find(
          (message) => message.delegatedCompletion !== undefined,
        )!;
        const wakeRun = final.runs.find((run) => run.id === wakeMessage.runId)!;
        assert.equal(wakeRun.startedByPerson, wakeRun.id === parent.runId);
        assert.isTrue(final.runs.find((run) => run.id === parent.runId)?.startedByPerson);
        assert.equal(
          final.messages.filter((message) => message.delegatedCompletion !== undefined).length,
          1,
        );
        assert.equal(
          final.contextTransfers.filter((transfer) => transfer.type === "subagent_result").length,
          1,
        );
      }),
    ),
);

it.effect.each(["thread.model-selection.set", "provider.switch"] as const)(
  "applies %s during a wait without interrupting dead native work",
  (type) =>
    withRecovery(({ started, emit, interruptCalls, threadId }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* failTurn(emit, started[0]!);
        yield* waitRecovery(started[0]!);
        yield* orchestrator.dispatch({
          type,
          commandId: CommandId.make("selection"),
          threadId,
          modelSelection: { instanceId, model: "new-model" },
        });
        yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
        assert.equal(started.length, 2);
        assert.equal(started[1]!.modelSelection.model, "new-model");
        assert.equal(started[1]!.continuation, "empty");
        assert.equal(interruptCalls(), 0);
        assert.equal(
          (yield* orchestrator.getThreadProjection(threadId)).turnItems.filter(
            (item) => item.type === "user_message",
          ).length,
          1,
        );
      }),
    ),
);

it.effect.each(["thread.archive", "thread.delete"] as const)(
  "cancels recovery on %s without rewriting the failed attempt",
  (type) =>
    withRecovery(({ started, emit, threadId }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const first = started[0]!;
        yield* failTurn(emit, first);
        yield* waitRecovery(first);
        yield* orchestrator.dispatch({ type, commandId: CommandId.make("close"), threadId });
        const state = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(state.runs[0]!.status, "cancelled");
        assert.equal(state.attempts[0]!.status, "failed");
        assert.equal(state.runs[0]!.recovery, undefined);
        assert.equal(state.turnItems.find((item) => item.type === "error")?.status, "cancelled");
        const effect = yield* (yield* EffectOutbox.EffectOutboxV2).get(
          recoveryEffectId(first.runId, 2),
        );
        assert.ok(Option.isSome(effect));
        assert.equal(effect.value.status, "cancelled");
        yield* orchestrator.dispatch({
          type: "run.recover",
          commandId: CommandId.make("stale"),
          threadId,
          runId: first.runId,
          attemptOrdinal: 2,
        });
        assert.equal(started.length, 1);
      }),
    ),
);

it.effect("does not exempt a recovery whose timer succeeded without creating an attempt", () =>
  withRecovery(({ started, emit, threadId }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const first = started[0]!;
      yield* failTurn(emit, first);
      yield* waitRecovery(first);
      const state = yield* orchestrator.getThreadProjection(threadId);
      yield* TestClock.adjust("10 seconds");
      const claim = yield* outbox.claimNext({ workerId: "lost-worker", leaseDurationMs: 30_000 });
      assert.ok(Option.isSome(claim));
      assert.equal(claim.value.request.type, "run.recover");
      assert.isTrue(yield* outbox.succeed({ effectId: claim.value.id, workerId: "lost-worker" }));
      assert.isFalse(yield* hasPendingRunRecovery(state.runs[0]!, state.attempts, outbox));
      assert.equal((yield* projections.getRunLivenessCandidates()).runs.length, 1);
      yield* orchestrator.dispatch({
        type: "run.recover",
        commandId: CommandId.make("stale-timer"),
        threadId,
        runId: first.runId,
        attemptOrdinal: 2,
      });
      assert.equal(started.length, 1);
    }),
  ),
);

it.effect("replaces a required provider session during recovery without an interrupt", () =>
  withRecovery(
    ({ started, emit, interruptCalls, threadId }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* failTurn(emit, started[0]!);
        yield* waitRecovery(started[0]!);
        yield* orchestrator.dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make("session-replacement"),
          threadId,
          modelSelection: { instanceId, model: "replacement-model" },
        });
        yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
        assert.equal(started.length, 2);
        assert.equal(interruptCalls(), 0);
        assert.equal(started[1]!.modelSelection.model, "replacement-model");
        assert.equal(
          started[1]!.providerThread.nativeThreadRef?.nativeId,
          started[0]!.providerThread.nativeThreadRef?.nativeId,
        );
        const effects = yield* (yield* EffectOutbox.EffectOutboxV2).listByCommandId(
          CommandId.make("session-replacement"),
        );
        assert.isTrue(
          effects.some(
            (effect) =>
              effect.request.type === "provider-session.detach" && effect.status === "succeeded",
          ),
        );
      }),
    { restartSession: true, interrupt: false },
  ),
);

it.effect.each(["active Run", "Stop-held queue", "Runtime restart", "provider recovery"] as const)(
  "repeated pause resumes each attempt once after %s",
  (origin) =>
    withRecovery(
      ({ threadId, started, emit }) =>
        Effect.gen(function* () {
          const writer = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const sql = yield* SqlClient.SqlClient;
          const pause = yield* SessionPause.make;
          if (origin === "Stop-held queue") {
            yield* writer.dispatch({
              type: "message.dispatch",
              threadId,
              commandId: CommandId.make("queued-before-stop"),
              messageId: MessageId.make("queued-before-stop"),
              text: "Resume this after Stop",
              attachments: [],
              dispatchMode: { type: "queue_after_active" },
              createdBy: "user",
              creationSource: "web",
            });
            yield* writer.dispatch({
              type: "thread.stop",
              threadId,
              commandId: CommandId.make("stop-before-queue-resume"),
            });
            yield* worker.drain();
            assert.equal(started.length, 1);
            assert.equal((yield* writer.getThreadProjection(threadId)).runs[1]?.queueHeld, true);
            yield* writer.dispatch({
              type: "queue.resume",
              threadId,
              commandId: CommandId.make("resume-after-stop"),
            });
            yield* worker.drain();
            assert.equal(started.length, 2);
          }
          if (origin === "provider recovery") {
            yield* failTurn(emit, started[0]!);
            yield* waitRecovery(started[0]!);
            yield* recover(started[0]!);
            assert.equal(started.length, 2);
          }
          const first = started.at(-1)!;
          const initialStartCount = started.length;
          if (origin === "active Run")
            yield* writer.dispatch({
              type: "message.dispatch",
              threadId,
              commandId: CommandId.make("queued-before-pause"),
              messageId: MessageId.make("queued-before-pause"),
              text: "Keep this input",
              attachments: [],
              dispatchMode: { type: "queue_after_active" },
              createdBy: "user",
              creationSource: "web",
            });
          const store = yield* ProjectionStore.ProjectionStoreV2;
          for (let cycle = 1; cycle <= 3; cycle++) {
            const previous = started.at(-1)!;
            yield* waitEvent(
              (event) =>
                event.type === "provider-turn.updated" &&
                event.payload.runAttemptId === previous.attemptId &&
                event.payload.status === "running",
            );
            const hold = { threadId, revision: `hold-${cycle}` };
            assert.equal((yield* pause.pause(hold)).status, "requested");
            yield* worker.drain();
            assert.equal((yield* pause.pause(hold)).status, "stopped");
            const retained = yield* writer.getThreadProjection(threadId);
            assert.equal(retained.runs.find((r) => r.id === first.runId)?.status, "queued");
            assert.equal(
              retained.attempts.find((a) => a.id === previous.attemptId)?.status,
              "interrupted",
            );
            if (origin === "active Run")
              assert.isTrue(retained.messages.some((m) => m.text === "Keep this input"));
            assert.isFalse(retained.runs.some((r) => r.queueHeld === true));
            assert.isTrue(yield* store.isExecutionPaused(threadId));
            assert.deepEqual(
              yield* sql`SELECT root_thread_id FROM orchestration_v2_work_episodes WHERE root_thread_id = ${threadId} AND active = 1`,
              [],
            );
            yield* worker.drain();
            assert.equal(started.length, initialStartCount + cycle - 1);
            assert.equal((yield* pause.resume({ threadId })).status, "resumed");
            yield* writer.resumeQueuedRuns;
            yield* worker.drain();
            assert.equal(
              started.length,
              initialStartCount + cycle,
              `pause/resume cycle ${cycle} must start its attempt`,
            );
            assert.equal(started.at(-1)!.runId, first.runId);
            assert.notEqual(started.at(-1)!.attemptId, previous.attemptId);
            assert.equal((yield* pause.resume({ threadId })).status, "resumed");
            yield* writer.resumeThreadQueue(threadId);
            yield* worker.drain();
            assert.equal(
              started.length,
              initialStartCount + cycle,
              "retrying Resume must not start the same attempt twice",
            );
            const attemptsStarted = started.filter((turn) => turn.runId === first.runId);
            assert.equal(
              new Set(attemptsStarted.map((turn) => turn.attemptId)).size,
              attemptsStarted.length,
            );
            assert.lengthOf(
              yield* sql`SELECT effect_id FROM orchestration_v2_effect_outbox WHERE effect_type = 'provider-turn.start' AND json_extract(payload_json, '$.runId') = ${first.runId} AND status = 'succeeded'`,
              attemptsStarted.length,
            );
            assert.lengthOf(
              yield* sql`SELECT run_id FROM orchestration_v2_run_activations WHERE run_id = ${first.runId}`,
              1,
            );
          }
          yield* complete(emit, started.at(-1)!);
          const finished = yield* writer.getThreadProjection(threadId);
          assert.equal(finished.runs.find((r) => r.id === first.runId)?.status, "completed");
          assert.deepEqual(
            finished.attempts
              .filter((a) => a.runId === first.runId)
              .slice(-4)
              .map((a) => a.status),
            ["interrupted", "interrupted", "interrupted", "completed"],
          );
          assert.lengthOf(
            yield* sql`SELECT event_id FROM orchestration_events WHERE stream_id = ${threadId} AND event_type = 'run.updated' AND json_extract(payload_json, '$.id') = ${first.runId} AND json_extract(payload_json, '$.status') = 'completed'`,
            1,
          );
          if (origin === "active Run") {
            assert.equal(started.at(-1)!.message.text, "Keep this input");
            yield* complete(emit, started.at(-1)!);
          }
          assert.deepEqual(
            yield* sql`SELECT root_thread_id FROM orchestration_v2_work_episodes WHERE active = 1`,
            [],
          );
        }),
      { restart: origin === "Runtime restart" },
    ),
);

it.effect("a failed message holds the queue across restart until a chosen message resumes it", () =>
  withRecovery(({ threadId, started, emit }) =>
    Effect.gen(function* () {
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const writer = yield* Orchestrator.OrchestratorV2;
      const first = started[0]!;
      for (const text of ["a", "b", "c"])
        yield* writer.dispatch({
          type: "message.dispatch",
          threadId,
          commandId: CommandId.make(`queued:${text}`),
          messageId: MessageId.make(`queued:${text}`),
          text,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
      const queued = (yield* writer.getThreadProjection(threadId)).runs.slice(1);
      yield* failTurn(emit, first, "invalid_request", { retryable: false });
      yield* waitEvent(
        (event) =>
          event.type === "run.updated" &&
          event.payload.id === queued.at(-1)!.id &&
          event.payload.queueHeld === true,
      );

      yield* reconcileRestart;
      yield* writer.resumeQueuedRuns;
      yield* worker.drain();
      assert.equal(started.length, 1);
      const held = (yield* writer.getThreadProjection(threadId)).runs;
      assert.deepEqual(
        held.map((run) => [run.status, run.queueHeld ?? false]),
        [
          ["failed", false],
          ["queued", true],
          ["queued", true],
          ["queued", true],
        ],
      );

      yield* writer.dispatch({
        type: "queue.resume",
        threadId,
        commandId: CommandId.make("resume-from-b"),
        runId: queued[1]!.id,
      });
      yield* worker.drain();
      for (const count of [2, 3, 4]) {
        assert.equal(started.length, count);
        yield* complete(emit, started.at(-1)!);
      }
      assert.deepEqual(
        started.map((turn) => turn.runId),
        [first.runId, queued[1]!.id, queued[0]!.id, queued[2]!.id],
      );
    }),
  ),
);

it.effect("restart recovery preserves a paused retry until the person resumes", () =>
  withRecovery(({ threadId, started, emit }) =>
    Effect.gen(function* () {
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const writer = yield* Orchestrator.OrchestratorV2;
      const pause = yield* SessionPause.make;
      const first = started[0]!;
      yield* failTurn(emit, first);
      yield* waitRecovery(first);
      yield* pause.pause({ threadId, revision: "hold-recovery" });
      yield* worker.drain();
      assert.equal((yield* pause.pause({ threadId, revision: "hold-recovery" })).status, "stopped");
      yield* reconcileRestart;
      yield* TestClock.adjust("1 hour");
      yield* worker.drain();
      assert.equal(started.length, 1);
      assert.isDefined((yield* writer.getThreadProjection(threadId)).runs[0]!.recovery);
      assert.equal((yield* pause.resume({ threadId })).status, "resumed");
      yield* worker.drain();
      assert.equal(started.length, 2);
    }),
  ),
);

it.effect(
  "rechecks live model policy before a retained retry starts another provider request",
  () =>
    Effect.gen(function* () {
      const owner = yield* makeModelPolicy(DEFAULT_MODEL_POLICY, {});
      return yield* withRecovery(({ started, emit, threadId }) =>
        Effect.gen(function* () {
          const first = started[0]!;
          yield* failTurn(emit, first);
          yield* waitRecovery(first);
          yield* owner.replace({
            policy: setModelOn(
              DEFAULT_MODEL_POLICY,
              { instanceId, driver },
              modelSelection.model,
              false,
            ),
            providers: {},
          });
          yield* recover(first);
          const projection = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(
            threadId,
          );
          assert.equal(started.length, 1);
          assert.equal(projection.runs[0]?.status, "failed");
          assert.equal(projection.runs[0]?.recovery, undefined);
        }),
      ).pipe(Effect.provideService(RuntimeModelPolicy, owner));
    }),
);

it.effect(
  "queue promotion rechecks an admitted selection after it is disabled without interrupting the active native turn",
  () =>
    Effect.gen(function* () {
      const owner = yield* makeModelPolicy(DEFAULT_MODEL_POLICY, {});
      return yield* withRecovery(({ started, emit, threadId }) =>
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("queue-policy"),
            threadId,
            messageId: MessageId.make("queue-policy"),
            text: "Must not start after disabling",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* owner.replace({
            policy: setModelOn(
              DEFAULT_MODEL_POLICY,
              { instanceId, driver },
              modelSelection.model,
              false,
            ),
            providers: {},
          });
          assert.equal(started.length, 1);
          yield* complete(emit, started[0]!);
          yield* waitEvent(
            (event) =>
              event.type === "run.updated" &&
              event.payload.userMessageId === "queue-policy" &&
              event.payload.status === "failed",
          );
          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(started.length, 1);
          assert.equal(
            projection.runs.find((run) => run.userMessageId === "queue-policy")?.status,
            "failed",
          );
        }),
      ).pipe(Effect.provideService(RuntimeModelPolicy, owner));
    }),
);

it.effect("restart reconciliation does not create a continuation on an off model", () =>
  Effect.gen(function* () {
    const owner = yield* makeModelPolicy(DEFAULT_MODEL_POLICY, {});
    return yield* withRecovery(({ started }) =>
      Effect.gen(function* () {
        const first = started[0]!;
        yield* owner.replace({
          policy: setModelOn(
            DEFAULT_MODEL_POLICY,
            { instanceId, driver },
            modelSelection.model,
            false,
          ),
          providers: {},
        });
        const recovery = yield* RuntimeRecovery.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
            ),
          ),
        );
        yield* recovery.reconcile("startup");
        const continuation = yield* (yield* EffectOutbox.EffectOutboxV2).get(
          `effect:restart-continuation:${first.runId}`,
        );
        assert.isTrue(Option.isNone(continuation));
        assert.equal(started.length, 1);
      }),
    ).pipe(Effect.provideService(RuntimeModelPolicy, owner));
  }),
);

it.effect(
  "revoking Agent credit permission refuses an outside Agent's queued choice using its captured origin",
  () =>
    Effect.gen(function* () {
      const providers = { [instanceId]: { driver, source: "nodex" as const, config: {} } };
      const owner = yield* makeModelPolicy(
        { ...DEFAULT_MODEL_POLICY, agentsMayChooseCredit: true },
        providers,
      );
      return yield* withRecovery(({ started, emit, threadId }) =>
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const sender = ThreadId.make("outside-credit-sender");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("outside-credit-sender"),
            threadId: sender,
            projectId: ProjectId.make("project:recovery"),
            title: "Outside Agent",
            modelSelection: {
              instanceId: ProviderInstanceId.make("outside"),
              model: "native-model",
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("outside-credit-choice"),
            threadId,
            messageId: MessageId.make("outside-credit-choice"),
            senderThreadId: sender,
            text: "Must not start after credit choice permission is revoked",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "agent",
            creationSource: "mcp",
          });
          const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
            (run) => run.userMessageId === "outside-credit-choice",
          );
          assert.equal(queued?.modelPolicyOrigin, "agent");
          yield* owner.replace({ policy: DEFAULT_MODEL_POLICY, providers });
          yield* complete(emit, started[0]!);
          yield* waitEvent(
            (event) =>
              event.type === "run.updated" &&
              event.payload.userMessageId === "outside-credit-choice" &&
              event.payload.status === "failed",
          );
          assert.equal(started.length, 1);
        }),
      ).pipe(Effect.provideService(RuntimeModelPolicy, owner));
    }),
);

it.effect.each([false, true])(
  "captures initial admission and keeps it through steering (automatic=%s)",
  (automatic) =>
    withRecovery(
      ({ threadId, started }) =>
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const before = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
          assert.equal(before.startedByPerson, !automatic);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("origin-steer"),
            threadId,
            messageId: MessageId.make("origin-steer"),
            text: "Keep working",
            attachments: [],
            createdBy: automatic ? "user" : "system",
            creationSource: automatic ? "web" : "server",
            dispatchMode: { type: "steer_active", targetRunId: started[0]!.runId },
          });
          const after = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
            (run) => run.id === before.id,
          )!;
          assert.equal(after.startedByPerson, !automatic);
        }),
      { automation: automatic },
    ),
);

it.effect.each([
  {
    name: "person follow-up",
    createdBy: "user" as const,
    senderThreadId: undefined,
    expected: true,
  },
  {
    name: "heartbeat",
    createdBy: "user" as const,
    senderThreadId: undefined,
    scheduledTaskId: ScheduledTaskId.make("automation:heartbeat"),
    expected: false,
  },
  {
    name: "automation",
    createdBy: "user" as const,
    senderThreadId: undefined,
    scheduledTaskId: ScheduledTaskId.make("automation:definition"),
    expected: false,
  },
  {
    name: "host delivery",
    createdBy: "system" as const,
    senderThreadId: undefined,
    expected: false,
  },
  {
    name: "agent-authored",
    createdBy: "agent" as const,
    senderThreadId: undefined,
    expected: false,
  },
  {
    name: "forwarded agent",
    createdBy: "user" as const,
    senderThreadId: ThreadId.make("sender-thread"),
    expected: false,
  },
])(
  "queued $name retains its own admission origin when it starts",
  ({ name, createdBy, senderThreadId, scheduledTaskId, expected }) =>
    withRecovery(({ threadId, started, emit }) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const messageId = MessageId.make(`origin:${name}`);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`origin:${name}`),
          threadId,
          messageId,
          text: "Next request",
          attachments: [],
          createdBy,
          creationSource: createdBy === "system" ? "server" : createdBy === "agent" ? "mcp" : "web",
          ...(senderThreadId === undefined ? {} : { senderThreadId, senderRunId: null }),
          ...(scheduledTaskId === undefined ? {} : { scheduledTaskId }),
          dispatchMode: { type: "queue_after_active" },
        });
        const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.userMessageId === messageId,
        )!;
        assert.equal(queued.status, "queued");
        assert.equal(queued.startedByPerson, expected);
        yield* complete(emit, started[0]!);
        const next = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.id === queued.id,
        )!;
        assert.equal(next.startedByPerson, expected);
        assert.notEqual(next.status, "queued");
        const message = (yield* orchestrator.getThreadProjection(threadId)).messages.find(
          (message) => message.id === messageId,
        )!;
        assert.equal(message.scheduledTaskId, scheduledTaskId);
      }),
    ),
);

it.effect.each([false, true])(
  "restart continuation retains the original admission (automatic=%s)",
  (automatic) =>
    withRecovery(
      ({ threadId, started }) =>
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const source = started[0]!.runId;
          // Runtime recovery records cancellation without a person's Stop fence.
          const original = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
          const now = yield* DateTime.now;
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                id: EventId.make("origin-runtime-cut"),
                type: "run.updated",
                threadId,
                runId: source,
                occurredAt: now,
                payload: { ...original, status: "cancelled", completedAt: now },
              },
            ],
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("origin-continuation"),
            threadId,
            messageId: MessageId.make("origin-continuation"),
            text: "Continue where you left off.",
            attachments: [],
            createdBy: "system",
            creationSource: "server",
            restartContinuationOfRunId: source,
            dispatchMode: { type: "start_immediately" },
          });
          const continuation = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
            (run) => run.restartContinuationOfRunId === source,
          )!;
          assert.equal(continuation.startedByPerson, !automatic);
        }),
      { automation: automatic },
    ),
);

it.effect("a reply that ends finishes its last step, and a wake takes the step up again", () =>
  withRecovery(({ started, emit, threadId }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const stepsByRun = orchestrator.getThreadProjection(threadId).pipe(
        Effect.map(({ turnItems, plans }) => {
          const lists = turnItems.filter((item) => item.type === "todo_list");
          for (const { planId, steps } of lists) {
            const record = plans.find((plan) => plan.id === planId);
            assert.deepEqual(record?.kind === "todo_list" ? record.steps : null, steps);
          }
          return lists.map(({ steps }) => steps.map(({ status }) => status));
        }),
      );
      const first = started[0]!;
      yield* orchestrator.dispatch({
        type: "run.steps.update",
        commandId: CommandId.make("steps"),
        threadId,
        runId: first.runId,
        change: { steps: ["Build", "Merge after CI"], done: [1] },
      });
      yield* complete(emit, first);
      assert.deepEqual(yield* stepsByRun, [["completed", "completed"]]);

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("wake"),
        threadId,
        messageId: MessageId.make("message:wake"),
        text: "Wait over: CI",
        notification: {
          source: { kind: "wait", condition: "checks" },
          outcome: "completed",
          summary: "Wait over: CI",
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "system",
        creationSource: "server",
      });
      yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
      // The first reply did not finish it after all, so its record says so too.
      const reopened = [
        ["completed", "running"],
        ["completed", "running"],
      ];
      assert.deepEqual(yield* stepsByRun, reopened);
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("stop"),
        threadId,
        runId: started[1]!.runId,
      });
      yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
      assert.deepEqual(yield* stepsByRun, reopened);
    }),
  ),
);

it.effect("a delegated-result wake after the person's Run ends is not person-started", () =>
  withRecovery(({ started, emit, threadId }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const parent = started[0]!;
      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("origin-delegate"),
        parentThreadId: threadId,
        parentRunId: parent.runId,
        parentNodeId: parent.rootNodeId,
        task: "Review the tests",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      yield* worker.drain();
      const child = started[1]!;
      yield* complete(emit, parent);
      yield* complete(emit, child);
      yield* waitEvent(
        (event) =>
          event.type === "message.updated" &&
          event.threadId === threadId &&
          event.payload.delegatedCompletion !== undefined,
      );
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const wake = projection.messages.find(
        (message) => message.delegatedCompletion !== undefined,
      )!;
      assert.notEqual(wake.runId, parent.runId);
      assert.isFalse(projection.runs.find((run) => run.id === wake.runId)?.startedByPerson);
    }),
  ),
);

it.effect.each(["automation", "host"] as const)(
  "a %s delivery with a saved Nodex model retains person model authority",
  (kind) =>
    Effect.gen(function* () {
      const providers = { [instanceId]: { driver, source: "nodex" as const, config: {} } };
      const owner = yield* makeModelPolicy(DEFAULT_MODEL_POLICY, providers);
      return yield* withRecovery(
        ({ threadId, started }) =>
          Effect.gen(function* () {
            const run = (yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(threadId))
              .runs[0]!;
            assert.equal(run.modelPolicyOrigin, "person");
            assert.isFalse(run.startedByPerson);
            assert.equal(started.length, 1, "the saved credit model reaches provider execution");
          }),
        { automation: kind === "automation", automatic: kind === "host" },
      ).pipe(Effect.provideService(RuntimeModelPolicy, owner));
    }),
);
