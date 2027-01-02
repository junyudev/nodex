import {
  ModelPolicyError,
  RetainedModelPolicyOrigin,
  RuntimeModelPolicy,
} from "../nodex/ModelPolicy.ts";
import { readModelPolicyFailure } from "../../../../src/shared/model-policy.ts";
import { ProviderInstanceId } from "@nodex/runtime-contracts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  type OrchestrationV2ServerCommand,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@nodex/runtime-contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ExecutionHost } from "@nodex/provider-core/server/ExecutionHost";

import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as RunFinalizationService from "./RunFinalization.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "./ProviderTurnStartService.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";

const threadId = ThreadId.make("thread:effect-worker-restart");
const oldSessionId = ProviderSessionId.make("provider-session:effect-worker-restart:old");
const replacementSessionId = ProviderSessionId.make(
  "provider-session:effect-worker-restart:replacement",
);
const providerThreadId = ProviderThreadId.make("provider-thread:effect-worker-restart");
const providerTurnId = ProviderTurnId.make("provider-turn:effect-worker-restart");
const attemptId = RunAttemptId.make("run-attempt:effect-worker-restart");
const runId = RunId.make("run:effect-worker-restart");

function restartEffect(
  now: DateTime.Utc,
  sessionTransition: NonNullable<
    Extract<
      EffectOutbox.OrchestrationEffectV2["request"],
      { readonly type: "provider-turn.restart" }
    >["sessionTransition"]
  >,
): EffectOutbox.OrchestrationEffectV2 {
  const timestamp = DateTime.formatIso(now);
  return {
    id: `effect:restart:${sessionTransition.type}`,
    commandId: CommandId.make(`command:restart:${sessionTransition.type}`),
    threadId,
    request: {
      type: "provider-turn.restart",
      providerSessionId: oldSessionId,
      providerThreadId,
      providerTurnId,
      interruptedAttemptId: attemptId,
      runId,
      sessionTransition,
    },
    status: "running",
    attemptCount: 1,
    availableAt: timestamp,
    leaseOwner: "test-worker",
    leaseExpiresAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
    completedAt: null,
    lastError: null,
  };
}

function layerExecutorFor(input: {
  readonly events: Ref.Ref<ReadonlyArray<string>>;
  readonly failFirstStart?: Ref.Ref<boolean>;
  readonly start?: ProviderTurnStartService.ProviderTurnStartServiceV2Shape["start"];
  readonly threads?: Partial<ThreadManagementService.ThreadManagementService["Service"]>;
  readonly continueAfterRestart?: boolean;
  readonly interrupt?: ProviderTurnControlService.ProviderTurnControlServiceV2Shape["interrupt"];
  readonly stopSubagent?: ProviderTurnControlService.ProviderTurnControlServiceV2Shape["stopSubagent"];
  readonly steer?: ProviderTurnControlService.ProviderTurnControlServiceV2Shape["steer"];
  readonly stopBackgroundTask?: ProviderTurnControlService.ProviderTurnControlServiceV2Shape["stopBackgroundTask"];
}) {
  const record = (event: string) => Ref.update(input.events, (events) => [...events, event]);
  const layerDependencies = Layer.mergeAll(
    Layer.succeed(
      ProviderTurnControlService.ProviderTurnControlServiceV2,
      ProviderTurnControlService.ProviderTurnControlServiceV2.of({
        stopBackgroundTask: input.stopBackgroundTask ?? (() => Effect.void),
        interrupt: input.interrupt ?? (() => Effect.void),
        stopSubagent: input.stopSubagent ?? (() => Effect.succeed("stopping")),
        steer: input.steer ?? (() => Effect.void),
        interruptAndAwaitTerminal: (request) =>
          record(
            request.replacementProviderSessionId === undefined
              ? "interrupt"
              : `interrupt:${request.replacementProviderSessionId}`,
          ),
      }),
    ),
    Layer.succeed(
      ProviderSessionManager.ProviderSessionManagerV2,
      ProviderSessionManager.ProviderSessionManagerV2.of({
        shutdown: Effect.void,
        discardSideChatNative: () => Effect.void,
        busyInstances: Effect.succeed(new Set()),
        busyThreads: Effect.succeed(new Map()),
        open: () => Effect.die("unused open"),
        get: () => Effect.succeed(Option.none()),
        close: () => Effect.void,
        releasePrewarmed: () => Effect.void,
        closeInstance: () => Effect.void,
        release: () => record("release"),
        detach: () => record("detach"),
      }),
    ),
    Layer.succeed(
      ProviderTurnStartService.ProviderTurnStartServiceV2,
      ProviderTurnStartService.ProviderTurnStartServiceV2.of({
        start:
          input.start ??
          (() =>
            Effect.gen(function* () {
              yield* record("start");
              if (
                input.failFirstStart !== undefined &&
                (yield* Ref.getAndSet(input.failFirstStart, false))
              ) {
                return yield* new ProviderTurnStartService.ProviderTurnStartError({
                  runId,
                  cause: "simulated first start failure",
                });
              }
            })),
      }),
    ),
    Layer.succeed(
      RunFinalizationService.RunFinalizationService,
      RunFinalizationService.RunFinalizationService.of({ finalize: () => Effect.void }),
    ),
    Layer.succeed(
      CheckpointRollbackService.CheckpointRollbackServiceV2,
      CheckpointRollbackService.CheckpointRollbackServiceV2.of({ execute: () => Effect.void }),
    ),
    Layer.succeed(
      RuntimeRequestService.RuntimeRequestServiceV2,
      RuntimeRequestService.RuntimeRequestServiceV2.of({ respond: () => Effect.void }),
    ),
  );
  return EffectWorker.layerExecutor.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerDependencies,
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.succeed({ runs: [], messages: [] } as never),
          ...input.threads,
        }),
        ServerSettings.layerTest(
          input.continueAfterRestart === true ? { continueThreadsAfterServerUpdate: true } : {},
        ),
      ),
    ),
  );
}

