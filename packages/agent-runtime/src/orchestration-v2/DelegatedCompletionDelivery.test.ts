import { McpSchema } from "effect/ai";
import { McpTurnAdmission } from "@nodex/provider-core/server/ExecutionHost";
import {
  TASK_RESULT_DELIVERY_META,
  recordTaskResult,
  withTaskResultDelivery,
} from "../mcp/TaskResultDelivery.ts";
import { taskView } from "../mcp/toolkits/task/handlers.ts";
import { delegatedResultReceipts } from "./DelegatedResultReceipt.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import { deliverContextHandoffs } from "./ContextHandoffDelivery.ts";
import * as McpProviderSessions from "@nodex/provider-core/server/McpProviderSessions";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  CheckpointId,
  ContextHandoffId,
  ContextTransferId,
  RunAttemptId,
  ProviderTurnId,
  ProviderSessionId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ContextHandoff,
  EventId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2Run,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import type { ProviderInstance } from "@nodex/provider-core/server/driver";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { continueRestartedRun } from "./RestartContinuation.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  explainExecutedSql,
  HISTORICAL_RUN_COUNT,
  historyWideReads,
  seedUndecodableHistory,
} from "./testkit/HistoryPressure.ts";
import * as ProviderTurnStartServiceTestkit from "./ProviderTurnStartService.testkit.ts";
import type * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@nodex/provider-core/server/ProviderContinuationRequests";

const layerPlatformTest = NodeServices.layer;

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "nodex-orchestration-v2-delegated-completion-",
});

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const layerVcsDriverRegistryTest = VcsDriverRegistry.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provide(layerServerConfig),
  Layer.provide(layerPlatformTest),
);

const layerCheckpointStoreTest = CheckpointStore.layer.pipe(
  Layer.provide(layerVcsDriverRegistryTest),
);

const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by delegated completion tests"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const providerInstance = {
  instanceId: modelSelection.instanceId,
  driverKind: driver,
  continuationIdentity: {
    driverKind: driver,
    continuationKey: "codex:test",
  },
  displayName: "Codex test",
  enabled: true,
  // No supportedRuntimeModes: every runtime mode runs as stored.
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter,
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

const layerTestProviderInstanceRegistry = Layer.succeed(
  ProviderInstanceRegistry.ProviderInstanceRegistry,
  {
    getInstance: (instanceId) =>
      Effect.succeed(instanceId === providerInstance.instanceId ? providerInstance : undefined),
    listInstances: Effect.succeed([providerInstance]),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.never,
  },
);

const layerTest = Layer.mergeAll(RuntimeLayer.layer, RuntimeLayer.layerEventSink).pipe(
  Layer.provideMerge(RuntimeLayer.layerProjectService),
  Layer.provide(
    Layer.mock(WorkspacePaths.WorkspacePaths)({
      normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
    }),
  ),
  Layer.provide(ProviderTurnStartServiceTestkit.layer),
  Layer.provide(
    Layer.succeed(ProjectEnrichmentService.ProjectEnrichmentService, {
      peek: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      request: () => Effect.void,
      getAvailable: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      invalidate: () => Effect.void,
      subscribeChanges: Effect.never,
    }),
  ),
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provide(McpProviderSessions.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(layerCheckpointStoreTest),
  Layer.provide(layerServerConfig),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(layerTestProviderInstanceRegistry),
  Layer.provide(layerPlatformTest),
);

const seedParentWithTerminalTask = (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly runId: RunId;
  readonly rootNodeId: NodeId;
  readonly taskId: NodeId;
  readonly deliveryState: "delivered" | "claimed" | "acknowledged" | "disposed";
  readonly completionWake?: "always" | "settled_only";
  readonly deliveryTaskIds?: ReadonlyArray<NodeId>;
  readonly runOrdinal?: number;
  readonly now: DateTime.Utc;
}) =>
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const providerThreadId = ProviderThreadId.make(
      `provider-thread:${String(input.threadId).replace("thread:", "")}`,
    );

    yield* projects.create({
      commandId: CommandId.make(`command:seed-project:${input.threadId}`),
      projectId: input.projectId,
      title: "Delegated completion delivery",
      workspaceRoot: `/workspace/${input.projectId}`,
    });

    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`command:seed-create:${input.threadId}`),
      threadId: input.threadId,
      projectId: input.projectId,
      title: "Delegated completion delivery",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });

    yield* eventSink.write({
      commandId: CommandId.make(`command:seed-projection:${input.threadId}`),
      events: [
        {
          id: EventId.make(`event:seed-provider-thread:${input.threadId}`),
          type: "provider-thread.updated",
          threadId: input.threadId,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: modelSelection.instanceId,
            providerSessionId: null,
            appThreadId: input.threadId,
            ownerNodeId: input.rootNodeId,
            nativeThreadRef: {
              driver,
              nativeId: `native:${input.threadId}`,
              strength: "strong",
            },
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: input.runOrdinal ?? 1,
            lastRunOrdinal: input.runOrdinal ?? 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: input.now,
            updatedAt: input.now,
          },
        },
        {
          id: EventId.make(`event:seed-run:${input.threadId}`),
          type: "run.updated",
          threadId: input.threadId,
          runId: input.runId,
          nodeId: input.rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: input.runId,
            threadId: input.threadId,
            ordinal: input.runOrdinal ?? 1,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: MessageId.make(`message:seed-user:${input.threadId}`),
            rootNodeId: input.rootNodeId,
            activeAttemptId: null,
            status: "running",
            requestedAt: input.now,
            startedAt: input.now,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
            delegatedCompletion: {
              disposition: "open",
              nextGeneration: 2,
              delivery:
                input.deliveryTaskIds === undefined
                  ? null
                  : {
                      generation: 1,
                      messageId: MessageId.make(`message:delegated-delivery:${input.threadId}`),
                      taskIds: input.deliveryTaskIds,
                    },
            },
          },
        },
        {
          id: EventId.make(`event:seed-task:${input.threadId}`),
          type: "subagent.updated",
          threadId: input.threadId,
          runId: input.runId,
          nodeId: input.taskId,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: input.taskId,
            threadId: input.threadId,
            runId: input.runId,
            parentNodeId: input.rootNodeId,
            origin: "app_owned",
            createdBy: "agent",
            driver,
            providerInstanceId: modelSelection.instanceId,
            providerThreadId: null,
            childThreadId: null,
            nativeTaskRef: null,
            prompt: "Inspect the delivered ownership edge.",
            title: null,
            model: null,
            completionWake: input.completionWake ?? "settled_only",
            completionDelivery: {
              state: input.deliveryState,
              observedByRunId: input.deliveryState === "acknowledged" ? input.runId : null,
            },
            status: "completed",
            result: "child finished",
            startedAt: input.now,
            completedAt: input.now,
            updatedAt: input.now,
          },
        },
      ],
    });
  });

