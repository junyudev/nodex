import { assert, it } from "@effect/vitest";
import {
  type ModelSelection,
  NodeId,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import type * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";

const driver = ProviderDriverKind.make("codex");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
} satisfies ModelSelection;

function makeProjection(input: {
  readonly now: DateTime.Utc;
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnId: ProviderTurnId;
  readonly attemptId: RunAttemptId;
}): OrchestrationV2ThreadProjection {
  const runId = RunId.make("run:restart-session");
  const nodeId = NodeId.make("node:restart-session");
  return {
    thread: {
      createdBy: "user",
      creationSource: "web",
      id: input.threadId,
      projectId: ProjectId.make("project:restart-session"),
      title: "Restart session",
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: "/workspace",
      activeProviderThreadId: input.providerThread.id,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: input.threadId,
      },
      forkedFrom: null,
      createdAt: input.now,
      updatedAt: input.now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: [],
    attempts: [
      {
        id: input.attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId: nodeId,
        providerInstanceId,
        providerThreadId: input.providerThread.id,
        providerTurnId: input.providerTurnId,
        reason: "initial",
        status: "superseded",
        startedAt: input.now,
        completedAt: input.now,
      },
    ],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [input.providerThread],
    providerTurns: [
      {
        id: input.providerTurnId,
        providerThreadId: input.providerThread.id,
        nodeId,
        runAttemptId: input.attemptId,
        nativeTurnRef: {
          driver,
          nativeId: "native-turn:restart-session",
          strength: "strong",
        },
        ordinal: 1,
        status: "running",
        startedAt: input.now,
        completedAt: null,
      },
    ],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: input.now,
  };
}