it.effect("parks an unknown steering delivery without scheduling another message", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const messageId = MessageId.make("message:unknown-steer");
    const commands: Array<OrchestrationV2ServerCommand> = [];
    const events = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = layerExecutorFor({
      events,
      steer: () =>
        Effect.fail(
          new ProviderTurnControlService.ProviderTurnControlError({
            threadId,
            operation: "steer",
            providerTurnId,
            turnRunning: true,
            delivery: "unknown",
            cause: new Error("The native response was lost after dispatch"),
          }),
        ),
      threads: {
        dispatch: (command) =>
          Effect.sync(() => {
            commands.push(command);
            return undefined as never;
          }),
      },
    });
    const timestamp = DateTime.formatIso(now);
    yield* EffectWorker.OrchestrationEffectExecutorV2.pipe(
      Effect.flatMap((executor) =>
        executor.execute({
          id: "effect:unknown-steer",
          commandId: CommandId.make("command:unknown-steer"),
          threadId,
          request: {
            type: "provider-turn.steer",
            delivery: "prompt",
            providerSessionId: oldSessionId,
            providerThreadId,
            providerTurnId,
            messageId,
          },
          status: "running",
          attemptCount: 1,
          availableAt: timestamp,
          leaseOwner: "worker",
          leaseExpiresAt: timestamp,
          createdAt: timestamp,
          updatedAt: timestamp,
          completedAt: null,
          lastError: null,
        }),
      ),
      Effect.provide(layer),
    );
    assert.deepEqual(
      commands.map((command) => command.type),
      ["message.delivery.update"],
    );
    const receipt = commands[0];
    assert.ok(receipt?.type === "message.delivery.update");
    assert.equal(receipt.messageId, messageId);
    assert.equal(receipt.delivery, "unknown");
  }),
);

it.effect.each([
  ["start", "kept"],
  ["steer", "kept"],
  ["restart", "kept"],
  ["start", "refused"],
  ["steer", "refused"],
] as const)("a %s waits for its message's Mods, whose words are %s", ([way, outcome]) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const messageId = MessageId.make("message:rewrite");
    const events = yield* Ref.make<ReadonlyArray<string>>([]);
    const record = (event: string) => Ref.update(events, (all) => [...all, event]);
    const pending = { changes: [], rewriting: [{ modId: "writer", name: "Plain words" }] };
    let message: { readonly id: MessageId; readonly text: string; readonly mods?: unknown } = {
      id: messageId,
      text: "ship it",
      mods: pending,
    };
    const deliver = ({ withoutRewrite }: { readonly withoutRewrite?: boolean }) =>
      Effect.suspend(() =>
        message.mods !== undefined && withoutRewrite !== true
          ? Effect.succeed({ awaitsRewrite: messageId })
          : record(`delivered: ${message.text}`),
      );
    const layer = layerExecutorFor({
      events,
      start: deliver,
      steer: deliver,
      threads: {
        streamDomainEvents: Stream.never,
        getThreadRecords: () =>
          Effect.succeed({
            thread: { lineage: { rootThreadId: threadId } },
            runs: [],
            messages: [message],
          } as never),
        dispatch: (command) =>
          Effect.gen(function* () {
            yield* record(command.type);
            if (command.type === "message.rewrite.record") {
              if (outcome === "refused")
                return yield* Effect.fail(new Error("The store is full") as never);
              message = { id: messageId, text: command.text };
            }
            return undefined as never;
          }),
      },
    }).pipe(
      Layer.provide(
        Layer.succeed(ExecutionHost, {
          prepareTurn: () => Effect.succeed({}),
          messageMods: {
            checkMessage: () => Effect.die("Checked before it was stored"),
            rewriteMessage: () =>
              record("rewrite").pipe(Effect.as({ text: "Ship it.", notes: [], changes: [] })),
          },
        }),
      ),
    );
    const restart = restartEffect(now, { type: "detach" });
    const effect: EffectOutbox.OrchestrationEffectV2 = {
      ...restart,
      request:
        way === "restart"
          ? restart.request
          : way === "start"
            ? { type: "provider-turn.start", runId }
            : {
                type: "provider-turn.steer",
                delivery: "prompt",
                providerSessionId: oldSessionId,
                providerThreadId,
                providerTurnId,
                messageId,
              },
    };
    const interrupted = way === "restart" ? ["interrupt", "detach"] : [];
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      const wait = yield* executor.execute(effect);
      assert.ok(wait);
      // Nothing of a message counts as delivered while it waits.
      assert.deepEqual(yield* Ref.get(events), interrupted);
      yield* wait.until;
      assert.isUndefined(yield* executor.execute(effect));
    }).pipe(Effect.provide(layer));
    assert.deepEqual(yield* Ref.get(events), [
      ...interrupted,
      "rewrite",
      // What cannot be kept is tried once more as skipped, and then left.
      ...Array(outcome === "kept" ? 1 : 2).fill("message.rewrite.record"),
      ...interrupted,
      `delivered: ${outcome === "kept" ? "Ship it." : "ship it"}`,
      ...(way === "steer" ? ["message.delivery.update"] : []),
    ]);
  }),
);

