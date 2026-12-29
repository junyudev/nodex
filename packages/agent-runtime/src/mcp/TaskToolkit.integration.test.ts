import { RuntimeModelPolicy, make as makeModelPolicy } from "../nodex/ModelPolicy.ts";
import * as Delegation from "../nodex/Delegation.ts";
import { DELEGATION_REFUSAL_MESSAGE } from "../nodex/Delegation.ts";
import {
  DEFAULT_MODEL_POLICY,
  setDefaultModel,
  setModelOn,
} from "../../../../src/shared/model-policy.ts";
import { TASK_RESULT_DELIVERY_META } from "./TaskResultDelivery.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type { JsonSchemaType } from "@modelcontextprotocol/sdk/validation";
import {
  CommandId,
  EventId,
  EnvironmentId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  OrchestratorMcpCapabilitiesResult,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionDescriptor,
  ProviderThreadId,
  ProviderTurnId,
  type RuntimeMode,
  type ServerProvider,
  ThreadId,
  TurnItemId,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/ai";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { HostBridge, make as makeHostBridge } from "../nodex/HostBridge.ts";
import { make as makeIngress } from "../nodex/Ingress.ts";
import { ClaudeProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { CodexOrchestratorReplayHarness } from "../orchestration-v2/Adapters/CodexAdapterV2.testkit.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderContinuationRequests from "@nodex/provider-core/server/ProviderContinuationRequests";
import * as McpProviderSessions from "@nodex/provider-core/server/McpProviderSessions";
import { checkpointWorkspace } from "@nodex/provider-testing/replayWorkspace";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import {
  decodeProviderReplayNdjson,
  materializeReplayTranscriptWorkspace,
} from "@nodex/provider-testing/replayTranscript";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import { layerToolkit } from "../nodex/Mcp.ts";
import * as OrchestratorMcp from "./OrchestratorMcpService.ts";
import { runtimeHistoryContent } from "../nodex/RuntimeHistoryContent.ts";
import { readHistory } from "../nodex/HistoryRead.ts";
import { taskHistorySource } from "./TaskHistoryRead.ts";
import type { ThreadReadEvidence } from "../nodex/history-contracts.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import {
  TaskCancelResult,
  TaskReadResult,
  TaskSendResult,
  TaskView,
} from "./toolkits/task/tools.ts";

// Effect returns a declared tool failure as `isError` with its encoded payload
// as JSON text, never as `structuredContent`.
const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

const parentThreadId = ThreadId.make("thread:mcp-task-parent");
const projectId = ProjectId.make("project:mcp-task");
const codexInstanceId = ProviderInstanceId.make("codex");
const creditInstanceId = ProviderInstanceId.make("nodex_codex_00000000000000000000000000000000");
const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
const codexModel = "gpt-5.4";
const claudeModel = "claude-sonnet-4-6";
const claudeFirstModel = "claude-haiku-4-5";
const claudeRecommendedModel = "claude-opus-4-7";
const parentPrompt = "Keep this parent turn active while task tools are tested.";
const delegatedPrompt = "Inspect the delegated API boundary and return the result.";
const delegatedResult = "Delegated API boundary inspected.";
const cancellationPrompt = "Remain active until the parent cancels this delegated task.";
const followUpPrompt = "Summarize the boundary again.";
const queuedFollowupPrompt = "Complete the queued follow-up and return the final result.";
const queuedFollowupResult = "Queued delegated follow-up completed.";

const decodeTaskView = Schema.decodeUnknownEffect(TaskView);
const decodeTaskCancel = Schema.decodeUnknownEffect(TaskCancelResult);
const decodeTaskRead = Schema.decodeUnknownEffect(TaskReadResult);
const decodeTaskSend = Schema.decodeUnknownEffect(TaskSendResult);
const decodeModels = Schema.decodeUnknownEffect(OrchestratorMcpCapabilitiesResult);

const codexSelection = {
  instanceId: codexInstanceId,
  model: codexModel,
} satisfies ModelSelection;

const delegatedTaskStatusTranscriptFile = new URL(
  "../orchestration-v2/testkit/fixtures/delegated_task_status/codex_transcript.ndjson",
  import.meta.url,
);

const readDelegatedTaskStatusTranscript = Effect.fn("readDelegatedTaskStatusTranscript")(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(
      decodeURIComponent(delegatedTaskStatusTranscriptFile.pathname),
    );
    return yield* decodeProviderReplayNdjson(text);
  },
  Effect.provide(NodeServices.layer),
);

interface CapturedTurn {
  readonly instanceId: ProviderInstanceId;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly runtimeMode: RuntimeMode;
}

function unsupported(driver: ProviderDriverKind, detail: string) {
  return Effect.fail(new ProviderAdapter.ProviderAdapterProtocolError({ driver, detail }));
}

function makeProviderSnapshot(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly model: string;
  readonly optionDescriptors?: ReadonlyArray<ProviderOptionDescriptor>;
}): ServerProvider {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    enabled: true,
    installed: true,
    version: "test",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-06-17T00:00:00.000Z",
    models: [
      {
        slug: input.model,
        name: input.model,
        isCustom: false,
        capabilities:
          input.optionDescriptors === undefined
            ? null
            : { optionDescriptors: input.optionDescriptors },
      },
    ],
    slashCommands: [],
    skills: [],
  };
}