it.layer(layerTest)("delegated completion delivery repairs", (it) => {
  it.effect("acceptance batches pending siblings without acknowledging their results", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("mailbox-batch");
      const runId = RunId.make("mailbox-parent");
      const taskId = NodeId.make("mailbox-first");
      const messageId = MessageId.make(`message:delegated-delivery:${threadId}`);
      yield* seedParentWithTerminalTask({
        threadId,
        runId,
        projectId: ProjectId.make("mailbox-project"),
        rootNodeId: NodeId.make("mailbox-root"),
        taskId,
        deliveryState: "claimed",
        completionWake: "always",
        deliveryTaskIds: [taskId],
        now,
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const task = projection.subagents[0]!;
      const pendingIds = [NodeId.make("mailbox-second"), NodeId.make("mailbox-third")];
      yield* sink.write({
        events: [
          {
            id: EventId.make("mailbox-message"),
            type: "message.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: {
              id: messageId,
              threadId,
              runId,
              nodeId: task.parentNodeId,
              role: "user",
              text: "Background task finished",
              delivery: "accepted",
              attachments: [],
              streaming: false,
              createdBy: "agent",
              creationSource: "server",
              createdAt: now,
              updatedAt: now,
              delegatedCompletion: { parentRunId: runId, generation: 1, taskIds: [taskId] },
            },
          },
          ...pendingIds.map((id) => ({
            id: EventId.make(`event:${id}`),
            type: "subagent.updated" as const,
            threadId,
            runId,
            nodeId: id,
            occurredAt: now,
            payload: {
              ...task,
              id,
              completionDelivery: { state: "pending" as const, observedByRunId: null },
            },
          })),
        ],
      });
      yield* orchestrator.dispatch({
        type: "notification.delivery.accept",
        commandId: CommandId.make("accept-first"),
        threadId,
        messageId,
      });
      const accepted = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(
        accepted.subagents.find((row) => row.id === taskId)?.completionDelivery?.state,
        "delivered",
      );
      const cohort = accepted.runs.find((row) => row.id === runId)?.delegatedCompletion;
      assert.deepEqual(cohort?.delivery?.taskIds, pendingIds);
      assert.equal(cohort?.delivery?.generation, 2);
      for (const id of pendingIds) {
        assert.deepEqual(accepted.subagents.find((row) => row.id === id)?.completionDelivery, {
          state: "claimed",
          observedByRunId: null,
        });
      }
      yield* orchestrator.dispatch({
        type: "notification.delivery.accept",
        commandId: CommandId.make("repeat-old-acceptance"),
        threadId,
        messageId,
      });
      const duplicate = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(duplicate.runs.find((row) => row.id === runId)?.delegatedCompletion, cohort);
    }),
  );

  it.effect("acceptance batches a settled_only sibling once its spawning run ended", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("mailbox-mixed");
      const runId = RunId.make("mailbox-mixed-parent");
      const taskId = NodeId.make("mailbox-mixed-always");
      const siblingId = NodeId.make("mailbox-mixed-settled-only");
      const messageId = MessageId.make(`message:delegated-delivery:${threadId}`);
      yield* seedParentWithTerminalTask({
        threadId,
        runId,
        projectId: ProjectId.make("mailbox-mixed-project"),
        rootNodeId: NodeId.make("mailbox-mixed-root"),
        taskId,
        deliveryState: "claimed",
        completionWake: "always",
        deliveryTaskIds: [taskId],
        now,
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const task = projection.subagents[0]!;
      const spawningRun = projection.runs.find((row) => row.id === runId)!;
      // A restart cut the spawning run; its continuation is the live run now.
      yield* sink.write({
        events: [
          {
            ...runEvent({ threadId, runId, ordinal: 1, status: "cancelled", now }),
            payload: { ...spawningRun, status: "cancelled" as const, completedAt: now },
          },
          runEvent({
            threadId,
            runId: RunId.make("mailbox-mixed-continuation"),
            ordinal: 2,
            status: "running",
            now,
          }),
          {
            id: EventId.make("mailbox-mixed-message"),
            type: "message.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: {
              id: messageId,
              threadId,
              runId,
              nodeId: task.parentNodeId,
              role: "user",
              text: "Background task finished",
              delivery: "accepted",
              attachments: [],
              streaming: false,
              createdBy: "agent",
              creationSource: "server",
              createdAt: now,
              updatedAt: now,
              delegatedCompletion: { parentRunId: runId, generation: 1, taskIds: [taskId] },
            },
          },
          {
            id: EventId.make(`event:${siblingId}`),
            type: "subagent.updated" as const,
            threadId,
            runId,
            nodeId: siblingId,
            occurredAt: now,
            payload: {
              ...task,
              id: siblingId,
              completionWake: "settled_only" as const,
              completionDelivery: { state: "pending" as const, observedByRunId: null },
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "notification.delivery.accept",
        commandId: CommandId.make("accept-mixed"),
        threadId,
        messageId,
      });
      const accepted = yield* orchestrator.getThreadProjection(threadId);
      const cohort = accepted.runs.find((row) => row.id === runId)?.delegatedCompletion;
      assert.deepEqual(cohort?.delivery?.taskIds, [siblingId]);
      assert.equal(
        accepted.subagents.find((row) => row.id === siblingId)?.completionDelivery?.state,
        "claimed",
      );
    }),
  );

  it.effect.each([
    "queued-run.cancel-internal",
    "thread.stop",
    "thread.settle",
    "queue.resume",
  ] as const)("protects completion wakes from user cancellation while preserving %s", (action) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make(`thread:protected-wake:${action}`);
      const runId = RunId.make(`run:protected-wake:${action}`);
      const taskId = NodeId.make(`task:protected-wake:${action}`);
      const messageId = MessageId.make(`message:delegated-delivery:${threadId}`);
      yield* seedParentWithTerminalTask({
        threadId,
        projectId: ProjectId.make(`project:protected-wake:${action}`),
        runId,
        rootNodeId: NodeId.make(`root:protected-wake:${action}`),
        taskId,
        deliveryState: "claimed",
        deliveryTaskIds: [taskId],
        completionWake: "always",
        now,
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`wake:${action}`),
        threadId,
        messageId,
        text: "Task finished",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
        delegatedCompletion: { parentRunId: runId, generation: 1, taskIds: [taskId] },
      });
      const before = yield* orchestrator.getThreadProjection(threadId);
      const wake = before.runs.find((run) => run.userMessageId === messageId)!;
      assert.equal(wake.status, "queued");
      const rejected = yield* orchestrator
        .dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make(`reject-cancel:${action}`),
          threadId,
          runId: wake.id,
        })
        .pipe(Effect.result);
      assert.equal(rejected._tag, "Failure");
      const unchanged = yield* orchestrator.getThreadProjection(threadId);
      assert.deepEqual(unchanged.runs, before.runs);
      assert.deepEqual(unchanged.subagents, before.subagents);
      if (action === "thread.settle" || action === "queue.resume") {
        const parent = before.runs.find((run) => run.id === runId)!;
        yield* sink.write({
          events: [
            ...(action === "thread.settle"
              ? [
                  {
                    id: EventId.make("wake:held"),
                    type: "run.updated" as const,
                    threadId,
                    runId: wake.id,
                    occurredAt: now,
                    payload: { ...wake, queueHeld: true },
                  },
                ]
              : []),
            {
              id: EventId.make(`parent:finished:${action}`),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: now,
              payload: { ...parent, status: "completed", completedAt: now },
            },
          ],
        });
      }
      if (action === "queue.resume") {
        yield* orchestrator.dispatch({
          type: "queue.resume",
          threadId,
          commandId: CommandId.make("resume-hidden-wake"),
        });
        const resumed = yield* orchestrator.getThreadProjection(threadId);
        assert.include(
          ["starting", "running"],
          resumed.runs.find((run) => run.id === wake.id)?.status,
        );
        return;
      }
      yield* orchestrator.dispatch({
        type: action,
        commandId: CommandId.make(`dispose:${action}`),
        threadId,
        runId: wake.id,
      });
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(after.runs.find((run) => run.id === wake.id)?.status, "cancelled");
      assert.deepEqual(after.runs.find((run) => run.id === runId)?.delegatedCompletion, {
        disposition: action === "thread.stop" ? "stopped" : "disposed",
        nextGeneration: 2,
        delivery: null,
      });
      assert.equal(
        after.subagents.find((task) => task.id === taskId)?.completionDelivery?.state,
        "disposed",
      );
    }),
  );

  it.effect("builds completion text and metadata from the same live cohort", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:delegated-delivery-live-cohort");
      const projectId = ProjectId.make("project:delegated-delivery-live-cohort");
      const runId = RunId.make("run:delegated-delivery-live-cohort");
      const rootNodeId = NodeId.make("node:delegated-delivery-live-cohort-root");
      const firstTaskId = NodeId.make("node:delegated-delivery-live-cohort-first");
      const secondTaskId = NodeId.make("node:delegated-delivery-live-cohort-second");
      const messageId = MessageId.make(`message:delegated-delivery:${threadId}`);

      yield* seedParentWithTerminalTask({
        threadId,
        projectId,
        runId,
        rootNodeId,
        taskId: firstTaskId,
        deliveryState: "claimed",
        completionWake: "always",
        deliveryTaskIds: [firstTaskId, secondTaskId],
        now,
      });

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("command:delegated-delivery-live-cohort"),
        threadId,
        messageId,
        text: `Delegated task ${firstTaskId} reached a terminal state.`,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
        delegatedCompletion: {
          parentRunId: runId,
          generation: 1,
          taskIds: [firstTaskId],
        },
      });

      const projection = yield* orchestrator.getThreadProjection(threadId);
      const message = projection.messages.find((candidate) => candidate.id === messageId);
      assert.deepEqual(message?.delegatedCompletion?.taskIds, [firstTaskId, secondTaskId]);
      assert.include(message?.text ?? "", String(firstTaskId));
      assert.include(message?.text ?? "", String(secondTaskId));
      assert.include(message?.text ?? "", "task_status");
      assert.include(message?.text ?? "", "child finished");
      assert.deepEqual(message?.delegatedCompletion?.inlinedResults, [
        { taskId: firstTaskId, result: "child finished" },
      ]);
    }),
  );

  it.effect.each([
    { name: "single", results: ["first result"], inlined: [true] },
    { name: "multiple", results: ["first result", "second result"], inlined: [true, true] },
    {
      name: "UTF-8 overflow",
      results: ["界".repeat(6_000), "small result"],
      inlined: [false, true],
    },
    {
      name: "shared budget",
      results: ["a".repeat(10_000), "b".repeat(10_000)],
      inlined: [true, false],
    },
    { name: "missing result", results: [null, ""], inlined: [false, false] },
    {
      name: "exact fit",
      results: [
        "x".repeat(
          16_000 -
            Buffer.byteLength(
              "Delegated task inline-task:exact fit:0 (Inspect regression) [failed]:\n",
            ),
        ),
      ],
      inlined: [true],
    },
    {
      name: "one byte over",
      results: [
        "x".repeat(
          16_001 -
            Buffer.byteLength(
              "Delegated task inline-task:one byte over:0 (Inspect regression) [failed]:\n",
            ),
        ),
      ],
      inlined: [false],
    },
  ])("inlines complete current results with a shared byte budget: $name", (testCase) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make(`inline:${testCase.name}`);
      const runId = RunId.make(`inline-parent:${testCase.name}`);
      const taskIds = testCase.results.map((_, index) =>
        NodeId.make(`inline-task:${testCase.name}:${index}`),
      );
      const messageId = MessageId.make(`message:delegated-delivery:${threadId}`);
      yield* seedParentWithTerminalTask({
        threadId,
        runId,
        projectId: ProjectId.make(`inline:${testCase.name}`),
        rootNodeId: NodeId.make(`inline-root:${testCase.name}`),
        taskId: taskIds[0]!,
        deliveryState: "claimed",
        completionWake: "always",
        deliveryTaskIds: taskIds,
        now,
      });
      const task = (yield* orchestrator.getThreadProjection(threadId)).subagents[0]!;
      yield* sink.write({
        events: taskIds.map((id, index) => ({
          id: EventId.make(`inline-result:${id}`),
          type: "subagent.updated" as const,
          threadId,
          runId,
          nodeId: id,
          occurredAt: now,
          payload: {
            ...task,
            id,
            result: testCase.results[index]!,
            title: "Inspect regression",
            status: "failed" as const,
          },
        })),
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`inline-dispatch:${threadId}`),
        threadId,
        messageId,
        text: "Stale producer text",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
        delegatedCompletion: { parentRunId: runId, generation: 1, taskIds },
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const message = projection.messages.find((row) => row.id === messageId)!;
      const expectedCoverage = taskIds.flatMap((taskId, index) =>
        testCase.inlined[index] ? [{ taskId, result: testCase.results[index]! }] : [],
      );
      assert.deepEqual(message.delegatedCompletion?.inlinedResults, expectedCoverage);
      for (const [index, taskId] of taskIds.entries()) {
        assert.include(message.text, `Delegated task ${taskId} (Inspect regression) [failed]`);
        assert.equal(
          message.text.includes(`Use task_status with taskId ${taskId}`),
          !testCase.inlined[index],
        );
        if (testCase.inlined[index]) assert.include(message.text, testCase.results[index]!);
        assert.equal(
          projection.subagents.find((row) => row.id === taskId)?.completionDelivery?.state,
          "claimed",
        );
      }
      const wakeRun = projection.runs.find((row) => row.userMessageId === messageId)!;
      const attempt = projection.attempts.find((row) => row.id === wakeRun.activeAttemptId)!;
      const nativeId = projection.providerThreads.find(
        (row) => row.id === wakeRun.providerThreadId,
      )!.nativeThreadRef!.nativeId!;
      yield* sink.write({
        events: [
          {
            id: EventId.make(`inline-native-attempt:${threadId}`),
            type: "run-attempt.updated",
            threadId,
            runId: wakeRun.id,
            occurredAt: now,
            payload: { ...attempt, nativeThreadId: nativeId },
          },
          {
            id: EventId.make(`inline-accepted:${threadId}`),
            type: "message.delivery.updated",
            threadId,
            occurredAt: now,
            payload: { messageId, delivery: "accepted" },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "notification.delivery.accept",
        threadId,
        messageId,
        commandId: CommandId.make(`inline-accept:${threadId}`),
      });
      const admitted = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(admitted.messages.find((row) => row.id === messageId)?.delivery, "accepted");
      for (const taskId of taskIds) {
        assert.equal(
          admitted.subagents.find((row) => row.id === taskId)?.completionDelivery?.state,
          "claimed",
        );
      }
      yield* sink.writeWithEffects({
        commandId: reconcileCommandId(`inline-completed:${threadId}`),
        effects: [],
        events: [
          {
            id: EventId.make(`inline-completed:${threadId}`),
            type: "run.updated",
            threadId,
            runId: wakeRun.id,
            occurredAt: now,
            payload: { ...wakeRun, status: "completed", completedAt: now },
          },
        ],
      });
      yield* orchestrator.recoverDelegatedTasks;
      const accepted = yield* orchestrator.getThreadProjection(threadId);
      for (const [index, taskId] of taskIds.entries()) {
        assert.deepEqual(accepted.subagents.find((row) => row.id === taskId)?.completionDelivery, {
          state: testCase.inlined[index] ? "acknowledged" : "delivered",
          observedByRunId: testCase.inlined[index] ? wakeRun.id : null,
        });
      }
    }),
  );

  it.effect("retries the persisted result coverage and sends later siblings in a successor", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("retry-inline");
      const runId = RunId.make("retry-inline-parent");
      const taskId = NodeId.make("retry-inline-first");
      const siblingId = NodeId.make("retry-inline-sibling");
      const messageId = MessageId.make(`message:delegated-delivery:${threadId}`);
      yield* seedParentWithTerminalTask({
        threadId,
        runId,
        taskId,
        projectId: ProjectId.make("retry-inline"),
        rootNodeId: NodeId.make("retry-inline-root"),
        deliveryState: "claimed",
        completionWake: "always",
        deliveryTaskIds: [taskId],
        now,
      });
      const initial = yield* orchestrator.getThreadProjection(threadId);
      const task = initial.subagents[0]!;
      const parent = initial.runs[0]!;
      const text = `Delegated task ${taskId} [completed]:\noriginal result`;
      const ownership = {
        parentRunId: runId,
        generation: 1,
        taskIds: [taskId],
        inlinedResults: [{ taskId, result: "original result" }],
      };
      yield* sink.write({
        events: [
          {
            id: EventId.make("retry-inline-ended"),
            type: "run.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: { ...parent, status: "interrupted", completedAt: now },
          },
          {
            id: EventId.make("retry-inline-first-changed"),
            type: "subagent.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: { ...task, result: "changed current result" },
          },
          {
            id: EventId.make("retry-inline-sibling-finished"),
            type: "subagent.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: {
              ...task,
              id: siblingId,
              result: "sibling current result",
              completionDelivery: { state: "pending", observedByRunId: null },
            },
          },
          {
            id: EventId.make("retry-inline-steer"),
            type: "message.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: {
              id: messageId,
              threadId,
              runId,
              nodeId: parent.rootNodeId,
              role: "user",
              text,
              attachments: [],
              streaming: false,
              createdBy: "agent",
              creationSource: "server",
              createdAt: now,
              updatedAt: now,
              delivery: "unknown",
              delegatedCompletion: ownership,
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("retry-inline-dispatch"),
        threadId,
        messageId,
        text: "Producer must not replace the original result",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
        delegatedCompletion: ownership,
      });
      const retriedProjection = yield* orchestrator.getThreadProjection(threadId);
      const retried = retriedProjection.messages.find((row) => row.id === messageId)!;
      const wakeRun = retriedProjection.runs.find((row) => row.id === retried.runId)!;
      const attempt = retriedProjection.attempts.find((row) => row.id === wakeRun.activeAttemptId)!;
      const nativeId = retriedProjection.providerThreads.find(
        (row) => row.id === wakeRun.providerThreadId,
      )!.nativeThreadRef!.nativeId!;
      assert.equal(retried.text, text);
      assert.deepEqual(retried.delegatedCompletion, ownership);
      yield* sink.writeWithEffects({
        commandId: reconcileCommandId("retry-inline-delivery"),
        effects: [],
        events: [
          {
            id: EventId.make("retry-inline-completed"),
            type: "run.updated",
            threadId,
            runId: wakeRun.id,
            occurredAt: now,
            payload: { ...wakeRun, status: "completed", completedAt: now },
          },
          {
            id: EventId.make("retry-inline-native-accepted"),
            type: "message.updated",
            threadId,
            occurredAt: now,
            payload: { ...retried, delivery: "accepted" },
          },
          {
            id: EventId.make("retry-inline-native-attempt"),
            type: "run-attempt.updated",
            threadId,
            runId: wakeRun.id,
            occurredAt: now,
            payload: { ...attempt, nativeThreadId: nativeId },
          },
        ],
      });
      // Recovery settles completed delivery Runs after a restart, preserving the original coverage.
      yield* orchestrator.recoverDelegatedTasks;
      const accepted = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(
        accepted.subagents.find((row) => row.id === taskId)?.completionDelivery?.state,
        "delivered",
      );
      const successor = accepted.runs.find((row) => row.id === runId)!.delegatedCompletion!
        .delivery!;
      assert.equal(successor.generation, 2);
      assert.deepEqual(successor.taskIds, [siblingId]);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("retry-inline-successor"),
        threadId,
        messageId: successor.messageId,
        text: "",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
        delegatedCompletion: {
          parentRunId: runId,
          generation: successor.generation,
          taskIds: successor.taskIds,
        },
      });
      const successorMessage = (yield* orchestrator.getThreadProjection(threadId)).messages.find(
        (row) => row.id === successor.messageId,
      )!;
      assert.deepEqual(successorMessage.delegatedCompletion?.inlinedResults, [
        { taskId: siblingId, result: "sibling current result" },
      ]);
      assert.include(successorMessage.text, "sibling current result");
    }),
  );

  it.effect.each(["command", "system"] as const)(
    "preserves native Run completion while committing %s delivery state",
    (writer) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const sink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make(`delivery-race:${writer}`);
        const runId = RunId.make(`delivery-race:${writer}`);
        yield* seedParentWithTerminalTask({
          threadId,
          runId,
          projectId: ProjectId.make(`delivery-race:${writer}`),
          rootNodeId: NodeId.make(`delivery-race:${writer}`),
          taskId: NodeId.make(`delivery-race-task:${writer}`),
          deliveryState: "claimed",
          now,
        });
        const stale = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        const completed = {
          ...stale,
          status: "completed" as const,
          completedAt: now,
          checkpointId: CheckpointId.make(`delivery-race-checkpoint:${writer}`),
        };
        yield* sink.write({
          events: [
            {
              id: EventId.make(`delivery-race-completed:${writer}`),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: now,
              payload: completed,
            },
          ],
        });
        const cohort = { disposition: "open" as const, nextGeneration: 3, delivery: null };
        const events: OrchestrationV2DomainEvent[] = [
          {
            id: EventId.make(`delivery-race-stale:${writer}`),
            type: "run.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: { ...stale, delegatedCompletion: cohort },
          },
        ];
        const result =
          writer === "command"
            ? (yield* sink.commitCommand({
                commandId: CommandId.make(`delivery-race:${writer}`),
                threadId,
                commandType: "notification.delivery.accept",
                acceptedAt: now,
                events,
                effects: [],
                updateDelegatedCompletionOnlyRunId: runId,
              })).storedEvents
            : yield* sink.writeWithEffects({
                events,
                effects: [],
                updateDelegatedCompletionOnlyRunId: runId,
              });
        const stored = result[0]!.event;
        assert.equal(stored.type, "run.updated");
        if (stored.type !== "run.updated") return;
        assert.deepEqual(stored.payload, { ...completed, delegatedCompletion: cohort });
        const current = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (row) => row.id === runId,
        )!;
        assert.deepEqual(current, stored.payload);
      }),
  );

  it.effect("does not re-offer when wake-policy upgrades after delivered ownership settled", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:delegated-delivery-a1");
      const projectId = ProjectId.make("project:delegated-delivery-a1");
      const runId = RunId.make("run:delegated-delivery-a1");
      const rootNodeId = NodeId.make("node:delegated-delivery-a1-root");
      const taskId = NodeId.make("node:delegated-delivery-a1-task");

      yield* seedParentWithTerminalTask({
        threadId,
        projectId,
        runId,
        rootNodeId,
        taskId,
        deliveryState: "delivered",
        completionWake: "settled_only",
        now,
      });

      const upgrade = yield* orchestrator.dispatch({
        type: "delegated_task.wake-policy",
        commandId: CommandId.make("command:delegated-delivery-a1:wake-policy"),
        parentThreadId: threadId,
        taskId,
        completionWake: "always",
      });

      const projection = yield* orchestrator.getThreadProjection(threadId);
      const task = projection.subagents.find((candidate) => candidate.id === taskId);
      const parentRun = projection.runs.find((candidate) => candidate.id === runId);

      assert.equal(task?.completionWake, "always");
      assert.deepEqual(task?.completionDelivery, {
        state: "delivered",
        observedByRunId: null,
      });
      assert.deepEqual(parentRun?.delegatedCompletion, {
        disposition: "open",
        nextGeneration: 2,
        delivery: null,
      });
      assert.isFalse(
        upgrade.storedEvents.some(
          (stored) =>
            stored.event.type === "subagent.updated" &&
            stored.event.payload.id === taskId &&
            stored.event.payload.completionDelivery?.state === "claimed",
        ),
      );
      assert.isFalse(
        upgrade.storedEvents.some(
          (stored) =>
            stored.event.type === "run.updated" &&
            stored.event.payload.id === runId &&
            stored.event.payload.delegatedCompletion?.delivery !== null &&
            stored.event.payload.delegatedCompletion?.delivery !== undefined,
        ),
      );
    }),
  );

  it.effect(
    "treats repeated acknowledge and dispose with distinct command IDs as successful no-ops",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread:delegated-delivery-a2");
        const projectId = ProjectId.make("project:delegated-delivery-a2");
        const runId = RunId.make("run:delegated-delivery-a2");
        const rootNodeId = NodeId.make("node:delegated-delivery-a2-root");
        const taskId = NodeId.make("node:delegated-delivery-a2-task");

        yield* seedParentWithTerminalTask({
          threadId,
          projectId,
          runId,
          rootNodeId,
          taskId,
          deliveryState: "delivered",
          completionWake: "always",
          now,
        });

        // Distinct command IDs mirror task_status vs thread_read racing after
        // their shared read preflight saw delivered ownership.
        const firstAck = yield* orchestrator.dispatch({
          type: "delegated_task.completion-delivery.acknowledge",
          commandId: CommandId.make("command:delegated-delivery-a2:ack-task-status"),
          parentThreadId: threadId,
          taskId,
          observedByRunId: runId,
        });
        const secondAck = yield* orchestrator.dispatch({
          type: "delegated_task.completion-delivery.acknowledge",
          commandId: CommandId.make("command:delegated-delivery-a2:ack-thread-read"),
          parentThreadId: threadId,
          taskId,
          observedByRunId: runId,
        });

        const firstAckTask = firstAck.storedEvents.find(
          (stored) =>
            stored.event.type === "subagent.updated" && stored.event.payload.id === taskId,
        );
        const secondAckTask = secondAck.storedEvents.find(
          (stored) =>
            stored.event.type === "subagent.updated" && stored.event.payload.id === taskId,
        );
        assert.isDefined(firstAckTask);
        assert.isDefined(secondAckTask);
        if (
          firstAckTask?.event.type !== "subagent.updated" ||
          secondAckTask?.event.type !== "subagent.updated"
        ) {
          return yield* Effect.die(new Error("Acknowledge events missing."));
        }
        assert.equal(firstAckTask.event.payload.completionDelivery?.state, "acknowledged");
        assert.equal(secondAckTask.event.payload.completionDelivery?.state, "acknowledged");
        // Idempotent replay keeps the first observation's ownership and timestamp.
        assert.deepEqual(
          secondAckTask.event.payload.completionDelivery,
          firstAckTask.event.payload.completionDelivery,
        );
        assert.deepEqual(
          secondAckTask.event.payload.updatedAt,
          firstAckTask.event.payload.updatedAt,
        );
        assert.equal(secondAck.storedEvents.length, 1);

        const afterAck = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(
          afterAck.subagents.find((candidate) => candidate.id === taskId)?.completionDelivery,
          {
            state: "acknowledged",
            observedByRunId: runId,
          },
        );

        const firstDispose = yield* orchestrator.dispatch({
          type: "delegated_task.completion-delivery.dispose",
          commandId: CommandId.make("command:delegated-delivery-a2:dispose-task-status"),
          parentThreadId: threadId,
          taskId,
        });
        const secondDispose = yield* orchestrator.dispatch({
          type: "delegated_task.completion-delivery.dispose",
          commandId: CommandId.make("command:delegated-delivery-a2:dispose-thread-read"),
          parentThreadId: threadId,
          taskId,
        });

        const firstDisposeTask = firstDispose.storedEvents.find(
          (stored) =>
            stored.event.type === "subagent.updated" && stored.event.payload.id === taskId,
        );
        const secondDisposeTask = secondDispose.storedEvents.find(
          (stored) =>
            stored.event.type === "subagent.updated" && stored.event.payload.id === taskId,
        );
        assert.isDefined(firstDisposeTask);
        assert.isDefined(secondDisposeTask);
        if (
          firstDisposeTask?.event.type !== "subagent.updated" ||
          secondDisposeTask?.event.type !== "subagent.updated"
        ) {
          return yield* Effect.die(new Error("Dispose events missing."));
        }
        assert.equal(firstDisposeTask.event.payload.completionDelivery?.state, "disposed");
        assert.equal(secondDisposeTask.event.payload.completionDelivery?.state, "disposed");
        assert.deepEqual(
          secondDisposeTask.event.payload.completionDelivery,
          firstDisposeTask.event.payload.completionDelivery,
        );
        assert.equal(secondDispose.storedEvents.length, 1);

        const afterDispose = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(
          afterDispose.subagents.find((candidate) => candidate.id === taskId)?.completionDelivery,
          {
            state: "disposed",
            observedByRunId: null,
          },
        );

        const acknowledgeAfterDispose = yield* orchestrator.dispatch({
          type: "delegated_task.completion-delivery.acknowledge",
          commandId: CommandId.make("command:delegated-delivery-a2:ack-after-dispose"),
          parentThreadId: threadId,
          taskId,
          observedByRunId: runId,
        });
        const acknowledgedTask = acknowledgeAfterDispose.storedEvents.find(
          (stored) => stored.event.type === "subagent.updated",
        );
        if (acknowledgedTask?.event.type !== "subagent.updated") {
          return yield* Effect.die(new Error("Acknowledge-after-dispose event missing."));
        }
        assert.deepEqual(acknowledgedTask.event.payload.completionDelivery, {
          state: "disposed",
          observedByRunId: null,
        });
        assert.equal(acknowledgeAfterDispose.storedEvents.length, 1);

        const afterStaleAcknowledge = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(
          afterStaleAcknowledge.subagents.find((candidate) => candidate.id === taskId)
            ?.completionDelivery,
          {
            state: "disposed",
            observedByRunId: null,
          },
        );
      }),
  );
});