it.effect("does not replay a dispatched steer when recording its unknown outcome fails", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const effect: EffectOutbox.OrchestrationEffectV2 = {
      id: "effect:unknown-persistence",
      commandId: CommandId.make("command:unknown-persistence"),
      threadId,
      request: {
        type: "provider-turn.steer",
        delivery: "prompt",
        providerSessionId: oldSessionId,
        providerThreadId,
        providerTurnId,
        messageId: MessageId.make("message:unknown-persistence"),
      },
      status: "running",
      attemptCount: 1,
      availableAt: now,
      leaseOwner: "worker:unknown-persistence",
      leaseExpiresAt: now,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
    };
    const retries = yield* Ref.make(0);
    const failures = yield* Ref.make(0);
    const outbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
      claimNext: () => Effect.succeed(Option.some(effect)),
      get: () => Effect.succeed(Option.some(effect)),
      awaitCancellation: () => Effect.never,
      clearCancellation: () => Effect.void,
      retry: () => Ref.update(retries, (count) => count + 1).pipe(Effect.as(true)),
      fail: () => Ref.update(failures, (count) => count + 1).pipe(Effect.as(true)),
    });
    const executor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () =>
          Effect.fail(
            new EffectWorker.OrchestrationEffectExecutionError({
              effectId: effect.id,
              effectType: effect.request.type,
              retryable: false,
              cause: "The dispatched message outcome could not be recorded",
            }),
          ),
      }),
    );
    yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce),
      Effect.provide(
        EffectWorker.layerWithOptions({ workerId: "worker:unknown-persistence" }).pipe(
          Layer.provide(Layer.mergeAll(outbox, executor)),
        ),
      ),
    );
    assert.equal(yield* Ref.get(retries), 0);
    assert.equal(yield* Ref.get(failures), 1);
  }),
);

it("does not retry pure interrupt races where the turn is already gone", () => {
  assert.isTrue(
    EffectWorker.isNonRetryableProviderTurnControlFailure(
      "provider-turn.interrupt",
      "ProviderAdapterInterruptError: ... ACP provider turn provider-turn:x is not active",
    ),
  );
  assert.isTrue(
    EffectWorker.isNonRetryableProviderTurnControlFailure(
      "provider-turn.interrupt",
      "Provider session provider-session:x is not active.",
    ),
  );
  // Restart is compound (interrupt + detach + start). Do not swallow start failures.
  assert.isFalse(
    EffectWorker.isNonRetryableProviderTurnControlFailure(
      "provider-turn.restart",
      "Provider session provider-session:x is not active.",
    ),
  );
  assert.isFalse(
    EffectWorker.isNonRetryableProviderTurnControlFailure(
      "provider-turn.start",
      "Provider session provider-session:x is not active.",
    ),
  );
  assert.isFalse(
    EffectWorker.isNonRetryableProviderTurnControlFailure(
      "provider-turn.interrupt",
      "ACP hard teardown failed unexpectedly; the session is poisoned",
    ),
  );
});

it.effect("settles a stopped run when its adapter has already lost the native turn", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const events = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = layerExecutorFor({
      events,
      interrupt: () =>
        new ProviderTurnControlService.ProviderTurnControlError({
          threadId,
          operation: "interrupt",
          providerTurnId,
          cause: "Provider turn is not active.",
        }),
      threads: {
        dispatch: (command) =>
          Ref.update(events, (current) => [...current, command.type]).pipe(
            Effect.as({ sequence: 1, storedEvents: [] }),
          ),
      },
    });
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      yield* executor.execute({
        ...restartEffect(now, { type: "detach" }),
        request: {
          type: "provider-turn.interrupt",
          providerSessionId: oldSessionId,
          providerThreadId,
          providerTurnId,
        },
      });
    }).pipe(Effect.provide(layer));
    assert.deepEqual(yield* Ref.get(events), ["thread.background-work.settle"]);
  }),
);

it.effect("requeues a claim when a pre-execution worker check fails", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const effectId = "effect:worker-pre-execution-failure";
    const workerId = "worker-pre-execution-failure";
    const claimedEffect: EffectOutbox.OrchestrationEffectV2 = {
      id: effectId,
      commandId: CommandId.make("command:worker-pre-execution-failure"),
      threadId: ThreadId.make("thread:worker-pre-execution-failure"),
      request: { type: "terminal.cleanup" },
      status: "running",
      attemptCount: 1,
      availableAt: now,
      leaseOwner: workerId,
      leaseExpiresAt: now,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
    };
    const retries = yield* Ref.make<
      ReadonlyArray<{
        readonly effectId: string;
        readonly workerId: string;
        readonly error: string;
        readonly delayMs: number;
      }>
    >([]);
    const executionCount = yield* Ref.make(0);
    const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
      claimNext: () => Effect.succeed(Option.some(claimedEffect)),
      get: () =>
        Effect.fail(
          new EffectOutbox.EffectOutboxError({
            operation: "get",
            effectId,
            cause: "simulated cancellation-state read failure",
          }),
        ),
      retry: (input) =>
        Ref.update(retries, (existing) => [...existing, input]).pipe(Effect.as(true)),
    });
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () => Ref.update(executionCount, (count) => count + 1),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    assert.isTrue(Exit.isFailure(exit));
    if (Exit.isFailure(exit)) {
      assert.include(Cause.pretty(exit.cause), "simulated cancellation-state read failure");
    }
    assert.equal(yield* Ref.get(executionCount), 0);
    const retry = (yield* Ref.get(retries))[0];
    assert.isDefined(retry);
    assert.equal(retry.effectId, effectId);
    assert.equal(retry.workerId, workerId);
    assert.equal(retry.delayMs, 0);
    assert.include(retry.error, "simulated cancellation-state read failure");
  }),
);