function makeDeterministicAdapter(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly capabilities: OrchestrationV2ProviderCapabilities;
  readonly capturedTurns: Ref.Ref<ReadonlyArray<CapturedTurn>>;
  readonly shouldComplete: (turn: ProviderAdapter.ProviderAdapterV2TurnInput) => boolean;
  readonly terminalGate?: (
    turn: ProviderAdapter.ProviderAdapterV2TurnInput,
  ) => Deferred.Deferred<void> | undefined;
  readonly backgroundCommand?: (
    turn: ProviderAdapter.ProviderAdapterV2TurnInput,
  ) => string | undefined;
  readonly response: (turn: ProviderAdapter.ProviderAdapterV2TurnInput) => string;
}): ProviderAdapter.ProviderAdapterV2["Service"] {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    getCapabilities: () => Effect.succeed(input.capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (sessionInput) =>
      Effect.gen(function* () {
        const events = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        const now = yield* DateTime.now;
        const providerSession: OrchestrationV2ProviderSession = {
          id: sessionInput.providerSessionId,
          driver: input.driver,
          providerInstanceId: input.instanceId,
          status: "ready",
          cwd: sessionInput.runtimePolicy.cwd ?? process.cwd(),
          model: sessionInput.modelSelection.model,
          capabilities: input.capabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        };

        const publish = (providerEvents: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) =>
          Effect.forEach(providerEvents, (event) => PubSub.publish(events, event), {
            discard: true,
          });
        const runOrdinals = new Map<ProviderTurnId, number>();
        const turnInputs = new Map<ProviderTurnId, ProviderAdapter.ProviderAdapterV2TurnInput>();

        return {
          instanceId: input.instanceId,
          driver: input.driver,
          providerSessionId: sessionInput.providerSessionId,
          providerSession,
          events: Stream.fromPubSub(events),
          ensureThread: (threadInput) =>
            Effect.gen(function* () {
              const createdAt = yield* DateTime.now;
              const nativeThreadId = `${input.driver}:${threadInput.threadId}`;
              return {
                id: ProviderThreadId.make(`provider-thread:${nativeThreadId}`),
                driver: input.driver,
                providerInstanceId: input.instanceId,
                providerSessionId: sessionInput.providerSessionId,
                appThreadId: threadInput.threadId,
                ownerNodeId: null,
                nativeThreadRef: {
                  driver: input.driver,
                  nativeId: nativeThreadId,
                  strength: "strong",
                },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: null,
                createdAt,
                updatedAt: createdAt,
              } satisfies OrchestrationV2ProviderThread;
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (turnInput) =>
            Effect.gen(function* () {
              yield* Ref.update(input.capturedTurns, (turns) => [
                ...turns,
                {
                  instanceId: input.instanceId,
                  threadId: turnInput.threadId,
                  text: turnInput.message.text,
                  runtimeMode: turnInput.runtimePolicy.runtimeMode,
                },
              ]);
              const eventTime = yield* DateTime.now;
              const providerTurnId = ProviderTurnId.make(
                `provider-turn:${input.instanceId}:${turnInput.threadId}:${turnInput.runOrdinal}`,
              );
              runOrdinals.set(providerTurnId, turnInput.runOrdinal);
              turnInputs.set(providerTurnId, turnInput);
              yield* publish([
                {
                  type: "provider_turn.updated",
                  driver: input.driver,
                  providerTurn: {
                    id: providerTurnId,
                    providerThreadId: turnInput.providerThread.id,
                    nodeId: turnInput.rootNodeId,
                    runAttemptId: turnInput.attemptId,
                    nativeTurnRef: {
                      driver: input.driver,
                      nativeId: `native-turn:${turnInput.threadId}:${turnInput.runOrdinal}`,
                      strength: "strong",
                    },
                    ordinal: turnInput.providerTurnOrdinal,
                    status: "running",
                    startedAt: eventTime,
                    completedAt: null,
                  },
                },
              ]);
              const terminalGate = input.terminalGate?.(turnInput);
              if (terminalGate !== undefined) {
                yield* Deferred.await(terminalGate);
              } else if (!input.shouldComplete(turnInput)) {
                return;
              }
              const response = input.response(turnInput);
              const command = input.backgroundCommand?.(turnInput);
              if (command !== undefined) {
                yield* publish([
                  {
                    type: "provider_thread.updated",
                    driver: input.driver,
                    providerThread: {
                      ...turnInput.providerThread,
                      pendingBackgroundTasks: [
                        { kind: "command", taskId: "dev-server", command, startedAt: eventTime },
                      ],
                    },
                  },
                ]);
              }
              yield* publish([
                {
                  type: "provider_turn.updated",
                  driver: input.driver,
                  providerTurn: {
                    id: providerTurnId,
                    providerThreadId: turnInput.providerThread.id,
                    nodeId: turnInput.rootNodeId,
                    runAttemptId: turnInput.attemptId,
                    nativeTurnRef: {
                      driver: input.driver,
                      nativeId: `native-turn:${turnInput.threadId}:${turnInput.runOrdinal}`,
                      strength: "strong",
                    },
                    ordinal: turnInput.providerTurnOrdinal,
                    status: "completed",
                    startedAt: eventTime,
                    completedAt: eventTime,
                  },
                },
                {
                  type: "turn_item.updated",
                  driver: input.driver,
                  turnItem: {
                    id: TurnItemId.make(
                      `turn-item:${input.instanceId}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
                    ),
                    threadId: turnInput.threadId,
                    runId: turnInput.runId,
                    nodeId: turnInput.rootNodeId,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: turnInput.runOrdinal * 100 + 1,
                    status: "completed",
                    title: null,
                    startedAt: eventTime,
                    completedAt: eventTime,
                    updatedAt: eventTime,
                    type: "assistant_message",
                    messageId: MessageId.make(
                      `message:${input.instanceId}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
                    ),
                    text: response,
                    streaming: false,
                  },
                },
                {
                  type: "turn.terminal",
                  driver: input.driver,
                  providerThreadId: turnInput.providerThread.id,
                  providerTurnId,
                  runOrdinal: turnInput.runOrdinal,
                  status: "completed",
                  failure: null,
                  threadDisposition: "reusable",
                },
              ]);
            }),
          steerTurn: () => Effect.void,
          interruptTurn: ({ providerThread, providerTurnId }) =>
            Effect.gen(function* () {
              const turnInput = turnInputs.get(providerTurnId);
              const completedAt = yield* DateTime.now;
              if (turnInput !== undefined) {
                yield* publish([
                  {
                    type: "provider_turn.updated",
                    driver: input.driver,
                    providerTurn: {
                      id: providerTurnId,
                      providerThreadId: providerThread.id,
                      nodeId: turnInput.rootNodeId,
                      runAttemptId: turnInput.attemptId,
                      nativeTurnRef: {
                        driver: input.driver,
                        nativeId: `native-turn:${turnInput.threadId}:${turnInput.runOrdinal}`,
                        strength: "strong",
                      },
                      ordinal: turnInput.providerTurnOrdinal,
                      status: "interrupted",
                      startedAt: completedAt,
                      completedAt,
                    },
                  },
                ]);
              }
              yield* publish([
                {
                  type: "turn.terminal",
                  driver: input.driver,
                  providerThreadId: providerThread.id,
                  providerTurnId,
                  runOrdinal: runOrdinals.get(providerTurnId) ?? 1,
                  status: "interrupted",
                  failure: null,
                  threadDisposition: "reusable",
                },
              ]);
            }),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () =>
            unsupported(input.driver, "readThreadSnapshot is unused in this test"),
          rollbackThread: () => unsupported(input.driver, "rollbackThread is unused in this test"),
          forkThread: () => unsupported(input.driver, "forkThread is unused in this test"),
        };
      }),
  };
}

function waitForProjection(
  orchestrator: Orchestrator.OrchestratorV2Shape,
  threadId: ThreadId,
  predicate: (projection: OrchestrationV2ThreadProjection) => boolean,
) {
  return Effect.gen(function* () {
    for (let attempt = 0; attempt < 1_000; attempt += 1) {
      const projection = yield* orchestrator.getThreadProjection(threadId);
      if (predicate(projection)) {
        return projection;
      }
      yield* Effect.sleep("5 millis");
    }
    return yield* Effect.die(
      new Error(`Timed out waiting for orchestration projection ${threadId}.`),
    );
  });
}

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "task-tools-test", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "task-tools-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const scopeFor = (
  threadId: ThreadId,
  providerInstanceId: ProviderInstanceId,
  ...granted: ReadonlyArray<McpInvocationContext.McpCapability>
) =>
  ({
    environmentId: EnvironmentId.make("environment:mcp-task"),
    requestNamespace: `mcp-provider-session:${threadId}`,
    thread: {
      threadId,
      providerSessionId: `mcp-provider-session:${threadId}`,
      providerInstanceId,
    },
    client: undefined,
    capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration", ...granted]),
    issuedAt: 1,
  }) satisfies McpInvocationContext.McpInvocationScope;

const stringValues = (value: unknown): ReadonlyArray<string> =>
  typeof value === "string"
    ? [value]
    : typeof value === "object" && value !== null
      ? Object.values(value).flatMap(stringValues)
      : [];

/** No Agent-facing field carries a Runtime conversation identity. */
const expectNoConversationIdentity = (value: unknown, childThreadId: ThreadId) => {
  expect(stringValues(value)).not.toContain(childThreadId);
  expect(stringValues(value)).not.toContain(parentThreadId);
};

const childThreadOf = (
  orchestrator: Orchestrator.OrchestratorV2Shape,
  taskId: string,
): Effect.Effect<ThreadId> =>
  orchestrator.getThreadProjection(parentThreadId).pipe(
    Effect.orDie,
    Effect.flatMap((projection) => {
      const childThreadId = projection.subagents.find((task) => task.id === taskId)?.childThreadId;
      return childThreadId == null
        ? Effect.die(new Error(`Task ${taskId} has no conversation.`))
        : Effect.succeed(childThreadId);
    }),
  );

describe("task tools", () => {
  it.live("delegate, observe, follow up and cancel tasks by taskId only", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("mcp-task-tools");
        const policyOwner = yield* makeModelPolicy(DEFAULT_MODEL_POLICY, {});
        const delegationOwner = yield* Delegation.make(true);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeDeterministicAdapter({
            instanceId: creditInstanceId,
            driver: ProviderDriverKind.make("codex"),
            capabilities: CodexProviderCapabilitiesV2,
            capturedTurns,
            shouldComplete: () => true,
            response: () => "Credit must not be selected implicitly",
          }),
          makeDeterministicAdapter({
            instanceId: codexInstanceId,
            driver: ProviderDriverKind.make("codex"),
            capabilities: {
              ...CodexProviderCapabilitiesV2,
              turns: { ...CodexProviderCapabilitiesV2.turns, supportsActiveSteering: false },
            },
            capturedTurns,
            shouldComplete: (turn) => turn.threadId !== parentThreadId,
            response: (turn) => `Codex completed: ${turn.message.text}`,
          }),
          makeDeterministicAdapter({
            instanceId: claudeInstanceId,
            driver: ProviderDriverKind.make("claudeAgent"),
            capabilities: ClaudeProviderCapabilitiesV2,
            capturedTurns,
            shouldComplete: (turn) => turn.message.text !== cancellationPrompt,
            backgroundCommand: (turn) =>
              turn.message.text === delegatedPrompt ? "pnpm dev" : undefined,
            response: (turn) =>
              turn.message.text === delegatedPrompt
                ? delegatedResult
                : `Claude completed: ${turn.message.text}`,
          }),
        ]);
        // Wakes are observed, not started, so the parent turn stays put.
        const layerContinuationProbe = Layer.succeed(
          ProviderContinuationRequests.ProviderContinuationRequests,
          { offer: () => Effect.void, take: Effect.never },
        );
        const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
          { name: "mcp-task-tools", runtimePolicyOverride: { cwd } },
          layerRegistry,
        ).pipe(Layer.provide(layerContinuationProbe));
        const layerOrchestration = Layer.merge(
          layerOrchestrator,
          ThreadManagementService.layer.pipe(
            Layer.provide(layerOrchestrator),
            Layer.provide(ServerSettings.layerTest()),
            Layer.provide(
              CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
            ),
          ),
        );
        const reasoning: ProviderOptionDescriptor = {
          id: "reasoningEffort",
          label: "Reasoning effort",
          type: "select",
          options: [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
          ],
        };
        const claudeSnapshot = makeProviderSnapshot({
          instanceId: claudeInstanceId,
          driver: ProviderDriverKind.make("claudeAgent"),
          model: claudeModel,
        });
        const layerProviderRegistry = ProviderRegistryMock.layer([
          {
            ...makeProviderSnapshot({
              instanceId: creditInstanceId,
              driver: ProviderDriverKind.make("codex"),
              model: "gpt-6.1-sol",
            }),
            source: "nodex",
          },
          makeProviderSnapshot({
            instanceId: codexInstanceId,
            driver: ProviderDriverKind.make("codex"),
            model: codexModel,
            optionDescriptors: [reasoning],
          }),
          {
            ...claudeSnapshot,
            models: [
              {
                slug: claudeFirstModel,
                name: claudeFirstModel,
                isCustom: false,
                capabilities: null,
              },
              ...claudeSnapshot.models,
              {
                slug: claudeRecommendedModel,
                name: claudeRecommendedModel,
                isCustom: false,
                capabilities: null,
                isDefault: true,
              },
            ],
          },
          makeProviderSnapshot({
            instanceId: ProviderInstanceId.make("opencode"),
            driver: ProviderDriverKind.make("opencode"),
            model: "opencode/test",
          }),
        ]);
        const layerTest = layerToolkit.pipe(
          Layer.provideMerge(OrchestratorMcp.layer),
          Layer.provide(
            ServerConfig.layerTest(process.cwd(), { prefix: "nodex-task-config-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
          ),
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provideMerge(layerOrchestration),
          Layer.provide(SqlitePersistence.layerMemory),
          Layer.provide(layerRegistry),
          Layer.provide(layerProviderRegistry),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(NodeServices.layer),
          Layer.provide(Layer.succeed(RuntimeModelPolicy, policyOwner)),
          Layer.provide(Layer.succeed(Delegation.RuntimeDelegation, delegationOwner)),
        );

        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const server = yield* McpServer.McpServer;
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:mcp-task-parent:create"),
            threadId: parentThreadId,
            projectId,
            title: "Task parent",
            modelSelection: codexSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:mcp-task-parent:start"),
            threadId: parentThreadId,
            messageId: MessageId.make("message:mcp-task-parent:start"),
            text: parentPrompt,
            attachments: [],
            modelSelection: codexSelection,
            dispatchMode: { type: "start_immediately" },
          });
          const parent = yield* waitForProjection(
            orchestrator,
            parentThreadId,
            (projection) =>
              projection.runs.some((run) => run.status === "running") &&
              projection.providerTurns.some((turn) => turn.status === "running"),
          );
          const parentRun = parent.runs[0]!;
          const invoke = (
            name: string,
            args: Record<string, unknown>,
            ...granted: ReadonlyArray<McpInvocationContext.McpCapability>
          ) =>
            server.callTool({ name, arguments: args }).pipe(
              Effect.provideService(ExecutionHost.McpTurnAdmission, {
                actor: {
                  runtimeId: "runtime-mcp-task",
                  runtimeGeneration: "generation-mcp-task",
                  projectId,
                  threadId: parentThreadId,
                  runId: parentRun.id,
                  attemptId: parentRun.activeAttemptId!,
                  providerInstanceId: codexInstanceId,
                  providerSessionId: parent.providerThreads[0]!.providerSessionId!,
                  providerThreadId: parent.providerThreads[0]!.id,
                  nativeGeneration: 1,
                  nativeThreadRef: parent.providerThreads[0]!.nativeThreadRef,
                  cwd,
                },
                requestId: undefined,
                assertCurrent: () => Effect.void,
              }),
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                scopeFor(parentThreadId, codexInstanceId, ...granted),
              ),
              Effect.provideService(McpSchema.McpServerClient, client),
            );
          // Every structured result conforms to the schema the tool publishes.
          const call = (name: string, args: Record<string, unknown>) =>
            Effect.gen(function* () {
              const result = yield* invoke(name, args);
              expect(result.isError, `${name}: ${JSON.stringify(result.content)}`).not.toBe(true);
              const definition = server.tools.find(({ tool }) => tool.name === name)!;
              const validate = new AjvJsonSchemaValidator().getValidator(
                definition.tool.outputSchema! as JsonSchemaType,
              );
              expect(validate(result.structuredContent).valid, name).toBe(true);
              return result.structuredContent;
            });

          expect(server.tools.map(({ tool }) => tool.name).toSorted()).toEqual([
            "delegate_task",
            "list_agent_models",
            "stop_workflow",
            "task_cancel",
            "task_question",
            "task_read",
            "task_send",
            "task_status",
            "task_wait",
            "update_steps",
          ]);

          const models = yield* decodeModels(yield* call("list_agent_models", {})).pipe(
            Effect.orDie,
          );
          expect(models.inherited).toEqual({
            providerInstanceId: codexInstanceId,
            model: codexModel,
            interactionMode: "default",
          });
          expect(
            models.providers.find((p) => p.providerInstanceId === codexInstanceId),
          ).toMatchObject({ available: true, models: [{ id: codexModel, options: [reasoning] }] });
          const opencode = models.providers.find((p) => p.driverKind === "opencode");
          expect(opencode?.available).toBe(false);
          expect(opencode?.constraints.length).toBeGreaterThan(0);
          expect(
            models.providers.find((provider) => provider.providerInstanceId === creditInstanceId)
              ?.models,
          ).toEqual([]);

          // A next-turn picker change must not change this Run's credit authority.
          yield* orchestrator.dispatch({
            type: "thread.model-selection.set",
            commandId: CommandId.make("caller-next-turn-credit"),
            threadId: parentThreadId,
            modelSelection: {
              instanceId: ProviderInstanceId.make("nodex_codex_00000000000000000000000000000000"),
              model: "gpt-6.1-sol",
            },
          });
          const stillNative = yield* decodeModels(yield* call("list_agent_models", {})).pipe(
            Effect.orDie,
          );
          expect(stillNative.inherited?.providerInstanceId).toBe(codexInstanceId);
          const deniedCredit = declaredFailure(
            yield* invoke("delegate_task", {
              task: "Must not spend credit",
              target: {
                providerInstanceId: "nodex_codex_00000000000000000000000000000000",
                model: "gpt-6.1-sol",
              },
            }),
          );
          expect(deniedCredit).toMatchObject({ code: "credit_requires_person" });
          const creditChoice = setDefaultModel(
            DEFAULT_MODEL_POLICY,
            { instanceId: creditInstanceId, driver: "codex" },
            "gpt-6.1-sol",
          );
          yield* policyOwner.replace({ policy: creditChoice, providers: {} });
          expect(
            declaredFailure(
              yield* invoke("delegate_task", {
                task: "Must not choose a credit model",
                target: { providerInstanceId: creditInstanceId },
              }),
            ),
          ).toMatchObject({ code: "model_unavailable" });
          yield* orchestrator.dispatch({
            type: "thread.model-selection.set",
            commandId: CommandId.make("caller-next-turn-native"),
            threadId: parentThreadId,
            modelSelection: codexSelection,
          });
          const claudePolicyProvider = { instanceId: claudeInstanceId, driver: "claudeAgent" };
          const claudeChosen = setDefaultModel(
            DEFAULT_MODEL_POLICY,
            claudePolicyProvider,
            claudeModel,
          );
          const choiceOff = setModelOn(claudeChosen, claudePolicyProvider, claudeModel, false);
          const claudeOff = [claudeFirstModel, claudeRecommendedModel].reduce(
            (policy, model) => setModelOn(policy, claudePolicyProvider, model, false),
            choiceOff,
          );
          yield* policyOwner.replace({ policy: claudeOff, providers: {} });
          const deniedExplicit = declaredFailure(
            yield* invoke("delegate_task", {
              task: "Must not start",
              target: { providerInstanceId: claudeInstanceId, model: claudeModel },
            }),
          );
          expect(deniedExplicit).toMatchObject({ code: "model_off" });
          const deniedFirst = declaredFailure(
            yield* invoke("delegate_task", {
              task: "Must not choose first",
              target: { providerInstanceId: claudeInstanceId },
            }),
          );
          expect(deniedFirst).toMatchObject({ code: "model_unavailable" });
          const deniedDriver = declaredFailure(
            yield* invoke("delegate_task", {
              task: "Must not choose driver",
              target: { driverKind: "claudeAgent" },
            }),
          );
          expect(deniedDriver).toMatchObject({ code: "provider_unavailable" });
          yield* policyOwner.replace({ policy: claudeChosen, providers: {} });
          // Async delegation, then an explicit wait for its result.
          const delegateArgs = {
            task: delegatedPrompt,
            target: { providerInstanceId: claudeInstanceId },
            idempotencyKey: "delegate-boundary",
          };
          const started = yield* decodeTaskView(yield* call("delegate_task", delegateArgs)).pipe(
            Effect.orDie,
          );
          expect(started).toMatchObject({
            providerInstanceId: claudeInstanceId,
            model: claudeModel,
            waitTimedOut: false,
          });
          const childThreadId = yield* childThreadOf(orchestrator, started.taskId);
          expectNoConversationIdentity(started, childThreadId);
          const retried = yield* decodeTaskView(yield* call("delegate_task", delegateArgs)).pipe(
            Effect.orDie,
          );
          expect(retried.taskId).toBe(started.taskId);
          const malformedRetry = yield* invoke("delegate_task", {
            ...delegateArgs,
            idempotencyKey: "x".repeat(129),
          }).pipe(Effect.flip);
          expect(malformedRetry._tag).toBe("InvalidParams");
          expect(malformedRetry.message).toContain("idempotencyKey");

          // Agents copy the task id into every task tool call; it stays short and unescaped.
          expect(started.taskId.length).toBeLessThanOrEqual(32);
          expect(started.taskId).not.toContain("%");

          for (const name of ["task_wait", "task_status", "delegate_task", "task_read"]) {
            const response = yield* invoke(
              name,
              name === "delegate_task"
                ? { ...delegateArgs, idempotencyKey: "delegate-with-result", mode: "wait" }
                : {
                    taskId: started.taskId,
                    ...(name === "task_wait" ? { timeoutMs: 30_000 } : {}),
                  },
            );
            expect(response.isError, `${name}: ${JSON.stringify(response.content)}`).not.toBe(true);
            expect(response._meta?.[TASK_RESULT_DELIVERY_META], name).toMatchObject({
              threadId: parentThreadId,
              runId: parentRun.id,
              attemptId: parentRun.activeAttemptId,
              providerThreadId: parent.providerThreads[0]!.id,
              nativeThreadId: parent.providerThreads[0]!.nativeThreadRef!.nativeId,
              results: [
                {
                  taskId:
                    name === "delegate_task"
                      ? (response.structuredContent as typeof TaskView.Type).taskId
                      : started.taskId,
                  transferId: expect.any(String),
                },
              ],
            });
            expect(response.structuredContent).not.toHaveProperty("resultContextTransferId");
          }
          const waited = yield* decodeTaskView(
            yield* call("task_wait", { taskId: started.taskId, timeoutMs: 30_000 }),
          ).pipe(Effect.orDie);
          expect(waited).toMatchObject({
            taskId: started.taskId,
            status: "completed",
            workState: "result_available",
            summary: delegatedResult,
            backgroundWork: [{ name: "pnpm dev", startedAt: expect.any(String) }],
            latestResult: { status: "completed", summary: delegatedResult },
            hasPendingFollowUps: false,
            waitTimedOut: false,
          });
          const status = yield* decodeTaskView(
            yield* call("task_status", { taskId: started.taskId }),
          ).pipe(Effect.orDie);
          expect(status.backgroundWork).toEqual(waited.backgroundWork);
          expect(yield* Ref.get(capturedTurns)).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                threadId: childThreadId,
                runtimeMode: "approval-required",
              }),
            ]),
          );
          const acknowledged = yield* waitForProjection(
            orchestrator,
            parentThreadId,
            (projection) =>
              projection.subagents.find((task) => task.id === started.taskId)?.completionDelivery
                ?.state === "acknowledged",
          );
          expect(
            acknowledged.subagents.find((task) => task.id === started.taskId)?.completionDelivery,
          ).toMatchObject({ state: "acknowledged", observedByRunId: parentRun.id });

          // The subagent asks the same tools; who may start more Agents is decided above it.
          const child = yield* orchestrator.getThreadProjection(childThreadId);
          const childRun = child.runs[0]!;
          const childProviderThread = child.providerThreads[0]!;
          const invokeAsChild = (name: string, args: Record<string, unknown>) =>
            server.callTool({ name, arguments: args }).pipe(
              Effect.provideService(ExecutionHost.McpTurnAdmission, {
                actor: {
                  runtimeId: "runtime-mcp-task",
                  runtimeGeneration: "generation-mcp-task",
                  projectId,
                  threadId: childThreadId,
                  runId: childRun.id,
                  attemptId: child.attempts.find((attempt) => attempt.runId === childRun.id)!.id,
                  providerInstanceId: claudeInstanceId,
                  providerSessionId: childProviderThread.providerSessionId!,
                  providerThreadId: childProviderThread.id,
                  nativeGeneration: 1,
                  nativeThreadRef: childProviderThread.nativeThreadRef,
                  cwd,
                },
                requestId: undefined,
                assertCurrent: () => Effect.void,
              }),
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                scopeFor(childThreadId, claudeInstanceId),
              ),
              Effect.provideService(McpSchema.McpServerClient, client),
            );

          // Steps belong to the reply that lists them, and a step may be a delegated task's.
          const stepsOf = (threadId: ThreadId) =>
            orchestrator.getThreadProjection(threadId).pipe(
              Effect.map(({ turnItems }) =>
                turnItems.flatMap((item) =>
                  item.type === "todo_list"
                    ? [
                        {
                          runId: item.runId,
                          steps: item.steps,
                          continuesRunId: item.continuesRunId,
                        },
                      ]
                    : [],
                ),
              ),
            );
          expect(declaredFailure(yield* invoke("update_steps", { steps: ["Look"] }))).toMatchObject(
            { code: "capability_denied", message: expect.stringContaining("your own plan") },
          );
          // A task that still knows the tool learns where its work belongs instead.
          expect(
            declaredFailure(yield* invokeAsChild("update_steps", { steps: ["Look"] })),
          ).toMatchObject({
            code: "capability_denied",
            message: expect.stringContaining("return your result"),
          });
          const listed = yield* invoke(
            "update_steps",
            {
              goal: "The boundary is documented",
              steps: ["Look", "Delegate", "Write"],
              done: [1],
              tasks: [{ step: 2, taskId: started.taskId }],
            },
            "steps",
          );
          expect(listed.isError, JSON.stringify(listed.content)).not.toBe(true);
          // The task was already back when its step was linked, so the step stands as it does.
          expect(listed.structuredContent).toEqual({
            done: 2,
            total: 3,
            current: { step: 3, text: "Write" },
          });
          const delegatedStep = (taskId: string) => [
            {
              runId: parentRun.id,
              steps: [
                { text: "Look", status: "completed" },
                {
                  text: "Delegate",
                  status: "completed",
                  task: { taskId, threadId: childThreadId },
                },
                { text: "Write", status: "running" },
              ],
            },
          ];
          expect(yield* stepsOf(parentThreadId)).toMatchObject(delegatedStep(started.taskId));
          expect(
            declaredFailure(yield* invoke("update_steps", { done: [9] }, "steps")),
          ).toMatchObject({ message: expect.stringContaining("There is no step 9") });
          const childDelegation = () =>
            invokeAsChild("list_agent_models", {}).pipe(
              Effect.flatMap((result) => decodeModels(result.structuredContent)),
              Effect.orDie,
              Effect.map(({ delegation }) => delegation),
            );
          const nested = {
            task: "Delegate once more",
            target: { providerInstanceId: codexInstanceId },
          };
          expect(yield* childDelegation()).toEqual({ allowed: true, reason: null });
          expect(models.delegation).toEqual({ allowed: true, reason: null });
          // An Agent the conversation has moved away from hears one refusal from both tools.
          const invokeAsPreviousAgent = (name: string, args: Record<string, unknown>) =>
            server.callTool({ name, arguments: args }).pipe(
              Effect.provideService(ExecutionHost.McpTurnAdmission, {
                actor: {
                  runtimeId: "runtime-mcp-task",
                  runtimeGeneration: "generation-mcp-task",
                  projectId,
                  threadId: parentThreadId,
                  source: "native-session",
                  runId: null,
                  attemptId: null,
                  incarnationId: "previous-agent",
                  providerInstanceId: claudeInstanceId,
                  providerSessionId: parent.providerThreads[0]!.providerSessionId!,
                  providerThreadId: parent.providerThreads[0]!.id,
                  nativeGeneration: 1,
                  nativeThreadRef: null,
                  cwd,
                },
                requestId: undefined,
                assertCurrent: () => Effect.void,
              }),
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                scopeFor(parentThreadId, claudeInstanceId),
              ),
              Effect.provideService(McpSchema.McpServerClient, client),
            );
          const movedAway = declaredFailure(yield* invokeAsPreviousAgent("delegate_task", nested));
          expect(movedAway).toMatchObject({ code: "parent_not_active" });
          expect(
            (yield* decodeModels(
              (yield* invokeAsPreviousAgent("list_agent_models", {})).structuredContent,
            ).pipe(Effect.orDie)).delegation,
          ).toEqual({ allowed: false, reason: movedAway.message });
          // Off in Settings, then answered otherwise by the conversation, then off for it alone.
          yield* delegationOwner.replace(false);
          expect(declaredFailure(yield* invokeAsChild("delegate_task", nested))).toMatchObject({
            code: "delegation_denied",
            message: DELEGATION_REFUSAL_MESSAGE.settings,
          });
          expect(yield* childDelegation()).toEqual({
            allowed: false,
            reason: DELEGATION_REFUSAL_MESSAGE.settings,
          });
          const choose = (subagentsMayDelegate: boolean | null, ordinal: number) =>
            orchestrator.dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make(`subagent-delegation-${ordinal}`),
              threadId: parentThreadId,
              subagentsMayDelegate,
            });
          yield* choose(true, 1);
          expect(yield* childDelegation()).toEqual({ allowed: true, reason: null });
          yield* delegationOwner.replace(true);
          yield* choose(false, 2);
          expect(declaredFailure(yield* invokeAsChild("delegate_task", nested))).toMatchObject({
            code: "delegation_denied",
            message: DELEGATION_REFUSAL_MESSAGE.conversation,
          });
          // Only the lead holds the conversation's choice, and its lead still delegates.
          const childChoice = yield* orchestrator
            .dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make("subagent-delegation-child"),
              threadId: childThreadId,
              subagentsMayDelegate: true,
            })
            .pipe(Effect.flip);
          expect(String(childChoice.cause)).toContain("Only a conversation's lead");
          expect(
            (yield* decodeModels(yield* call("list_agent_models", {})).pipe(Effect.orDie))
              .delegation,
          ).toEqual({ allowed: true, reason: null });
          yield* choose(null, 3);
          expect(
            (yield* orchestrator.getThreadProjection(parentThreadId)).thread,
          ).not.toHaveProperty("subagentsMayDelegate");
          expect(yield* childDelegation()).toEqual({ allowed: true, reason: null });
          // A delegator can withhold delegation from one task; the lead's choice stays its own.
          yield* choose(true, 4);
          const withheld = yield* decodeTaskView(
            yield* call("delegate_task", {
              task: "Do this without more Agents",
              target: { providerInstanceId: claudeInstanceId, model: claudeModel },
              mayDelegate: false,
            }),
          ).pipe(Effect.orDie);
          const withheldThread = (yield* orchestrator.getThreadProjection(
            yield* childThreadOf(orchestrator, withheld.taskId),
          )).thread;
          expect(withheldThread.mayDelegate).toBe(false);
          expect(withheldThread).not.toHaveProperty("subagentsMayDelegate");
          expect(child.thread).not.toHaveProperty("mayDelegate");
          yield* choose(null, 5);

          yield* policyOwner.replace({ policy: claudeOff, providers: {} });
          expect(
            declaredFailure(
              yield* invoke("task_send", { taskId: started.taskId, message: "Must not continue" }),
            ),
          ).toMatchObject({ code: "model_off" });
          yield* policyOwner.replace({ policy: DEFAULT_MODEL_POLICY, providers: {} });
          // The task's conversation is readable through its taskId only.
          const read = yield* decodeTaskRead(
            yield* call("task_read", { taskId: started.taskId, limit: 10 }),
          ).pipe(Effect.orDie);
          expect(read.conversation).toMatchObject({
            taskId: started.taskId,
            providerInstanceId: claudeInstanceId,
            model: claudeModel,
            status: "completed",
          });
          expect(
            read.items.map((item) => [
              item.type,
              item.content.format === "text" ? item.content.text : null,
            ]),
          ).toEqual(
            expect.arrayContaining([
              ["user_message", delegatedPrompt],
              ["assistant_message", delegatedResult],
            ]),
          );
          expect(
            read.items.every(
              (item) =>
                !Object.hasOwn(item, "sourceThreadId") && !Object.hasOwn(item, "senderThreadId"),
            ),
          ).toBe(true);
          const truncated = yield* decodeTaskRead(
            yield* call("task_read", { taskId: started.taskId, limit: 1, maxCharsPerItem: 5 }),
          ).pipe(Effect.orDie);
          expect(truncated.items[0]).toMatchObject({
            type: "assistant_message",
            content: {
              format: "text",
              text: delegatedResult.slice(0, 5),
              offset: 0,
              totalChars: delegatedResult.length,
            },
          });
          const continuation = truncated.items[0]!.content.nextCursor;
          expect(continuation).not.toBeNull();
          const continued = yield* decodeTaskRead(
            yield* call("task_read", { taskId: started.taskId, cursor: continuation }),
          ).pipe(Effect.orDie);
          expect(continued.items[0]).toMatchObject({
            id: truncated.items[0]!.id,
            content: {
              format: "text",
              text: delegatedResult.slice(5),
              offset: 5,
              nextCursor: null,
            },
          });
          const pointed = yield* decodeTaskRead(
            yield* call("task_read", {
              taskId: started.taskId,
              itemId: truncated.items[0]!.id,
              textOffset: 5,
            }),
          ).pipe(Effect.orDie);
          expect(pointed.items[0]?.content).toEqual(continued.items[0]!.content);
          const routedByThread = yield* invoke("task_read", {
            taskId: started.taskId,
            sourceThreadId: childThreadId,
          }).pipe(Effect.flip);
          expect(routedByThread._tag).toBe("InvalidParams");
          const misspelled = yield* invoke("task_read", { taskId: started.taskId, after: 3 }).pipe(
            Effect.flip,
          );
          expect(misspelled._tag).toBe("InvalidParams");

          // A follow-up after the result becomes its own task.
          const followUp = yield* decodeTaskSend(
            yield* call("task_send", {
              taskId: started.taskId,
              message: followUpPrompt,
              idempotencyKey: "follow-up-boundary",
            }),
          ).pipe(Effect.orDie);
          expect(followUp.taskId).not.toBe(started.taskId);
          // The conversation stays addressable through the original task.
          expect(followUp.conversationTaskId).toBe(started.taskId);
          expect(followUp.delivery).toBe("started");
          const followUpRetry = yield* decodeTaskSend(
            yield* call("task_send", {
              taskId: started.taskId,
              message: followUpPrompt,
              idempotencyKey: "follow-up-boundary",
            }),
          ).pipe(Effect.orDie);
          expect(followUpRetry.taskId).toBe(followUp.taskId);
          // Both handles address the same conversation, but are different public arguments.
          expect(
            declaredFailure(
              yield* invoke("task_send", {
                taskId: followUp.taskId,
                message: followUpPrompt,
                idempotencyKey: "follow-up-boundary",
              }),
            ),
          ).toMatchObject({ code: "idempotency_key_reused" });

          const followUpDone = yield* decodeTaskView(
            yield* call("task_wait", { taskId: followUp.taskId }),
          ).pipe(Effect.orDie);
          expect(followUpDone).toMatchObject({
            status: "completed",
            summary: `Claude completed: ${followUpPrompt}`,
          });
          // The follow-up took the step up again and finished it.
          expect(yield* stepsOf(parentThreadId)).toMatchObject(delegatedStep(followUp.taskId!));
          // A later reply can move an unfinished list along; the earlier reply keeps its record, and
          // the later list names it, so the conversation shows those steps once.
          const [firstRun, laterRun] = (yield* orchestrator.getThreadProjection(childThreadId))
            .runs;
          for (const [index, { runId, change }] of [
            { runId: firstRun!.id, change: { steps: ["Inspect", "Report"], done: [1] } },
            { runId: laterRun!.id, change: { done: [2] } },
          ].entries())
            yield* orchestrator.dispatch({
              type: "run.steps.update",
              commandId: CommandId.make(`command:mcp-task-steps:${index}`),
              threadId: childThreadId,
              runId,
              change,
            });
          expect(yield* stepsOf(childThreadId)).toMatchObject([
            { runId: firstRun!.id, steps: [{ status: "completed" }, { status: "running" }] },
            {
              runId: laterRun!.id,
              continuesRunId: firstRun!.id,
              steps: [
                { text: "Inspect", status: "completed" },
                { text: "Report", status: "completed" },
              ],
            },
          ]);
          // A wake carries on the work, so it opens with the list that work left unfinished.
          yield* orchestrator.dispatch({
            type: "run.steps.update",
            commandId: CommandId.make("command:mcp-task-steps:revised"),
            threadId: childThreadId,
            runId: laterRun!.id,
            change: { steps: ["Inspect", "Report", "Wait for CI"] },
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("command:mcp-task-steps:wake"),
            threadId: childThreadId,
            messageId: MessageId.make("message:mcp-task-steps:wake"),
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
          expect((yield* stepsOf(childThreadId)).slice(1)).toMatchObject([
            { runId: laterRun!.id, continuesRunId: firstRun!.id },
            {
              continuesRunId: laterRun!.id,
              steps: [
                { text: "Inspect", status: "completed" },
                { text: "Report", status: "completed" },
                { text: "Wait for CI", status: "running" },
              ],
            },
          ]);
          expect(
            yield* decodeTaskView(yield* call("task_status", { taskId: started.taskId })).pipe(
              Effect.orDie,
            ),
          ).toMatchObject({
            summary: delegatedResult,
            latestResult: { status: "completed", summary: `Claude completed: ${followUpPrompt}` },
          });

          // A bounded wait returns without cancelling; cancel stops the task.
          yield* policyOwner.replace({ policy: choiceOff, providers: {} });
          const blocking = yield* decodeTaskView(
            yield* call("delegate_task", {
              task: cancellationPrompt,
              target: { providerInstanceId: claudeInstanceId },
              mode: "wait",
              timeoutMs: 50,
              idempotencyKey: "delegate-blocking",
            }),
          ).pipe(Effect.orDie);
          expect(blocking).toMatchObject({
            model: claudeRecommendedModel,
            waitTimedOut: true,
            workState: "working",
          });
          yield* policyOwner.replace({ policy: DEFAULT_MODEL_POLICY, providers: {} });
          const blockingChild = yield* childThreadOf(orchestrator, blocking.taskId);
          const claude = yield* waitForProjection(orchestrator, blockingChild, (projection) =>
            projection.providerTurns.some((turn) => turn.status === "running"),
          );
          const claudeRun = claude.runs.find((run) => run.status === "running")!;
          const claudeThread = claude.providerThreads.find(
            (thread) => thread.id === claudeRun.providerThreadId,
          )!;
          const claudeScope = scopeFor(blockingChild, claudeInstanceId);
          let bridge!: HostBridge["Service"];
          bridge = yield* makeHostBridge(
            { home: cwd, cwd, providers: {}, host: { tools: [] } },
            (event) =>
              event.type === "host.request"
                ? Effect.suspend(() =>
                    bridge.accept({ type: "host.result", id: event.id, success: true, output: {} }),
                  ).pipe(Effect.orDie, Effect.asVoid)
                : Effect.void,
          ).pipe(
            Effect.provide(NodeServices.layer),
            Effect.provideService(ServerEnvironmentIdentity, {
              getEnvironmentId: Effect.succeed(claudeScope.environmentId),
            }),
          );
          const claudeIdentity = {
            nativeDriver: ProviderDriverKind.make("claudeAgent"),
            projectId,
            threadId: blockingChild,
            runId: claudeRun.id,
            attemptId: claudeRun.activeAttemptId!,
            providerInstanceId: claudeInstanceId,
            providerSessionId: claudeThread.providerSessionId!,
            providerThreadId: claudeThread.id,
            nativeGeneration: 1,
            nativeThreadRef: claudeThread.nativeThreadRef,
            cwd,
          };
          yield* bridge.registerNativeSession({
            ...claudeIdentity,
            credentialId: claudeScope.thread.providerSessionId,
          });
          yield* bridge.prepareTurn(claudeIdentity);
          const admit = yield* makeIngress(() => true).pipe(
            Effect.provideService(HostBridge, bridge),
          );
          const post = (body: unknown, headers?: HeadersInit) =>
            HttpServerRequest.fromWeb(
              new Request("http://127.0.0.1/mcp", {
                method: "POST",
                ...(headers === undefined ? {} : { headers }),
                body: JSON.stringify(body),
              }),
            );
          const profileId = "mcp:claude-task";
          const initialize = post({ method: "initialize", id: 1 });
          yield* HttpEffect.toHandled(
            admit(
              Effect.succeed(
                HttpServerResponse.empty({ headers: { "mcp-session-id": profileId } }),
              ),
              claudeScope,
              initialize,
            ),
            () => Effect.void,
          ).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, initialize));
          const params = { name: "delegate_task", arguments: { ...nested, mode: "async" } };
          const delegatedByClaude = yield* admit(
            server.callTool(params).pipe(
              Effect.provideService(McpSchema.McpServerClient, client),
              Effect.orDie,
              Effect.map((result) => HttpServerResponse.jsonUnsafe(result)),
            ),
            claudeScope,
            post({ method: "tools/call", id: 2, params }, { "mcp-session-id": profileId }),
          );
          if (delegatedByClaude.body._tag !== "Uint8Array") throw new Error("Expected tool result");
          const nestedTask = yield* decodeTaskView(
            JSON.parse(new TextDecoder().decode(delegatedByClaude.body.body)).structuredContent,
          ).pipe(Effect.orDie);
          expect((yield* orchestrator.getThreadProjection(blockingChild)).subagents).toContainEqual(
            expect.objectContaining({ id: nestedTask.taskId, runId: claudeRun.id }),
          );
          const timedOutWait = yield* decodeTaskView(
            yield* call("task_wait", { taskId: blocking.taskId, timeoutMs: 20 }),
          ).pipe(Effect.orDie);
          expect(timedOutWait).toMatchObject({ waitTimedOut: true, status: "running" });
          const unboundWait = yield* server
            .callTool({
              name: "task_wait",
              arguments: { taskId: blocking.taskId, timeoutMs: 20 },
            })
            .pipe(
              Effect.provideService(ExecutionHost.McpTurnAdmission, undefined),
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                scopeFor(parentThreadId, codexInstanceId),
              ),
              Effect.provideService(McpSchema.McpServerClient, client),
            );
          expect(unboundWait.isError).not.toBe(true);
          expect(yield* decodeTaskView(unboundWait.structuredContent)).toMatchObject({
            waitTimedOut: true,
            status: "running",
          });
          const cancelled = yield* decodeTaskCancel(
            yield* call("task_cancel", {
              taskId: blocking.taskId,
              idempotencyKey: "cancel-blocking",
            }),
          ).pipe(Effect.orDie);
          // The Agent may already have stopped by the time the answer is read.
          expect(cancelled.taskId).toBe(blocking.taskId);
          expect(["cancel_requested", "cancelled", "interrupted"]).toContain(cancelled.status);
          const stopped = yield* decodeTaskView(
            yield* call("task_wait", { taskId: blocking.taskId }),
          ).pipe(Effect.orDie);
          expect(["cancelled", "interrupted"]).toContain(stopped.status);

          const restartCut = yield* decodeTaskView(
            yield* call("delegate_task", {
              task: cancellationPrompt,
              target: { providerInstanceId: claudeInstanceId },
              mode: "async",
              idempotencyKey: "delegate-restart-cut",
            }),
          ).pipe(Effect.orDie);
          const cutChildId = yield* childThreadOf(orchestrator, restartCut.taskId);
          const cutChild = yield* waitForProjection(orchestrator, cutChildId, (projection) =>
            projection.runs.some((run) => run.status === "running"),
          );
          const cutRun = cutChild.runs.at(-1)!;
          const cutAt = yield* DateTime.now;
          const sink = yield* EventSink.EventSinkV2;
          yield* sink.writeWithEffects({
            commandId: CommandId.make("command:mcp-restart-cut"),
            events: [
              {
                id: EventId.make("event:mcp-restart-cut"),
                type: "run.updated",
                threadId: cutChildId,
                runId: cutRun.id,
                occurredAt: cutAt,
                payload: { ...cutRun, status: "interrupted", completedAt: cutAt },
              },
            ],
            effects: [
              {
                id: `effect:restart-continuation:${cutRun.id}`,
                commandId: CommandId.make("command:mcp-restart-cut"),
                threadId: cutChildId,
                request: { type: "provider-runtime.continue", sourceRunId: cutRun.id },
                availableAt: DateTime.add(cutAt, { days: 1 }),
              },
            ],
          });
          expect(
            yield* decodeTaskView(yield* call("task_status", { taskId: restartCut.taskId })),
          ).toMatchObject({ status: "running", workState: "waiting_for_children" });
          expect(
            yield* decodeTaskCancel(
              yield* call("task_cancel", {
                taskId: restartCut.taskId,
                idempotencyKey: "cancel-restart-cut",
              }),
            ),
          ).toEqual({ taskId: restartCut.taskId, status: "interrupted" });
          expect(
            (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
              (task) => task.id === restartCut.taskId,
            )?.completionDelivery?.state,
          ).toBe("disposed");

          const clamped = yield* decodeTaskRead(
            yield* call("task_read", { limit: 1000, maxCharsPerItem: 1000000 }),
          ).pipe(Effect.orDie);
          expect(clamped.page.limit).toBe(100);
          const zero = yield* invoke("task_read", { limit: 0 }).pipe(Effect.flip);
          expect(zero._tag).toBe("InvalidParams");

          // Omitting taskId reads the caller's own conversation.
          const own = yield* decodeTaskRead(
            yield* call("task_read", { view: "activity", limit: 100 }),
          ).pipe(Effect.orDie);
          expect(own.conversation).toMatchObject({
            taskId: null,
            activeRunId: parentRun.id,
            providerInstanceId: codexInstanceId,
          });
          const ownItems = [...own.items];
          for (let cursor = own.page.nextCursor; cursor !== null;) {
            const next = yield* decodeTaskRead(yield* call("task_read", { cursor })).pipe(
              Effect.orDie,
            );
            ownItems.push(...next.items);
            cursor = next.page.nextCursor;
          }
          const ownUser = ownItems.find((item) => item.type === "user_message");
          expect(ownUser?.content).toMatchObject({
            format: "json",
            value: { source: "runtime", item: { text: parentPrompt } },
          });
          expect(
            ownItems
              .filter((item) => item.type === "subagent")
              .flatMap((item) =>
                item.content.format === "json" && item.content.value.item.type === "subagent"
                  ? [item.content.value.item.subagentId]
                  : [],
              ),
          ).toEqual(expect.arrayContaining([started.taskId, blocking.taskId]));
          expect(
            ownItems.every(
              (item) =>
                !Object.hasOwn(item, "sourceThreadId") && !Object.hasOwn(item, "senderThreadId"),
            ),
          ).toBe(true);

          // Delegated tasks are not workflows, and unknown tasks fail explicitly.
          expect(
            declaredFailure(yield* invoke("stop_workflow", { taskId: started.taskId })),
          ).toMatchObject({ code: "invalid_request" });
          expect(
            declaredFailure(yield* invoke("task_status", { taskId: "task:missing" })),
          ).toMatchObject({ code: "task_not_found" });
        }).pipe(Effect.provide(layerTest));
      }),
    ),
  );

  it.live("reports running and queued follow-ups from a Codex replay transcript", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("delegated-task-status");
        const rawTranscript = yield* readDelegatedTaskStatusTranscript();
        const transcript = yield* CodexOrchestratorReplayHarness.decodeTranscript(
          materializeReplayTranscriptWorkspace(rawTranscript, cwd),
        );
        const layerOrchestrator = ProviderReplayHarness.layerProviderReplay(
          {
            name: "delegated-task-status/codex",
            transcript,
            commands: [],
            runtimePolicyOverride: { cwd },
          },
          CodexOrchestratorReplayHarness,
        );
        const layerOrchestration = Layer.merge(
          layerOrchestrator,
          ThreadManagementService.layer.pipe(
            Layer.provide(layerOrchestrator),
            Layer.provide(ServerSettings.layerTest()),
            Layer.provide(
              CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
            ),
          ),
        );
        const layerTest = layerToolkit.pipe(
          Layer.provideMerge(OrchestratorMcp.layer),
          Layer.provide(
            ServerConfig.layerTest(process.cwd(), { prefix: "nodex-task-config-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
          ),
          Layer.provideMerge(McpServer.McpServer.layer),
          Layer.provideMerge(layerOrchestration),
          Layer.provide(SqlitePersistence.layerMemory),
          Layer.provide(
            CodexOrchestratorReplayHarness.makeProviderAdapterRegistryLayer(transcript).pipe(
              Layer.provide(McpProviderSessions.layer),
            ),
          ),
          Layer.provide(
            ProviderRegistryMock.layer([
              makeProviderSnapshot({
                instanceId: codexInstanceId,
                driver: ProviderDriverKind.make("codex"),
                model: codexModel,
              }),
            ]),
          ),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(NodeServices.layer),
        );

        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const threads = yield* ThreadManagementService.ThreadManagementService;
          const server = yield* McpServer.McpServer;
          const parentCreate = yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:mcp-replay-parent:create"),
            threadId: parentThreadId,
            projectId,
            title: "MCP replay parent",
            modelSelection: codexSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:mcp-replay-parent:start"),
            threadId: parentThreadId,
            messageId: MessageId.make("message:mcp-replay-parent:start"),
            text: "Keep this parent turn active while orchestration tools are tested.",
            attachments: [],
            modelSelection: codexSelection,
            dispatchMode: { type: "start_immediately" },
          });
          const awaitEvent = (
            threadId: ThreadId,
            afterSequence: number,
            matches: (stored: OrchestrationV2StoredEvent) => boolean,
            message: string,
          ) =>
            orchestrator
              .streamStoredEventsFrom({ threadId, afterSequence })
              .pipe(
                Stream.filter(matches),
                Stream.runHead,
                Effect.flatMap(
                  Option.match({ onNone: () => Effect.die(message), onSome: () => Effect.void }),
                ),
              );
          yield* awaitEvent(
            parentThreadId,
            parentCreate.sequence,
            (stored) =>
              stored.event.type === "provider-turn.updated" &&
              stored.event.payload.status === "running",
            "Parent provider turn did not start.",
          );

          const invoke = (name: string, args: Record<string, unknown>) =>
            server
              .callTool({ name, arguments: args })
              .pipe(
                Effect.provideService(
                  McpInvocationContext.McpInvocationContext,
                  scopeFor(parentThreadId, codexInstanceId),
                ),
                Effect.provideService(McpSchema.McpServerClient, client),
              );

          const { providerThreads } = yield* orchestrator.getThreadRecords(parentThreadId, [
            "providerThreads",
          ]);
          const providerThread = providerThreads[0]!;
          const delegationStart = yield* orchestrator.getThreadEventSequence(parentThreadId);
          const delegation = yield* invoke("delegate_task", {
            task: delegatedPrompt,
            target: { providerInstanceId: codexInstanceId, model: codexModel },
            mode: "async",
            idempotencyKey: "delegate-codex-replay-1",
          }).pipe(
            Effect.provideService(ExecutionHost.McpTurnAdmission, {
              actor: {
                source: "native-session",
                incarnationId: "mcp-replay-parent",
                runtimeId: "runtime-mcp-task",
                runtimeGeneration: "generation-mcp-task",
                projectId,
                threadId: parentThreadId,
                runId: null,
                attemptId: null,
                providerInstanceId: codexInstanceId,
                providerSessionId: providerThread.providerSessionId!,
                providerThreadId: providerThread.id,
                nativeGeneration: 1,
                nativeThreadRef: providerThread.nativeThreadRef,
                cwd,
              },
              requestId: undefined,
              assertCurrent: () => Effect.void,
            }),
          );
          const delegated = yield* decodeTaskView(delegation.structuredContent).pipe(Effect.orDie);
          const childThreadId = yield* childThreadOf(orchestrator, delegated.taskId);
          yield* awaitEvent(
            parentThreadId,
            delegationStart,
            (stored) =>
              stored.event.type === "context-transfer.created" &&
              stored.event.payload.type === "subagent_result" &&
              stored.event.payload.sourceThreadId === childThreadId,
            "Delegated result transfer was not created.",
          );
          const deliveryState = () =>
            orchestrator
              .getThreadProjection(parentThreadId)
              .pipe(
                Effect.map(
                  (projection) =>
                    projection.subagents.find((task) => task.id === delegated.taskId)
                      ?.completionDelivery?.state,
                ),
              );
          expect(yield* deliveryState()).not.toBe("acknowledged");
          const partialResult = yield* decodeTaskRead(
            (yield* invoke("task_read", {
              taskId: delegated.taskId,
              limit: 1,
              maxCharsPerItem: 5,
            })).structuredContent,
          ).pipe(Effect.orDie);
          expect(partialResult.items[0]!.content.nextCursor).not.toBeNull();
          expect(yield* deliveryState()).not.toBe("acknowledged");
          const readOwner = yield* OrchestratorMcp.OrchestratorMcpService;
          const resultProjection = yield* orchestrator.getThreadProjection(childThreadId);
          const finalItem = resultProjection.turnItems.find(
            (item) => item.type === "assistant_message" && item.text === delegatedResult,
          )!;
          const record = yield* threads.getVisibleTurnItemRecord({
            threadId: childThreadId,
            sourceThreadId: childThreadId,
            itemId: finalItem.id,
          });
          const content = yield* runtimeHistoryContent(record!, {
            format: "text",
            offset: 0,
            maxChars: 0,
            attachmentsDir: "/attachments",
          });
          const evidence = {
            itemId: finalItem.id,
            sourceThreadId: childThreadId,
            format: "text" as const,
            contentVersion: content.contentVersion,
            offset: 0,
            length: content.totalChars,
            totalChars: content.totalChars,
          };
          const parentRunId = (yield* orchestrator.getThreadShell(parentThreadId))!.activeRunId!;
          expect(
            (yield* readOwner.acknowledgeRead(scopeFor(parentThreadId, codexInstanceId), {
              threadId: childThreadId,
              callerRunId: parentRunId,
              items: [{ ...evidence, contentVersion: "wrong" }],
            })).acknowledged,
          ).toBe(0);
          expect(
            (yield* readOwner.acknowledgeRead(scopeFor(childThreadId, codexInstanceId), {
              threadId: childThreadId,
              items: [evidence],
            })).acknowledged,
          ).toBe(0);
          expect(yield* deliveryState()).not.toBe("acknowledged");
          if (finalItem.type !== "assistant_message")
            return yield* Effect.die("Expected final message");
          const finalMessage = resultProjection.messages.find(
            (message) => message.id === finalItem.messageId,
          )!;
          const eventSink = yield* EventSink.EventSinkV2;
          const longText = `${delegatedResult}${'漢😀\\"'.repeat(10000)}`;
          // Canonical owner pressure fixture: the same final result now requires many bounded responses.
          const replaceFinal = (text: string, suffix: string) =>
            eventSink.write({
              events: [
                {
                  id: EventId.make(`coverage:item:${suffix}`),
                  type: "turn-item.updated",
                  threadId: childThreadId,
                  runId: finalItem.runId!,
                  occurredAt: finalItem.updatedAt,
                  payload: { ...finalItem, text },
                },
                {
                  id: EventId.make(`coverage:message:${suffix}`),
                  type: "message.updated",
                  threadId: childThreadId,
                  runId: finalMessage.runId!,
                  occurredAt: finalMessage.updatedAt,
                  payload: { ...finalMessage, text },
                },
              ],
            });
          yield* replaceFinal(longText, "large");
          const readFinal = (
            request: { cursor?: string; textOffset?: number; maxCharsPerItem?: number } = {},
          ) =>
            readHistory({
              request: {
                ownerId: childThreadId,
                view: "activity",
                limit: 1,
                maxCharsPerItem: request.maxCharsPerItem ?? 100000,
                ...(request.cursor
                  ? { cursor: request.cursor }
                  : {
                      itemId: finalItem.id,
                      sourceThreadId: childThreadId,
                      runId: finalItem.runId!,
                      ...(request.textOffset === undefined
                        ? {}
                        : { textOffset: request.textOffset }),
                    }),
              },
              binding: "causal-parent-read",
              source: taskHistorySource(threads, childThreadId, "/attachments"),
              wrap: (history) =>
                history.availability === "available"
                  ? {
                      conversation: partialResult.conversation,
                      items: history.items,
                      page: history.page,
                    }
                  : { history },
            });
          const admit = (items: readonly ThreadReadEvidence[]) =>
            readOwner.acknowledgeRead(scopeFor(parentThreadId, codexInstanceId), {
              threadId: childThreadId,
              callerRunId: parentRunId,
              items,
            });
          const caller = yield* orchestrator.getThreadProjection(parentThreadId);
          const callerRun = caller.runs.find((run) => run.id === parentRunId)!;
          const readTaskPage = (cursor?: string) =>
            invoke("task_read", {
              taskId: delegated.taskId,
              limit: 1,
              maxCharsPerItem: 50000,
              view: "activity",
              ...(cursor ? { cursor } : {}),
            }).pipe(
              Effect.provideService(ExecutionHost.McpTurnAdmission, {
                actor: {
                  runtimeId: "runtime-mcp-task",
                  runtimeGeneration: "generation-mcp-task",
                  projectId,
                  threadId: parentThreadId,
                  runId: parentRunId,
                  attemptId: callerRun.activeAttemptId!,
                  providerInstanceId: codexInstanceId,
                  providerSessionId: caller.providerThreads[0]!.providerSessionId!,
                  providerThreadId: caller.providerThreads[0]!.id,
                  nativeGeneration: 1,
                  nativeThreadRef: caller.providerThreads[0]!.nativeThreadRef,
                  cwd,
                },
                requestId: undefined,
                assertCurrent: () => Effect.void,
              }),
              Effect.flatMap((result) => decodeTaskRead(result.structuredContent)),
            );
          let cursor: string | null = null;
          let missing: { offset: number; length: number } | undefined;
          let pages = 0;
          do {
            const result: typeof TaskReadResult.Type = yield* readTaskPage(cursor ?? undefined);
            const part = result.items[0]!;
            if (part.id !== finalItem.id) {
              cursor = result.page.nextCursor;
              expect(cursor).not.toBeNull();
              continue;
            }
            cursor = part.content.nextCursor;
            if (missing === undefined) {
              const payload = JSON.parse(
                Buffer.from(cursor!.slice(5), "base64url").toString("utf8"),
              );
              missing = { offset: payload.offset, length: 100 };
              // A caller can jump its unsigned locator; that cannot manufacture read coverage.
              cursor = `nxh2.${Buffer.from(JSON.stringify({ ...payload, offset: payload.offset + missing.length })).toString("base64url")}`;
            }
            pages++;
            expect(pages).toBeLessThan(100);
            expect(yield* deliveryState()).not.toBe("acknowledged");
          } while (cursor);
          expect(pages).toBeGreaterThan(2);
          expect(yield* deliveryState()).not.toBe("acknowledged");
          const filled = yield* readFinal({
            textOffset: missing!.offset,
            maxCharsPerItem: missing!.length,
          });
          expect((yield* admit(filled.admitted)).acknowledged).toBe(1);
          expect(yield* deliveryState()).toBe("acknowledged");
          yield* replaceFinal(delegatedResult, "restore");
          expect(
            (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
              (task) => task.id === delegated.taskId,
            )?.completionDelivery,
          ).toMatchObject({ observedByRunId: parentRunId });
          const fullResult = yield* decodeTaskRead(
            (yield* invoke("task_read", {
              taskId: delegated.taskId,
              limit: 1,
            })).structuredContent,
          ).pipe(Effect.orDie);
          expect(fullResult.items[0]!.content).toMatchObject({
            format: "text",
            text: delegatedResult,
            nextCursor: null,
          });
          expect(yield* deliveryState()).toBe("acknowledged");
          const completed = yield* decodeTaskView(
            (yield* invoke("task_status", { taskId: delegated.taskId })).structuredContent,
          ).pipe(Effect.orDie);
          expect(completed).toMatchObject({
            status: "completed",
            summary: delegatedResult,
            hasPendingFollowUps: false,
            latestResult: { status: "completed", summary: delegatedResult },
          });

          const followupStart = yield* orchestrator.getThreadEventSequence(childThreadId);
          const running = yield* decodeTaskSend(
            (yield* invoke("task_send", {
              taskId: delegated.taskId,
              message: cancellationPrompt,
              idempotencyKey: "delegated-child-replay-running-1",
            })).structuredContent,
          ).pipe(Effect.orDie);
          yield* awaitEvent(
            childThreadId,
            followupStart,
            (stored) =>
              stored.event.type === "provider-turn.updated" &&
              stored.event.payload.status === "running",
            "Follow-up provider turn did not start.",
          );
          const queued = yield* decodeTaskSend(
            (yield* invoke("task_send", {
              taskId: delegated.taskId,
              message: queuedFollowupPrompt,
              mode: "queue",
              idempotencyKey: "delegated-child-replay-queued-1",
            })).structuredContent,
          ).pipe(Effect.orDie);
          expect(queued).toMatchObject({ status: "queued", delivery: "queued" });
          expect(new Set([delegated.taskId, running.taskId, queued.taskId]).size).toBe(3);

          const pending = yield* decodeTaskView(
            (yield* invoke("task_status", { taskId: delegated.taskId })).structuredContent,
          ).pipe(Effect.orDie);
          expect(pending).toMatchObject({
            status: "completed",
            summary: delegatedResult,
            hasPendingFollowUps: true,
          });

          // The user, not a tool, interrupts the running follow-up here.
          const finalSequence = yield* orchestrator.getThreadEventSequence(childThreadId);
          const runningRun = (yield* orchestrator.getThreadShell(childThreadId))!.activeRunId!;
          yield* threads
            .interruptThread({
              projectId,
              commandId: CommandId.make("command:mcp-replay:interrupt-running-followup"),
              threadId: childThreadId,
              runId: runningRun,
              reason: "Allow the queued replay follow-up to run.",
            })
            .pipe(Effect.orDie);
          const queuedDone = yield* decodeTaskView(
            (yield* invoke("task_wait", { taskId: queued.taskId })).structuredContent,
          ).pipe(Effect.orDie);
          expect(queuedDone).toMatchObject({ status: "completed", summary: queuedFollowupResult });
          yield* awaitEvent(
            parentThreadId,
            finalSequence,
            (stored) =>
              stored.event.type === "subagent.updated" &&
              stored.event.payload.id === running.taskId &&
              stored.event.payload.status === "interrupted",
            "Interrupted follow-up task did not settle.",
          );
          const final = yield* decodeTaskView(
            (yield* invoke("task_status", { taskId: delegated.taskId })).structuredContent,
          ).pipe(Effect.orDie);
          expect(final).toMatchObject({
            status: "completed",
            summary: delegatedResult,
            hasPendingFollowUps: false,
            latestResult: { status: "completed", summary: queuedFollowupResult },
          });
          expectNoConversationIdentity(final, childThreadId);
        }).pipe(Effect.provide(layerTest));
      }),
    ),
  );
});