it.effect(
  "interrupts the historical session only for the exact committed restart replacement",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:restart-session");
      const oldSessionId = ProviderSessionId.make("provider-session:restart-session:old");
      const replacementSessionId = ProviderSessionId.make(
        "provider-session:restart-session:replacement",
      );
      const unrelatedSessionId = ProviderSessionId.make(
        "provider-session:restart-session:unrelated",
      );
      const providerThreadId = ProviderThreadId.make("provider-thread:restart-session");
      const providerTurnId = ProviderTurnId.make("provider-turn:restart-session");
      const attemptId = RunAttemptId.make("run-attempt:restart-session");
      const providerThread: OrchestrationV2ProviderThread = {
        id: providerThreadId,
        driver,
        providerInstanceId,
        // The restart command has already projected this replacement binding
        // before the process-bound restart effect executes.
        providerSessionId: replacementSessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: {
          driver,
          nativeId: "native-thread:restart-session",
          strength: "strong",
        },
        nativeConversationHeadRef: null,
        status: "not_loaded",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      };
      const projection = yield* Ref.make(
        makeProjection({ now, threadId, providerThread, providerTurnId, attemptId }),
      );
      const interruptedThread = yield* Ref.make<OrchestrationV2ProviderThread | null>(null);
      const providerSession = {
        id: oldSessionId,
        driver,
        providerInstanceId,
        status: "running" as const,
        cwd: "/workspace",
        model: modelSelection.model,
        capabilities: CodexProviderCapabilitiesV2,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      };
      const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
        instanceId: providerInstanceId,
        driver,
        providerSessionId: oldSessionId,
        providerSession,
        events: Stream.empty,
        ensureThread: () => Effect.die("unused ensureThread"),
        resumeThread: () => Effect.die("unused resumeThread"),
        startTurn: () => Effect.die("unused startTurn"),
        steerTurn: () => Effect.die("unused steerTurn"),
        interruptTurn: ({ providerThread: target }) =>
          Effect.all(
            [
              Ref.set(interruptedThread, target),
              Ref.update(projection, (current) => ({
                ...current,
                providerTurns: current.providerTurns.map((turn) =>
                  turn.id === providerTurnId
                    ? { ...turn, status: "interrupted" as const, completedAt: now }
                    : turn,
                ),
              })),
            ],
            { discard: true },
          ),
        respondToRuntimeRequest: () => Effect.die("unused respondToRuntimeRequest"),
        readThreadSnapshot: () => Effect.die("unused readThreadSnapshot"),
        rollbackThread: () => Effect.die("unused rollbackThread"),
        forkThread: () => Effect.die("unused forkThread"),
      };
      const layerProjection = Layer.succeed(
        ProjectionStore.ProjectionStoreV2,
        ProjectionStore.ProjectionStoreV2.of({
          isExecutionPaused: () => Effect.succeed(false),
          apply: () => Effect.void,
          getSideChatContext: () => Effect.succeed(null),
          getMessageTurnOutcome: () => Effect.die("unused message turn"),
          getRunOutcome: () => Effect.succeed(null),
          getExecutionActors: () => Effect.die("unused execution actors"),
          getExecutionHandoffs: () => Effect.die("unused execution handoffs"),
          getExecutionDetachBarrier: () => Effect.die("unused execution detach barrier"),
          getExecutionRetirementContext: () => Effect.die("unused execution retirement context"),
          getProviderRetirementContext: () => Effect.die("unused provider retirement context"),
          getMessageDispatchProjection: () => Effect.die("unused message dispatch projection"),
          getHandoffHistory: () => Effect.die("unused handoff history"),
          getLastDeliveredRun: () => Effect.die("unused delivered run"),
          getSubagentCount: () => Effect.die("unused subagent count"),
          getTaskOwner: () => Effect.die("unused task owner"),
          getThreadCounts: () => Effect.die("unused thread counts"),
          getProjectRoots: () => Effect.die("unused Project roots"),
          getQueuedRunPage: () => Effect.die("unused queue page"),
          getQueuedRunPreview: () => Effect.succeed(null),
          getRunUserMessage: () => Effect.die("unused Run message"),
          getOpeningRequest: () => Effect.die("unused opening request"),
          getLatestReplies: () => Effect.die("unused latest replies"),
          getProjectProviderSessionBindings: () => Effect.die("unused provider binding page"),
          getShellSnapshot: () => Effect.die("unused getShellSnapshot"),
          readShellSnapshot: () => Effect.die("unused readShellSnapshot"),
          getThreadShell: () => Effect.die("unused getThreadShell"),
          getThread: () => Ref.get(projection).pipe(Effect.map((state) => state.thread)),
          getSettlementCandidates: () => Effect.die("unused getSettlementCandidates"),
          getThreadsWithPullRequests: () => Effect.die("unused getThreadsWithPullRequests"),
          getThreadProjection: () => Effect.die("control effects must not load transcript"),
          getTurnStartContext: () => Effect.die("unused"),
          hasNativeTurns: () => Effect.die("unused native proof"),
          getNativeContextEstimate: () => Effect.die("unused native estimate"),
          getDeliveredHandoffItemIds: () => Effect.die("unused delivery proof"),
          getRelatedNativeThread: () => Effect.die("unused native child route"),
          getNativeForkBoundary: () => Effect.die("unused native fork"),
          getRuntimeRecoveryProjection: () => Effect.die("unused getRuntimeRecoveryProjection"),
          getHostToolAuthorityContext: () => Effect.die("unused host tool authority"),
          getThreadSubagentOverview: () => Effect.die("unused task overview"),
          getThreadSubagentOverviews: () => Effect.die("unused task overviews"),
          getProjectExecutionActivity: () => Effect.die("unused project activity"),
          getPlan: () => Effect.die("unused"),
          hasUnpairedRunInterruptRequest: () => Effect.die("unused interrupt read"),
          getThreadAttachmentIds: () => Effect.die("Unused attachment lookup"),
          searchThread: () => Effect.die("unused"),
          searchThreadStream: () => Stream.empty,
          getThreadHistoryPage: () => Effect.die("unused"),
          getThreadPromptIndex: () => Effect.die("unused prompt index"),
          getTimelinePage: () => Effect.die("Unused timeline read"),
          getTimelineMetadataPage: () => Effect.die("Unused timeline metadata read"),
          getMessageCount: () => Effect.die("unused message count"),
          getNextTurnItemOrdinal: () => Effect.die("unused ordinal read"),
          getTurnItemTextHead: () => Effect.succeed(null),
          getTurnItemAtSequence: () => Effect.succeed(null),
          getTurnItem: () => Effect.die("unused turn item read"),
          getVisibleTurnItemRecord: () => Effect.die("unused visible record"),
          getVisibleTurnItem: () => Effect.die("unused visible turn item read"),
          getThreadRecords: () => Effect.die("unused record read"),
          getRuntimeRequest: () => Effect.die("unused getRuntimeRequest"),
          getNode: () => Effect.die("unused getNode"),
          getMessage: () => Effect.die("unused getMessage"),
          getRunningTurnContext: () => Effect.die("unused getRunningTurnContext"),
          getThreadProviderContext: () => Effect.die("unused getThreadProviderContext"),
          getQuestionsBeforeMessage: () => Effect.die("unused getQuestionsBeforeMessage"),
          getRuntimeResponseContext: () => Effect.die("unused getRuntimeResponseContext"),
          getPendingNativeRequests: () => Effect.die("unused getPendingNativeRequests"),
          getProviderControlContext: (_threadId, target) =>
            Ref.get(projection).pipe(
              Effect.map((current) => ({
                providerThread: current.providerThreads.find(
                  (thread) => thread.id === target.providerThreadId,
                ),
                providerTurn: current.providerTurns.find(
                  (turn) => turn.id === target.providerTurnId,
                ),
                attempt: current.attempts.find((attempt) => attempt.id === target.attemptId),
                message: undefined,
                run: undefined,
              })),
            ),
          getPendingMessageDeliveries: () => Effect.succeed([]),
          getCheckpointContext: () => Effect.die("not used"),
          getCheckpointCaptureContext: () => Effect.die("not used"),
          getRunMessage: () => Effect.die("not used"),
          getQueuedRunHead: () => Effect.die("unused getQueuedRunHead"),
          canStartQueuedRun: () => Effect.die("not used"),
          getRunLivenessCandidates: () => Effect.die("unused liveness candidates"),
          getRecoveryThreadIds: () => Effect.die("unused getRecoveryThreadIds"),
          getUnreadableThreadIds: () => Effect.die("unused getUnreadableThreadIds"),
          getThreadSnapshot: () => Effect.die("unused getThreadSnapshot"),
          getThreadSnapshotWindow: () => Effect.die("unused getThreadSnapshotWindow"),
        }),
      );
      const layerSessionManager = Layer.succeed(
        ProviderSessionManager.ProviderSessionManagerV2,
        ProviderSessionManager.ProviderSessionManagerV2.of({
          busyInstances: Effect.succeed(new Set()),
          busyThreads: Effect.succeed(new Map()),
          shutdown: Effect.void,
          discardSideChatNative: () => Effect.void,
          open: () => Effect.die("unused open"),
          get: (providerSessionId) =>
            Effect.succeed(
              providerSessionId === oldSessionId ? Option.some(runtime) : Option.none(),
            ),
          close: () => Effect.void,
          releasePrewarmed: () => Effect.void,
          closeInstance: () => Effect.void,
          release: () => Effect.void,
          detach: () => Effect.void,
        }),
      );
      const layerControl = ProviderTurnControlService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerProjection,
            layerSessionManager,
            Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({}),
          ),
        ),
      );

      const [ordinaryInterrupt, unrelatedRestart] = yield* Effect.gen(function* () {
        const control = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
        const ordinary = yield* Effect.exit(
          control.interrupt({
            threadId,
            providerSessionId: oldSessionId,
            providerThreadId,
            providerTurnId,
          }),
        );
        const unrelated = yield* Effect.exit(
          control.interruptAndAwaitTerminal({
            threadId,
            providerSessionId: oldSessionId,
            replacementProviderSessionId: unrelatedSessionId,
            providerThreadId,
            providerTurnId,
            interruptedAttemptId: attemptId,
          }),
        );
        return [ordinary, unrelated] as const;
      }).pipe(Effect.provide(layerControl));

      assert.isTrue(Exit.isFailure(ordinaryInterrupt));
      assert.isTrue(Exit.isFailure(unrelatedRestart));
      assert.isNull(yield* Ref.get(interruptedThread));

      yield* Effect.gen(function* () {
        const control = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
        yield* control.interruptAndAwaitTerminal({
          threadId,
          providerSessionId: oldSessionId,
          replacementProviderSessionId: replacementSessionId,
          providerThreadId,
          providerTurnId,
          interruptedAttemptId: attemptId,
        });
      }).pipe(Effect.provide(layerControl));

      const interrupted = yield* Ref.get(interruptedThread);
      assert.isNotNull(interrupted);
      assert.equal(interrupted?.providerSessionId, oldSessionId);
      assert.equal(interrupted?.id, providerThreadId);
      assert.equal(interrupted?.nativeThreadRef?.nativeId, "native-thread:restart-session");
    }),
);