it.effect("arms cancellation before the durable pre-execution check", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const effectId = "effect:worker-cancellation-registration-race";
    const workerId = "worker-cancellation-registration-race";
    const claimedEffect: EffectOutbox.OrchestrationEffectV2 = {
      id: effectId,
      commandId: CommandId.make("command:worker-cancellation-registration-race"),
      threadId: ThreadId.make("thread:worker-cancellation-registration-race"),
      request: { type: "terminal.cleanup" },
      status: "running",
      attemptCount: 1,
      availableAt: now,
      leaseOwner: workerId,
      leaseExpiresAt: now,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
    };
    const signal = yield* Deferred.make<void>();
    let cancellationArmed = false;
    const executionCount = yield* Ref.make(0);
    const settlementCount = yield* Ref.make(0);
    const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
      claimNext: () => Effect.succeed(Option.some(claimedEffect)),
      awaitCancellation: () => {
        cancellationArmed = true;
        return Deferred.await(signal);
      },
      get: () =>
        Effect.gen(function* () {
          // Model a cancellation commit immediately after this durable read
          // took its snapshot. Its process-local signal is only delivered when
          // the worker registered the waiter before starting the read.
          if (cancellationArmed) {
            yield* Deferred.succeed(signal, undefined);
          }
          return Option.some(claimedEffect);
        }),
      clearCancellation: () => Effect.void,
      succeed: () => Ref.update(settlementCount, (count) => count + 1).pipe(Effect.as(true)),
    });
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () =>
          Effect.yieldNow.pipe(Effect.andThen(Ref.update(executionCount, (count) => count + 1))),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    if (Exit.isFailure(exit)) {
      assert.fail(Cause.pretty(exit.cause));
    }
    assert.equal(yield* Ref.get(executionCount), 0);
    assert.equal(yield* Ref.get(settlementCount), 0);
  }),
);

it.effect("terminalizes a process-bound claim when success settlement fails", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const effectId = "effect:worker-process-bound-settlement-failure";
    const workerId = "worker-process-bound-settlement-failure";
    const claimedEffect: EffectOutbox.OrchestrationEffectV2 = {
      id: effectId,
      commandId: CommandId.make("command:worker-process-bound-settlement-failure"),
      threadId: ThreadId.make("thread:worker-process-bound-settlement-failure"),
      request: {
        type: "provider-turn.start",
        runId: RunId.make("run:worker-process-bound-settlement-failure"),
      },
      status: "running",
      attemptCount: 1,
      availableAt: now,
      leaseOwner: workerId,
      leaseExpiresAt: now,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
    };
    const retries = yield* Ref.make(0);
    const terminalErrors = yield* Ref.make<ReadonlyArray<string>>([]);
    const executionCount = yield* Ref.make(0);
    const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
      claimNext: () => Effect.succeed(Option.some(claimedEffect)),
      get: () => Effect.succeed(Option.some(claimedEffect)),
      awaitCancellation: () => Effect.never,
      clearCancellation: () => Effect.void,
      succeed: () =>
        Effect.fail(
          new EffectOutbox.EffectOutboxError({
            operation: "succeed",
            effectId,
            cause: "simulated success settlement failure",
          }),
        ),
      retry: () => Ref.update(retries, (count) => count + 1).pipe(Effect.as(true)),
      fail: ({ error }) =>
        Ref.update(terminalErrors, (existing) => [...existing, error]).pipe(Effect.as(true)),
    });
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () => Ref.update(executionCount, (count) => count + 1),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    assert.isTrue(Exit.isFailure(exit));
    assert.equal(yield* Ref.get(executionCount), 1);
    assert.equal(yield* Ref.get(retries), 0);
    const terminalError = (yield* Ref.get(terminalErrors))[0];
    assert.isDefined(terminalError);
    assert.include(terminalError, "after execution started");
    assert.include(terminalError, "simulated success settlement failure");
  }),
);

it.effect.each(["terminal.cleanup", "provider-task.stop"] as const)(
  "settles a successful %s claim without repeating a background stop",
  (type) =>
    Effect.gen(function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      const effectId = "effect:worker-replay-safe-settlement-failure";
      const workerId = "worker-replay-safe-settlement-failure";
      const claimedEffect: EffectOutbox.OrchestrationEffectV2 = {
        id: effectId,
        commandId: CommandId.make("command:worker-replay-safe-settlement-failure"),
        threadId: ThreadId.make("thread:worker-replay-safe-settlement-failure"),
        request:
          type === "terminal.cleanup"
            ? { type }
            : {
                type,
                providerSessionId: oldSessionId,
                providerThreadId,
                taskId: "shell",
                kind: "command",
                turnItemIds: [],
              },
        status: "running",
        attemptCount: 1,
        availableAt: now,
        leaseOwner: workerId,
        leaseExpiresAt: now,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        lastError: null,
      };
      const retries = yield* Ref.make(0);
      const terminalizations = yield* Ref.make(0);
      const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
        claimNext: () => Effect.succeed(Option.some(claimedEffect)),
        get: () => Effect.succeed(Option.some(claimedEffect)),
        awaitCancellation: () => Effect.never,
        clearCancellation: () => Effect.void,
        succeed: () =>
          Effect.fail(
            new EffectOutbox.EffectOutboxError({
              operation: "succeed",
              effectId,
              cause: "simulated replay-safe settlement failure",
            }),
          ),
        retry: () => Ref.update(retries, (count) => count + 1).pipe(Effect.as(true)),
        fail: () => Ref.update(terminalizations, (count) => count + 1).pipe(Effect.as(true)),
      });
      const layerExecutor = Layer.succeed(
        EffectWorker.OrchestrationEffectExecutorV2,
        EffectWorker.OrchestrationEffectExecutorV2.of({ execute: () => Effect.void }),
      );
      const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
        Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
      );

      const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
        Effect.flatMap((worker) => worker.runOnce),
        Effect.provide(layerWorker),
        Effect.exit,
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.equal(yield* Ref.get(retries), type === "terminal.cleanup" ? 1 : 0);
      assert.equal(yield* Ref.get(terminalizations), type === "terminal.cleanup" ? 0 : 1);
    }),
);