// Runtime reconciliation writes restart cancellations under this command
// prefix, which the live terminal-run listener skips.
const reconcileCommandId = (name: string) => CommandId.make(`command:runtime-reconcile:${name}`);

const parentProviderThreadId = (threadId: ThreadId) =>
  ProviderThreadId.make(`provider-thread:${String(threadId).replace("thread:", "")}`);

const runEvent = (input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly ordinal: number;
  readonly status: OrchestrationV2Run["status"];
  readonly now: DateTime.Utc;
  readonly providerThreadId?: ProviderThreadId;
  readonly userMessageId?: MessageId;
  readonly delegatedCompletion?: OrchestrationV2Run["delegatedCompletion"];
}) => ({
  id: EventId.make(`event:${input.runId}:${input.status}`),
  type: "run.updated" as const,
  threadId: input.threadId,
  runId: input.runId,
  providerInstanceId: modelSelection.instanceId,
  occurredAt: input.now,
  payload: {
    id: input.runId,
    threadId: input.threadId,
    ordinal: input.ordinal,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    providerThreadId: input.providerThreadId ?? null,
    userMessageId: input.userMessageId ?? MessageId.make(`message:${input.runId}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: input.status,
    requestedAt: input.now,
    startedAt: input.now,
    completedAt: input.status === "running" ? null : input.now,
    checkpointId: null,
    contextHandoffId: null,
    ...(input.delegatedCompletion === undefined
      ? {}
      : { delegatedCompletion: input.delegatedCompletion }),
  },
});

/** A running app-owned task whose child thread's first run the restart cancelled. */
const seedRestartCancelledChild = (input: {
  readonly parentThreadId: ThreadId;
  readonly projectId: ProjectId;
  readonly parentRunId: RunId;
  readonly rootNodeId: NodeId;
  readonly name: string;
  readonly completionWake: "always" | "settled_only";
  readonly continuationPending: boolean;
  /** "completed" seeds a settled turn whose background work the restart cancelled. */
  readonly runStatus?: "cancelled" | "completed" | "running";
  readonly now: DateTime.Utc;
}) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const taskId = NodeId.make(`node:${input.name}`);
    const childThreadId = ThreadId.make(`thread:${input.name}`);
    const childRunId = RunId.make(`run:${input.name}:1`);
    yield* eventSink.write({
      commandId: CommandId.make(`command:seed-child:${input.name}`),
      events: [
        {
          id: EventId.make(`event:${input.name}:thread`),
          type: "thread.created",
          threadId: childThreadId,
          occurredAt: input.now,
          payload: {
            createdBy: "agent",
            creationSource: "server",
            id: childThreadId,
            projectId: input.projectId,
            title: input.name,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: {
              parentThreadId: input.parentThreadId,
              relationshipToParent: "subagent",
              rootThreadId: input.parentThreadId,
            },
            forkedFrom: { type: "node", nodeId: taskId },
            createdAt: input.now,
            updatedAt: input.now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        },
        {
          id: EventId.make(`event:${input.name}:task`),
          type: "subagent.updated",
          threadId: input.parentThreadId,
          runId: input.parentRunId,
          nodeId: taskId,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: taskId,
            threadId: input.parentThreadId,
            runId: input.parentRunId,
            parentNodeId: input.rootNodeId,
            origin: "app_owned",
            createdBy: "agent",
            driver,
            providerInstanceId: modelSelection.instanceId,
            providerThreadId: null,
            childThreadId,
            nativeTaskRef: null,
            prompt: `Run ${input.name}.`,
            title: null,
            model: null,
            completionWake: input.completionWake,
            status: "running",
            result: null,
            startedAt: input.now,
            completedAt: null,
            updatedAt: input.now,
          },
        },
      ],
    });
    yield* eventSink.writeWithEffects({
      commandId: reconcileCommandId(input.name),
      events: [
        runEvent({
          threadId: childThreadId,
          runId: childRunId,
          ordinal: 1,
          status: input.runStatus ?? "cancelled",
          now: input.now,
        }),
      ],
      effects: input.continuationPending
        ? [
            {
              id: `effect:restart-continuation:${childRunId}`,
              commandId: reconcileCommandId(input.name),
              threadId: childThreadId,
              request: { type: "provider-runtime.continue", sourceRunId: childRunId },
            },
          ]
        : [],
    });
    return { taskId, childThreadId, childRunId };
  });

const layerBackgroundTaskTest = Layer.mergeAll(
  layerTest,
  ProviderContinuationRequests.layer,
  ProjectionStore.layer,
).pipe(Layer.provide(SqlitePersistence.layerMemory));

it.layer(layerBackgroundTaskTest)("background work in delegated children", (it) => {
  it.effect.each(["live", "recovery"] as const)(
    "settles a child that leaves background work via %s delivery",
    (path) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const sink = yield* EventSink.EventSinkV2;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        const now = yield* DateTime.now;
        const parentThreadId = ThreadId.make(`thread:background-parent-${path}`);
        const projectId = ProjectId.make(`project:background-parent-${path}`);
        const parentRunId = RunId.make(`run:background-parent-${path}`);
        const rootNodeId = NodeId.make(`node:background-parent-${path}`);
        const seedTaskId = NodeId.make(`node:background-parent-seed-${path}`);
        yield* seedParentWithTerminalTask({
          threadId: parentThreadId,
          projectId,
          runId: parentRunId,
          rootNodeId,
          taskId: seedTaskId,
          deliveryState: "acknowledged",
          now,
        });
        const { childThreadId, taskId, childRunId } = yield* seedRestartCancelledChild({
          parentThreadId,
          projectId,
          parentRunId,
          rootNodeId,
          name: `background-child-${path}`,
          completionWake: "always",
          continuationPending: false,
          runStatus: "running",
          now,
        });
        const parent = yield* orchestrator.getThreadProjection(parentThreadId);
        const seedTask = parent.subagents.find((task) => task.id === seedTaskId)!;
        const providerThreadId = parentProviderThreadId(childThreadId);
        const server = "pnpm --dir web exec vite --port 5182";
        const childRun = runEvent({
          threadId: childThreadId,
          runId: childRunId,
          ordinal: 1,
          status: "running",
          now,
          providerThreadId,
        });
        yield* sink.write({
          events: [
            { ...childRun, id: EventId.make(`event:background-child-run-provider-${path}`) },
            {
              type: "provider-thread.updated",
              id: EventId.make(`event:background-child-roster-${path}`),
              threadId: childThreadId,
              occurredAt: now,
              payload: {
                ...parent.providerThreads[0]!,
                id: providerThreadId,
                appThreadId: childThreadId,
                ownerNodeId: null,
                nativeThreadRef: { driver, nativeId: "background-child", strength: "strong" },
                pendingBackgroundTasks: [
                  { kind: "command", taskId: "vite", command: server, startedAt: now },
                  { kind: "subagent", taskId: "native-review", description: "Native review" },
                ],
              },
            },
            {
              type: "subagent.updated",
              id: EventId.make(`event:background-native-subagent-${path}`),
              threadId: childThreadId,
              runId: childRunId,
              occurredAt: now,
              payload: {
                ...seedTask,
                id: NodeId.make(`node:background-native-subagent-${path}`),
                runId: childRunId,
                threadId: childThreadId,
                origin: "provider_native",
                childThreadId: null,
                status: "running",
                result: null,
                completedAt: null,
              },
            },
          ],
        });

        const finish = (run: OrchestrationV2Run, reply: string, commandId: CommandId) =>
          sink.write({
            commandId,
            events: [
              {
                type: "message.updated",
                id: EventId.make(`event:background-reply:${run.id}`),
                threadId: childThreadId,
                runId: run.id,
                occurredAt: now,
                payload: {
                  id: MessageId.make(`message:background-reply:${run.id}`),
                  threadId: childThreadId,
                  runId: run.id,
                  nodeId: null,
                  role: "assistant",
                  text: reply,
                  attachments: [],
                  streaming: false,
                  createdBy: "agent",
                  creationSource: "server",
                  createdAt: now,
                  updatedAt: now,
                },
              },
              {
                type: "run.updated",
                id: EventId.make(`event:background-completed:${run.id}`),
                threadId: childThreadId,
                runId: run.id,
                occurredAt: now,
                payload: { ...run, status: "completed", startedAt: now, completedAt: now },
              },
            ],
          });
        const deliverWake = (expectedTaskId: NodeId) =>
          Effect.gen(function* () {
            const request = yield* requests.take;
            assert.equal(request.threadId, parentThreadId);
            const wake = request.delegatedCompletion!;
            assert.equal(wake.parentRunId, parentRunId);
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`command:deliver-${wake.messageId}`),
              threadId: parentThreadId,
              messageId: wake.messageId,
              text: "",
              attachments: [],
              createdBy: "agent",
              creationSource: "server",
              dispatchMode: { type: "queue_after_active" },
              delegatedCompletion: { ...wake, taskIds: [expectedTaskId] },
            });
            const message = (yield* orchestrator.getThreadProjection(parentThreadId)).messages.find(
              (row) => row.id === wake.messageId,
            );
            assert.deepEqual(message?.delegatedCompletion?.taskIds, [expectedTaskId]);
            return message!;
          });

        const followupMessageId = MessageId.make("message:background-command-finished");
        if (path === "live") {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("command:background-command-finished"),
            threadId: childThreadId,
            messageId: followupMessageId,
            text: "The build finished.",
            attachments: [],
            createdBy: "agent",
            creationSource: "provider",
            dispatchMode: { type: "queue_after_active" },
            notification: {
              source: { kind: "command" },
              outcome: "completed",
              summary: "Build completed",
              detail: "The build exited successfully.",
            },
          });
          const queued = (yield* orchestrator.getThreadProjection(childThreadId)).runs.find(
            (run) => run.userMessageId === followupMessageId,
          )!;
          assert.equal(queued.status, "queued");
          assert.isDefined(queued.delegatedTaskId);
          const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
            (row) => row.id === queued.delegatedTaskId,
          );
          assert.equal(task?.runId, parentRunId);
          assert.equal(task?.title, "background-child-live");
          assert.equal(task?.prompt, "Build completed\nThe build exited successfully.");
        }

        const afterSequence = yield* sink.latestSequence();
        const reply = "The development server is ready.";
        yield* finish(
          childRun.payload,
          reply,
          path === "recovery"
            ? reconcileCommandId("background-child-completed")
            : CommandId.make("command:background-child-completed"),
        );
        if (path === "recovery") {
          const before = yield* orchestrator.getThreadProjection(parentThreadId);
          assert.equal(before.subagents.find((task) => task.id === taskId)?.status, "running");
          yield* orchestrator.recoverDelegatedTasks;
        }
        const delivery = yield* deliverWake(taskId);
        assert.include(delivery.text, reply);
        assert.include(
          delivery.text,
          `Still running: ${server} (started ${DateTime.formatIso(now)})`,
        );
        assert.include(delivery.text, "Still running: Native review");
        assert.deepEqual(delivery.delegatedCompletion?.inlinedResults, [{ taskId, result: reply }]);
        const getOriginal = orchestrator
          .getThreadProjection(parentThreadId)
          .pipe(
            Effect.map((projection) => projection.subagents.find((task) => task.id === taskId)!),
          );
        const original = yield* getOriginal;
        assert.equal(original.status, "completed");
        assert.equal(original.result, reply);
        assert.deepEqual(original.backgroundWork, [
          { name: server, startedAt: DateTime.formatIso(now) },
          { name: "Native review", startedAt: null },
        ]);
        const { terminal } = yield* store.getThreadSubagentOverview({
          threadId: parentThreadId,
          taskId,
        });
        if (path === "recovery") {
          assert.equal(terminal.items[0]?.status, "completed");
          const shell = yield* orchestrator.getThreadShell(childThreadId);
          assert.isTrue(shell?.pendingBackgroundTasks?.some((item) => item.taskId === "vite"));
          return;
        }

        yield* orchestrator.dispatch({
          type: "delegated_task.completion-delivery.acknowledge",
          commandId: CommandId.make("command:acknowledge-background-original"),
          parentThreadId,
          taskId,
          observedByRunId: parentRunId,
        });
        const acknowledged = yield* getOriginal;
        yield* sink
          .stream({ afterSequence, threadId: childThreadId, eventType: "run.updated" })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.payload.userMessageId === followupMessageId &&
                event.payload.status === "starting",
            ),
            Stream.runHead,
          );
        const followup = (yield* orchestrator.getThreadProjection(childThreadId)).runs.find(
          (run) => run.userMessageId === followupMessageId,
        )!;
        const followupTaskId = followup.delegatedTaskId!;
        assert.notEqual(followupTaskId, taskId);
        const laterReply = "The build succeeded.";
        yield* finish(
          followup,
          laterReply,
          CommandId.make("command:background-followup-completed"),
        );
        const secondDelivery = yield* deliverWake(followupTaskId);
        assert.notEqual(secondDelivery.id, delivery.id);
        assert.deepEqual(secondDelivery.delegatedCompletion?.inlinedResults, [
          { taskId: followupTaskId, result: laterReply },
        ]);
        assert.deepEqual(yield* getOriginal, acknowledged);
      }),
  );
});

it.layer(Layer.merge(layerTest, ProviderContinuationRequests.layer))(
  "subagent follow-ups",
  (it) => {
    const outcomes = [
      "completed",
      "failed",
      "interrupted",
      "restarted",
      "stopped",
      "overlapping",
      "late-source",
      "unknown-source",
    ] as const;
    it.effect.each(outcomes)(
      "delivers a %s follow-up independently of the original task",
      (outcome) =>
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          const now = yield* DateTime.now;
          const parentThreadId = ThreadId.make(`thread:followup-${outcome}`);
          const projectId = ProjectId.make(`project:followup-${outcome}`);
          const parentRunId = RunId.make(`run:followup-${outcome}`);
          const rootNodeId = NodeId.make(`node:followup-${outcome}`);
          yield* seedParentWithTerminalTask({
            threadId: parentThreadId,
            projectId,
            runId: parentRunId,
            rootNodeId,
            taskId: NodeId.make(`node:seed-${outcome}`),
            deliveryState: "acknowledged",
            now,
          });
          const child = yield* seedRestartCancelledChild({
            parentThreadId,
            projectId,
            parentRunId,
            rootNodeId,
            name: `followup-child-${outcome}`,
            completionWake: "always",
            continuationPending: false,
            runStatus: "completed",
            now,
          });
          yield* orchestrator.recoverDelegatedTasks;
          let firstWake = yield* requests.take;
          while (firstWake.threadId !== parentThreadId) firstWake = yield* requests.take;
          assert.equal(firstWake.delegatedCompletion?.parentRunId, parentRunId);
          yield* orchestrator.dispatch({
            type: "delegated_task.completion-delivery.acknowledge",
            commandId: CommandId.make(`command:followup-ack-${outcome}`),
            parentThreadId,
            taskId: child.taskId,
            observedByRunId: parentRunId,
          });
          const original = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
            (task) => task.id === child.taskId,
          )!;
          const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs.find(
            (run) => run.id === parentRunId,
          )!;
          yield* eventSink.write({
            commandId: reconcileCommandId(`followup-parent-finished-${outcome}`),
            events: [
              {
                id: EventId.make(`event:followup-parent-finished-${outcome}`),
                type: "run.updated",
                threadId: parentThreadId,
                runId: parentRunId,
                occurredAt: now,
                payload: { ...parentRun, status: "completed", completedAt: now },
              },
            ],
          });
          if (outcome === "late-source" || outcome === "unknown-source") {
            const runB = {
              ...parentRun,
              id: RunId.make(`run:foreground-B-${outcome}`),
              ordinal: parentRun.ordinal + 1,
              userMessageId: MessageId.make(`message:foreground-B-${outcome}`),
              rootNodeId: NodeId.make(`node:foreground-B-${outcome}`),
              status: "running" as const,
              activeAttemptId: null,
              startedAt: now,
              completedAt: null,
            };
            yield* eventSink.write({
              commandId: reconcileCommandId(`foreground-B-${outcome}`),
              events: [
                {
                  id: EventId.make(`event:foreground-B-${outcome}`),
                  type: "run.created",
                  threadId: parentThreadId,
                  runId: runB.id,
                  occurredAt: now,
                  payload: runB,
                },
              ],
            });
          }
          const terminalOutcome: OrchestrationV2Run["status"] =
            outcome === "failed"
              ? "failed"
              : outcome === "interrupted" || outcome === "stopped"
                ? "interrupted"
                : "completed";

          const messageId = MessageId.make(`message:followup-${outcome}`);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: outcome === "failed" ? "user" : "agent",
            creationSource: outcome === "failed" ? "web" : "mcp",
            commandId: CommandId.make(`command:followup-send-${outcome}`),
            threadId: child.childThreadId,
            senderThreadId: parentThreadId,
            senderRunId: outcome === "unknown-source" ? null : parentRunId,
            messageId,
            text: "Check the same work again.",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
          });
          const childProjection = yield* orchestrator.getThreadProjection(child.childThreadId);
          let run = childProjection.runs.find((row) => row.userMessageId === messageId)!;
          assert.isDefined(run.delegatedTaskId);
          assert.equal(
            (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
              (task) => task.id === run.delegatedTaskId,
            )?.runId,
            parentRunId,
          );
          const workingParent = yield* orchestrator.getShellSnapshot();
          const backgroundTask = workingParent.threads
            .find((thread) => thread.id === parentThreadId)
            ?.pendingBackgroundTasks?.find((task) => task.kind === "subagent");
          if (outcome !== "late-source" && outcome !== "unknown-source")
            assert.equal(backgroundTask?.childThreadId, child.childThreadId);
          if (outcome === "overlapping") {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "agent",
              creationSource: "mcp",
              commandId: CommandId.make("command:overlapping-followup"),
              threadId: child.childThreadId,
              senderThreadId: parentThreadId,
              messageId: MessageId.make("message:overlapping-followup"),
              text: "Keep working on another follow-up.",
              attachments: [],
              dispatchMode: { type: "queue_after_active" },
            });
          }
          if (outcome === "restarted") {
            const cut = { ...run, status: "cancelled" as const, startedAt: now, completedAt: now };
            yield* eventSink.writeWithEffects({
              commandId: reconcileCommandId("followup-restart-cut"),
              events: [
                {
                  id: EventId.make("event:followup-restart-cut"),
                  type: "run.updated",
                  threadId: child.childThreadId,
                  runId: run.id,
                  occurredAt: now,
                  payload: cut,
                },
              ],
              effects: [
                {
                  id: `effect:restart-continuation:${run.id}`,
                  commandId: reconcileCommandId("followup-restart-cut"),
                  threadId: child.childThreadId,
                  request: { type: "provider-runtime.continue", sourceRunId: run.id },
                },
              ],
            });
            yield* orchestrator.recoverDelegatedTasks;
            assert.isNull(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
                (task) => task.id === run.delegatedTaskId,
              )!.result,
            );
            const continuationMessageId = MessageId.make("message:followup-restart-continuation");
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "agent",
              creationSource: "server",
              commandId: CommandId.make("command:followup-restart-continuation"),
              threadId: child.childThreadId,
              restartContinuationOfRunId: run.id,
              messageId: continuationMessageId,
              text: "Continue where you left off.",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
            });
            const continuation = (yield* orchestrator.getThreadProjection(
              child.childThreadId,
            )).runs.find((row) => row.userMessageId === continuationMessageId)!;
            assert.equal(continuation.delegatedTaskId, run.delegatedTaskId);
            run = continuation;
          }
          if (outcome === "stopped") {
            yield* orchestrator.dispatch({
              type: "thread.stop",
              threadId: parentThreadId,
              commandId: CommandId.make(`command:followup-stop-${outcome}`),
            });
          }
          // Reconciliation skips the live terminal listener; recovery must finish this recorded task.
          yield* eventSink.write({
            commandId: reconcileCommandId(`followup-finish-${outcome}`),
            events: [
              {
                id: EventId.make(`event:followup-finish-${outcome}`),
                type: "run.updated",
                threadId: child.childThreadId,
                runId: run.id,
                occurredAt: now,
                payload: {
                  ...run,
                  status:
                    outcome === "stopped"
                      ? "interrupted"
                      : outcome === "restarted" || outcome === "overlapping"
                        ? "completed"
                        : terminalOutcome,
                  startedAt: now,
                  completedAt: now,
                },
              },
            ],
          });
          yield* orchestrator.recoverDelegatedTasks;
          const finished = yield* orchestrator.getThreadProjection(parentThreadId);
          assert.deepEqual(
            finished.subagents.find((task) => task.id === child.taskId),
            original,
          );
          const followup = finished.subagents.find((task) => task.id === run.delegatedTaskId)!;
          if (outcome === "overlapping") {
            const later = finished.subagents.find(
              (task) =>
                task.childThreadId === child.childThreadId &&
                task.id !== child.taskId &&
                task.id !== followup.id,
            )!;
            assert.equal(later.status, "pending");
            assert.isNull(later.result);
          }
          assert.equal(
            followup.status,
            outcome === "stopped"
              ? "interrupted"
              : outcome === "restarted" || outcome === "overlapping"
                ? "completed"
                : terminalOutcome,
          );
          assert.equal(
            followup.completionDelivery?.state,
            outcome === "stopped" ? "disposed" : "claimed",
          );
          if (outcome !== "stopped") {
            let wake = yield* requests.take;
            while (
              wake.threadId !== parentThreadId ||
              wake.delegatedCompletion?.messageId === firstWake.delegatedCompletion?.messageId
            ) {
              wake = yield* requests.take;
            }
            assert.equal(wake.delegatedCompletion?.parentRunId, parentRunId);
            assert.notEqual(
              wake.delegatedCompletion?.messageId,
              firstWake.delegatedCompletion?.messageId,
            );
          }
          assert.equal(
            finished.contextTransfers.filter(
              (transfer) =>
                transfer.type === "subagent_result" &&
                transfer.sourceThreadId === child.childThreadId,
            ).length,
            2,
          );
          // A result left out of a request for lack of room still names the task to read it from.
          assert.include(
            finished.contextHandoffs.find((handoff) => handoff.history !== undefined)?.history
              ?.coverage ?? "",
            followup.id,
          );
          yield* orchestrator.recoverDelegatedTasks;
          const recovered = yield* orchestrator.getThreadProjection(parentThreadId);
          assert.equal(recovered.contextTransfers.length, finished.contextTransfers.length);
          if (outcome === "completed") {
            const automaticMessageId = MessageId.make("message:followup-automatic-wake");
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "agent",
              creationSource: "server",
              commandId: CommandId.make("command:followup-automatic-wake"),
              threadId: child.childThreadId,
              messageId: automaticMessageId,
              text: "A monitor reported new output.",
              attachments: [],
              notification: {
                source: { kind: "monitor" },
                outcome: "updated",
                summary: "Monitor updated",
              },
              dispatchMode: { type: "queue_after_active" },
            });
            const automatic = (yield* orchestrator.getThreadProjection(
              child.childThreadId,
            )).runs.find((run) => run.userMessageId === automaticMessageId)!;
            assert.isUndefined(automatic.delegatedTaskId);
            yield* eventSink.write({
              commandId: reconcileCommandId("followup-automatic-finished"),
              events: [
                {
                  id: EventId.make("event:followup-automatic-finished"),
                  type: "run.updated",
                  threadId: child.childThreadId,
                  runId: automatic.id,
                  occurredAt: now,
                  payload: { ...automatic, status: "completed", startedAt: now, completedAt: now },
                },
              ],
            });
            yield* orchestrator.recoverDelegatedTasks;
            const afterAutomatic = yield* orchestrator.getThreadProjection(parentThreadId);
            assert.deepEqual(afterAutomatic.subagents, recovered.subagents);
            assert.equal(afterAutomatic.contextTransfers.length, recovered.contextTransfers.length);
            const control = yield* seedRestartCancelledChild({
              parentThreadId,
              projectId,
              parentRunId,
              rootNodeId,
              name: "followup-control-child",
              completionWake: "always",
              continuationPending: false,
              runStatus: "completed",
              now,
            });
            yield* orchestrator.recoverDelegatedTasks;
            const afterControl = yield* orchestrator.getThreadProjection(parentThreadId);
            assert.equal(
              afterControl.subagents.find((task) => task.id === control.taskId)?.completionDelivery
                ?.state,
              "claimed",
            );
            assert.equal(
              afterControl.contextTransfers.filter(
                (transfer) =>
                  transfer.type === "subagent_result" &&
                  transfer.sourceThreadId === control.childThreadId,
              ).length,
              1,
            );
          }
        }),
    );
  },
);

it.layer(layerTest)("delegated tasks across a server restart", (it) => {
  it.effect("holds a restart-cancelled child for its continuation's result", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:restart-parent");
      const projectId = ProjectId.make("project:restart-parent");
      const runId = RunId.make("run:restart-parent");
      const rootNodeId = NodeId.make("node:restart-parent-root");
      yield* seedParentWithTerminalTask({
        threadId,
        projectId,
        runId,
        rootNodeId,
        taskId: NodeId.make("node:restart-parent-settled"),
        deliveryState: "delivered",
        now,
      });
      const child = (
        name: string,
        continuationPending: boolean,
        runStatus?: "cancelled" | "completed",
      ) =>
        seedRestartCancelledChild({
          parentThreadId: threadId,
          projectId,
          parentRunId: runId,
          rootNodeId,
          name,
          completionWake: "always",
          continuationPending,
          ...(runStatus === undefined ? {} : { runStatus }),
          now,
        });
      const resumed = yield* child("restart-resumed-child", true);
      const stopped = yield* child("restart-stopped-child", false);
      // Settled with only background work left: its interim reply is not the result.
      const backgrounded = yield* child("restart-backgrounded-child", true, "completed");
      // A second restart cut the first continuation before it started.
      const recut = yield* child("restart-recut-child", false);
      const recutContinuationId = RunId.make("run:restart-recut-child:2");
      const recutCommandId = CommandId.make("command:restart-recut-child:reconcile");
      const recutRun = runEvent({
        threadId: recut.childThreadId,
        runId: recutContinuationId,
        ordinal: 2,
        status: "cancelled",
        now,
      });
      yield* eventSink.writeWithEffects({
        commandId: recutCommandId,
        events: [
          {
            ...recutRun,
            payload: {
              ...recutRun.payload,
              startedAt: null,
              restartContinuationOfRunId: recut.childRunId,
            },
          },
        ],
        effects: [
          {
            id: `effect:restart-continuation:${recutContinuationId}`,
            commandId: recutCommandId,
            threadId: recut.childThreadId,
            request: { type: "provider-runtime.continue", sourceRunId: recutContinuationId },
          },
        ],
      });

      yield* orchestrator.recoverDelegatedTasks;

      const recovered = yield* orchestrator.getThreadProjection(threadId);
      const task = (id: NodeId) => recovered.subagents.find((row) => row.id === id);
      assert.equal(task(stopped.taskId)?.status, "cancelled");
      assert.equal(task(stopped.taskId)?.completionDelivery?.state, "claimed");
      assert.equal(task(resumed.taskId)?.status, "running");
      assert.isNull(task(resumed.taskId)?.result ?? null);
      assert.equal(task(backgrounded.taskId)?.status, "running");
      assert.isNull(task(backgrounded.taskId)?.result ?? null);
      assert.equal(task(recut.taskId)?.status, "running");
      assert.isUndefined(
        yield* orchestrator.getDelegatedTaskResultRun(recut.childThreadId, recut.taskId),
      );
      assert.isUndefined(
        yield* orchestrator.getDelegatedTaskResultRun(resumed.childThreadId, resumed.taskId),
      );
      assert.isDefined(
        yield* orchestrator.getDelegatedTaskResultRun(stopped.childThreadId, stopped.taskId),
      );
      // A replayed first continuation settling must not release the second one's hold.
      yield* orchestrator.recoverDelegatedTask(recut.childThreadId, recut.childRunId);
      const replayed = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(replayed.subagents.find((row) => row.id === recut.taskId)?.status, "running");
      // A newer turn does not reopen the stopped task's result.
      yield* eventSink.write({
        commandId: CommandId.make("command:restart-stopped-child:resumed"),
        events: [
          runEvent({
            threadId: stopped.childThreadId,
            runId: RunId.make("run:restart-stopped-child:2"),
            ordinal: 2,
            status: "running",
            now,
          }),
        ],
      });
      assert.isDefined(
        yield* orchestrator.getDelegatedTaskResultRun(stopped.childThreadId, stopped.taskId),
      );
      assert.isFalse(
        recovered.contextTransfers.some(
          (transfer) => transfer.sourceThreadId === resumed.childThreadId,
        ),
      );

      // The continuation's own run finishing settles the task with its result.
      const afterSequence = yield* eventSink.latestSequence();
      const continuationRunId = RunId.make("run:restart-resumed-child:2");
      const resumedRun = runEvent({
        threadId: resumed.childThreadId,
        runId: continuationRunId,
        ordinal: 2,
        status: "completed",
        now,
      });
      yield* eventSink.write({
        commandId: CommandId.make("command:restart-resumed-child:completed"),
        events: [
          {
            id: EventId.make("event:restart-resumed-child:result"),
            type: "message.updated",
            threadId: resumed.childThreadId,
            runId: continuationRunId,
            occurredAt: now,
            payload: {
              id: MessageId.make("message:restart-resumed-child:result"),
              threadId: resumed.childThreadId,
              runId: continuationRunId,
              nodeId: null,
              role: "assistant",
              text: "Finished after the restart.",
              attachments: [],
              streaming: false,
              createdBy: "agent",
              creationSource: "server",
              createdAt: now,
              updatedAt: now,
            },
          },
          {
            ...resumedRun,
            payload: {
              ...resumedRun.payload,
              restartContinuationOfRunId: resumed.childRunId,
            },
          },
        ],
      });
      const settled = yield* eventSink
        .stream({ afterSequence, eventType: "subagent.updated" })
        .pipe(
          Stream.filter(
            (stored) =>
              stored.event.type === "subagent.updated" &&
              stored.event.payload.id === resumed.taskId,
          ),
          Stream.take(1),
          Stream.runHead,
        );
      assert.isTrue(settled._tag === "Some");
      const finished = yield* orchestrator.getThreadProjection(threadId);
      const finishedTask = finished.subagents.find((row) => row.id === resumed.taskId);
      assert.equal(finishedTask?.status, "completed");
      assert.equal(finishedTask?.result, "Finished after the restart.");
    }),
  );

  it.effect("settles a restart-cancelled child whose continuation declines to start", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:restart-declined-parent");
      const projectId = ProjectId.make("project:restart-declined-parent");
      const runId = RunId.make("run:restart-declined-parent");
      const rootNodeId = NodeId.make("node:restart-declined-parent-root");
      yield* seedParentWithTerminalTask({
        threadId,
        projectId,
        runId,
        rootNodeId,
        taskId: NodeId.make("node:restart-declined-parent-settled"),
        deliveryState: "delivered",
        now,
      });
      const child = yield* seedRestartCancelledChild({
        parentThreadId: threadId,
        projectId,
        parentRunId: runId,
        rootNodeId,
        name: "restart-declined-child",
        completionWake: "always",
        continuationPending: true,
        now,
      });
      yield* orchestrator.recoverDelegatedTasks;
      const held = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(held.subagents.find((row) => row.id === child.taskId)?.status, "running");

      yield* continueRestartedRun({
        threadId: child.childThreadId,
        sourceRunId: child.childRunId,
      }).pipe(
        Effect.provide(ServerSettings.layerTest({ continueThreadsAfterServerUpdate: false })),
      );

      const settled = yield* orchestrator.getThreadProjection(threadId);
      const task = settled.subagents.find((row) => row.id === child.taskId);
      assert.equal(task?.status, "cancelled");
      assert.equal(task?.completionDelivery?.state, "claimed");
    }),
  );

  // A running provider turn does not prove the provider consumed the delivery
  // (Claude marks the turn running before it reads the prompt), so a cut
  // delivery is offered again even when a continuation resumes that turn.
  it.effect("re-offers a cut delivery even when a continuation resumes its turn", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const seed = (name: string, continuationPending: boolean) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make(`thread:${name}`);
          const runId = RunId.make(`run:${name}`);
          const taskId = NodeId.make(`node:${name}-task`);
          const messageId = MessageId.make(`message:delegated-delivery:${threadId}`);
          const deliveryRunId = RunId.make(`run:${name}:delivery`);
          yield* seedParentWithTerminalTask({
            threadId,
            projectId: ProjectId.make(`project:${name}`),
            runId,
            rootNodeId: NodeId.make(`node:${name}-root`),
            taskId,
            deliveryState: "claimed",
            completionWake: "always",
            deliveryTaskIds: [taskId],
            now,
          });
          yield* eventSink.writeWithEffects({
            commandId: reconcileCommandId(name),
            events: [
              {
                id: EventId.make(`event:${name}:delivery-message`),
                type: "message.updated",
                threadId,
                runId: deliveryRunId,
                occurredAt: now,
                payload: {
                  id: messageId,
                  threadId,
                  runId: deliveryRunId,
                  nodeId: null,
                  role: "user",
                  text: `Delegated task ${taskId} reached a terminal state.`,
                  attachments: [],
                  streaming: false,
                  createdBy: "agent",
                  creationSource: "server",
                  createdAt: now,
                  updatedAt: now,
                  delegatedCompletion: { parentRunId: runId, generation: 1, taskIds: [taskId] },
                },
              },
              runEvent({
                threadId,
                runId: deliveryRunId,
                ordinal: 2,
                status: "cancelled",
                now,
                providerThreadId: parentProviderThreadId(threadId),
                userMessageId: messageId,
              }),
            ],
            effects: continuationPending
              ? [
                  {
                    id: `effect:restart-continuation:${deliveryRunId}`,
                    commandId: reconcileCommandId(name),
                    threadId,
                    request: { type: "provider-runtime.continue", sourceRunId: deliveryRunId },
                  },
                ]
              : [],
          });
          return { threadId, runId, taskId };
        });
      const cut = yield* seed("delivery-cut", false);
      const resumed = yield* seed("delivery-resumed", true);

      yield* orchestrator.recoverDelegatedTasks;

      for (const seeded of [cut, resumed]) {
        const projection = yield* orchestrator.getThreadProjection(seeded.threadId);
        assert.deepEqual(
          projection.subagents.find((row) => row.id === seeded.taskId)?.completionDelivery?.state,
          "claimed",
        );
        const delivery = projection.runs.find((row) => row.id === seeded.runId)?.delegatedCompletion
          ?.delivery;
        assert.equal(delivery?.generation, 2);
        assert.deepEqual(delivery?.taskIds, [seeded.taskId]);
      }
    }),
  );

  it.effect("settles a cancelled child whose held wakes wait behind it", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:held-wake-parent");
      const projectId = ProjectId.make("project:held-wake-parent");
      const runId = RunId.make("run:held-wake-parent");
      const rootNodeId = NodeId.make("node:held-wake-parent-root");
      yield* seedParentWithTerminalTask({
        threadId,
        projectId,
        runId,
        rootNodeId,
        taskId: NodeId.make("node:held-wake-parent-settled"),
        deliveryState: "delivered",
        now,
      });
      const child = yield* seedRestartCancelledChild({
        parentThreadId: threadId,
        projectId,
        parentRunId: runId,
        rootNodeId,
        name: "held-wake-child",
        completionWake: "always",
        continuationPending: false,
        now,
      });
      // Pull request watch wakes queued while the child ran; the restart held them.
      const held = runEvent({
        threadId: child.childThreadId,
        runId: RunId.make("run:held-wake-child:2"),
        ordinal: 2,
        status: "queued",
        now,
      });
      yield* eventSink.write({
        commandId: CommandId.make("command:held-wake-child:held"),
        events: [
          {
            ...held,
            payload: { ...held.payload, startedAt: null, completedAt: null, queueHeld: true },
          },
        ],
      });

      yield* orchestrator.recoverDelegatedTasks;

      const recovered = yield* orchestrator.getThreadProjection(threadId);
      const task = recovered.subagents.find((row) => row.id === child.taskId);
      assert.equal(task?.status, "cancelled");
      assert.isNotNull(task?.result ?? null);
      assert.isTrue(
        recovered.contextTransfers.some(
          (transfer) =>
            transfer.type === "subagent_result" && transfer.sourceThreadId === child.childThreadId,
        ),
      );
      assert.isDefined(
        yield* orchestrator.getDelegatedTaskResultRun(child.childThreadId, child.taskId),
      );
      // The held wake stays held for the user to resume or discard.
      const childProjection = yield* orchestrator.getThreadProjection(child.childThreadId);
      assert.deepEqual(
        childProjection.runs.map((run) => [run.status, run.queueHeld ?? false]),
        [
          ["cancelled", false],
          ["queued", true],
        ],
      );
    }),
  );

  it.effect("settles a child whose provider failure holds its queued wakes", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:failed-hold-parent");
      const projectId = ProjectId.make("project:failed-hold-parent");
      const runId = RunId.make("run:failed-hold-parent");
      const rootNodeId = NodeId.make("node:failed-hold-parent-root");
      yield* seedParentWithTerminalTask({
        threadId,
        projectId,
        runId,
        rootNodeId,
        taskId: NodeId.make("node:failed-hold-parent-settled"),
        deliveryState: "delivered",
        now,
      });
      const child = yield* seedRestartCancelledChild({
        parentThreadId: threadId,
        projectId,
        parentRunId: runId,
        rootNodeId,
        name: "failed-hold-child",
        completionWake: "always",
        continuationPending: false,
        now,
      });
      // The child is resumed, and a wake queues behind its running turn.
      const resumedRun = runEvent({
        threadId: child.childThreadId,
        runId: RunId.make("run:failed-hold-child:2"),
        ordinal: 2,
        status: "running",
        now,
      });
      const activeRun = {
        ...resumedRun,
        payload: { ...resumedRun.payload, restartContinuationOfRunId: child.childRunId },
      };
      const queued = runEvent({
        threadId: child.childThreadId,
        runId: RunId.make("run:failed-hold-child:3"),
        ordinal: 3,
        status: "queued",
        now,
      });
      yield* eventSink.write({
        commandId: CommandId.make("command:failed-hold-child:resumed"),
        events: [
          activeRun,
          { ...queued, payload: { ...queued.payload, startedAt: null, completedAt: null } },
        ],
      });
      const afterSequence = yield* eventSink.latestSequence();
      const errorItemId = TurnItemId.make("turn-item:failed-hold-child:error");
      yield* eventSink.write({
        commandId: CommandId.make("command:failed-hold-child:failed"),
        events: [
          {
            id: EventId.make("event:failed-hold-child:error"),
            type: "turn-item.updated",
            threadId: child.childThreadId,
            runId: activeRun.runId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: {
              id: errorItemId,
              type: "error",
              threadId: child.childThreadId,
              runId: activeRun.runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "failed",
              title: "Provider failure",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              failure: {
                class: "provider_error",
                message: "Provider failed.",
                code: "provider_failed",
                retryable: null,
              },
            },
          },
          {
            ...activeRun,
            id: EventId.make("event:failed-hold-child:failed"),
            payload: { ...activeRun.payload, status: "failed", completedAt: now },
          },
        ],
      });

      // The failure holds the queue, which leaves the failure as the task's result.
      const settled = yield* eventSink
        .stream({ afterSequence, eventType: "subagent.updated" })
        .pipe(
          Stream.filter(
            (stored) =>
              stored.event.type === "subagent.updated" && stored.event.payload.id === child.taskId,
          ),
          Stream.take(1),
          Stream.runHead,
        );
      assert.isTrue(settled._tag === "Some");
      const recovered = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(recovered.subagents.find((row) => row.id === child.taskId)?.status, "failed");
      const held = yield* eventSink
        .stream({ afterSequence, threadId: child.childThreadId, eventType: "run.updated" })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "run.updated" &&
              event.payload.id === queued.runId &&
              event.payload.queueHeld === true,
          ),
          Stream.runHead,
        );
      assert.isTrue(held._tag === "Some");
      const childProjection = yield* orchestrator.getThreadProjection(child.childThreadId);
      assert.deepEqual(
        childProjection.runs.map((run) => [run.status, run.queueHeld ?? false]),
        [
          ["cancelled", false],
          ["failed", false],
          ["queued", true],
        ],
      );
    }),
  );

  it.effect("wakes the parent for a settled_only task once its spawning turn ended", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:settled-only-restart");
      const projectId = ProjectId.make("project:settled-only-restart");
      const runId = RunId.make("run:settled-only-restart");
      const rootNodeId = NodeId.make("node:settled-only-restart-root");
      yield* seedParentWithTerminalTask({
        threadId,
        projectId,
        runId,
        rootNodeId,
        taskId: NodeId.make("node:settled-only-restart-settled"),
        deliveryState: "delivered",
        now,
      });
      // The restart cut the turn blocked in delegate_task(wait); its
      // continuation is a new, live run.
      yield* eventSink.write({
        commandId: reconcileCommandId("settled-only-restart"),
        events: [
          runEvent({
            threadId,
            runId,
            ordinal: 1,
            status: "cancelled",
            now,
            providerThreadId: parentProviderThreadId(threadId),
            userMessageId: MessageId.make(`message:seed-user:${threadId}`),
            delegatedCompletion: { disposition: "open", nextGeneration: 2, delivery: null },
          }),
          runEvent({
            threadId,
            runId: RunId.make("run:settled-only-restart:continuation"),
            ordinal: 2,
            status: "running",
            now,
            providerThreadId: parentProviderThreadId(threadId),
          }),
        ],
      });
      const child = yield* seedRestartCancelledChild({
        parentThreadId: threadId,
        projectId,
        parentRunId: runId,
        rootNodeId,
        name: "settled-only-restart-child",
        completionWake: "settled_only",
        continuationPending: false,
        now,
      });

      yield* orchestrator.recoverDelegatedTasks;

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.equal(
        projection.subagents.find((row) => row.id === child.taskId)?.completionDelivery?.state,
        "claimed",
      );
      assert.deepEqual(
        projection.runs.find((row) => row.id === runId)?.delegatedCompletion?.delivery?.taskIds,
        [child.taskId],
      );
    }),
  );
});

// The same memoized database and store as the runtime, exposed for scale seeding and exact reads.
const layerPressure = Layer.mergeAll(layerTest, ProjectionStore.layer).pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

it.layer(layerPressure)("delegated completion delivery at history scale", (it) => {
  it.effect("wakes and accepts a delivery without reading 10,000 historical Runs", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:delivery-pressure");
      const runId = RunId.make("run:delivery-pressure");
      const taskId = NodeId.make("node:delivery-pressure-task");
      yield* seedParentWithTerminalTask({
        threadId,
        projectId: ProjectId.make("project:delivery-pressure"),
        runId,
        rootNodeId: NodeId.make("node:delivery-pressure-root"),
        taskId,
        deliveryState: "delivered",
        runOrdinal: HISTORICAL_RUN_COUNT + 1,
        now,
      });
      yield* sink.write({
        events: [
          {
            id: EventId.make("event:delivery-pressure-pending"),
            type: "subagent.updated",
            threadId,
            runId,
            nodeId: taskId,
            occurredAt: now,
            payload: {
              ...(yield* store.getThreadRecords(threadId, ["subagents"], { subagentIds: [taskId] }))
                .subagents[0]!,
              completionDelivery: { state: "pending", observedByRunId: null },
            },
          },
        ],
      });
      yield* seedUndecodableHistory({ threadId, at: DateTime.formatIso(now) });

      // A wait timeout upgrades the finished task, which claims a delivery for the live Run.
      const wake = yield* explainExecutedSql(
        orchestrator.dispatch({
          type: "delegated_task.wake-policy",
          commandId: CommandId.make("command:delivery-pressure-wake"),
          parentThreadId: threadId,
          taskId,
          completionWake: "always",
        }),
      );
      assert.deepEqual(historyWideReads(wake.plans), []);
      const questions = yield* explainExecutedSql(
        store.getRecoveryThreadIds("delegated-questions"),
      );
      assert.deepEqual(historyWideReads(questions.plans), []);
      const claimed = yield* store.getThreadRecords(threadId, ["runs", "subagents"], {
        runIds: [runId],
        subagentIds: [taskId],
      });
      const delivery = claimed.runs[0]?.delegatedCompletion?.delivery;
      assert.deepEqual(delivery?.taskIds, [taskId]);
      assert.equal(claimed.subagents[0]?.completionDelivery?.state, "claimed");

      yield* sink.write({
        events: [
          {
            id: EventId.make("event:delivery-pressure-message"),
            type: "message.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: {
              id: delivery!.messageId,
              threadId,
              runId,
              nodeId: null,
              role: "user",
              text: "Background task finished",
              delivery: "accepted",
              attachments: [],
              streaming: false,
              createdBy: "agent",
              creationSource: "server",
              createdAt: now,
              updatedAt: now,
              delegatedCompletion: {
                parentRunId: runId,
                generation: delivery!.generation,
                taskIds: [taskId],
              },
            },
          },
        ],
      });
      const accept = yield* explainExecutedSql(
        orchestrator.dispatch({
          type: "notification.delivery.accept",
          commandId: CommandId.make("command:delivery-pressure-accept"),
          threadId,
          messageId: delivery!.messageId,
        }),
      );
      assert.deepEqual(historyWideReads(accept.plans), []);
      const accepted = yield* store.getThreadRecords(threadId, ["runs", "subagents"], {
        runIds: [runId],
        subagentIds: [taskId],
      });
      assert.isNull(accepted.runs[0]?.delegatedCompletion?.delivery);
      assert.equal(accepted.subagents[0]?.completionDelivery?.state, "delivered");
      // Restart recovery settles open cohorts through the same bounded reads.
      const recovery = yield* explainExecutedSql(orchestrator.recoverDelegatedTasks);
      // Candidate selection has its own plan contract in ProjectionRecovery.test.ts.
      assert.deepEqual(
        historyWideReads(
          recovery.plans.filter(({ statement }) => !statement.includes("WITH unresolved")),
        ),
        [],
      );
    }),
  );
});

const layerReceipts = Layer.mergeAll(
  layerPressure,
  ProviderEventIngestor.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        RuntimeLayer.layerEventSink,
        ProjectionStore.layer,
        IdAllocator.layer,
        ThreadCommandExecutor.layer,
      ),
    ),
  ),
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

it.layer(layerReceipts)("native delegated result receipts", (it) => {
  it.effect.each(["steer", "completed", "failed", "interrupted", "cancelled"] as const)(
    "settles inline receipts after %s and retains every unseen result",
    (settlement) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
        const sink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const received = settlement === "steer" || settlement === "completed";
        const threadId = ThreadId.make(`receipt-parent:${settlement}`);
        const runId = RunId.make(`receipt-run:${settlement}`);
        const taskIds = Array.from({ length: 6 }, (_, index) =>
          NodeId.make(`receipt-task:${settlement}:${index}`),
        );
        yield* seedParentWithTerminalTask({
          threadId,
          runId,
          projectId: ProjectId.make(`receipt-project:${settlement}`),
          rootNodeId: NodeId.make(`receipt-root:${settlement}`),
          taskId: taskIds[0]!,
          deliveryState: "acknowledged",
          deliveryTaskIds: taskIds.slice(3, 5),
          now,
        });
        const initial = yield* orchestrator.getThreadProjection(threadId);
        const run = initial.runs[0]!;
        const provider = initial.providerThreads[0]!;
        const task = initial.subagents[0]!;
        const attemptId = RunAttemptId.make(`receipt-attempt:${settlement}`);
        const providerTurnId = ProviderTurnId.make(`receipt-turn:${settlement}`);
        const messageId = MessageId.make(`message:delegated-delivery:${threadId}`);
        const wakeRun =
          settlement === "steer"
            ? undefined
            : {
                ...run,
                id: RunId.make(`receipt-wake:${settlement}`),
                ordinal: 2,
                userMessageId: messageId,
                activeAttemptId: RunAttemptId.make(`receipt-wake-attempt:${settlement}`),
                delegatedCompletion: undefined,
              };
        const event = (
          key: string,
          value: Omit<OrchestrationV2DomainEvent, "id" | "occurredAt">,
        ): OrchestrationV2DomainEvent =>
          ({
            ...value,
            id: EventId.make(`${settlement}:${key}`),
            occurredAt: now,
          }) as OrchestrationV2DomainEvent;
        const resultText = (index: number) => `Result ${index === 5 ? 3 : index}`;
        const childId = (id: NodeId, index: number) =>
          ThreadId.make(`child:${index === 5 ? taskIds[3] : id}`);
        const handoffs: OrchestrationV2ContextHandoff[] = taskIds.map((id, index) => ({
          id: ContextHandoffId.make(`result:${id}`),
          transferId: ContextTransferId.make(`transfer:${id}`),
          threadId,
          targetRunId: runId,
          fromProviderThreadIds: [],
          toProviderThreadId: provider.id,
          coveredRunOrdinals: { from: 1, to: 1 },
          strategy: "manual_context",
          status: "ready",
          summaryMessageId: null,
          summaryText: resultText(index),
          createdByProviderInstanceId: null,
          createdAt: now,
          updatedAt: now,
        }));
        yield* sink.write({
          events: [
            event("receipt:run", {
              type: "run.updated",
              threadId,
              runId,
              payload: { ...run, activeAttemptId: attemptId },
            }),
            ...(wakeRun === undefined
              ? []
              : [
                  event("receipt:wake-run", {
                    type: "run.updated",
                    threadId,
                    runId: wakeRun.id,
                    payload: wakeRun,
                  }),
                  event("receipt:wake-attempt", {
                    type: "run-attempt.updated",
                    threadId,
                    runId: wakeRun.id,
                    payload: {
                      id: wakeRun.activeAttemptId!,
                      runId: wakeRun.id,
                      rootNodeId: wakeRun.rootNodeId!,
                      providerInstanceId: run.providerInstanceId,
                      providerThreadId: provider.id,
                      providerTurnId: null,
                      attemptOrdinal: 1,
                      nativeThreadId: provider.nativeThreadRef!.nativeId!,
                      reason: "initial",
                      status: "running",
                      startedAt: now,
                      completedAt: null,
                    },
                  }),
                ]),
            event("receipt:attempt", {
              type: "run-attempt.updated",
              threadId,
              runId,
              payload: {
                id: attemptId,
                runId,
                rootNodeId: run.rootNodeId!,
                providerInstanceId: run.providerInstanceId,
                providerThreadId: provider.id,
                providerTurnId,
                attemptOrdinal: 1,
                nativeThreadId: provider.nativeThreadRef!.nativeId!,
                reason: "initial",
                status: "running",
                startedAt: now,
                completedAt: null,
              },
            }),
            event("receipt:turn", {
              type: "provider-turn.updated",
              threadId,
              runId,
              payload: {
                id: providerTurnId,
                providerThreadId: provider.id,
                nodeId: run.rootNodeId!,
                runAttemptId: attemptId,
                nativeTurnRef: null,
                ordinal: 1,
                status: "running",
                startedAt: now,
                completedAt: null,
              },
            }),
            event("receipt:message", {
              type: "message.updated",
              threadId,
              runId,
              payload: {
                id: messageId,
                threadId,
                runId: wakeRun?.id ?? runId,
                nodeId: run.rootNodeId,
                role: "user",
                text: "Result 3\nResult 4",
                delivery: "pending",
                attachments: [],
                streaming: false,
                createdBy: "agent",
                creationSource: "server",
                createdAt: now,
                updatedAt: now,
                delegatedCompletion: {
                  parentRunId: runId,
                  generation: 1,
                  taskIds: taskIds.slice(3, 5),
                  inlinedResults: taskIds
                    .slice(3, 5)
                    .map((taskId, index) => ({ taskId, result: `Result ${index + 3}` })),
                },
              },
            }),
            ...taskIds.flatMap((id, index) => {
              const child = childId(id, index);
              return [
                ...(index === 5
                  ? []
                  : [
                      event(`child-thread:${id}`, {
                        type: "thread.created",
                        threadId: child,
                        payload: {
                          ...initial.thread,
                          id: child,
                          lineage: {
                            rootThreadId: threadId,
                            parentThreadId: threadId,
                            relationshipToParent: "subagent",
                          },
                          forkedFrom: { type: "node", nodeId: id },
                        },
                      }),
                    ]),
                event(`child-run:${id}`, {
                  type: "run.updated",
                  threadId: child,
                  runId: RunId.make(`child-run:${id}`),
                  payload: {
                    ...run,
                    id: RunId.make(`child-run:${id}`),
                    threadId: child,
                    ...(index === 5 ? { delegatedTaskId: id } : {}),
                    ordinal: index === 5 ? 2 : 1,
                    status: "completed",
                    activeAttemptId: null,
                    providerThreadId: null,
                    completedAt: now,
                  },
                }),
                event(`task:${id}`, {
                  type: "subagent.updated",
                  threadId,
                  runId,
                  payload: {
                    ...task,
                    id,
                    childThreadId: child,
                    result: resultText(index),
                    completionDelivery: {
                      state: index < 3 ? "acknowledged" : "claimed",
                      observedByRunId: index < 3 ? runId : null,
                    },
                  },
                }),
                event(`transfer:${id}`, {
                  type: "context-transfer.updated",
                  threadId,
                  runId,
                  payload: {
                    id: handoffs[index]!.transferId!,
                    type: "subagent_result",
                    sourceThreadId: child,
                    targetThreadId: threadId,
                    sourcePoint: { threadId: child, runId: RunId.make(`child-run:${id}`) },
                    basePoint: null,
                    sourceProviderInstanceId: run.providerInstanceId,
                    targetProviderInstanceId: run.providerInstanceId,
                    targetRunId: runId,
                    status: "consumed",
                    resolution: {
                      strategy: "portable_context",
                      contextHandoffId: handoffs[index]!.id,
                    },
                    createdBy: "system",
                    error: null,
                    createdAt: now,
                    updatedAt: now,
                    consumedAt: now,
                  },
                }),
                event(`handoff:${id}`, {
                  type: "context-handoff.updated",
                  threadId,
                  runId,
                  payload: handoffs[index]!,
                }),
              ];
            }),
          ],
        });
        assert.isTrue(
          (yield* store.getThreadRecords(threadId, ["contextHandoffs"])).contextHandoffs.every(
            (row) => row.delivery === undefined,
          ),
          "acknowledgment is not native acceptance",
        );
        assert.deepEqual(
          yield* delegatedResultReceipts({
            store,
            threadId,
            observedByRunId: runId,
            taskIds: taskIds.slice(3, 5),
            messageId,
            messageText: "Tasks finished; read their results.",
          }),
          { handoffs: [], taskIds: [] },
        );
        for (const inlinedResults of [undefined, [{ taskId: taskIds[3]!, result: "Result" }]]) {
          assert.deepEqual(
            yield* delegatedResultReceipts({
              store,
              threadId,
              observedByRunId: runId,
              taskIds: taskIds.slice(3, 6),
              messageId,
              messageText: "Result 3\nResult 4\nResult 5",
              inlinedResults,
            }),
            { handoffs: [], taskIds: [] },
          );
        }
        for (const index of [0, 1, 2]) {
          const taskResult = {
            taskId: taskIds[index]!,
            childThreadId: ThreadId.make(`child:${taskIds[index]}`),
            childRunId: RunId.make(`child-run:${taskIds[index]}`),
            childNodeId: taskIds[index]!,
            status: "completed",
            workState: "result_available",
            providerInstanceId: task.providerInstanceId,
            model: task.model,
            summary: `Result ${index}`,
            hasPendingChildRuns: false,
            resultContextTransferId: handoffs[index]!.transferId!,
            latestTerminalRunId: RunId.make(`child-run:${taskIds[index]}`),
            latestTerminalStatus: "completed",
            latestTerminalSummary: `Result ${index}`,
            latestTerminalResultContextTransferId: handoffs[index]!.transferId!,
            pendingQuestions: [],
            questions: [],
            pendingApproval: null,
            waitTimedOut: false,
          } satisfies import("@nodex/runtime-contracts").OrchestratorMcpDelegateTaskResult;
          const publicResult = taskView(taskResult);
          assert.notProperty(publicResult, "resultContextTransferId");
          const output = yield* withTaskResultDelivery(
            Effect.gen(function* () {
              yield* recordTaskResult(taskResult);
              return new McpSchema.CallToolResult({
                content: [{ type: "text", text: JSON.stringify(publicResult) }],
                structuredContent: publicResult,
              });
            }),
          ).pipe(
            Effect.provideService(McpTurnAdmission, {
              actor: {
                runtimeId: "receipt-runtime",
                runtimeGeneration: "receipt-generation",
                projectId: ProjectId.make(`receipt-project:${settlement}`),
                threadId,
                runId,
                attemptId,
                providerInstanceId: run.providerInstanceId,
                providerSessionId: ProviderSessionId.make(`receipt-session:${settlement}`),
                providerThreadId: provider.id,
                nativeGeneration: 1,
                nativeThreadRef: provider.nativeThreadRef,
                cwd: null,
              },
              requestId: index,
              assertCurrent: () => Effect.void,
            }),
          );
          const ingest = (
            response: McpSchema.CallToolResult,
            status: "running" | "completed" = "completed",
          ) =>
            ingestor.ingestNormalized({
              providerSessionId: ProviderSessionId.make(`receipt-session:${settlement}`),
              providerInstanceId: run.providerInstanceId,
              threadId,
              runId,
              event: {
                type: "turn_item.updated",
                driver,
                turnItem: {
                  id: TurnItemId.make(`native:tool-result:${index}`),
                  threadId,
                  runId,
                  nodeId: run.rootNodeId,
                  providerThreadId: provider.id,
                  providerTurnId,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: index + 1,
                  type: "dynamic_tool",
                  toolName: ["nodex_app.task_wait", "mcp__nodex_app__task_status", "delegate_task"][
                    index
                  ]!,
                  input: { taskId: taskIds[index] },
                  output: response,
                  status,
                  title: null,
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                },
              },
            });
          for (const replacement of [
            { attemptId: RunAttemptId.make("retired-attempt") },
            { nativeThreadId: "retired-native" },
          ]) {
            yield* ingest(
              new McpSchema.CallToolResult({
                ...output,
                _meta: {
                  ...output._meta,
                  [TASK_RESULT_DELIVERY_META]: {
                    ...(output._meta![TASK_RESULT_DELIVERY_META] as object),
                    ...replacement,
                  },
                },
              }),
            );
          }
          yield* ingest(output, "running");
          assert.isUndefined(
            (yield* store.getThreadRecords(threadId, ["contextHandoffs"], {
              contextHandoffTransferIds: [handoffs[index]!.transferId!],
            })).contextHandoffs[0]!.delivery,
          );
          yield* ingest(output);
        }
        yield* orchestrator.dispatch({
          type: "notification.delivery.accept",
          threadId,
          messageId,
          commandId: CommandId.make(`${settlement}:receipt:premature-notification`),
        });
        assert.equal(
          (yield* store.getThreadRecords(threadId, ["subagents"], { subagentIds: [taskIds[3]!] }))
            .subagents[0]?.completionDelivery?.state,
          "claimed",
        );
        yield* sink.write({
          events: [
            event("receipt:native-accepted", {
              type: "message.delivery.updated",
              threadId,
              payload: { messageId, delivery: "accepted" },
            }),
          ],
        });
        yield* orchestrator.dispatch({
          type: "notification.delivery.accept",
          threadId,
          messageId,
          commandId: CommandId.make(`${settlement}:receipt:native-hook`),
        });
        if (wakeRun !== undefined && settlement !== "steer") {
          for (const taskId of taskIds.slice(3, 5)) {
            assert.equal(
              (yield* store.getThreadRecords(threadId, ["subagents"], { subagentIds: [taskId] }))
                .subagents[0]?.completionDelivery?.state,
              "claimed",
            );
          }
          yield* sink.writeWithEffects({
            commandId: reconcileCommandId(`receipt-wake:${settlement}`),
            effects: [],
            events: [
              event("receipt:wake-terminal", {
                type: "run.updated",
                threadId,
                runId: wakeRun.id,
                payload: { ...wakeRun, status: settlement, completedAt: now },
              }),
            ],
          });
          yield* orchestrator.recoverDelegatedTasks;
        }
        for (const taskId of taskIds.slice(3, 5)) {
          const delivery = (yield* store.getThreadRecords(threadId, ["subagents"], {
            subagentIds: [taskId],
          })).subagents[0]?.completionDelivery;
          if (received)
            assert.deepEqual(delivery, {
              state: "acknowledged",
              observedByRunId: wakeRun?.id ?? runId,
            });
          else {
            assert.notEqual(delivery?.state, "acknowledged");
            assert.equal(delivery?.observedByRunId, null);
          }
        }
        if (received) {
          yield* orchestrator.dispatch({
            type: "delegated_task.wake-policy",
            commandId: CommandId.make(`${settlement}:receipt:no-rewake`),
            parentThreadId: threadId,
            taskId: taskIds[3]!,
            completionWake: "always",
          });
          assert.isNull(
            (yield* store.getThreadRecords(threadId, ["runs"], { runIds: [runId] })).runs[0]
              ?.delegatedCompletion?.delivery,
          );
        }
        const parentAfterDelivery = (yield* store.getThreadRecords(threadId, ["runs"], {
          runIds: [runId],
        })).runs[0]!;
        yield* sink.write({
          events: [
            event("receipt:failed", {
              type: "run.updated",
              threadId,
              runId,
              payload: {
                ...parentAfterDelivery,
                activeAttemptId: attemptId,
                status: "failed",
                completedAt: now,
              },
            }),
          ],
        });
        const pending = yield* store.getTurnStartContext(threadId, runId);
        assert.deepEqual(
          pending.contextHandoffs.map((row) => row.id),
          (received ? [5] : [3, 4, 5]).map((index) => handoffs[index]!.id),
        );
        let deliveries = 0;
        const persist = (handoff: OrchestrationV2ContextHandoff) =>
          sink
            .write({
              events: [
                event(`persist:${++deliveries}`, {
                  type: "context-handoff.updated",
                  threadId,
                  runId,
                  payload: handoff,
                }),
              ],
            })
            .pipe(Effect.asVoid);
        const delivery = yield* deliverContextHandoffs({
          handoffs: pending.contextHandoffs,
          providerThread: provider,
          budget: 16_000,
          alreadyDeliveredItemIds: new Set(),
          attachmentsDir: "/attachments",
          persist,
        });
        assert.include(delivery.context, "Result 3");
        yield* delivery.delivered;
        assert.isEmpty((yield* store.getTurnStartContext(threadId, runId)).contextHandoffs);
        const all = (yield* store.getThreadRecords(threadId, ["contextHandoffs"])).contextHandoffs;
        let budgetReads = 0;
        yield* deliverContextHandoffs({
          handoffs: all,
          providerThread: provider,
          budget: Effect.sync(() => {
            budgetReads++;
            return 0;
          }),
          alreadyDeliveredItemIds: new Set(),
          attachmentsDir: "/attachments",
          persist,
        });
        assert.equal(budgetReads, 0);
        const incarnation = {
          ...provider,
          nativeThreadRef: { ...provider.nativeThreadRef!, nativeId: "replacement-native" },
        };
        const replaced = yield* deliverContextHandoffs({
          handoffs: all,
          providerThread: incarnation,
          budget: 16_000,
          alreadyDeliveredItemIds: new Set(),
          attachmentsDir: "/attachments",
          persist: () => Effect.void,
        });
        for (const index of [0, 1, 2, 3, 4, 5]) assert.include(replaced.context, resultText(index));
      }),
  );
});