it.effect.each(["live", "ended", "gone", "rebound", "unsupported", "no-native-thread"] as const)(
  "stops a background task through its recorded runtime: %s",
  (state) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:background-control");
      const providerSessionId = ProviderSessionId.make("session:background-control");
      const providerThread: OrchestrationV2ProviderThread = {
        id: ProviderThreadId.make("provider-thread:background-control"),
        driver,
        providerInstanceId,
        appThreadId: threadId,
        ownerNodeId: null,
        providerSessionId:
          state === "rebound" ? ProviderSessionId.make("replacement") : providerSessionId,
        nativeThreadRef:
          state === "no-native-thread"
            ? null
            : { driver, nativeId: "native-background", strength: "strong" },
        nativeConversationHeadRef: null,
        pendingBackgroundTasks: state === "ended" ? [] : [{ taskId: "shell", kind: "command" }],
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      };
      const projection = makeProjection({
        now,
        threadId,
        providerThread,
        providerTurnId: ProviderTurnId.make("turn:background-control"),
        attemptId: RunAttemptId.make("attempt:background-control"),
      });
      const stopped: Array<string> = [];
      const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
        instanceId: providerInstanceId,
        driver,
        providerSessionId,
        providerSession: {
          id: providerSessionId,
          driver,
          providerInstanceId,
          status: "running",
          cwd: "/workspace",
          model: modelSelection.model,
          capabilities: CodexProviderCapabilitiesV2,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
        events: Stream.empty,
        ensureThread: () => Effect.die("unused"),
        resumeThread: () => Effect.die("unused"),
        startTurn: () => Effect.die("unused"),
        steerTurn: () => Effect.die("unused"),
        respondToRuntimeRequest: () => Effect.die("unused"),
        readThreadSnapshot: () => Effect.die("unused"),
        rollbackThread: () => Effect.die("unused"),
        forkThread: () => Effect.die("unused"),
        ...(state === "unsupported"
          ? {}
          : {
              stopTask: ({ taskId }: { taskId: string }) =>
                Effect.sync(() => {
                  stopped.push(taskId);
                }),
            }),
        interruptTurn: () => Effect.die("Background work must not interrupt a Run"),
      };
      const dependencies = Layer.mergeAll(
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadRecords: () => Effect.succeed(projection),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          get: () => Effect.succeed(state === "gone" ? Option.none() : Option.some(runtime)),
        }),
        Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({}),
      );
      const result = yield* Effect.gen(function* () {
        const controls = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
        return yield* controls
          .stopBackgroundTask({
            threadId,
            providerSessionId,
            providerThreadId: providerThread.id,
            taskId: "shell",
            kind: "command",
          })
          .pipe(Effect.result);
      }).pipe(Effect.provide(ProviderTurnControlService.layer.pipe(Layer.provide(dependencies))));
      assert.equal(result._tag, state === "unsupported" ? "Failure" : "Success");
      assert.deepEqual(stopped, state === "live" ? ["shell"] : []);
    }),
);