it.effect("keeps a process-bound executor failure retryable when retry settlement fails", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const effectId = "effect:worker-process-bound-retry-settlement-failure";
    const workerId = "worker-process-bound-retry-settlement-failure";
    const claimedEffect: EffectOutbox.OrchestrationEffectV2 = {
      id: effectId,
      commandId: CommandId.make("command:worker-process-bound-retry-settlement-failure"),
      threadId: ThreadId.make("thread:worker-process-bound-retry-settlement-failure"),
      request: {
        type: "provider-turn.start",
        runId: RunId.make("run:worker-process-bound-retry-settlement-failure"),
      },
      status: "running",
      attemptCount: 1,
      availableAt: now,
      leaseOwner: workerId,
      leaseExpiresAt: now,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
    };
    const retryAttempts = yield* Ref.make(0);
    const terminalizations = yield* Ref.make(0);
    const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
      claimNext: () => Effect.succeed(Option.some(claimedEffect)),
      get: () => Effect.succeed(Option.some(claimedEffect)),
      awaitCancellation: () => Effect.never,
      clearCancellation: () => Effect.void,
      retry: () =>
        Ref.updateAndGet(retryAttempts, (count) => count + 1).pipe(
          Effect.flatMap((attempt) =>
            attempt === 1
              ? Effect.fail(
                  new EffectOutbox.EffectOutboxError({
                    operation: "retry",
                    effectId,
                    cause: "simulated retry settlement failure",
                  }),
                )
              : Effect.succeed(true),
          ),
        ),
      fail: () => Ref.update(terminalizations, (count) => count + 1).pipe(Effect.as(true)),
    });
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () =>
          Effect.fail(
            new EffectWorker.OrchestrationEffectExecutionError({
              effectId,
              effectType: claimedEffect.request.type,
              cause: "simulated provider execution failure",
            }),
          ),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    assert.isTrue(Exit.isFailure(exit));
    assert.equal(yield* Ref.get(retryAttempts), 2);
    assert.equal(yield* Ref.get(terminalizations), 0);
  }),
);

it.effect("keeps a max-attempt replay-safe failure terminal when fail settlement fails", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const effectId = "effect:worker-replay-safe-terminal-settlement-failure";
    const workerId = "worker-replay-safe-terminal-settlement-failure";
    const claimedEffect: EffectOutbox.OrchestrationEffectV2 = {
      id: effectId,
      commandId: CommandId.make("command:worker-replay-safe-terminal-settlement-failure"),
      threadId: ThreadId.make("thread:worker-replay-safe-terminal-settlement-failure"),
      request: { type: "terminal.cleanup" },
      status: "running",
      attemptCount: 5,
      availableAt: now,
      leaseOwner: workerId,
      leaseExpiresAt: now,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      lastError: null,
    };
    const failAttempts = yield* Ref.make(0);
    const retries = yield* Ref.make(0);
    const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
      claimNext: () => Effect.succeed(Option.some(claimedEffect)),
      get: () => Effect.succeed(Option.some(claimedEffect)),
      awaitCancellation: () => Effect.never,
      clearCancellation: () => Effect.void,
      fail: () =>
        Ref.updateAndGet(failAttempts, (count) => count + 1).pipe(
          Effect.flatMap((attempt) =>
            attempt === 1
              ? Effect.fail(
                  new EffectOutbox.EffectOutboxError({
                    operation: "fail",
                    effectId,
                    cause: "simulated terminal settlement failure",
                  }),
                )
              : Effect.succeed(true),
          ),
        ),
      retry: () => Ref.update(retries, (count) => count + 1).pipe(Effect.as(true)),
    });
    const layerExecutor = Layer.succeed(
      EffectWorker.OrchestrationEffectExecutorV2,
      EffectWorker.OrchestrationEffectExecutorV2.of({
        execute: () =>
          Effect.fail(
            new EffectWorker.OrchestrationEffectExecutionError({
              effectId,
              effectType: claimedEffect.request.type,
              cause: "simulated terminal cleanup failure",
            }),
          ),
      }),
    );
    const layerWorker = EffectWorker.layerWithOptions({ workerId, maxAttempts: 5 }).pipe(
      Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
    );

    const exit = yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(
      Effect.flatMap((worker) => worker.runOnce),
      Effect.provide(layerWorker),
      Effect.exit,
    );

    assert.isTrue(Exit.isFailure(exit));
    assert.equal(yield* Ref.get(failAttempts), 2);
    assert.equal(yield* Ref.get(retries), 0);
  }),
);