it.effect.each(["stopping", "ended", "gone"] as const)(
  "tells what stopping a native subagent found and records an end that was missed: %s",
  (state) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:subagent-stop");
      const providerSessionId = ProviderSessionId.make("session:subagent-stop");
      const providerTurnId = ProviderTurnId.make("turn:subagent-stop");
      const providerThread: OrchestrationV2ProviderThread = {
        id: ProviderThreadId.make("provider-thread:subagent-stop"),
        driver,
        providerInstanceId,
        appThreadId: threadId,
        ownerNodeId: null,
        providerSessionId,
        nativeThreadRef: { driver, nativeId: "native-subagent-stop", strength: "strong" },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      };
      const projection = makeProjection({
        now,
        threadId,
        providerThread,
        providerTurnId,
        attemptId: RunAttemptId.make("attempt:subagent-stop"),
      });
      const missed = (nodeId: string): ProviderAdapter.ProviderAdapterV2Event => ({
        type: "node.updated",
        driver,
        node: {
          id: NodeId.make(nodeId),
          threadId,
          runId: null,
          parentNodeId: null,
          rootNodeId: NodeId.make(nodeId),
          kind: "subagent",
          status: "completed",
          countsForRun: false,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: now,
        },
      });
      const recorded: string[] = [];
      const dependencies = Layer.mergeAll(
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getProviderControlContext: () =>
            Effect.succeed({
              providerThread,
              // The reply that started the subagent has long ended.
              providerTurn: { ...projection.providerTurns[0]!, status: "completed" },
              attempt: undefined,
              message: undefined,
              run: undefined,
            }),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          get: () =>
            Effect.succeed(
              state === "gone"
                ? Option.none()
                : Option.some({
                    instanceId: providerInstanceId,
                    driver,
                    providerSessionId,
                    stopSubagent: () =>
                      Effect.succeed(
                        state === "stopping"
                          ? { type: "stopping" }
                          : {
                              type: "ended",
                              output: [
                                Effect.succeed({ events: [missed("coordinator")] }),
                                Effect.succeed({ events: [missed("member")] }),
                              ],
                            },
                      ),
                  } as Partial<ProviderAdapter.ProviderAdapterV2SessionRuntime> as ProviderAdapter.ProviderAdapterV2SessionRuntime),
            ),
        }),
        Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
          ingestNormalized: ({ event, recovered }) =>
            Effect.sync(() => {
              assert.isTrue(recovered);
              if (event.type === "node.updated") recorded.push(event.node.id);
              return [];
            }),
        }),
      );
      const found = yield* Effect.gen(function* () {
        const controls = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
        return yield* controls.stopSubagent({
          threadId,
          providerSessionId,
          providerThreadId: providerThread.id,
          providerTurnId,
          nativeTaskId: "workflow",
        });
      }).pipe(Effect.provide(ProviderTurnControlService.layer.pipe(Layer.provide(dependencies))));
      assert.equal(found, state === "stopping" ? "stopping" : "ended");
      assert.deepEqual(recorded, state === "ended" ? ["coordinator", "member"] : []);
    }),
);