it.effect("uses durable deadlines, notifications, and a slow liveness poll", () =>
  Effect.gen(function* () {
    const attempts = yield* Ref.make(0);
    const available = yield* Queue.unbounded<void>();
    const now = yield* DateTime.now;
    const nextClaimableAt = yield* Ref.make<Option.Option<DateTime.Utc>>(
      Option.some(DateTime.add(now, { milliseconds: 100 })),
    );
    const worker = EffectWorker.OrchestrationEffectWorkerV2.of({
      awaitWork: Queue.take(available),
      runRecoveryOnce: Effect.succeed(false),
      runOnce: Effect.gen(function* () {
        const count = yield* Ref.updateAndGet(attempts, (current) => current + 1);
        if (count === 2) {
          yield* Ref.set(nextClaimableAt, Option.some(DateTime.add(now, { milliseconds: 5_000 })));
        }
        if (count === 3) yield* Ref.set(nextClaimableAt, Option.none());
        return false;
      }),
      nextClaimableAt: Ref.get(nextClaimableAt),
      drain: () => Effect.succeed(0),
    });
    const awaitAttempts = Effect.fnUntraced(function* (expected: number) {
      while ((yield* Ref.get(attempts)) < expected) {
        yield* Effect.yieldNow;
      }
    });

    yield* EffectWorker.runDaemonWithOptions({
      concurrency: 1,
      livenessPollIntervalMs: 1_000,
    }).pipe(
      Effect.provideService(EffectWorker.OrchestrationEffectWorkerV2, worker),
      Effect.forkScoped,
    );

    yield* awaitAttempts(1);
    yield* TestClock.adjust("99 millis");
    assert.equal(yield* Ref.get(attempts), 1);

    yield* TestClock.adjust("1 millis");
    yield* awaitAttempts(2);
    yield* TestClock.adjust("999 millis");
    assert.equal(yield* Ref.get(attempts), 2);

    yield* Queue.offer(available, undefined);
    yield* awaitAttempts(3);
    yield* TestClock.adjust("999 millis");
    assert.equal(yield* Ref.get(attempts), 3);

    yield* TestClock.adjust("1 millis");
    yield* awaitAttempts(4);
  }).pipe(Effect.provide(TestClock.layer())),
);

it.effect("does not hot-loop when a claim fails", () =>
  Effect.gen(function* () {
    const attempts = yield* Ref.make(0);
    const now = yield* DateTime.now;
    const worker = EffectWorker.OrchestrationEffectWorkerV2.of({
      awaitWork: Effect.never,
      runRecoveryOnce: Effect.succeed(false),
      runOnce: Ref.update(attempts, (count) => count + 1).pipe(
        Effect.andThen(
          new EffectWorker.OrchestrationEffectWorkerError({
            operation: "claim",
            cause: "simulated database failure",
          }),
        ),
      ),
      nextClaimableAt: Effect.succeed(Option.some(now)),
      drain: () => Effect.succeed(0),
    });

    yield* EffectWorker.runDaemonWithOptions({
      concurrency: 1,
      livenessPollIntervalMs: 1_000,
    }).pipe(
      Effect.provideService(EffectWorker.OrchestrationEffectWorkerV2, worker),
      Effect.forkScoped,
    );

    while ((yield* Ref.get(attempts)) < 1) yield* Effect.yieldNow;
    yield* TestClock.adjust("999 millis");
    assert.equal(yield* Ref.get(attempts), 1);
    yield* TestClock.adjust("1 millis");
    while ((yield* Ref.get(attempts)) < 2) yield* Effect.yieldNow;
  }).pipe(Effect.provide(TestClock.layer())),
);

it.effect("backs off briefly when a due deadline loses a claim race", () =>
  Effect.gen(function* () {
    const attempts = yield* Ref.make(0);
    const now = yield* DateTime.now;
    const worker = EffectWorker.OrchestrationEffectWorkerV2.of({
      awaitWork: Effect.never,
      runRecoveryOnce: Effect.succeed(false),
      runOnce: Ref.update(attempts, (count) => count + 1).pipe(Effect.as(false)),
      nextClaimableAt: Effect.succeed(Option.some(now)),
      drain: () => Effect.succeed(0),
    });

    yield* EffectWorker.runDaemonWithOptions({
      concurrency: 1,
      livenessPollIntervalMs: 1_000,
    }).pipe(
      Effect.provideService(EffectWorker.OrchestrationEffectWorkerV2, worker),
      Effect.forkScoped,
    );

    while ((yield* Ref.get(attempts)) < 1) yield* Effect.yieldNow;
    yield* TestClock.adjust("24 millis");
    assert.equal(yield* Ref.get(attempts), 1);
    yield* TestClock.adjust("1 millis");
    while ((yield* Ref.get(attempts)) < 2) yield* Effect.yieldNow;
  }).pipe(Effect.provide(TestClock.layer())),
);

it.effect("safely retries after replacement cleanup succeeds and start fails", () =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const events = yield* Ref.make<ReadonlyArray<string>>([]);
    const failFirstStart = yield* Ref.make(true);
    const effect = restartEffect(now, {
      type: "replace",
      replacementProviderSessionId: replacementSessionId,
    });
    const layer = layerExecutorFor({ events, failFirstStart });

    const first = yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      return yield* Effect.exit(executor.execute(effect));
    }).pipe(Effect.provide(layer));
    assert.isTrue(Exit.isFailure(first));

    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      yield* executor.execute(effect);
    }).pipe(Effect.provide(layer));

    assert.deepEqual(yield* Ref.get(events), [
      `interrupt:${replacementSessionId}`,
      "detach",
      "start",
      `interrupt:${replacementSessionId}`,
      "detach",
      "start",
    ]);
  }),
);

it.effect("settles a delegated child once its restart continuation fails for good", () =>
  Effect.gen(function* () {
    const timestamp = DateTime.formatIso(yield* DateTime.now);
    const events = yield* Ref.make<ReadonlyArray<string>>([]);
    const recovered = yield* Ref.make<ReadonlyArray<ThreadId>>([]);
    const layer = layerExecutorFor({
      events,
      continueAfterRestart: true,
      threads: {
        getThreadRecords: () => Effect.fail(new Error("provider instance removed") as never),
        recoverDelegatedTask: (childThreadId) =>
          Ref.update(recovered, (ids) => [...ids, childThreadId]),
      },
    });
    const effect: EffectOutbox.OrchestrationEffectV2 = {
      id: `effect:restart-continuation:${runId}`,
      commandId: CommandId.make("command:restart-continuation-failure"),
      threadId,
      request: { type: "provider-runtime.continue", sourceRunId: runId },
      status: "running",
      attemptCount: 1,
      availableAt: timestamp,
      leaseOwner: "test-worker",
      leaseExpiresAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
      lastError: null,
    };
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(executor.execute(effect, { willRetry: true }))),
      );
      assert.deepEqual(yield* Ref.get(recovered), []);
      assert.isTrue(
        Exit.isFailure(yield* Effect.exit(executor.execute(effect, { willRetry: false }))),
      );
      assert.deepEqual(yield* Ref.get(recovered), [threadId]);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect.each(["stopping", "ended"] as const)(
  "a stop that finds a native subagent %s leaves its owner's background work running",
  (found) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const commands: Array<OrchestrationV2ServerCommand> = [];
      const layer = layerExecutorFor({
        events: yield* Ref.make<ReadonlyArray<string>>([]),
        interrupt: () => Effect.die("A subagent stop must not interrupt its owner"),
        stopSubagent: (input) => {
          assert.equal(input.nativeTaskId, "native-task");
          return Effect.succeed(found);
        },
        threads: {
          dispatch: (command) =>
            Effect.sync(() => {
              commands.push(command);
              return { sequence: 1, storedEvents: [] };
            }),
        },
      });
      const subagentId = NodeId.make("subagent");
      yield* Effect.gen(function* () {
        const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
        yield* executor.execute({
          ...restartEffect(now, { type: "detach" }),
          request: {
            type: "provider-turn.interrupt",
            providerSessionId: oldSessionId,
            providerThreadId,
            providerTurnId,
            subagent: { id: subagentId, nativeTaskId: "native-task" },
          },
        });
      }).pipe(Effect.provide(layer));
      // One at work reports its own end. Nothing else will end one that no longer runs.
      assert.deepEqual(
        commands.map((command) =>
          command.type === "subagent.settle" ? command.subagentId : command.type,
        ),
        found === "ended" ? [subagentId] : [],
      );
    }),
);

it.effect("a background task stop settles only its captured task after the provider returns", () =>
  Effect.gen(function* () {
    const events = yield* Ref.make<ReadonlyArray<string>>([]);
    const commands: Array<OrchestrationV2ServerCommand> = [];
    const now = yield* DateTime.now;
    const executorLayer = layerExecutorFor({
      events,
      stopBackgroundTask: (input) => {
        assert.equal(input.taskId, "shell");
        return Ref.update(events, (current) => [...current, "stop-shell"]);
      },
      interrupt: () => Effect.die("A background Stop must not interrupt the foreground Run"),
      threads: {
        dispatch: (command) =>
          Effect.sync(() => {
            commands.push(command);
            return { sequence: 1, storedEvents: [] };
          }),
      },
    });
    yield* Effect.gen(function* () {
      const executor = yield* EffectWorker.OrchestrationEffectExecutorV2;
      yield* executor.execute({
        ...restartEffect(now, { type: "detach" }),
        request: {
          type: "provider-task.stop",
          providerSessionId: oldSessionId,
          providerThreadId,
          taskId: "shell",
          kind: "command",
          turnItemIds: [],
        },
      });
    }).pipe(Effect.provide(executorLayer));
    assert.deepEqual(yield* Ref.get(events), ["stop-shell"]);
    assert.equal(commands.length, 1);
    assert.equal(commands[0]?.type, "background-task.settle");
  }),
);

it.effect.each(["failure", "timeout"] as const)(
  "a background stop %s releases the durable lane without retrying or settling a possibly live task",
  (mode) =>
    Effect.gen(function* () {
      const events = yield* Ref.make<ReadonlyArray<string>>([]);
      const began = yield* Deferred.make<void>();
      let attempts = 0;
      const executorLayer = layerExecutorFor({
        events,
        stopBackgroundTask: () =>
          Effect.sync(() => {
            attempts += 1;
          }).pipe(
            Effect.andThen(Deferred.succeed(began, undefined)),
            Effect.andThen(
              mode === "timeout"
                ? Effect.never
                : Effect.fail(
                    new ProviderTurnControlService.ProviderBackgroundWorkError({
                      threadId,
                      taskId: "shell",
                      cause: "Provider rejected stop",
                    }),
                  ),
            ),
          ),
        threads: { dispatch: () => Effect.die("An uncertain stop must preserve the task roster") },
      });
      const outboxLayer = EffectOutbox.layer.pipe(Layer.provide(SqlitePersistence.layerMemory));
      const workerLayer = EffectWorker.layer.pipe(
        Layer.provideMerge(Layer.merge(outboxLayer, executorLayer)),
      );
      yield* Effect.gen(function* () {
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* outbox.enqueue([
          {
            id: "effect:background-stop",
            commandId: CommandId.make("command:background-stop"),
            threadId,
            request: {
              type: "provider-task.stop",
              providerSessionId: oldSessionId,
              providerThreadId,
              taskId: "shell",
              kind: "command",
              turnItemIds: [],
            },
          },
          {
            id: "effect:following-turn",
            commandId: CommandId.make("command:following-turn"),
            threadId,
            request: { type: "provider-turn.start", runId },
          },
        ]);
        const stopping = yield* worker.runOnce.pipe(Effect.forkChild);
        yield* Deferred.await(began);
        if (mode === "timeout")
          yield* TestClock.adjust(ProviderTurnControlService.BACKGROUND_TASK_STOP_TIMEOUT_MS);
        yield* Fiber.join(stopping);
        assert.isTrue(yield* worker.runOnce);
        assert.isFalse(yield* worker.runOnce);
        assert.equal(attempts, 1);
        const stopped = yield* outbox.get("effect:background-stop");
        assert.isTrue(Option.isSome(stopped));
        if (Option.isSome(stopped)) {
          assert.equal(stopped.value.status, "succeeded");
          assert.equal(stopped.value.attemptCount, 1);
        }
        assert.deepEqual(yield* Ref.get(events), ["start"]);
      }).pipe(Effect.provide(workerLayer));
    }),
);

it.effect(
  "a promoted person's message retains the Agent promoter when steering becomes a new turn",
  () =>
    Effect.gen(function* () {
      const messageId = MessageId.make("promoted-person-message");
      const timestamp = DateTime.formatIso(yield* DateTime.now);
      const events = yield* Ref.make<ReadonlyArray<string>>([]);
      const policy = yield* RuntimeModelPolicy;
      const layer = layerExecutorFor({
        events,
        steer: () =>
          Effect.fail(
            new ProviderTurnControlService.ProviderTurnControlError({
              threadId,
              operation: "steer",
              providerTurnId,
              turnCompleted: true,
              delivery: "not_dispatched",
            }),
          ),
        threads: {
          getThreadRecords: () =>
            Effect.succeed({
              messages: [
                {
                  id: messageId,
                  runId,
                  text: "continue",
                  attachments: [],
                  createdBy: "user",
                  creationSource: "web",
                },
              ],
              runs: [{ id: runId, modelPolicyOrigin: "person" }],
            } as never),
          dispatch: (command) =>
            Effect.gen(function* () {
              if (command.type !== "message.dispatch") return undefined as never;
              const origin = yield* RetainedModelPolicyOrigin;
              assert.equal(origin, "agent");
              yield* policy.assert(
                { instanceId: ProviderInstanceId.make("nodex_codex_test"), model: "gpt-6.1-sol" },
                origin!,
              );
              return undefined as never;
            }),
        },
      });
      const error = yield* EffectWorker.OrchestrationEffectExecutorV2.pipe(
        Effect.flatMap((executor) =>
          executor.execute({
            id: "promoted-effect",
            commandId: CommandId.make("promoted-command"),
            threadId,
            request: {
              type: "provider-turn.steer",
              delivery: "prompt",
              modelPolicyOrigin: "agent",
              providerSessionId: oldSessionId,
              providerThreadId,
              providerTurnId,
              messageId,
            },
            status: "running",
            attemptCount: 1,
            availableAt: timestamp,
            leaseOwner: "test",
            leaseExpiresAt: timestamp,
            createdAt: timestamp,
            updatedAt: timestamp,
            completedAt: null,
            lastError: null,
          }),
        ),
        Effect.provide(layer),
        Effect.flip,
      );
      assert.equal(readModelPolicyFailure(error)?.code, "credit_requires_person");
    }),
);

it.effect("a policy refusal never becomes an unknown steering delivery or a fallback turn", () =>
  Effect.gen(function* () {
    const timestamp = DateTime.formatIso(yield* DateTime.now);
    const events = yield* Ref.make<ReadonlyArray<string>>([]);
    const commands: OrchestrationV2ServerCommand[] = [];
    const layer = layerExecutorFor({
      events,
      steer: () =>
        Effect.fail(
          new ProviderTurnControlService.ProviderTurnControlError({
            threadId,
            operation: "steer",
            providerTurnId,
            turnRunning: true,
            delivery: "unknown",
            cause: new ModelPolicyError({
              code: "credit_requires_person",
              message: "Only the person can start Nodex models. Choose another provider.",
              retryable: false,
            }),
          }),
        ),
      threads: {
        dispatch: (command) =>
          Effect.sync(() => {
            commands.push(command);
            return undefined as never;
          }),
      },
    });
    const failure = yield* EffectWorker.OrchestrationEffectExecutorV2.pipe(
      Effect.flatMap((executor) =>
        executor.execute({
          id: "refused-steer",
          commandId: CommandId.make("refused-steer"),
          threadId,
          request: {
            type: "provider-turn.steer",
            delivery: "prompt",
            modelPolicyOrigin: "agent",
            providerSessionId: oldSessionId,
            providerThreadId,
            providerTurnId,
            messageId: MessageId.make("refused-message"),
          },
          status: "running",
          attemptCount: 1,
          availableAt: timestamp,
          leaseOwner: "test",
          leaseExpiresAt: timestamp,
          createdAt: timestamp,
          updatedAt: timestamp,
          completedAt: null,
          lastError: null,
        }),
      ),
      Effect.provide(layer),
      Effect.flip,
    );
    assert.propertyVal(failure, "retryable", false);
    assert.equal(readModelPolicyFailure(failure)?.code, "credit_requires_person");
    assert.deepEqual(
      commands.map((command) =>
        command.type === "message.delivery.update"
          ? [command.type, command.delivery]
          : [command.type],
      ),
      [["message.delivery.update", "not_sent"]],
    );
  }),
);
