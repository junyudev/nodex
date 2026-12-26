import { ASYNC_WAIT_TIMEOUT_MS } from "../../testUtils/testTimeouts.ts";
import { vi } from "vite-plus/test";
import { historyResponseItems } from "@nodex/provider-core/server/handoffBudget";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  ContextHandoffId,
  type OrchestrationV2ContextHandoff,
  type ChatAttachment,
  EventId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2Command,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2Run,
  ProjectId,
  RunId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
  ProviderDriverKind,
} from "@nodex/runtime-contracts";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import { consume as consumeImportedExecution } from "../../nodex/ImportedExecution.ts";
import * as StoreCoordinate from "../../nodex/StoreCoordinate.ts";
import { ClaudeNativeSessionUnavailableError } from "../Adapters/ClaudeAdapterV2.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { rollbackThread } from "../../nodex/Rollback.ts";
import { importHistoryEvents } from "../../nodex/NativeImportHistory.ts";
import { ThreadManagementService } from "../ThreadManagementService.ts";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import * as CheckpointStore from "../../checkpointing/CheckpointStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { CommandPolicyCapabilityUnsupportedError } from "../CommandPolicy.ts";
import {
  ClaudeBackgroundWorkBlocksQueryReplacementError,
  ClaudeProviderCapabilitiesV2,
} from "../Adapters/ClaudeAdapterV2.ts";
import {
  CodexProviderCapabilitiesV2,
  canReuseCodexContextUsage,
} from "../Adapters/CodexAdapterV2.ts";
import { AcpProviderCapabilitiesV2 } from "@nodex/provider-acp/server/adapter";
import * as EventSink from "../EventSink.ts";
import * as EventStore from "../EventStore.ts";
import * as LegacyV1ThreadImporter from "../legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as EffectOutbox from "../EffectOutbox.ts";
import * as ProjectionReplay from "./ProjectionReplay.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../ProviderSessionManager.ts";
import { makeProviderFailure } from "@nodex/provider-core/server/failure";
import {
  CLAUDE_MODEL_SELECTION,
  CODEX_MODEL_SELECTION,
  GROK_MODEL_SELECTION,
} from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@nodex/provider-testing/replayWorkspace";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const threadId = ThreadId.make("thread:provider-switch");
const projectId = ProjectId.make("project:provider-switch");
const firstPrompt = "Respond with exactly: codex before switch";
const claudePrompt = "Respond with exactly: claude switched response";
const returnPrompt = "Respond with exactly: codex after return";
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const GROK_DRIVER = ProviderDriverKind.make("acp");

interface CapturedTurn {
  readonly driver: ProviderDriverKind;
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly nativeThreadId?: string | null;
  readonly providerTurnOrdinal?: number;
  readonly nativeThreadHasTurns?: boolean;
}

function unimplemented(driver: ProviderDriverKind, detail: string) {
  return Effect.fail(new ProviderAdapter.ProviderAdapterProtocolError({ driver, detail }));
}

function makeTestAdapter(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly capabilities: OrchestrationV2ProviderCapabilities;
  readonly modelSelection: ModelSelection;
  readonly responseByRunOrdinal: Readonly<Record<number, string>>;
  readonly responseByThreadId?: Readonly<Record<string, Readonly<Record<number, string>>>>;
  readonly capturedTurns: Ref.Ref<ReadonlyArray<CapturedTurn>>;
  readonly injectedHistory?: Ref.Ref<ReadonlyArray<unknown>>;
  readonly rollback?: ProviderAdapter.ProviderAdapterV2SessionRuntime["rollbackThread"];
  readonly fork?: ProviderAdapter.ProviderAdapterV2SessionRuntime["forkThread"];
  readonly nativeHistories?: Map<string, string[]>;
  readonly discardedThreads?: Ref.Ref<readonly ThreadId[]>;
  readonly openedThreads?: Ref.Ref<
    readonly { readonly threadId: ThreadId; readonly ephemeral: boolean }[]
  >;
  readonly failStartOnce?: Ref.Ref<boolean>;
  /** Starts left to refuse the way Claude does while background work runs. */
  readonly refuseStarts?: Ref.Ref<number>;
  readonly failInjectionOnce?: Ref.Ref<boolean>;
  readonly nativeThreadGeneration?: Ref.Ref<number>;
  readonly failNativeOpen?: boolean;
  readonly failResume?: boolean;
  readonly resumeError?: ProviderAdapter.ProviderAdapterResumeThreadError;
  readonly failResumeOnce?: Ref.Ref<boolean>;
  readonly nativeResumeFailurePolicy?: ProviderAdapter.ProviderAdapterV2SessionRuntime["nativeResumeFailurePolicy"];
  readonly initialContextUsage?: OrchestrationV2ProviderThread["contextUsage"];
  readonly getModelContextWindow?: (selection: ModelSelection) => number | undefined;
  readonly canReuseContextUsage?: ProviderAdapter.ProviderAdapterV2SessionRuntime["canReuseContextUsage"];
  readonly tokenUsageByRunOrdinal?: Readonly<
    Record<number, Omit<OrchestrationV2ProviderTurnTokenUsage, "updatedAt">>
  >;
  readonly compactBoundary?: boolean;
  readonly failureClass?: import("@nodex/runtime-contracts").OrchestrationV2ProviderFailureClass;
  readonly failureRetryable?: boolean;
  readonly failedRunOrdinals?: ReadonlySet<number>;
  readonly failureCodeByRunOrdinal?: Readonly<Record<number, string>>;
  readonly interruptedRunOrdinals?: ReadonlySet<number>;
  readonly holdRunOrdinal?: number;
  readonly holdFirstTurn?: Deferred.Deferred<void>;
  readonly releaseFirstTurn?: Deferred.Deferred<void>;
  readonly onSessionClose?: Effect.Effect<void>;
  readonly hasPendingBackgroundWork?: Effect.Effect<boolean>;
  readonly hasPendingBackgroundWorkForThread?: ProviderAdapter.ProviderAdapterV2SessionRuntime["hasPendingBackgroundWorkForThread"];
}): ProviderAdapter.ProviderAdapterV2["Service"] {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    getCapabilities: () => Effect.succeed(input.capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    ...(input.discardedThreads === undefined
      ? {}
      : {
          discardThread: ({
            providerThread,
          }: ProviderAdapter.ProviderAdapterV2DiscardThreadInput) =>
            Effect.gen(function* () {
              const nativeId = providerThread.nativeThreadRef?.nativeId;
              if (nativeId) input.nativeHistories?.delete(nativeId);
              if (providerThread.appThreadId)
                yield* Ref.update(input.discardedThreads!, (threads) => [
                  ...threads,
                  providerThread.appThreadId!,
                ]);
            }),
        }),
    openSession: (sessionInput) =>
      Effect.gen(function* () {
        if (input.failNativeOpen && sessionInput.initialNativeThreadId !== undefined) {
          return yield* new ProviderAdapter.ProviderAdapterOpenSessionError({
            driver: input.driver,
            providerSessionId: sessionInput.providerSessionId,
            cause: "Original native session is unavailable",
          });
        }
        const events = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        const onSessionClose = input.onSessionClose;
        if (onSessionClose !== undefined) yield* Effect.addFinalizer(() => onSessionClose);
        const now = yield* DateTime.now;
        const providerSession: OrchestrationV2ProviderSession = {
          id: sessionInput.providerSessionId,
          driver: input.driver,
          providerInstanceId: input.instanceId,
          status: "ready",
          cwd: sessionInput.runtimePolicy.cwd ?? process.cwd(),
          model: input.modelSelection.model,
          capabilities: input.capabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        };

        const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
          instanceId: input.instanceId,
          driver: input.driver,
          providerSessionId: sessionInput.providerSessionId,
          providerSession,
          ...(input.discardedThreads === undefined ? {} : { unloadThread: () => Effect.void }),
          ...(input.nativeResumeFailurePolicy === undefined
            ? {}
            : { nativeResumeFailurePolicy: input.nativeResumeFailurePolicy }),
          events: Stream.fromPubSub(events),
          ...(input.hasPendingBackgroundWork === undefined
            ? {}
            : { hasPendingBackgroundWork: input.hasPendingBackgroundWork }),
          ...(input.hasPendingBackgroundWorkForThread === undefined
            ? {}
            : { hasPendingBackgroundWorkForThread: input.hasPendingBackgroundWorkForThread }),
          ...(input.getModelContextWindow === undefined
            ? {}
            : { getModelContextWindow: input.getModelContextWindow }),
          ...(input.canReuseContextUsage === undefined
            ? {}
            : { canReuseContextUsage: input.canReuseContextUsage }),
          ensureThread: (threadInput) =>
            Effect.gen(function* () {
              if (input.openedThreads)
                yield* Ref.update(input.openedThreads, (threads) => [
                  ...threads,
                  { threadId: threadInput.threadId, ephemeral: threadInput.ephemeral === true },
                ]);
              const createdAt = yield* DateTime.now;
              const generation =
                input.nativeThreadGeneration === undefined
                  ? ""
                  : `:${yield* Ref.getAndUpdate(input.nativeThreadGeneration, (value) => value + 1)}`;
              const nativeThreadId = `${input.driver}:${threadInput.threadId}${generation}`;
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
                contextUsage: input.initialContextUsage ?? null,
                forkedFrom: null,
                createdAt,
                updatedAt: createdAt,
              } satisfies OrchestrationV2ProviderThread;
            }),
          resumeThread: ({ providerThread }) =>
            Effect.gen(function* () {
              if (input.resumeError) return yield* input.resumeError;
              if (
                input.failResume ||
                (input.failResumeOnce !== undefined &&
                  (yield* Ref.getAndSet(input.failResumeOnce, false)))
              )
                return yield* unimplemented(input.driver, "simulated native resume failure");
              return providerThread;
            }),
          ...(input.injectedHistory === undefined
            ? {}
            : {
                injectHistory: (
                  history: ProviderAdapter.ProviderAdapterV2HistoricalContext & {
                    readonly providerThread: OrchestrationV2ProviderThread;
                  },
                ) =>
                  Ref.update(input.injectedHistory!, (current) => [
                    ...current,
                    ...historyResponseItems(history.messages, history.context),
                  ]).pipe(
                    Effect.andThen(
                      Effect.gen(function* () {
                        const nativeId = history.providerThread.nativeThreadRef?.nativeId;
                        if (nativeId != null && input.nativeHistories !== undefined) {
                          input.nativeHistories.set(nativeId, [
                            ...(input.nativeHistories.get(nativeId) ?? []),
                            ...history.messages.map((message) => message.text),
                          ]);
                        }
                        if (
                          input.failInjectionOnce !== undefined &&
                          (yield* Ref.getAndSet(input.failInjectionOnce, false))
                        )
                          return yield* unimplemented(
                            input.driver,
                            "lost injection acknowledgement",
                          );
                        return true;
                      }),
                    ),
                  ),
              }),
          compactThread: (turnInput) => runtime.startTurn(turnInput),
          startTurn: (turnInput) =>
            Effect.gen(function* () {
              if (
                input.failStartOnce !== undefined &&
                (yield* Ref.getAndSet(input.failStartOnce, false))
              )
                return yield* unimplemented(input.driver, "turn start failed after injection");
              if (
                input.refuseStarts !== undefined &&
                (yield* Ref.getAndUpdate(input.refuseStarts, (left) => Math.max(0, left - 1))) > 0
              )
                return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver: input.driver,
                  threadId: turnInput.threadId,
                  providerThreadId: turnInput.providerThread.id,
                  runId: turnInput.runId,
                  cause: new ClaudeBackgroundWorkBlocksQueryReplacementError(),
                });
              const nativeId = turnInput.providerThread.nativeThreadRef?.nativeId;
              if (nativeId != null && input.nativeHistories !== undefined) {
                const history = input.nativeHistories.get(nativeId) ?? [];
                input.nativeHistories.set(nativeId, [...history, turnInput.message.text]);
              }
              yield* Effect.yieldNow;
              yield* Ref.update(input.capturedTurns, (turns) => [
                ...turns,
                {
                  driver: input.driver,
                  threadId: turnInput.threadId,
                  providerThreadId: turnInput.providerThread.id,
                  text: turnInput.message.text,
                  attachments: turnInput.message.attachments,
                  nativeThreadId: turnInput.providerThread.nativeThreadRef?.nativeId ?? null,
                  providerTurnOrdinal: turnInput.providerTurnOrdinal,
                  ...(turnInput.nativeThreadHasTurns === undefined
                    ? {}
                    : { nativeThreadHasTurns: turnInput.nativeThreadHasTurns }),
                },
              ]);
              if (
                turnInput.runOrdinal === (input.holdRunOrdinal ?? 1) &&
                input.holdFirstTurn !== undefined
              ) {
                yield* Deferred.succeed(input.holdFirstTurn, undefined);
                if (input.releaseFirstTurn === undefined) return;
                yield* Deferred.await(input.releaseFirstTurn);
              }
              const eventTime = yield* DateTime.now;
              const providerTurnId = ProviderTurnId.make(
                `provider-turn:${input.driver}:${turnInput.threadId}:${turnInput.runOrdinal}`,
              );
              const terminalStatus = input.failedRunOrdinals?.has(turnInput.runOrdinal)
                ? "failed"
                : input.interruptedRunOrdinals?.has(turnInput.runOrdinal)
                  ? "interrupted"
                  : "completed";
              const response =
                input.responseByThreadId?.[turnInput.threadId]?.[turnInput.runOrdinal] ??
                input.responseByRunOrdinal[turnInput.runOrdinal] ??
                `${input.driver} response for run ${turnInput.runOrdinal}`;
              const providerEvents: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event> = [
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
                    ordinal: turnInput.runOrdinal,
                    status: terminalStatus,
                    startedAt: eventTime,
                    completedAt: eventTime,
                  },
                },
                {
                  type: "turn_item.updated",
                  driver: input.driver,
                  turnItem: {
                    id: TurnItemId.make(
                      `turn-item:${input.driver}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
                    ),
                    threadId: turnInput.threadId,
                    runId: turnInput.runId,
                    nodeId: turnInput.rootNodeId,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: turnInput.runOrdinal * 100 + 1,
                    status: terminalStatus,
                    title: null,
                    startedAt: eventTime,
                    completedAt: eventTime,
                    updatedAt: eventTime,
                    type: "assistant_message",
                    messageId: MessageId.make(
                      `message:${input.driver}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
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
                  ...(terminalStatus === "failed"
                    ? {
                        status: terminalStatus,
                        failureItemOrdinal: turnInput.runOrdinal * 100 + 2,
                        failure: makeProviderFailure({
                          message: "Simulated provider failure.",
                          code:
                            input.failureCodeByRunOrdinal?.[turnInput.runOrdinal] ??
                            "simulated_failure",
                          class: input.failureClass ?? "provider_error",
                          retryable: input.failureRetryable,
                        }),
                      }
                    : { status: terminalStatus, failure: null }),
                  threadDisposition: "reusable",
                },
              ];
              const reportedUsage = input.tokenUsageByRunOrdinal?.[turnInput.runOrdinal];
              const turnEvent = providerEvents[0];
              if (reportedUsage && turnEvent?.type === "provider_turn.updated") {
                yield* PubSub.publish(events, {
                  ...turnEvent,
                  providerTurn: {
                    ...turnEvent.providerTurn,
                    status: "running",
                    completedAt: null,
                    tokenUsage: { ...reportedUsage, updatedAt: DateTime.formatIso(eventTime) },
                  },
                });
              }
              if (input.compactBoundary && turnInput.message.text === "/compact")
                yield* PubSub.publish(events, {
                  type: "turn_item.updated",
                  driver: input.driver,
                  turnItem: {
                    id: TurnItemId.make(`compact:${turnInput.runId}`),
                    threadId: turnInput.threadId,
                    runId: turnInput.runId,
                    nodeId: turnInput.rootNodeId,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: turnInput.runOrdinal * 100,
                    status: "completed",
                    title: "Context compacted",
                    type: "compaction",
                    driver: input.driver,
                    startedAt: eventTime,
                    completedAt: eventTime,
                    updatedAt: eventTime,
                  },
                });
              for (const event of providerEvents) {
                yield* PubSub.publish(events, event);
              }
            }),
          steerTurn: () => Effect.void,
          interruptTurn: () => Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () =>
            unimplemented(input.driver, "readThreadSnapshot unused in provider switch test"),
          rollbackThread:
            input.rollback ??
            (() => unimplemented(input.driver, "rollbackThread unused in provider switch test")),
          forkThread:
            input.fork ??
            (() => unimplemented(input.driver, "forkThread unused in provider switch test")),
        };
        return runtime;
      }),
  };
}

const waitForIdle = Effect.fn("ProviderSwitchTest.waitForIdle")(function* (
  targetThreadId: ThreadId,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  for (let attempt = 0; attempt < 1_000; attempt += 1) {
    const projection = yield* orchestrator.getThreadProjection(targetThreadId);
    if (
      projection.runs.every(
        (run) => !["queued", "starting", "running", "waiting"].includes(run.status),
      )
    ) {
      return projection;
    }
    yield* Effect.sleep("5 millis");
  }
  return yield* Effect.die(new Error("Provider switch test timed out waiting for idle"));
});

describe("orchestration v2 provider switching", () => {
  it.live.each([
    { ownRun: false, switchAgent: false },
    { ownRun: true, switchAgent: false },
    { ownRun: false, switchAgent: true },
    { ownRun: true, switchAgent: true },
  ])(
    "continues persistent side context after Runtime restart (own Run $ownRun, switch $switchAgent)",
    ({ ownRun, switchAgent }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace("persistent-side-context");
          const source = ThreadId.make("persistent-side:source");
          const side = ThreadId.make("persistent-side:child");
          const sourceText = `SOURCE_FACT_ORCHID ${"complete source detail ".repeat(40)}`;
          const sideText = `SIDE_FACT_SIDECAR ${"complete side detail ".repeat(40)}`;
          const sideAnswer = "SIDE_ANSWER The source marker is ORCHID.";
          const capturedTurns = yield* Ref.make<readonly CapturedTurn[]>([]);
          const openedThreads = yield* Ref.make<
            readonly { readonly threadId: ThreadId; readonly ephemeral: boolean }[]
          >([]);
          const discardedThreads = yield* Ref.make<readonly ThreadId[]>([]);
          const injectedHistory = yield* Ref.make<readonly unknown[]>([]);
          const nativeHistories = new Map<string, string[]>();
          const nativeForks = yield* Ref.make(0);
          const fork: ProviderAdapter.ProviderAdapterV2SessionRuntime["forkThread"] = (input) =>
            Effect.gen(function* () {
              yield* Ref.update(nativeForks, (count) => count + 1);
              assert.isNotTrue(input.ephemeral);
              const sourceNative = input.sourceProviderThread.nativeThreadRef!.nativeId!;
              const history = nativeHistories.get(sourceNative);
              assert.isDefined(history, "a native fork cannot read a discarded source");
              const nativeId = `native-fork:${input.targetThreadId}`;
              const through = input.sourceProviderTurns?.at(-1)?.ordinal ?? history!.length;
              nativeHistories.set(nativeId, history!.slice(0, through));
              return {
                ...input.sourceProviderThread,
                id: ProviderThreadId.make(nativeId),
                appThreadId: input.targetThreadId,
                nativeThreadRef: { driver: CODEX_DRIVER, nativeId, strength: "strong" as const },
                nativeConversationHeadRef: null,
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: { providerThreadId: input.sourceProviderThread.id },
              };
            });
          const registry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: {},
              responseByThreadId: { [side]: { 1: sideAnswer } },
              capturedTurns,
              nativeHistories,
              injectedHistory,
              discardedThreads,
              openedThreads,
              fork,
            }),
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              nativeHistories,
              openedThreads,
            }),
          ]);
          const runtime = () =>
            ProviderReplayHarness.layerWithRegistry(
              { name: "persistent-side-context", runtimePolicyOverride: { cwd } },
              registry,
              {
                databaseLayer: SqlitePersistence.layerFromPath(`${cwd}/runtime.sqlite`).pipe(
                  Layer.provide(NodeServices.layer),
                ),
                checkpointStoreLayer: CheckpointStore.layerWithoutWorkspaceState,
                recoverOnStartup: true,
              },
            );
          const send = Effect.fnUntraced(function* (
            threadId: ThreadId,
            text: string,
            modelSelection = CODEX_MODEL_SELECTION,
          ) {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`send:${threadId}:${text.slice(0, 24)}`),
              threadId,
              messageId: MessageId.make(`message:${threadId}:${text.slice(0, 24)}`),
              text,
              attachments: [],
              modelSelection,
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });
            yield* waitForIdle(threadId);
            yield* worker.drain();
            const projection = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(projection.runs.at(-1)?.status, "completed");
            return projection;
          });
          const nativeBeforeShutdown = yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("saved-side:create"),
              threadId: source,
              projectId,
              title: "Context",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: "topic",
              worktreePath: cwd,
              createdBy: "user",
              creationSource: "web",
            });
            yield* send(source, sourceText);
            yield* orchestrator.dispatch({
              type: "thread.fork",
              commandId: CommandId.make("create-side"),
              sourceThreadId: source,
              targetThreadId: side,
              sourcePoint: { type: "latest_stable" },
              sideChat: true,
              rootPolicy: "independent_root",
              createdBy: "user",
              creationSource: "web",
            });
            if (ownRun) yield* send(side, sideText);
            const projection = yield* orchestrator.getThreadProjection(side);
            assert.isTrue(projection.thread.capturedContext);
            assert.equal(projection.thread.worktreePath, cwd);
            assert.equal(projection.thread.branch, "topic");
            assert.equal(projection.thread.lineage.rootThreadId, side);
            yield* send(source, "LATER_SOURCE must not enter the side context");
            yield* worker.drain();
            return projection.providerThreads.find(
              (thread) => thread.id === projection.thread.activeProviderThreadId,
            )?.nativeThreadRef?.nativeId;
          }).pipe(Effect.provide(runtime()));
          // The native-history map models provider disk, retained across process scopes.
          assert.deepEqual(yield* Ref.get(discardedThreads), []);
          const forkCount = yield* Ref.get(nativeForks);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const store = yield* ProjectionStore.ProjectionStoreV2;
            const frozen = yield* store.getSideChatContext(side);
            assert.isNotNull(frozen);
            assert.include(frozen!.history.messages.map((m) => m.text).join("\n"), sourceText);
            assert.isTrue(frozen!.history.messages.some((m) => m.kind === "side_chat_boundary"));
            const restored = yield* orchestrator.getThreadProjection(side);
            assert.isNull(restored.thread.deletedAt);
            assert.equal(restored.thread.sideChat?.sourceThreadId, source);
            assert.lengthOf(restored.runs, ownRun ? 1 : 0);
            if (ownRun) {
              const window = yield* orchestrator.getThreadSnapshotWindow(side, { rowLimit: 100 });
              const visible = window.projection.visibleTurnItems.map((row) => row.item);
              assert.isTrue(
                visible.some((item) => item.type === "user_message" && item.text === sideText),
              );
              assert.isTrue(
                visible.some(
                  (item) => item.type === "assistant_message" && item.text === sideAnswer,
                ),
              );
            }
            const projection = yield* send(
              side,
              "NEW_SIDE_REQUEST recall all facts",
              switchAgent ? CLAUDE_MODEL_SELECTION : CODEX_MODEL_SELECTION,
            );
            const provider = projection.providerThreads.find(
              (p) => p.id === projection.thread.activeProviderThreadId,
            )!;
            if (ownRun && !switchAgent)
              assert.equal(provider.nativeThreadRef?.nativeId, nativeBeforeShutdown);
            const native = nativeHistories.get(provider.nativeThreadRef!.nativeId!)!.join("\n");
            assert.include(native, sourceText);
            assert.notInclude(native, "LATER_SOURCE");
            if (ownRun) {
              assert.include(native, sideText);
            }
            assert.equal(
              yield* Ref.get(nativeForks),
              forkCount + (ownRun ? 0 : switchAgent ? 0 : 1),
            );
            assert.isTrue(
              (yield* Ref.get(openedThreads))
                .filter((p) => p.threadId === side)
                .every((p) => !p.ephemeral),
            );
            yield* send(
              side,
              "FOLLOW_UP remember the side context",
              switchAgent ? CODEX_MODEL_SELECTION : CLAUDE_MODEL_SELECTION,
            );
            const next = (yield* Ref.get(capturedTurns)).findLast((t) => t.threadId === side)!;
            const history = nativeHistories.get(next.nativeThreadId!)!.join("\n");
            assert.include(history, sourceText);
            assert.include(history, "NEW_SIDE_REQUEST");
            if (ownRun) assert.include(history, sideText);
            assert.isDefined((yield* orchestrator.getThreadProjection(side)).thread.sideChat);
          }).pipe(Effect.provide(runtime()));
        }),
      ),
  );

  it.live.each([0, 1])(
    "preserves inherited fork history when rewinding into a fresh native conversation (retain %s local Runs)",
    (retainedOrdinal) =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace("fork-rewind-inherited-context");
          const sourceThreadId = ThreadId.make("fork-rewind:source");
          const targetThreadId = ThreadId.make("fork-rewind:target");
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
          const generation = yield* Ref.make(0);
          const nativeHistories = new Map<string, string[]>();
          const nativeFork: ProviderAdapter.ProviderAdapterV2SessionRuntime["forkThread"] = (
            input,
          ) =>
            Effect.sync(() => {
              const nativeId = `native-fork:${input.targetThreadId}`;
              const sourceNativeId = input.sourceProviderThread.nativeThreadRef!.nativeId!;
              nativeHistories.set(nativeId, [...nativeHistories.get(sourceNativeId)!]);
              return {
                ...input.sourceProviderThread,
                id: ProviderThreadId.make(`provider-thread:${nativeId}`),
                appThreadId: input.targetThreadId,
                nativeThreadRef: { driver: CODEX_DRIVER, nativeId, strength: "strong" as const },
                nativeConversationHeadRef: null,
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: { providerThreadId: input.sourceProviderThread.id },
              };
            });
          const registry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              nativeHistories,
              injectedHistory,
              nativeThreadGeneration: generation,
              fork: nativeFork,
            }),
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              nativeHistories,
            }),
          ]);
          const runtime = () =>
            ProviderReplayHarness.layerWithRegistry(
              { name: "fork-rewind-inherited-context", runtimePolicyOverride: { cwd } },
              registry,
              {
                databaseLayer: SqlitePersistence.layerFromPath(`${cwd}/runtime.sqlite`).pipe(
                  Layer.provide(NodeServices.layer),
                ),
                checkpointStoreLayer: CheckpointStore.layerWithoutWorkspaceState,
                recoverOnStartup: true,
              },
            );
          const send = Effect.fn("ForkRewind.send")(function* (
            threadId: ThreadId,
            ordinal: number,
            text: string,
            selection: ModelSelection,
          ) {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`${threadId}:send:${ordinal}`),
              threadId,
              messageId: MessageId.make(`${threadId}:message:${ordinal}`),
              createdBy: "user",
              creationSource: "web",
              text,
              attachments: [],
              modelSelection: selection,
              dispatchMode: { type: "start_immediately" },
            });
            const projection = yield* waitForIdle(threadId);
            yield* worker.drain();
            assert.equal(projection.runs.at(-1)?.status, "completed");
            return yield* orchestrator.getThreadProjection(threadId);
          });
          const retiredNativeId = yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("fork-rewind:create"),
              threadId: sourceThreadId,
              projectId,
              createdBy: "user",
              creationSource: "web",
              title: "Fork source",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            yield* send(sourceThreadId, 1, "INHERITED_PARENT_CONSTRAINT", CODEX_MODEL_SELECTION);
            yield* orchestrator.dispatch({
              type: "thread.fork",
              commandId: CommandId.make("fork-rewind:fork"),
              sourceThreadId,
              targetThreadId,
              sourcePoint: { type: "latest_stable" },
              title: "Fork target",
              createdBy: "user",
              creationSource: "web",
            });
            const forked = yield* send(
              targetThreadId,
              1,
              "RETAINED_CHILD_CONSTRAINT",
              CODEX_MODEL_SELECTION,
            );
            assert.equal(
              forked.contextTransfers.find((transfer) => transfer.type === "fork")?.resolution
                ?.strategy,
              "native_fork",
            );
            yield* send(sourceThreadId, 2, "LATER_PARENT_MESSAGE", CODEX_MODEL_SELECTION);
            yield* send(targetThreadId, 2, "DISCARDED_CHILD_CLAUDE", CLAUDE_MODEL_SELECTION);
            const before = yield* send(
              targetThreadId,
              3,
              "DISCARDED_CHILD_CODEX",
              CODEX_MODEL_SELECTION,
            );
            const nativeId = (yield* Ref.get(capturedTurns)).at(-1)!.nativeThreadId!;
            assert.include(
              nativeHistories.get(nativeId)!.join("\n"),
              "INHERITED_PARENT_CONSTRAINT",
            );
            const editedRun = before.runs[retainedOrdinal]!;
            yield* rollbackThread({
              threadId: targetThreadId,
              runId: editedRun.id,
              requestId: CommandId.make("fork-rewind:edit"),
            }).pipe(
              Effect.provide(
                Layer.mock(ThreadManagementService)({
                  getReceipt: orchestrator.getReceipt,
                  getCheckpointContext: orchestrator.getCheckpointContext,
                  getThreadRecords: orchestrator.getThreadRecords,
                  dispatch: orchestrator.dispatch,
                }),
              ),
              Effect.provide(IdAllocator.layer),
            );
            yield* worker.drain();
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.id === editedRun.id &&
                  event.payload.status === "rolled_back",
              ),
              Stream.runHead,
            );
            const after = yield* orchestrator.getThreadProjection(targetThreadId);
            assert.deepEqual(
              after.runs.map((run) => run.status),
              retainedOrdinal === 0
                ? ["rolled_back", "rolled_back", "rolled_back"]
                : ["completed", "rolled_back", "rolled_back"],
            );
            assert.isTrue(
              after.providerThreads.some(
                (thread) =>
                  thread.nativeThreadRef?.nativeId === nativeId && thread.status === "closed",
              ),
            );
            return nativeId;
          }).pipe(Effect.provide(runtime()), Effect.scoped);
          yield* Effect.gen(function* () {
            yield* send(targetThreadId, 4, "REPLACEMENT_CHILD_MESSAGE", CODEX_MODEL_SELECTION);
            const latest = (yield* Ref.get(capturedTurns)).at(-1)!;
            assert.notEqual(latest.nativeThreadId, retiredNativeId);
            const retained = nativeHistories.get(latest.nativeThreadId!)!.join("\n");
            if (retainedOrdinal === 0) assert.notInclude(retained, "RETAINED_CHILD_CONSTRAINT");
            else assert.include(retained, "RETAINED_CHILD_CONSTRAINT");
            assert.notInclude(retained, "DISCARDED_CHILD_CLAUDE");
            assert.notInclude(retained, "DISCARDED_CHILD_CODEX");
            assert.notInclude(retained, "LATER_PARENT_MESSAGE");
            assert.include(retained, "INHERITED_PARENT_CONSTRAINT");
          }).pipe(Effect.provide(runtime()), Effect.scoped);
        }),
      ),
  );

  it.live.each([0, 1, 2])(
    "rewinds native and imported chats across Agents without reviving discarded history after restart (case %s)",
    (scenario) =>
      Effect.scoped(
        Effect.gen(function* () {
          const retainedOrdinal = Math.min(scenario, 1);
          const injected = scenario === 2;
          const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
          const claudeGeneration = yield* Ref.make(0);
          const cwd = yield* checkpointWorkspace(`cross-agent-rewind-${scenario}`);
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const nativeHistories = new Map<string, string[]>();
          const generation = yield* Ref.make(0);
          const rollbackFailed = yield* Deferred.make<void>();
          const allowRetry = yield* Deferred.make<void>();
          let failRollbackOnce = true;
          let rollbackAttempts = 0;
          const rollback: ProviderAdapter.ProviderAdapterV2SessionRuntime["rollbackThread"] = (
            input,
          ) =>
            Effect.gen(function* () {
              rollbackAttempts += 1;
              // A failed native mutation must not retire any logical or native conversation.
              if (failRollbackOnce) {
                failRollbackOnce = false;
                yield* Deferred.succeed(rollbackFailed, undefined);
                yield* Deferred.await(allowRetry);
                return yield* unimplemented(CLAUDE_DRIVER, "temporary rollback failure");
              }
              assert.equal(input.target.type, "thread_start");
              nativeHistories.set(input.providerThread.nativeThreadRef!.nativeId!, []);
              return {
                providerThread: input.providerThread,
                providerTurns: [],
                messages: [],
                runtimeRequests: [],
              };
            });
          const registry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              nativeHistories,
              nativeThreadGeneration: generation,
            }),
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              nativeHistories,
              nativeThreadGeneration: claudeGeneration,
              ...(injected ? { injectedHistory } : {}),
              rollback,
            }),
          ]);
          const runtime = () =>
            ProviderReplayHarness.layerWithRegistry(
              { name: `cross-agent-rewind-${retainedOrdinal}`, runtimePolicyOverride: { cwd } },
              registry,
              {
                databaseLayer: SqlitePersistence.layerFromPath(`${cwd}/runtime.sqlite`).pipe(
                  Layer.provide(NodeServices.layer),
                ),
                checkpointStoreLayer: CheckpointStore.layerWithoutWorkspaceState,
                recoverOnStartup: true,
              },
            );
          const send = Effect.fn("CrossAgentRewind.send")(function* (
            ordinal: number,
            text: string,
            selection: ModelSelection,
          ) {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`rewind:${ordinal}`),
              threadId,
              messageId: MessageId.make(`rewind:${ordinal}`),
              createdBy: "user",
              creationSource: "web",
              text,
              attachments: [],
              modelSelection: selection,
              dispatchMode: { type: "start_immediately" },
            });
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.ordinal === ordinal &&
                  event.payload.status === "completed",
              ),
              Stream.runHead,
            );
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            yield* worker.drain();
            return yield* orchestrator.getThreadProjection(threadId);
          });
          const initial = yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("rewind:create"),
              threadId,
              projectId,
              createdBy: "user",
              creationSource: "web",
              title: "Cross Agent rewind",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            if (injected) {
              const sink = yield* EventSink.EventSinkV2;
              const imported = yield* orchestrator.getThreadProjection(threadId);
              const now = yield* DateTime.now;
              yield* sink.write({
                events: [
                  {
                    id: EventId.make("rewind:imported-root"),
                    type: "thread.metadata-updated",
                    threadId,
                    occurredAt: now,
                    payload: { ...imported.thread, historyOrigin: "native_import" },
                  },
                  ...importHistoryEvents({
                    threadId,
                    ordinal: 0,
                    fallbackAt: now,
                    entry: {
                      turnId: "imported-source-turn",
                      startedAtMs: null,
                      completedAtMs: null,
                      item: {
                        type: "userMessage",
                        id: "imported-source-opening",
                        clientId: null,
                        content: [
                          { type: "text", text: "IMPORTED_SOURCE_CONSTRAINT", text_elements: [] },
                        ],
                      },
                    },
                  }),
                ],
              });
            }
            yield* send(1, "FIRST_CONSTRAINT", CODEX_MODEL_SELECTION);
            yield* send(2, "DISCARDED_SECOND_MESSAGE", CODEX_MODEL_SELECTION);
            const before = yield* send(3, "DISCARDED_CLAUDE_MESSAGE", CLAUDE_MODEL_SELECTION);
            const editedRun = before.runs[retainedOrdinal]!;
            yield* rollbackThread({
              threadId,
              runId: editedRun.id,
              requestId: CommandId.make("rewind:edit"),
            }).pipe(
              Effect.provide(
                Layer.mock(ThreadManagementService)({
                  getReceipt: orchestrator.getReceipt,
                  getCheckpointContext: orchestrator.getCheckpointContext,
                  getThreadRecords: orchestrator.getThreadRecords,
                  dispatch: orchestrator.dispatch,
                }),
              ),
              Effect.provide(IdAllocator.layer),
            );
            if (!injected) {
              yield* Deferred.await(rollbackFailed);
              const unchanged = yield* orchestrator.getThreadProjection(threadId);
              assert.deepEqual(
                unchanged.runs.map((run) => run.status),
                ["completed", "completed", "completed"],
              );
              assert.isFalse(
                unchanged.providerThreads.some((thread) => thread.status === "closed"),
              );
              yield* Deferred.succeed(allowRetry, undefined);
            }
            yield* worker.drain();
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.id === editedRun.id &&
                  event.payload.status === "rolled_back",
              ),
              Stream.runHead,
            );
            const after = yield* orchestrator.getThreadProjection(threadId);
            assert.deepEqual(
              after.runs.map((run) => run.status),
              retainedOrdinal === 0
                ? ["rolled_back", "rolled_back", "rolled_back"]
                : ["completed", "rolled_back", "rolled_back"],
            );
            assert.equal(rollbackAttempts, injected ? 0 : 2);
            const oldCodex = after.providerThreads.find(
              (thread) => thread.driver === CODEX_DRIVER,
            )!;
            assert.equal(oldCodex.status, "closed");
            // A native status notification received late must never revive the retired context.
            const sink = yield* EventSink.EventSinkV2;
            yield* sink.write({
              events: [
                {
                  id: EventId.make("rewind:late-native-status"),
                  type: "provider-thread.updated",
                  threadId,
                  occurredAt: yield* DateTime.now,
                  payload: { ...oldCodex, status: "idle" },
                },
              ],
            });
            return oldCodex;
          }).pipe(Effect.provide(runtime()), Effect.scoped);
          if (retainedOrdinal > 0) {
            const forkBoundary = yield* Effect.flatMap(ProjectionStore.ProjectionStoreV2, (store) =>
              store.getNativeForkBoundary(
                threadId,
                IdAllocator.derive.run({ threadId, ordinal: 1 }),
              ),
            ).pipe(
              Effect.provide(ProjectionStore.layer),
              Effect.provide(
                SqlitePersistence.layerFromPath(`${cwd}/runtime.sqlite`).pipe(
                  Layer.provide(NodeServices.layer),
                ),
              ),
              Effect.scoped,
            );
            assert.isFalse(forkBoundary.nativeIncarnationMatches);
            assert.isNull(forkBoundary.providerThread);
          }
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const reopened = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(
              reopened.providerThreads.find((thread) => thread.id === initial.id)?.status,
              "closed",
            );
            if (injected)
              assert.isNull(
                reopened.providerThreads.find(
                  (thread) => thread.id === reopened.thread.activeProviderThreadId,
                )?.nativeThreadRef,
              );
            const continued = yield* send(4, "REPLACEMENT_ON_CLAUDE", CLAUDE_MODEL_SELECTION);
            if (injected) {
              const replacement = (yield* Ref.get(capturedTurns)).at(-1)!;
              assert.include(
                nativeHistories.get(replacement.nativeThreadId!)!.join("\n"),
                "IMPORTED_SOURCE_CONSTRAINT",
              );
              assert.equal(
                continued.contextHandoffs.find(
                  (handoff) => handoff.targetRunId === continued.runs[3]?.id,
                )?.strategy,
                "full_thread_summary",
              );
            }
            const after = yield* send(5, "RETURN_TO_CODEX", CODEX_MODEL_SELECTION);
            const turns = yield* Ref.get(capturedTurns);
            assert.notEqual(turns.at(-1)?.nativeThreadId, initial.nativeThreadRef?.nativeId);
            assert.equal(yield* Ref.get(generation), 2);
            const lastNative = nativeHistories.get(turns.at(-1)!.nativeThreadId!)!.join("\n");
            assert.notInclude(lastNative, "DISCARDED_SECOND_MESSAGE");
            assert.notInclude(lastNative, "DISCARDED_CLAUDE_MESSAGE");
            assert.include(lastNative, "REPLACEMENT_ON_CLAUDE");
            const claudeTurn = turns.find((turn) => turn.text.includes("REPLACEMENT_ON_CLAUDE"))!;
            const claudeReplacement = nativeHistories.get(claudeTurn.nativeThreadId!)!.join("\n");
            assert.notInclude(claudeReplacement, "DISCARDED_SECOND_MESSAGE");
            assert.notInclude(claudeReplacement, "DISCARDED_CLAUDE_MESSAGE");
            if (injected) {
              assert.notEqual(claudeTurn.nativeThreadId, turns[2]?.nativeThreadId);
              assert.equal(yield* Ref.get(claudeGeneration), 2);
              assert.equal(claudeReplacement.split("FIRST_CONSTRAINT").length - 1, 1);
            }
            if (retainedOrdinal === 0) {
              assert.notInclude(lastNative, "FIRST_CONSTRAINT");
              assert.notInclude(claudeReplacement, "FIRST_CONSTRAINT");
            } else {
              assert.include(lastNative, "FIRST_CONSTRAINT");
              assert.include(claudeReplacement, "FIRST_CONSTRAINT");
            }
            assert.equal(
              after.providerThreads.find((thread) => thread.id === initial.id)?.status,
              "closed",
            );
          }).pipe(Effect.provide(runtime()), Effect.scoped);
        }),
      ),
  );

  it.live(
    "starts a portable provider handoff over large history without hydrating old prompts or oversized items",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace("handoff-sql-pressure");
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
          const registry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: { 1: "Keep the original constraints." },
              capturedTurns,
            }),
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: { 1002: "Portable work completed." },
              capturedTurns,
              injectedHistory,
            }),
          ]);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            const sql = yield* SqlClient.SqlClient;
            const dispatch = (identity: string, selection: ModelSelection) =>
              orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(identity),
                threadId,
                messageId: MessageId.make(identity),
                createdBy: "user",
                creationSource: "web",
                text:
                  identity === "pressure:first"
                    ? "Keep the original constraints."
                    : "Continue portable work.",
                attachments: [],
                modelSelection: selection,
                dispatchMode: { type: "start_immediately" },
              });
            const wait = (ordinal: number) =>
              orchestrator.streamStoredEvents.pipe(
                Stream.filter(
                  ({ event }) =>
                    event.type === "run.updated" &&
                    event.payload.ordinal === ordinal &&
                    (event.payload.status === "completed" || event.payload.status === "failed"),
                ),
                Stream.runHead,
                Effect.andThen(worker.drain()),
              );
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("pressure:create"),
              threadId,
              projectId,
              createdBy: "user",
              creationSource: "web",
              title: "Portable pressure",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            yield* dispatch("pressure:first", CODEX_MODEL_SELECTION);
            yield* wait(1);
            // These rows explicitly model scale; the initial execution above owns the canonical behavior path.
            const oversized = "cold-provider-history:" + "x".repeat(64_000);
            yield* sql`WITH RECURSIVE numbers(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < 1000)
          INSERT INTO orchestration_v2_projection_runs
            (run_id,thread_id,ordinal,provider,provider_instance_id,provider_thread_id,status,requested_at,completed_at,payload_json)
          SELECT 'run:pressure:cold:' || value, ${threadId}, value + 1, source.provider, source.provider_instance_id, source.provider_thread_id,
            'completed', source.requested_at, source.completed_at,
            json_set(source.payload_json, '$.id', 'run:pressure:cold:' || value, '$.ordinal', value + 1,
              '$.userMessageId', 'message:pressure:cold:' || value, '$.activeAttemptId', NULL, '$.rootNodeId', NULL)
          FROM numbers CROSS JOIN orchestration_v2_projection_runs AS source WHERE source.thread_id = ${threadId} AND source.ordinal = 1`;
            yield* sql`WITH RECURSIVE numbers(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < 1000)
          INSERT INTO orchestration_v2_projection_messages
            (message_id,thread_id,run_id,node_id,role,streaming,created_at,updated_at,payload_json)
          SELECT 'message:pressure:cold:' || value, ${threadId}, 'run:pressure:cold:' || value, NULL, 'user', 0, source.created_at, source.updated_at,
            json_set(source.payload_json, '$.id', 'message:pressure:cold:' || value, '$.runId', 'run:pressure:cold:' || value,
              '$.text', ${oversized}, '$.nodeId', NULL)
          FROM numbers CROSS JOIN orchestration_v2_projection_messages AS source
          WHERE source.thread_id = ${threadId} AND source.message_id = 'pressure:first'`;
            yield* sql`WITH RECURSIVE numbers(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM numbers WHERE value < 1000)
          INSERT INTO orchestration_v2_projection_turn_items
            (turn_item_id,thread_id,run_id,node_id,provider_thread_id,provider_turn_id,parent_item_id,ordinal,type,status,updated_at,payload_json)
          SELECT 'item:pressure:cold:' || value, ${threadId}, 'run:pressure:cold:' || value, NULL, source.provider_thread_id,
            NULL,NULL,value * 100 + 101,'assistant_message','completed',source.updated_at,
            json_object('text',${oversized},'streaming',0)
          FROM numbers CROSS JOIN orchestration_v2_projection_runs AS run
          CROSS JOIN orchestration_v2_projection_turn_items AS source
          WHERE run.thread_id = ${threadId} AND run.ordinal = 1 AND source.thread_id = ${threadId} AND source.type = 'user_message'`;
            const sourceLast = (yield* sql<{ id: string }>`SELECT turn_item_id AS id
              FROM orchestration_v2_projection_turn_items WHERE thread_id = ${threadId}
              ORDER BY ordinal DESC, turn_item_id DESC LIMIT 1`)[0]!.id;
            const originalParse = JSON.parse;
            let coldBodies = 0;
            let runBodies = 0;
            const parse = vi.spyOn(JSON, "parse").mockImplementation((value: string, reviver) => {
              if (value.includes("cold-provider-history:")) coldBodies += 1;
              if (value.includes('"userMessageId"') && value.includes('"ordinal"')) runBodies += 1;
              return originalParse(value, reviver);
            });
            try {
              yield* dispatch("pressure:switch", CLAUDE_MODEL_SELECTION);
              yield* wait(1002);
              assert.equal(coldBodies, 0);
              assert.isAtMost(runBodies, 40);
              const sourceRunId = (yield* sql<{
                id: string;
              }>`SELECT run_id AS id FROM orchestration_v2_projection_runs
                WHERE thread_id = ${threadId} AND ordinal = 1`)[0]!.id;
              const forkThreadId = ThreadId.make("thread:portable-handoff-pressure-fork");
              yield* orchestrator.dispatch({
                type: "thread.fork",
                commandId: CommandId.make("pressure:fork"),
                sourceThreadId: threadId,
                targetThreadId: forkThreadId,
                sourcePoint: { type: "run", runId: RunId.make(sourceRunId) },
                createdBy: "user",
                creationSource: "web",
              });
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make("pressure:fork-message"),
                threadId: forkThreadId,
                messageId: MessageId.make("pressure:fork-message"),
                text: "Continue the captured first Run.",
                attachments: [],
                modelSelection: CLAUDE_MODEL_SELECTION,
                dispatchMode: { type: "start_immediately" },
                createdBy: "user",
                creationSource: "web",
              });
              yield* orchestrator.streamStoredEvents.pipe(
                Stream.filter(
                  ({ event }) =>
                    event.type === "run.updated" &&
                    event.threadId === forkThreadId &&
                    (event.payload.status === "completed" || event.payload.status === "failed"),
                ),
                Stream.runHead,
                Effect.andThen(worker.drain()),
              );
              assert.equal(coldBodies, 0);
              assert.isAtMost(runBodies, 80);
              assert.isTrue(
                (yield* Ref.get(capturedTurns)).some(
                  (turn) => turn.text === "Continue portable work.",
                ),
              );
              assert.equal(
                (yield* Ref.get(capturedTurns)).at(-1)?.text,
                "Continue the captured first Run.",
              );
              assert.include(
                yield* encodeJson(yield* Ref.get(injectedHistory)),
                "Keep the original constraints.",
              );
            } finally {
              parse.mockRestore();
            }
            const handoffs = yield* sql<{
              payload_json: string;
            }>`SELECT payload_json FROM orchestration_v2_projection_context_handoffs
          WHERE thread_id = ${threadId} ORDER BY updated_at DESC LIMIT 1`;
            const handoff = JSON.parse(handoffs[0]!.payload_json) as {
              history: { omittedItems: number; omittedItemIds?: unknown[]; coverage: string };
            };
            assert.equal(handoff.history.omittedItems, 1000);
            assert.isUndefined(handoff.history.omittedItemIds);
            assert.include(handoff.history.coverage, "Covered app runs: 1-1001");
            assert.include(handoff.history.coverage, `through ${sourceLast}.`);
          }).pipe(
            Effect.provide(
              Layer.mergeAll(
                SqlitePersistence.layerMemory,
                ProviderReplayHarness.layerWithRegistry(
                  { name: "handoff-sql-pressure", runtimePolicyOverride: { cwd } },
                  registry,
                ),
              ),
            ),
          );
        }),
      ),
  );

  it.live.each([
    "compact-native",
    "compact-fallback",
    "compact-legacy",
    "large-current-input",
    "screenshot-native",
    "screenshot-fallback",
    "screenshot-pair-native",
    "screenshot-pair-fallback",
    "screenshot-eight-native",
    "screenshot-eight-fallback",
    "screenshot-large-model-native",
    "screenshot-reported-capacity-native",
    "screenshot-model-change-native",
    "screenshot-option-change-native",
    "screenshot-model-change-retry-native",
    "screenshot-option-change-retry-native",
    "prior-images-reasoning-change-replacement-native",
    "prior-images-reasoning-change-replacement-small-native",
    "prior-images-reasoning-change-native",
    "prior-images-turn-usage-native",
    "prior-images-turn-usage-replacement-native",
    "prior-images-turn-usage-model-change-native",
    "prior-images-turn-usage-option-change-retry-native",
    "prior-images-reasoning-change-retry-native",
    "prior-images-native",
    "prior-images-fallback",
    "imported-prior-images-native",
    "imported-prior-images-fallback",
    "prior-images-telemetry-native",
    "prior-images-unsent-native",
    "prior-images-replacement-native",
    "prior-images-legacy-replacement-native",
    "delivery-write-failure",
  ] as const)("preserves handoffs through %s", (scenario) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`handoff-${scenario}`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
        const reasoningScenario = scenario.includes("reasoning-change");
        const turnUsageScenario = reasoningScenario || scenario.includes("turn-usage");
        const modelScenario =
          scenario.includes("model") || scenario.includes("option-change") || reasoningScenario;
        const failStartOnce = yield* Ref.make(false);
        const failResumeOnce = yield* Ref.make(false);
        const generation = yield* Ref.make(0);
        const priorImages = scenario.includes("prior-images");
        const replaceNative = scenario.includes("replacement");
        const capacityScenario = modelScenario || scenario.includes("reported-capacity");
        const returning =
          scenario === "large-current-input" || scenario.includes("-change-") || priorImages;
        const targetSelection: ModelSelection = !modelScenario
          ? CLAUDE_MODEL_SELECTION
          : {
              ...CLAUDE_MODEL_SELECTION,
              ...(reasoningScenario
                ? { options: [{ id: "reasoningEffort", value: "low" }] }
                : scenario.includes("option-change")
                  ? { options: [{ id: "contextWindow", value: "1m" }] }
                  : { model: `${CLAUDE_MODEL_SELECTION.model}-large` }),
            };
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "Original partial work" },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            ...(scenario.includes("retry") || scenario.includes("unsent") ? { failStartOnce } : {}),
            ...(replaceNative ? { failResumeOnce, nativeThreadGeneration: generation } : {}),
            ...(scenario.includes("reported-capacity")
              ? { initialContextUsage: { usedTokens: 999_999, maxTokens: 1_000_000 } }
              : {}),
            ...(turnUsageScenario
              ? {
                  canReuseContextUsage: canReuseCodexContextUsage,
                  tokenUsageByRunOrdinal: {
                    2: {
                      usedTokens: replaceNative ? 30_000 : 37_321,
                      maxTokens: replaceNative
                        ? scenario.includes("small")
                          ? 32_000
                          : 64_000
                        : 258_400,
                    },
                  },
                }
              : modelScenario
                ? {
                    getModelContextWindow: (selection: ModelSelection) =>
                      selection.model.endsWith("-large") ||
                      selection.options?.some(
                        (option) => option.id === "contextWindow" && option.value === "1m",
                      )
                        ? 1_000_000
                        : 32_000,
                  }
                : scenario === "large-current-input" || priorImages
                  ? { getModelContextWindow: () => 32_000 }
                  : {}),
            ...(scenario.endsWith("-native") || scenario === "large-current-input"
              ? { injectedHistory }
              : {}),
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const screenshot: ChatAttachment = {
            type: "image",
            id: "screenshot",
            name: "screenshot.png",
            mimeType: "image/png",
            sizeBytes: 100_000,
          };
          const screenshots = Array.from(
            {
              length:
                scenario.includes("eight") || capacityScenario
                  ? 8
                  : scenario.includes("pair")
                    ? 2
                    : 1,
            },
            (_, index) => ({ ...screenshot, id: `screenshot-${index}` }),
          );
          const targetOrdinal = returning ? 4 : 2;
          const dispatch = (ordinal: number, text: string, selection: ModelSelection) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`regression:${ordinal}`),
              threadId,
              messageId: MessageId.make(`regression:${ordinal}`),
              createdBy: "user",
              creationSource: "web",
              text,
              attachments:
                turnUsageScenario && ordinal === 2
                  ? Array.from({ length: 8 }, (_, index) => ({
                      ...screenshot,
                      id: `prior-${index}`,
                    }))
                  : turnUsageScenario && ordinal >= targetOrdinal
                    ? [screenshot, { ...screenshot, id: "current-2" }]
                    : scenario.startsWith("screenshot") && ordinal >= targetOrdinal
                      ? screenshots
                      : priorImages && ordinal === (scenario.startsWith("imported") ? 1 : 2)
                        ? [screenshot]
                        : [],
              modelSelection: selection,
              dispatchMode: { type: "start_immediately" },
            });
          const wait = (ordinal: number) =>
            orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.ordinal === ordinal &&
                  (event.payload.status === "completed" || event.payload.status === "failed"),
              ),
              Stream.runHead,
              Effect.andThen(worker.drain()),
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("regression:create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "Handoff regression",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* dispatch(1, "Original request with constraints", CODEX_MODEL_SELECTION);
          yield* wait(1);
          const write = eventSink.write;
          const spy =
            scenario === "delivery-write-failure"
              ? vi.spyOn(eventSink, "write").mockImplementation((input) =>
                  input.events.some(
                    (event) =>
                      event.type === "context-handoff.updated" &&
                      event.payload.delivery?.status === "inline",
                  )
                    ? Effect.fail(
                        new EventSink.EventSinkWriteError({
                          eventCount: input.events.length,
                          cause: "bookkeeping unavailable",
                        }),
                      )
                    : write(input),
                )
              : undefined;
          yield* Effect.addFinalizer(() => Effect.sync(() => spy?.mockRestore()));
          const current = scenario.startsWith("compact")
            ? "/compact"
            : capacityScenario && !turnUsageScenario
              ? "x".repeat(70_000)
              : scenario === "large-current-input"
                ? "x".repeat(9_000)
                : "Continue work";
          // First establish the returning native thread: the current request must
          // not be charged as existing context on the subsequent handoff.
          if (returning) {
            if (scenario.includes("unsent")) yield* Ref.set(failStartOnce, true);
            yield* dispatch(
              2,
              turnUsageScenario ? "x".repeat(27_460) : "Establish target",
              CLAUDE_MODEL_SELECTION,
            );
            yield* wait(2);
            if (modelScenario && !turnUsageScenario) {
              const target = (yield* orchestrator.getThreadProjection(
                threadId,
              )).providerThreads.find(
                (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
              )!;
              yield* eventSink.write({
                events: [
                  {
                    id: EventId.make("old-model-usage"),
                    type: "provider-thread.updated",
                    threadId,
                    occurredAt: yield* DateTime.now,
                    payload: {
                      ...target,
                      contextUsage: {
                        usedTokens: 30_000,
                        maxTokens: 32_000,
                        autoCompactThreshold: 31_000,
                      },
                    },
                  },
                ],
              });
            }
            if (scenario.includes("legacy-replacement")) {
              const existing = yield* orchestrator.getThreadProjection(threadId);
              yield* eventSink.write({
                events: existing.attempts.map(
                  ({ nativeThreadId: _nativeThreadId, ...legacy }, index) => ({
                    id: EventId.make(`legacy-attempt:${index}`),
                    type: "run-attempt.updated" as const,
                    threadId,
                    occurredAt: existing.thread.createdAt,
                    payload: legacy,
                  }),
                ),
              });
            }
            if (scenario.includes("telemetry")) {
              const target = (yield* orchestrator.getThreadProjection(
                threadId,
              )).providerThreads.find(
                (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
              )!;
              yield* eventSink.write({
                events: [
                  {
                    id: EventId.make("compacted-context-usage"),
                    type: "provider-thread.updated",
                    threadId,
                    occurredAt: yield* DateTime.now,
                    payload: { ...target, contextUsage: { usedTokens: 100, maxTokens: 32_000 } },
                  },
                ],
              });
            }
            yield* dispatch(
              3,
              priorImages && !replaceNative
                ? "New source constraint " + "q".repeat(9_000)
                : "New source constraint",
              CODEX_MODEL_SELECTION,
            );
            yield* wait(3);
          }
          // The handoff back to Codex already released Claude's session.
          if (replaceNative) yield* Ref.set(failResumeOnce, true);
          if (scenario.includes("retry")) yield* Ref.set(failStartOnce, true);
          yield* dispatch(targetOrdinal, current, targetSelection);
          yield* wait(targetOrdinal);
          if (scenario.includes("retry")) {
            const failed = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(failed.runs.at(-1)?.status, "failed");
            const failedUsage = failed.providerThreads.find(
              (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
            )!.contextUsage;
            if (reasoningScenario || scenario.includes("turn-usage")) {
              assert.deepEqual(failedUsage, { usedTokens: 37_321, maxTokens: 258_400 });
            } else {
              assert.deepEqual(failedUsage, { usedTokens: 30_000, maxTokens: 1_000_000 });
            }
            if (reasoningScenario) {
              const target = failed.providerThreads.find(
                (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
              )!;
              yield* orchestrator.dispatch({
                type: "provider-session.detach",
                commandId: CommandId.make("detach-before-reasoning-retry"),
                threadId,
                providerSessionId: target.providerSessionId!,
              });
              yield* worker.drain();
            }
            yield* dispatch(targetOrdinal + 1, current, targetSelection);
            yield* wait(targetOrdinal + 1);
          }
          if (reasoningScenario && replaceNative) {
            const replaced = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(replaced.runs.at(-1)?.status, "completed");
            const target = replaced.providerThreads.find(
              (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
            )!;
            assert.isNull(target.contextUsage);
            assert.equal(yield* Ref.get(generation), 2);
            assert.equal((yield* Ref.get(capturedTurns)).at(-1)!.driver, CLAUDE_DRIVER);
            // A small model hears the request too, with less of the history beside it.
            const delivered = replaced.contextHandoffs.at(-1)!.delivery!;
            if (scenario.includes("small")) assert.isEmpty(delivered.itemIds);
            else assert.isNotEmpty(delivered.itemIds);
            return;
          }
          if (replaceNative) {
            if (scenario.includes("legacy-replacement")) {
              const recovered = yield* orchestrator.getThreadProjection(threadId);
              const handoff = recovered.contextHandoffs.at(-1)!;
              const { history: _history, ...legacyHandoff } = handoff;
              yield* eventSink.write({
                events: [
                  {
                    id: EventId.make("legacy-replacement-handoff"),
                    type: "context-handoff.updated",
                    threadId,
                    occurredAt: yield* DateTime.now,
                    payload: {
                      ...legacyHandoff,
                      delivery: {
                        nativeThreadId: handoff.delivery!.nativeThreadId,
                        status: handoff.delivery!.status,
                        itemIds: [],
                      },
                    },
                  },
                ],
              });
            }
            yield* dispatch(
              targetOrdinal + 1,
              "Continue after native replacement",
              CLAUDE_MODEL_SELECTION,
            );
            yield* wait(targetOrdinal + 1);
            yield* dispatch(
              targetOrdinal + 2,
              "Another source constraint " + "q".repeat(9_000),
              CODEX_MODEL_SELECTION,
            );
            yield* wait(targetOrdinal + 2);
            yield* dispatch(targetOrdinal + 3, current, CLAUDE_MODEL_SELECTION);
            yield* wait(targetOrdinal + 3);
          }
          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(projection.runs.at(-1)?.status, "completed");
          if (priorImages) {
            const handoff = projection.contextHandoffs.at(-1)!;
            const context = scenario.endsWith("-native")
              ? yield* encodeJson(yield* Ref.get(injectedHistory))
              : (yield* Ref.get(capturedTurns)).at(-1)!.text;
            const shouldFit =
              turnUsageScenario ||
              scenario.startsWith("imported") ||
              scenario.includes("telemetry") ||
              scenario.includes("unsent") ||
              replaceNative;
            const sourceText =
              `${replaceNative ? "Another" : "New"} source constraint ` + "q".repeat(9_000);
            const sourceItem = projection.turnItems.find(
              (item) => item.type === "user_message" && item.text === sourceText,
            )!;
            assert.isDefined(sourceItem);
            if (shouldFit) {
              assert.include(context, sourceText);
              assert.include(
                projection.contextHandoffs
                  .filter(
                    (record) =>
                      record.targetRunId ===
                      (scenario.includes("retry")
                        ? projection.runs.find((run) => run.ordinal === targetOrdinal)!.id
                        : projection.runs.at(-1)!.id),
                  )
                  .flatMap((record) => record.delivery?.itemIds ?? []),
                sourceItem.id,
              );
            } else {
              assert.notInclude(context, "q".repeat(9_000));
              assert.isAbove(handoff.delivery!.omittedItemIds!.length, 0);
            }
            const latestRun = projection.runs.at(-1)!;
            const latestAttempt = projection.attempts.find(
              (attempt) => attempt.id === latestRun.activeAttemptId,
            )!;
            const target = projection.providerThreads.find(
              (thread) => thread.id === latestAttempt.providerThreadId,
            )!;
            assert.equal(latestAttempt.nativeThreadId, target.nativeThreadRef!.nativeId);
            if (turnUsageScenario) {
              if (replaceNative) assert.isNull(target.contextUsage);
              else
                assert.deepEqual(target.contextUsage, { usedTokens: 37_321, maxTokens: 258_400 });
              assert.lengthOf((yield* Ref.get(capturedTurns)).at(-1)!.attachments, 2);
            }
            if (replaceNative) assert.equal(yield* Ref.get(generation), 2);
            return;
          }
          const handoff = projection.contextHandoffs.at(-1)!;
          if (scenario.startsWith("screenshot")) {
            assert.deepEqual((yield* Ref.get(capturedTurns)).at(-1)!.attachments, screenshots);
          }
          if (scenario === "compact-fallback" || scenario === "compact-legacy") {
            if (scenario === "compact-legacy") {
              const { history: _history, ...legacyHandoff } = handoff;
              yield* eventSink.write({
                events: [
                  {
                    id: EventId.make("legacy-handoff-shape"),
                    type: "context-handoff.updated",
                    threadId,
                    runId: handoff.targetRunId,
                    occurredAt: yield* DateTime.now,
                    payload: legacyHandoff,
                  },
                ],
              });
            }
            assert.isUndefined(handoff.delivery);
            yield* dispatch(3, "Continue after compact", CLAUDE_MODEL_SELECTION);
            yield* wait(3);
            assert.include(
              (yield* Ref.get(capturedTurns)).at(-1)!.text,
              "Original request with constraints",
            );
            assert.equal(
              (yield* orchestrator.getThreadProjection(threadId)).contextHandoffs.at(-1)?.delivery
                ?.status,
              "inline",
            );
          } else if (
            scenario === "delivery-write-failure" ||
            (scenario.startsWith("screenshot") && scenario.endsWith("fallback"))
          ) {
            assert.equal(
              handoff.delivery?.status,
              scenario.startsWith("screenshot") ? "inline" : "pending",
            );
            assert.include(
              (yield* Ref.get(capturedTurns)).at(-1)!.text,
              "Original request with constraints",
            );
          } else {
            assert.equal(handoff.delivery?.status, "injected");
            assert.equal((yield* Ref.get(capturedTurns)).at(-1)!.text, current);
            assert.include(
              yield* encodeJson(yield* Ref.get(injectedHistory)),
              "Original request with constraints",
            );
          }
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `handoff-${scenario}`,
                runtimePolicyOverride: {
                  cwd,
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
    ),
  );
  it.live.each(["turn-start", "injection", "large-missed-request"] as const)(
    "recovers %s failure without duplicating history in the same native thread",
    (failure) =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace(`handoff-retry-${failure}`);
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
          const failOnce = yield* Ref.make(true);
          const generation = yield* Ref.make(0);
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: { 1: "Original partial work" },
              capturedTurns,
            }),
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              injectedHistory,
              nativeThreadGeneration: generation,
              getModelContextWindow: () => 32_000,
              ...(failure !== "injection"
                ? { failStartOnce: failOnce }
                : { failInjectionOnce: failOnce }),
            }),
          ]);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            const dispatch = (ordinal: number, text: string, selection: ModelSelection) =>
              orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(`retry:${ordinal}`),
                threadId,
                messageId: MessageId.make(`retry:${ordinal}`),
                createdBy: "user",
                creationSource: "web",
                text,
                attachments: [],
                modelSelection: selection,
                dispatchMode: { type: "start_immediately" },
              });
            const wait = (ordinal: number, status: "failed" | "completed") =>
              orchestrator.streamStoredEvents.pipe(
                Stream.filter(
                  ({ event }) =>
                    event.type === "run.updated" &&
                    event.payload.ordinal === ordinal &&
                    (event.payload.status === "completed" || event.payload.status === "failed"),
                ),
                Stream.runHead,
                Effect.andThen(worker.drain()),
                Effect.andThen(
                  Effect.gen(function* () {
                    assert.equal(
                      (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
                      status,
                    );
                  }),
                ),
              );
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("retry:create"),
              threadId,
              projectId,
              createdBy: "user",
              creationSource: "web",
              title: "Handoff retry",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            yield* dispatch(1, "Original request with constraints", CODEX_MODEL_SELECTION);
            yield* wait(1, "completed");
            yield* dispatch(
              2,
              failure === "large-missed-request" ? "x".repeat(7_000) : "First target request",
              CLAUDE_MODEL_SELECTION,
            );
            yield* wait(2, "failed");
            const failed = yield* orchestrator.getThreadProjection(threadId);
            const failedHandoff = failed.contextHandoffs.at(-1)!;
            assert.equal(
              failedHandoff.delivery?.status,
              failure !== "injection" ? "injected" : "pending",
            );
            const historyBeforeRetry = (yield* Ref.get(injectedHistory)).length;
            const retryText =
              failure === "large-missed-request" ? "y".repeat(10_000) : "Retry target request";
            yield* dispatch(3, retryText, CLAUDE_MODEL_SELECTION);
            yield* wait(3, "completed");
            const retried = yield* orchestrator.getThreadProjection(threadId);
            const lastTurn = (yield* Ref.get(capturedTurns)).at(-1)!;
            assert.equal(lastTurn.text, retryText);
            if (failure !== "injection") {
              const delta = yield* encodeJson(
                (yield* Ref.get(injectedHistory)).slice(historyBeforeRetry),
              );
              if (failure === "large-missed-request") {
                assert.include(delta, "omitted 1 items");
                const missedRequest = retried.turnItems.find(
                  (item) => item.type === "user_message" && item.text === "x".repeat(7_000),
                )!;
                const delivery = retried.contextHandoffs.at(-1)!.delivery!;
                assert.include(delivery.omittedItemIds ?? [], missedRequest.id);
                assert.notInclude(delivery.itemIds, missedRequest.id);
              } else assert.include(delta, "First target request");
              assert.notInclude(delta, "Original request with constraints");
              assert.notInclude(delta, "Original partial work");
              assert.equal(yield* Ref.get(generation), 1);
            } else {
              assert.equal(yield* Ref.get(generation), 2);
              assert.notEqual(
                retried.contextHandoffs.at(-1)?.delivery?.nativeThreadId,
                failedHandoff.delivery?.nativeThreadId,
              );
              const newHistory = yield* encodeJson(
                (yield* Ref.get(injectedHistory)).slice(historyBeforeRetry),
              );
              assert.include(newHistory, "Original request with constraints");
              assert.include(newHistory, "Original partial work");
              assert.notInclude(newHistory, "Retry target request");
            }
            const beforeFollowup = yield* Ref.get(injectedHistory);
            const followup = "z".repeat(6_000);
            yield* dispatch(4, followup, CLAUDE_MODEL_SELECTION);
            yield* wait(4, "completed");
            assert.equal((yield* Ref.get(capturedTurns)).at(-1)!.text, followup);
            assert.deepEqual(yield* Ref.get(injectedHistory), beforeFollowup);
            assert.equal(
              (yield* orchestrator.getThreadProjection(threadId)).contextHandoffs.length,
              retried.contextHandoffs.length,
            );
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: `handoff-retry-${failure}`,
                  runtimePolicyOverride: {
                    cwd,
                  },
                },
                layerRegistry,
              ),
            ),
          );
        }),
      ),
  );

  it.live.each([
    { attempts: "native", policy: "portable-context", phase: "resume" },
    { attempts: "legacy", policy: "portable-context", phase: "resume" },
    { attempts: "native", policy: "fail", phase: "resume" },
    { attempts: "native", policy: "fail", phase: "open" },
  ] as const)(
    "honors $policy native restoration at $phase with $attempts attempts",
    ({ attempts, policy, phase }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace("resume-fallback-native-turns");
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const failResumeOnce = yield* Ref.make(false);
          const generation = yield* Ref.make(0);
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              ...(policy === "fail"
                ? phase === "open"
                  ? { failNativeOpen: true }
                  : { failResume: true }
                : { failResumeOnce }),
              nativeThreadGeneration: generation,
              nativeResumeFailurePolicy: policy,
            }),
          ]);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            const runToCompletion = Effect.fn("runToCompletion")(function* (
              ordinal: number,
              expectedStatus: "completed" | "failed" = "completed",
            ) {
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(`resume-fallback:${ordinal}`),
                threadId,
                messageId: MessageId.make(`resume-fallback:${ordinal}`),
                createdBy: "user",
                creationSource: "web",
                text: `Request ${ordinal}`,
                attachments: [],
                modelSelection: CLAUDE_MODEL_SELECTION,
                dispatchMode: { type: "start_immediately" },
              });
              yield* orchestrator.streamStoredEvents.pipe(
                Stream.filter(
                  ({ event }) =>
                    event.type === "run.updated" &&
                    event.payload.ordinal === ordinal &&
                    (event.payload.status === "completed" || event.payload.status === "failed"),
                ),
                Stream.runHead,
              );
              yield* worker.drain();
              assert.equal(
                (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
                expectedStatus,
              );
            });
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("resume-fallback:create"),
              threadId,
              projectId,
              createdBy: "user",
              creationSource: "web",
              title: "Resume fallback",
              modelSelection: CLAUDE_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            yield* runToCompletion(1);
            // A detached session resumes on the next turn, as after a restart.
            const providerThread = (yield* orchestrator.getThreadProjection(
              threadId,
            )).providerThreads.at(0);
            if (providerThread === undefined || providerThread.providerSessionId === null) {
              return yield* Effect.die("Expected a provider session after the first turn.");
            }
            yield* orchestrator.dispatch({
              type: "provider-session.detach",
              commandId: CommandId.make("resume-fallback:detach"),
              threadId,
              providerSessionId: providerThread.providerSessionId,
            });
            yield* worker.drain();
            if (attempts === "legacy") {
              // Attempts persisted before native identity existed carry no native id.
              const existing = yield* orchestrator.getThreadProjection(threadId);
              yield* (yield* EventSink.EventSinkV2).write({
                events: existing.attempts.map(
                  ({ nativeThreadId: _nativeThreadId, ...legacy }, index) => ({
                    id: EventId.make(`resume-fallback-legacy-attempt:${index}`),
                    type: "run-attempt.updated" as const,
                    threadId,
                    occurredAt: existing.thread.createdAt,
                    payload: legacy,
                  }),
                ),
              });
            }
            yield* Ref.set(failResumeOnce, true);
            yield* runToCompletion(2, policy === "fail" ? "failed" : "completed");
            if (policy === "fail") {
              const failed = yield* orchestrator.getThreadProjection(threadId);
              assert.equal((yield* Ref.get(capturedTurns)).length, 1);
              assert.equal(yield* Ref.get(generation), 1);
              assert.deepEqual(
                failed.providerThreads[0]?.nativeThreadRef,
                providerThread.nativeThreadRef,
              );
              assert.equal(failed.contextHandoffs.length, 0);
              assert.equal(failed.contextTransfers.length, 0);
              return;
            }
            yield* runToCompletion(3);

            const turns = yield* Ref.get(capturedTurns);
            assert.equal(turns.length, 3);
            assert.equal(yield* Ref.get(generation), 2);
            // The fallback binds a new native thread to a provider thread that
            // already has a turn, so the provider must not resume it.
            assert.notEqual(turns[1]?.nativeThreadId, turns[0]?.nativeThreadId);
            assert.isAbove(turns[1]?.providerTurnOrdinal ?? 0, 1);
            assert.isFalse(turns[1]?.nativeThreadHasTurns);
            assert.equal(turns[2]?.nativeThreadId, turns[1]?.nativeThreadId);
            assert.isTrue(turns[2]?.nativeThreadHasTurns);
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: "resume-fallback-native-turns",
                  runtimePolicyOverride: {
                    cwd,
                  },
                },
                layerRegistry,
              ),
            ),
          );
        }),
      ),
  );

  it.live("keeps the native session after turns refused before reaching the provider", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("refused-start-keeps-native");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const refuseStarts = yield* Ref.make(0);
        const generation = yield* Ref.make(0);
        const registry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            refuseStarts,
            nativeThreadGeneration: generation,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const run = Effect.fn("run")(function* (ordinal: number) {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`refused-start:${ordinal}`),
              threadId,
              messageId: MessageId.make(`refused-start:${ordinal}`),
              createdBy: "user",
              creationSource: "web",
              text: `Request ${ordinal}`,
              attachments: [],
              modelSelection: CLAUDE_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
            });
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.ordinal === ordinal &&
                  (event.payload.status === "completed" || event.payload.status === "failed"),
              ),
              Stream.runHead,
            );
            yield* worker.drain();
            return (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status;
          });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("refused-start:create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "Refused start",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          assert.equal(yield* run(1), "completed");
          // Run 3 carries run 2's missed request as a handoff and is refused too.
          yield* Ref.set(refuseStarts, 2);
          assert.equal(yield* run(2), "failed");
          assert.equal(yield* run(3), "failed");
          assert.equal(yield* run(4), "completed");

          const turns = yield* Ref.get(capturedTurns);
          assert.equal(turns.length, 2);
          // Nothing reached the provider, so the next turn continues the same
          // native session instead of replacing it with a summary.
          assert.equal(yield* Ref.get(generation), 1);
          assert.equal(turns[1]?.nativeThreadId, turns[0]?.nativeThreadId);
          assert.include(turns[1]?.text, "Request 2");
          assert.include(turns[1]?.text, "Request 3");
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "refused-start-keeps-native",
                runtimePolicyOverride: {
                  cwd,
                },
              },
              registry,
            ),
          ),
        );
      }),
    ),
  );

  it.live("describes a refused queued message once to the message that follows it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("refused-queued-start");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const refuseStarts = yield* Ref.make(0);
        const holdFirstTurn = yield* Deferred.make<void>();
        const releaseFirstTurn = yield* Deferred.make<void>();
        const registry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            refuseStarts,
            holdFirstTurn,
            releaseFirstTurn,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const send = (ordinal: number) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`refused-queued:${ordinal}`),
              threadId,
              messageId: MessageId.make(`refused-queued:${ordinal}`),
              createdBy: "user",
              creationSource: "web",
              text: `Request ${ordinal}`,
              attachments: [],
              modelSelection: CLAUDE_MODEL_SELECTION,
              dispatchMode: {
                type: ordinal === 1 ? "start_immediately" : "queue_after_active",
              },
            });
          const waitRun = (ordinal: number, reached: (run: OrchestrationV2Run) => boolean) =>
            orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.ordinal === ordinal &&
                  reached(event.payload),
              ),
              Stream.runHead,
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("refused-queued:create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "Refused queued start",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* send(1);
          yield* Deferred.await(holdFirstTurn);
          yield* send(2);
          yield* send(3);
          yield* Ref.set(refuseStarts, 1);
          yield* Deferred.succeed(releaseFirstTurn, undefined);
          yield* waitRun(3, (run) => run.queueHeld === true);
          yield* orchestrator.dispatch({
            type: "queue.resume",
            commandId: CommandId.make("refused-queued:resume"),
            threadId,
          });
          yield* waitRun(3, (run) => run.status === "completed");
          yield* worker.drain();

          const turns = yield* Ref.get(capturedTurns);
          assert.equal(turns.length, 2);
          const text = turns[1]!.text;
          assert.include(text, "Request 2");
          assert.lengthOf(text.match(/Covered app runs: 2-2\./gu) ?? [], 1);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: "refused-queued-start", runtimePolicyOverride: { cwd } },
              registry,
            ),
          ),
        );
      }),
    ),
  );

  it.live.each(
    (["failed", "interrupted"] as const).flatMap((status) =>
      [false, true].flatMap((queued) =>
        [false, true].flatMap((returning) =>
          [false, true].map(
            (native) =>
              [
                `${status} context ${queued ? "through the queue" : "immediately"} to ${returning ? "a returning" : "a new"} provider via ${native ? "native history" : "text"}`,
                { status, queued, returning, native },
              ] as const,
          ),
        ),
      ),
    ),
  )("hands off %s", ([, { status, queued, returning, native }]) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`handoff-${status}-${queued}-${returning}`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const sourceOrdinal = returning ? 2 : 1;
        const sourceSelection = returning ? CLAUDE_MODEL_SELECTION : CODEX_MODEL_SELECTION;
        const targetSelection = returning ? CODEX_MODEL_SELECTION : CLAUDE_MODEL_SELECTION;
        const originalPrompt = "Keep the release marker violet and preserve the existing API.";
        const partialResponse = "I checked the API and found the release configuration.";
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters(
          (
            [
              [CODEX_MODEL_SELECTION, CODEX_DRIVER, CodexProviderCapabilitiesV2],
              [CLAUDE_MODEL_SELECTION, CLAUDE_DRIVER, ClaudeProviderCapabilitiesV2],
            ] as const
          ).map(([modelSelection, driver, capabilities]) =>
            makeTestAdapter({
              instanceId: modelSelection.instanceId,
              driver,
              capabilities,
              modelSelection,
              responseByRunOrdinal: { [sourceOrdinal]: partialResponse },
              capturedTurns,
              ...(native && modelSelection.instanceId === targetSelection.instanceId
                ? { injectedHistory }
                : {}),
              ...(modelSelection.instanceId === sourceSelection.instanceId
                ? {
                    failedRunOrdinals: new Set(status === "failed" ? [sourceOrdinal] : []),
                    interruptedRunOrdinals: new Set(
                      status === "interrupted" ? [sourceOrdinal] : [],
                    ),
                    holdRunOrdinal: sourceOrdinal,
                    holdFirstTurn: started,
                    releaseFirstTurn: release,
                  }
                : {}),
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const waitForRun = (
            ordinal: number,
            expectedStatus: "completed" | "failed" | "interrupted",
          ) =>
            orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.threadId === threadId &&
                  event.payload.ordinal === ordinal &&
                  event.payload.status === expectedStatus,
              ),
              Stream.runHead,
              Effect.andThen(worker.drain()),
            );
          const dispatch = (
            key: string,
            text: string,
            modelSelection: ModelSelection,
            queue = false,
          ) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`command:handoff:${key}`),
              threadId,
              messageId: MessageId.make(`message:handoff:${key}`),
              createdBy: "user",
              creationSource: "web",
              text,
              attachments: [],
              modelSelection,
              dispatchMode: { type: queue ? "queue_after_active" : "start_immediately" },
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("command:handoff:create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "Interrupted provider handoff",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          if (returning) {
            yield* dispatch("initial", "Earlier successful request.", CODEX_MODEL_SELECTION);
            yield* waitForRun(1, "completed");
          }
          yield* dispatch("source", originalPrompt, sourceSelection);
          yield* Deferred.await(started);
          if (queued) {
            yield* dispatch("target", "Continue", targetSelection, true);
            assert.equal(
              (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
              "queued",
            );
          }
          yield* Deferred.succeed(release, undefined);
          yield* waitForRun(sourceOrdinal, status);
          if (!queued) {
            yield* dispatch("target", "Continue", targetSelection);
          }
          yield* waitForRun(sourceOrdinal + 1, "completed");
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const targetRun = projection.runs.at(-1)!;
          const handoff = projection.contextHandoffs.find(
            (candidate) => candidate.id === targetRun.contextHandoffId,
          );
          assert.isDefined(handoff);
          assert.equal(
            handoff?.strategy,
            returning ? "delta_since_target_last_seen" : "full_thread_summary",
          );
          assert.deepEqual(handoff?.coveredRunOrdinals, {
            from: sourceOrdinal,
            to: sourceOrdinal,
          });
          const delivered = (yield* Ref.get(capturedTurns)).at(-1)!;
          const history = yield* Ref.get(injectedHistory);
          const deliveredHistory = native ? yield* encodeJson(history) : delivered.text;
          assert.include(deliveredHistory, originalPrompt);
          assert.include(deliveredHistory, partialResponse);
          assert.include(deliveredHistory, `run-status=${status}`);
          if (native) {
            assert.equal(delivered.text, "Continue");
            assert.notInclude(deliveredHistory, '"text":"Continue"');
            assert.include(deliveredHistory, '"role":"assistant"');
            assert.include(deliveredHistory, '"role":"user"');
            assert.equal(handoff?.delivery?.status, "injected");
          } else {
            assert.include(delivered.text, "User message:\nContinue");
            assert.equal(handoff?.delivery?.status, "inline");
          }
          assert.notInclude(deliveredHistory, "Earlier successful request.");
          // The returning source already has its own failed/interrupted native turn.
          yield* dispatch("back", "Finish the remaining work", sourceSelection);
          yield* waitForRun(sourceOrdinal + 2, "completed");
          const back = (yield* Ref.get(capturedTurns)).at(-1)!;
          assert.notInclude(back.text, originalPrompt);
          assert.notInclude(back.text, partialResponse);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `handoff-${status}-${queued}-${returning}`,
                runtimePolicyOverride: {
                  cwd,
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
    ),
  );

  it.live("checks the queued provider's capability while the current provider stays running", () =>
    Effect.scoped(
      Effect.gen(function* () {
        for (const scenario of [
          { activeSupportsQueue: false, selectedSupportsQueue: true },
          { activeSupportsQueue: true, selectedSupportsQueue: false },
        ]) {
          const key = `active-${scenario.activeSupportsQueue}-selected-${scenario.selectedSupportsQueue}`;
          const cwd = yield* checkpointWorkspace(`queued-capability-${key}`);
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const started = yield* Deferred.make<void>();
          const scenarioThreadId = ThreadId.make(`thread:queued-capability:${key}`);
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: {
                ...CodexProviderCapabilitiesV2,
                turns: {
                  ...CodexProviderCapabilitiesV2.turns,
                  supportsQueuedMessages: scenario.activeSupportsQueue,
                },
              },
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              holdFirstTurn: started,
            }),
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: {
                ...ClaudeProviderCapabilitiesV2,
                turns: {
                  ...ClaudeProviderCapabilitiesV2.turns,
                  supportsQueuedMessages: scenario.selectedSupportsQueue,
                },
              },
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
            }),
          ]);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            yield* orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:queued-capability:create:${key}`),
              threadId: scenarioThreadId,
              projectId: ProjectId.make(`project:queued-capability:${key}`),
              title: "Queued capability",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: cwd,
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:queued-capability:first:${key}`),
              threadId: scenarioThreadId,
              messageId: MessageId.make(`message:queued-capability:first:${key}`),
              text: "Current Codex turn",
              attachments: [],
              modelSelection: CODEX_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
            });
            yield* Deferred.await(started);
            yield* worker.drain();
            const queue = orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:queued-capability:claude:${key}`),
              threadId: scenarioThreadId,
              messageId: MessageId.make(`message:queued-capability:claude:${key}`),
              text: "Queued Claude turn",
              attachments: [],
              modelSelection: CLAUDE_MODEL_SELECTION,
              dispatchMode: { type: "queue_after_active" },
            });
            if (scenario.selectedSupportsQueue) {
              yield* queue;
            } else {
              const error = yield* queue.pipe(Effect.flip);
              assert.instanceOf(error, Orchestrator.OrchestratorDispatchError);
              assert.instanceOf(error.cause, CommandPolicyCapabilityUnsupportedError);
              assert.equal(error.cause.capability, "queued_messages");
            }
            const projection = yield* orchestrator.getThreadProjection(scenarioThreadId);
            assert.deepEqual(
              projection.runs.map((run) => run.status),
              scenario.selectedSupportsQueue ? ["running", "queued"] : ["running"],
            );
            assert.deepEqual(projection.thread.modelSelection, CODEX_MODEL_SELECTION);
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: `queued-capability-${key}`,
                  runtimePolicyOverride: {
                    cwd,
                  },
                },
                layerRegistry,
              ),
            ),
          );
        }
      }),
    ),
  );

  it.live("hands completed Grok steering context to earlier queued Codex and later Claude", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("queued-steer-provider-switch");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 2: "Codex queued response" },
            capturedTurns,
            holdFirstTurn: started,
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 3: "Claude queued response" },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: GROK_MODEL_SELECTION.instanceId,
            driver: GROK_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            modelSelection: GROK_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "Grok steered response" },
            capturedTurns,
          }),
        ]);
        const queuedThreadId = ThreadId.make("thread:queued-steer-provider-switch");
        const projection = yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const dispatch = (
            key: string,
            modelSelection: ModelSelection,
            dispatchMode: Extract<
              OrchestrationV2Command,
              { readonly type: "message.dispatch" }
            >["dispatchMode"],
          ) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:queued-steer-provider-switch:${key}`),
              threadId: queuedThreadId,
              messageId: MessageId.make(`message:queued-steer-provider-switch:${key}`),
              text: `Prompt ${key}`,
              attachments: [],
              modelSelection,
              dispatchMode,
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-steer-provider-switch:create"),
            threadId: queuedThreadId,
            projectId: ProjectId.make("project:queued-steer-provider-switch"),
            title: "Queued steer provider switch",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* dispatch("first", CODEX_MODEL_SELECTION, { type: "start_immediately" });
          yield* Deferred.await(started);
          yield* worker.drain();
          yield* dispatch("codex-queued", CODEX_MODEL_SELECTION, { type: "queue_after_active" });
          yield* dispatch("claude-queued", CLAUDE_MODEL_SELECTION, { type: "queue_after_active" });
          const beforeSteer = yield* orchestrator.getThreadProjection(queuedThreadId);
          assert.deepEqual(
            beforeSteer.runs.map((run) => run.status),
            ["running", "queued", "queued"],
          );
          assert.equal(beforeSteer.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
          assert.lengthOf(beforeSteer.contextHandoffs, 0);
          const now = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:queued-steer-provider-switch:first-turn-running"),
                type: "provider-turn.updated",
                threadId: queuedThreadId,
                runId: beforeSteer.runs[0]!.id,
                nodeId: beforeSteer.runs[0]!.rootNodeId!,
                driver: CODEX_DRIVER,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: {
                  id: ProviderTurnId.make("provider-turn:queued-steer-provider-switch:first"),
                  providerThreadId: beforeSteer.runs[0]!.providerThreadId!,
                  nodeId: beforeSteer.runs[0]!.rootNodeId!,
                  runAttemptId: beforeSteer.runs[0]!.activeAttemptId!,
                  nativeTurnRef: null,
                  ordinal: 1,
                  status: "running",
                  startedAt: now,
                  completedAt: null,
                },
              },
            ],
          });
          const queuedClaudeCompleted = yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              (event) =>
                event.event.type === "run.updated" &&
                event.event.runId === beforeSteer.runs[2]?.id &&
                event.event.payload.status === "completed",
            ),
            Stream.runHead,
            Effect.forkScoped,
          );
          yield* dispatch("grok-steer", GROK_MODEL_SELECTION, {
            type: "steer_active",
            targetRunId: beforeSteer.runs[0]!.id,
          });
          const afterSteer = yield* orchestrator.getThreadProjection(queuedThreadId);
          assert.deepEqual(afterSteer.thread.modelSelection, GROK_MODEL_SELECTION);
          const interruptedTurn = afterSteer.providerTurns.find(
            (turn) => turn.runAttemptId === beforeSteer.runs[0]?.activeAttemptId,
          )!;
          const interruptedAttempt = afterSteer.attempts.find(
            (attempt) => attempt.id === beforeSteer.runs[0]?.activeAttemptId,
          )!;
          const interruptedAt = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:queued-steer-provider-switch:first-turn-interrupted"),
                type: "provider-turn.updated",
                threadId: queuedThreadId,
                runId: beforeSteer.runs[0]!.id,
                nodeId: beforeSteer.runs[0]!.rootNodeId!,
                driver: CODEX_DRIVER,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: interruptedAt,
                payload: {
                  ...interruptedTurn,
                  status: "interrupted",
                  completedAt: interruptedAt,
                },
              },
              {
                id: EventId.make("event:queued-steer-provider-switch:first-attempt-interrupted"),
                type: "run-attempt.updated",
                threadId: queuedThreadId,
                runId: beforeSteer.runs[0]!.id,
                nodeId: beforeSteer.runs[0]!.rootNodeId!,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: interruptedAt,
                payload: {
                  ...interruptedAttempt,
                  status: "interrupted",
                  completedAt: interruptedAt,
                },
              },
            ],
          });
          yield* worker.drain();
          yield* Fiber.join(queuedClaudeCompleted);
          return yield* orchestrator.getThreadProjection(queuedThreadId);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "queued-steer-provider-switch",
                runtimePolicyOverride: {
                  cwd,
                },
              },
              layerRegistry,
            ),
          ),
        );
        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            [GROK_MODEL_SELECTION.instanceId, "completed"],
            [CODEX_MODEL_SELECTION.instanceId, "completed"],
            [CLAUDE_MODEL_SELECTION.instanceId, "completed"],
          ],
        );
        const turns = yield* Ref.get(capturedTurns);
        assert.deepEqual(
          turns.map((turn) => turn.driver),
          [CODEX_DRIVER, GROK_DRIVER, CODEX_DRIVER, CLAUDE_DRIVER],
        );
        assert.include(turns[2]?.text ?? "", "Grok steered response");
        assert.include(turns[3]?.text ?? "", "Grok steered response");
        assert.include(turns[3]?.text ?? "", "Codex queued response");
        assert.deepEqual(
          projection.contextHandoffs.map((handoff) => handoff.targetRunId),
          [projection.runs[0]?.id, projection.runs[1]?.id, projection.runs[2]?.id],
        );
      }),
    ),
  );

  it.live("resumes a queued account switch without requiring a portable handoff", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("queued-account-switch");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const alternateSelection: ModelSelection = {
          ...CODEX_MODEL_SELECTION,
          instanceId: ProviderInstanceId.make("codex-alternate"),
        };
        const alternateCapabilities = {
          ...CodexProviderCapabilitiesV2,
          canConsumeHandoffSummaries: false,
        };
        const adapters = [
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            holdFirstTurn: started,
          }),
          makeTestAdapter({
            instanceId: alternateSelection.instanceId,
            driver: CODEX_DRIVER,
            capabilities: alternateCapabilities,
            modelSelection: alternateSelection,
            responseByRunOrdinal: { 2: "Alternate account complete" },
            capturedTurns,
          }),
        ];
        const layerRegistry = Layer.succeed(
          ProviderAdapterRegistry.ProviderAdapterRegistryV2,
          ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
            get: (instanceId) => {
              const adapter = adapters.find((candidate) => candidate.instanceId === instanceId);
              return adapter === undefined
                ? Effect.fail(
                    new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
                  )
                : Effect.succeed(adapter);
            },
            list: () => Effect.succeed(adapters.map((adapter) => adapter.instanceId)),
            getMetadata: (instanceId) => {
              const adapter = adapters.find((candidate) => candidate.instanceId === instanceId);
              return adapter === undefined
                ? Effect.fail(
                    new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
                  )
                : Effect.succeed({
                    driver: CODEX_DRIVER,
                    continuationKey: "codex:shared-native-account-history",
                    enabled: true,
                    capabilities:
                      instanceId === alternateSelection.instanceId
                        ? alternateCapabilities
                        : CodexProviderCapabilitiesV2,
                  });
            },
          }),
        );
        const queuedThreadId = ThreadId.make("thread:queued-account-switch");
        const projection = yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-account-switch:create"),
            threadId: queuedThreadId,
            projectId: ProjectId.make("project:queued-account-switch"),
            title: "Queued account switch",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-account-switch:first"),
            threadId: queuedThreadId,
            messageId: MessageId.make("message:queued-account-switch:first"),
            text: "First account turn",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          });
          yield* Deferred.await(started);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-account-switch:second"),
            threadId: queuedThreadId,
            messageId: MessageId.make("message:queued-account-switch:second"),
            text: "Alternate account turn",
            attachments: [],
            modelSelection: alternateSelection,
            dispatchMode: { type: "queue_after_active" },
          });
          const queued = yield* orchestrator.getThreadProjection(queuedThreadId);
          assert.deepEqual(
            queued.runs.map((run) => run.status),
            ["running", "queued"],
          );
          assert.equal(queued.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
          const sourceNativeRef = queued.providerThreads.find(
            (providerThread) => providerThread.id === queued.runs[0]?.providerThreadId,
          )?.nativeThreadRef;
          assert.isNotNull(sourceNativeRef);
          const now = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:queued-account-switch:first-complete"),
                type: "run.updated",
                threadId: queuedThreadId,
                runId: queued.runs[0]!.id,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: { ...queued.runs[0]!, status: "completed", completedAt: now },
              },
            ],
          });
          yield* orchestrator.resumeQueuedRuns;
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              (event) =>
                event.event.type === "run.updated" &&
                event.event.runId === queued.runs[1]?.id &&
                event.event.payload.status === "completed",
            ),
            Stream.runHead,
          );
          yield* worker.drain();
          const delivered = yield* orchestrator.getThreadProjection(queuedThreadId);
          const targetNativeRef = delivered.providerThreads.find(
            (providerThread) => providerThread.id === delivered.runs[1]?.providerThreadId,
          )?.nativeThreadRef;
          assert.deepEqual(targetNativeRef, sourceNativeRef);
          return delivered;
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "queued-account-switch",
                runtimePolicyOverride: {
                  cwd,
                },
              },
              layerRegistry,
            ),
          ),
        );
        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            [CODEX_MODEL_SELECTION.instanceId, "completed"],
            [alternateSelection.instanceId, "completed"],
          ],
        );
        assert.lengthOf(projection.contextHandoffs, 0);
        assert.deepEqual(
          (yield* Ref.get(capturedTurns)).map((turn) => turn.text),
          ["First account turn", "Alternate account turn"],
        );
      }),
    ),
  );

  it.live("finishes earlier queued Codex turns before handing context to queued Claude", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("queued-provider-switch");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("codex"),
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {
              1: "Codex current turn complete",
              2: "Codex first queued turn complete",
              3: "Codex second queued turn complete",
            },
            capturedTurns,
            holdFirstTurn: started,
          }),
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 4: "Claude turn complete" },
            capturedTurns,
          }),
        ]);
        const queuedThreadId = ThreadId.make("thread:queued-provider-switch");
        const layerDatabase = SqlitePersistence.layerMemory;
        const layerOutboxProvided = EffectOutbox.layer.pipe(Layer.provide(layerDatabase));
        const projection = yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const effectOutbox = yield* EffectOutbox.EffectOutboxV2;
          const dispatch = (ordinal: number, modelSelection: ModelSelection) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:queued-provider-switch:${ordinal}`),
              threadId: queuedThreadId,
              messageId: MessageId.make(`message:queued-provider-switch:${ordinal}`),
              text: `Prompt ${ordinal}`,
              attachments: [],
              modelSelection,
              dispatchMode: {
                type: ordinal === 1 ? "start_immediately" : "queue_after_active",
              },
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-provider-switch:create"),
            threadId: queuedThreadId,
            projectId: ProjectId.make("project:queued-provider-switch"),
            title: "Queued provider switch",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* dispatch(1, CODEX_MODEL_SELECTION);
          yield* Deferred.await(started);
          yield* dispatch(2, CODEX_MODEL_SELECTION);
          yield* dispatch(3, CODEX_MODEL_SELECTION);
          yield* dispatch(4, CLAUDE_MODEL_SELECTION);
          const queued = yield* orchestrator.getThreadProjection(queuedThreadId);
          assert.deepEqual(
            queued.runs.map((run) => run.status),
            ["running", "queued", "queued", "queued"],
          );
          assert.equal(queued.thread.activeProviderThreadId, queued.runs[0]?.providerThreadId);
          assert.equal(queued.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
          assert.lengthOf(queued.contextHandoffs, 0);
          const activeSession = queued.providerSessions.find(
            (session) => session.providerInstanceId === CODEX_MODEL_SELECTION.instanceId,
          );
          assert.isDefined(activeSession);
          const now = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              ...(["stopped", "error"] as const).map((status) => ({
                id: EventId.make(`event:queued-provider-switch:dead-session:${status}`),
                type: "provider-session.updated" as const,
                threadId: queuedThreadId,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: {
                  ...activeSession!,
                  id: ProviderSessionId.make(`provider-session:queued-provider-switch:${status}`),
                  status,
                },
              })),
              {
                id: EventId.make("event:queued-provider-switch:first-response"),
                type: "turn-item.updated",
                threadId: queuedThreadId,
                runId: queued.runs[0]!.id,
                nodeId: queued.runs[0]!.rootNodeId!,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: {
                  id: TurnItemId.make("turn-item:queued-provider-switch:first-response"),
                  threadId: queuedThreadId,
                  runId: queued.runs[0]!.id,
                  nodeId: queued.runs[0]!.rootNodeId!,
                  providerThreadId: queued.runs[0]!.providerThreadId,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 101,
                  status: "completed",
                  title: null,
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  type: "assistant_message",
                  messageId: MessageId.make("message:queued-provider-switch:first-response"),
                  text: "Codex current turn complete",
                  streaming: false,
                },
              },
              {
                id: EventId.make("event:queued-provider-switch:first-complete"),
                type: "run.updated",
                threadId: queuedThreadId,
                runId: queued.runs[0]!.id,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: { ...queued.runs[0]!, status: "completed", completedAt: now },
              },
            ],
          });
          yield* orchestrator.resumeQueuedRuns;
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              (event) =>
                event.event.type === "run.updated" &&
                event.event.runId === queued.runs[3]?.id &&
                event.event.payload.status === "completed",
            ),
            Stream.runHead,
          );
          yield* worker.drain();
          const detachEvents = yield* eventSink.stream({ threadId: queuedThreadId }).pipe(
            Stream.filter((stored) => stored.event.type === "provider-session.detached"),
            Stream.take(1),
            Stream.runCollect,
          );
          assert.equal(
            detachEvents[0]?.event.type === "provider-session.detached"
              ? detachEvents[0].event.payload.providerSessionId
              : null,
            activeSession?.id,
          );
          const startCommandId = CommandId.make(
            `command:system:start-queued:${queued.runs[3]!.id}:${queued.runs[3]!.activeAttemptId}`,
          );
          const detachEffects = (yield* effectOutbox.listByCommandId(startCommandId)).filter(
            (effect) => effect.request.type === "provider-session.detach",
          );
          assert.deepEqual(
            detachEffects.map((effect) =>
              effect.request.type === "provider-session.detach"
                ? effect.request.providerSessionId
                : null,
            ),
            [activeSession?.id],
          );
          return yield* orchestrator.getThreadProjection(queuedThreadId);
        }).pipe(
          Effect.provide(
            Layer.merge(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: "queued-provider-switch",
                  runtimePolicyOverride: {
                    cwd,
                  },
                },
                layerRegistry,
                { databaseLayer: layerDatabase },
              ),
              layerOutboxProvided,
            ),
          ),
        );
        const turns = yield* Ref.get(capturedTurns);
        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            ["codex", "completed"],
            ["codex", "completed"],
            ["codex", "completed"],
            ["claudeAgent", "completed"],
          ],
        );
        assert.deepEqual(
          turns.map((turn) => [turn.driver, turn.text.includes("Prompt 4")]),
          [
            ["codex", false],
            ["codex", false],
            ["codex", false],
            ["claudeAgent", true],
          ],
        );
        assert.lengthOf(projection.contextHandoffs, 1);
        assert.equal(projection.contextHandoffs[0]?.targetRunId, projection.runs[3]?.id);
        const handoffItem = projection.turnItems.find(
          (item) => item.type === "handoff" && item.runId === projection.runs[3]?.id,
        );
        assert.equal(
          handoffItem?.type === "handoff" ? handoffItem.contextHandoffId : null,
          projection.contextHandoffs[0]?.id,
        );
        const queuedUserItem = projection.turnItems.find(
          (item) => item.type === "user_message" && item.runId === projection.runs[3]?.id,
        );
        assert.isBelow(handoffItem?.ordinal ?? Infinity, queuedUserItem?.ordinal ?? -Infinity);
        assert.include(
          handoffItem?.type === "handoff" ? handoffItem.summary : "",
          "Codex second queued turn complete",
        );
        assert.include(turns[3]?.text ?? "", "Codex current turn complete");
        assert.include(turns[3]?.text ?? "", "Codex first queued turn complete");
        assert.include(turns[3]?.text ?? "", "Codex second queued turn complete");
      }),
    ),
  );

  it.live("fails an unsupported queued handoff and advances to the next queued provider", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("queued-handoff-rejection");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const rejectedThreadId = ThreadId.make("thread:queued-handoff-rejection");
        const rejectedMessageId = MessageId.make("message:queued-handoff-rejection:claude");
        const unsupportedClaudeCapabilities = {
          ...ClaudeProviderCapabilitiesV2,
          context: {
            ...ClaudeProviderCapabilitiesV2.context,
            canConsumeHandoffSummaries: false,
          },
        };
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 3: "Later Codex queued turn complete" },
            capturedTurns,
            holdFirstTurn: started,
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: unsupportedClaudeCapabilities,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        const projection = yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-handoff-rejection:create"),
            threadId: rejectedThreadId,
            projectId: ProjectId.make("project:queued-handoff-rejection"),
            title: "Queued handoff rejection",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-handoff-rejection:first"),
            threadId: rejectedThreadId,
            messageId: MessageId.make("message:queued-handoff-rejection:first"),
            text: "First Codex turn",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          });
          yield* Deferred.await(started);
          const active = yield* orchestrator.getThreadProjection(rejectedThreadId);
          const now = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:queued-handoff-rejection:existing-item"),
                type: "turn-item.updated",
                threadId: rejectedThreadId,
                runId: active.runs[0]!.id,
                nodeId: active.runs[0]!.rootNodeId!,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: {
                  id: TurnItemId.make("turn-item:queued-handoff-rejection:existing-item"),
                  threadId: rejectedThreadId,
                  runId: active.runs[0]!.id,
                  nodeId: active.runs[0]!.rootNodeId!,
                  providerThreadId: active.runs[0]!.providerThreadId,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 150,
                  status: "completed",
                  title: null,
                  inputIntent: "turn_start",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  type: "user_message",
                  messageId: rejectedMessageId,
                  text: "Unsupported Claude turn",
                  attachments: [],
                  createdBy: "user",
                  creationSource: "web",
                },
              },
            ],
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-handoff-rejection:claude"),
            threadId: rejectedThreadId,
            messageId: rejectedMessageId,
            text: "Unsupported Claude turn",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: { type: "queue_after_active" },
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-handoff-rejection:later"),
            threadId: rejectedThreadId,
            messageId: MessageId.make("message:queued-handoff-rejection:later"),
            text: "Later Codex turn",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "queue_after_active" },
          });
          const queued = yield* orchestrator.getThreadProjection(rejectedThreadId);
          assert.deepEqual(
            queued.runs.map((run) => run.status),
            ["running", "queued", "queued"],
          );
          const queuedItem = queued.turnItems.find(
            (item) => item.type === "user_message" && item.messageId === rejectedMessageId,
          );
          assert.equal(queuedItem?.runId, queued.runs[1]?.id);
          assert.equal(queuedItem?.providerThreadId, queued.runs[1]?.providerThreadId);
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:queued-handoff-rejection:first-complete"),
                type: "run.updated",
                threadId: rejectedThreadId,
                runId: queued.runs[0]!.id,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: { ...queued.runs[0]!, status: "completed", completedAt: now },
              },
            ],
          });
          yield* orchestrator.resumeQueuedRuns;
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              (event) =>
                event.event.type === "run.updated" &&
                event.event.runId === queued.runs[2]?.id &&
                event.event.payload.status === "completed",
            ),
            Stream.runHead,
          );
          yield* worker.drain();
          return yield* orchestrator.getThreadProjection(rejectedThreadId);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "queued-handoff-rejection",
                runtimePolicyOverride: {
                  cwd,
                },
              },
              layerRegistry,
            ),
          ),
        );
        assert.deepEqual(
          projection.runs.map((run) => run.status),
          ["completed", "failed", "completed"],
        );
        assert.equal(projection.runs[1]?.queuePosition, null);
        assert.equal(
          projection.attempts.find((attempt) => attempt.runId === projection.runs[1]?.id)?.status,
          "failed",
        );
        assert.equal(
          projection.nodes.find((node) => node.runId === projection.runs[1]?.id)?.status,
          "failed",
        );
        assert.equal(projection.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
        assert.lengthOf(projection.contextHandoffs, 1);
        assert.include((yield* Ref.get(capturedTurns)).at(-1)!.text, "Unsupported Claude turn");
        const failureItem = projection.turnItems.find(
          (item) => item.type === "error" && item.runId === projection.runs[1]?.id,
        );
        assert.equal(
          failureItem?.type === "error" ? failureItem.failure.code : null,
          "context_handoff_unsupported",
        );
        assert.deepEqual(
          (yield* Ref.get(capturedTurns)).map((turn) => turn.driver),
          [CODEX_DRIVER, CODEX_DRIVER],
        );
      }),
    ),
  );

  const importedFailureScenario = (queueBeforeFailure: boolean) =>
    Effect.scoped(
      Effect.gen(function* () {
        const importedThreadId = ThreadId.make("thread:provider-switch:legacy-import");
        const importedProjectId = ProjectId.make("project:provider-switch:legacy-import");
        const failedPrompt = "This first provider attempt should fail.";
        const recoveryPrompt = "What was the imported release marker?";
        const cwd = yield* checkpointWorkspace("provider-switch-legacy-import");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const firstTurnStarted = yield* Deferred.make<void>();
        const releaseFirstTurn = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("codex"),
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            failedRunOrdinals: new Set([1]),
            ...(queueBeforeFailure ? { holdFirstTurn: firstTurnStarted, releaseFirstTurn } : {}),
          }),
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 2: "The imported release marker is violet." },
            capturedTurns,
          }),
        ]);
        const layerDatabase = SqlitePersistence.layerMemory;
        const layerEventStoreProvided = EventStore.layer.pipe(Layer.provideMerge(layerDatabase));
        const layerProjectionStoreProvided = ProjectionStore.layer.pipe(
          Layer.provideMerge(layerDatabase),
        );
        const layerStoresProvided = Layer.mergeAll(
          layerDatabase,
          layerEventStoreProvided,
          layerProjectionStoreProvided,
        );
        const layerEventSinkProvided = EventSink.layer.pipe(Layer.provide(layerStoresProvided));
        const layerImporterProvided = LegacyV1ThreadImporter.layer.pipe(
          Layer.provide(Layer.mergeAll(layerStoresProvided, layerEventSinkProvided)),
        );
        const layerProjectionReplayProvided = ProjectionReplay.layer.pipe(
          Layer.provide(layerStoresProvided),
        );
        const layerOrchestratorProvided = ProviderReplayHarness.layerWithRegistry(
          {
            name: "provider-switch-legacy-import",
            runtimePolicyOverride: {
              cwd,
            },
          },
          layerRegistry,
          { databaseLayer: layerDatabase },
        );
        const layerTest = Layer.mergeAll(
          layerStoresProvided,
          layerImporterProvided,
          layerProjectionReplayProvided,
          layerOrchestratorProvided,
        );

        const projection = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
          const projectionReplay = yield* ProjectionReplay.ProjectionReplay;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;

          yield* sql`
        INSERT INTO projection_projects (
          project_id,
          title,
          workspace_root,
          default_model_selection_json,
          scripts_json,
          created_at,
          updated_at,
          deleted_at
        ) VALUES (
          ${importedProjectId},
          'Imported provider switch project',
          ${cwd},
          '{"instanceId":"codex","model":"gpt-5.4"}',
          '[]',
          '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z',
          NULL
        )
      `;
          yield* sql`
        INSERT INTO projection_threads (
          thread_id,
          project_id,
          title,
          model_selection_json,
          runtime_mode,
          interaction_mode,
          branch,
          worktree_path,
          latest_turn_id,
          created_at,
          updated_at,
          archived_at,
          settled_override,
          settled_at,
          deleted_at
        ) VALUES (
          ${importedThreadId},
          ${importedProjectId},
          'Imported provider switch thread',
          '{"instanceId":"codex","model":"gpt-5.4"}',
          'full-access',
          'default',
          'main',
          ${cwd},
          NULL,
          '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z',
          NULL,
          NULL,
          NULL,
          NULL
        )
      `;
          yield* sql`
        INSERT INTO projection_thread_messages (
          message_id,
          thread_id,
          turn_id,
          role,
          text,
          attachments_json,
          is_streaming,
          created_at,
          updated_at
        ) VALUES
          (
            'message:provider-switch:legacy-import:user',
            ${importedThreadId},
            NULL,
            'user',
            'Remember that the imported release marker is violet.',
            '[]',
            0,
            '2026-01-01T01:00:00.000Z',
            '2026-01-01T01:00:00.000Z'
          ),
          (
            'message:provider-switch:legacy-import:assistant',
            ${importedThreadId},
            NULL,
            'assistant',
            'I will remember violet.',
            '[]',
            0,
            '2026-01-01T01:01:00.000Z',
            '2026-01-01T01:01:00.000Z'
          )
      `;

          yield* importer.reconcileShells;
          yield* projectionReplay.rebuild;
          yield* importer.ensureTranscript(importedThreadId);

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:provider-switch:legacy-import:failed"),
            threadId: importedThreadId,
            messageId: MessageId.make("message:provider-switch:legacy-import:failed"),
            text: failedPrompt,
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          });
          if (queueBeforeFailure) {
            yield* Deferred.await(firstTurnStarted);
          } else {
            yield* waitForIdle(importedThreadId);
          }
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:provider-switch:legacy-import:recovery"),
            threadId: importedThreadId,
            messageId: MessageId.make("message:provider-switch:legacy-import:recovery"),
            text: recoveryPrompt,
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: {
              type: queueBeforeFailure ? "queue_after_active" : "start_immediately",
            },
          });
          if (queueBeforeFailure) {
            const queued = yield* orchestrator.getThreadProjection(importedThreadId);
            assert.deepEqual(
              queued.runs.map((run) => run.status),
              ["running", "queued"],
            );
            assert.deepEqual(
              queued.contextHandoffs.map((handoff) => handoff.targetRunId),
              [queued.runs[0]?.id],
            );
            yield* Deferred.succeed(releaseFirstTurn, undefined);
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                (event) =>
                  event.event.type === "run.updated" &&
                  event.event.runId === queued.runs[1]?.id &&
                  event.event.payload.status === "completed",
              ),
              Stream.runHead,
            );
            yield* worker.drain();
          } else {
            yield* waitForIdle(importedThreadId);
          }
          const beforeRebuild = yield* orchestrator.getThreadProjection(importedThreadId);
          for (const attempt of beforeRebuild.attempts) {
            const nativeId = beforeRebuild.providerThreads.find(
              (thread) => thread.id === attempt.providerThreadId,
            )?.nativeThreadRef?.nativeId;
            assert.isDefined(nativeId);
            assert.equal(attempt.nativeThreadId, nativeId);
          }
          yield* projectionReplay.rebuild;
          const rebuilt = yield* orchestrator.getThreadProjection(importedThreadId);
          assert.deepEqual(rebuilt.attempts, beforeRebuild.attempts);
          return rebuilt;
        }).pipe(Effect.provide(layerTest));

        const turns = yield* Ref.get(capturedTurns);
        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            ["codex", "failed"],
            ["claudeAgent", "completed"],
          ],
        );
        assert.sameDeepMembers(
          projection.contextHandoffs.map((handoff) => [
            handoff.targetRunId,
            handoff.strategy,
            handoff.status,
          ]),
          [
            [projection.runs[0]?.id, "manual_context", "ready"],
            [projection.runs[1]?.id, "manual_context", "ready"],
            [projection.runs[1]?.id, "full_thread_summary", "ready"],
          ],
        );
        const recoveryHandoff = projection.contextHandoffs.find(
          (handoff) => handoff.id === projection.runs[1]?.contextHandoffId,
        );
        assert.equal(recoveryHandoff?.strategy, "full_thread_summary");
        assert.include(recoveryHandoff?.summaryText ?? "", failedPrompt);
        if (queueBeforeFailure) {
          const handoffItem = projection.turnItems.find(
            (item) => item.type === "handoff" && item.runId === projection.runs[1]?.id,
          );
          assert.equal(
            handoffItem?.type === "handoff" ? handoffItem.contextHandoffId : null,
            recoveryHandoff?.id,
          );
        }
        assert.include(turns[1]?.text ?? "", "Context handoff (manual_context):");
        assert.include(turns[1]?.text ?? "", "imported release marker is violet");
        assert.include(turns[1]?.text ?? "", "I will remember violet.");
        assert.include(turns[1]?.text ?? "", recoveryPrompt);
        assert.include(turns[1]?.text ?? "", failedPrompt);
      }),
    );

  it.live("reissues imported v1 context when switching after the first provider fails", () =>
    importedFailureScenario(false),
  );
  it.live(
    "reissues imported v1 context when a queued provider starts after the first provider fails",
    () => importedFailureScenario(true),
  );

  it.live.each([
    ["releases idle sessions and resumes the returning Agent with only missed Runs", "resume"],
    ["keeps the outgoing session attached while it has background work", "busy"],
    ["uses portable fallback when native resume fails after a provider switch", "fallback"],
  ] as const)("%s", ([, scenario]) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("provider-switch");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const codexNativeThreadGeneration = yield* Ref.make(0);
        const claudeSessionClosed = yield* Ref.make(false);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("codex"),
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {
              1: "codex before switch",
              3: "codex after return",
            },
            capturedTurns,
            failResume: scenario === "fallback",
            nativeThreadGeneration: codexNativeThreadGeneration,
            // Other native threads can keep the shared process busy.
            hasPendingBackgroundWork: Effect.succeed(true),
            hasPendingBackgroundWorkForThread: () => Effect.succeed(false),
          }),
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 2: "claude switched response" },
            capturedTurns,
            onSessionClose: Ref.set(claudeSessionClosed, true),
            // Claude's native subagents can be absent from the task list.
            hasPendingBackgroundWork: Effect.succeed(scenario === "busy"),
            hasPendingBackgroundWorkForThread: () => Effect.succeed(false),
          }),
        ]);
        const commands = [
          {
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:provider-switch:create"),
            threadId,
            projectId,
            title: "Provider switch",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          },
          {
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:provider-switch:codex"),
            threadId,
            messageId: MessageId.make("message:provider-switch:codex"),
            text: firstPrompt,
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          },
          {
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:provider-switch:claude"),
            threadId,
            messageId: MessageId.make("message:provider-switch:claude"),
            text: claudePrompt,
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          },
          {
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:provider-switch:return"),
            threadId,
            messageId: MessageId.make("message:provider-switch:return"),
            text: returnPrompt,
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          },
        ] satisfies ReadonlyArray<OrchestrationV2Command>;

        const projection = yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const outbox = yield* EffectOutbox.EffectOutboxV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch(commands[0]!);
          yield* orchestrator.dispatch(commands[1]!);
          const beforeSwitch = yield* waitForIdle(threadId);
          const codexSession = beforeSwitch.providerSessions.find(
            (session) => session.providerInstanceId === CODEX_MODEL_SELECTION.instanceId,
          );
          const originalNativeRef = beforeSwitch.providerThreads[0]?.nativeThreadRef;
          assert.equal(codexSession?.status, "ready");
          assert.isDefined(originalNativeRef?.nativeId);
          yield* orchestrator.dispatch(commands[2]!);
          assert.deepEqual(
            (yield* orchestrator.getThreadProjection(threadId)).thread.modelSelection,
            CLAUDE_MODEL_SELECTION,
          );
          const afterSwitch = yield* waitForIdle(threadId);
          yield* worker.drain();
          const detachEvents = yield* eventSink
            .readByCommandId({ commandId: commands[2]!.commandId })
            .pipe(
              Stream.map(({ event }) => event),
              Stream.filter((event) => event.type === "provider-session.detached"),
              Stream.map((event) => event.payload.providerSessionId),
              Stream.runCollect,
            );
          assert.deepEqual(detachEvents, [codexSession!.id]);
          const detachEffects = (yield* outbox.listByCommandId(commands[2]!.commandId)).flatMap(
            (effect) =>
              effect.request.type === "provider-session.detach"
                ? [[effect.threadId, effect.request.providerSessionId, effect.status]]
                : [],
          );
          assert.deepEqual(detachEffects, [[threadId, codexSession!.id, "succeeded"]]);
          assert.deepEqual(
            afterSwitch.providerSessions.map((session) => session.providerInstanceId),
            [CLAUDE_MODEL_SELECTION.instanceId],
          );
          assert.deepEqual(
            afterSwitch.providerThreads.find(
              (thread) => thread.id === beforeSwitch.runs[0]?.providerThreadId,
            )?.nativeThreadRef,
            originalNativeRef,
          );

          yield* orchestrator.dispatch(commands[3]!);
          assert.deepEqual(
            (yield* orchestrator.getThreadProjection(threadId)).thread.modelSelection,
            CODEX_MODEL_SELECTION,
          );
          const returned = yield* waitForIdle(threadId);
          yield* worker.drain();
          assert.equal(yield* Ref.get(claudeSessionClosed), scenario !== "busy");
          const claudeSession = returned.providerSessions.find(
            (session) => session.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
          );
          assert.equal(claudeSession?.status, scenario === "busy" ? "ready" : undefined);
          return returned;
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "provider-switch",
                runtimePolicyOverride: {
                  cwd,
                },
              },
              layerRegistry,
            ),
          ),
        );
        const turns = yield* Ref.get(capturedTurns);

        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            ["codex", "completed"],
            ["claudeAgent", "completed"],
            ["codex", "completed"],
          ],
        );
        assert.lengthOf(projection.providerThreads, 2);
        assert.equal(projection.runs[0]?.providerThreadId, projection.runs[2]?.providerThreadId);
        assert.notEqual(projection.runs[0]?.providerThreadId, projection.runs[1]?.providerThreadId);
        const fallback = scenario === "fallback";
        // Only the fallback replaces the native conversation.
        assert.equal(yield* Ref.get(codexNativeThreadGeneration), fallback ? 2 : 1);
        const nativeId = `codex:${threadId}:${fallback ? 1 : 0}`;
        const codexThread = projection.providerThreads.find(
          (providerThread) => providerThread.id === projection.runs[2]?.providerThreadId,
        );
        assert.equal(codexThread?.nativeThreadRef?.nativeId, nativeId);
        assert.deepEqual(
          projection.contextHandoffs.map((handoff) => [
            handoff.strategy,
            handoff.coveredRunOrdinals,
            handoff.delivery?.status,
            handoff.delivery?.nativeThreadId,
          ]),
          [
            ["full_thread_summary", { from: 1, to: 1 }, "inline", `claudeAgent:${threadId}`],
            ["delta_since_target_last_seen", { from: 2, to: 2 }, "inline", nativeId],
            ...(fallback ? [["full_thread_summary", { from: 1, to: 2 }, "inline", nativeId]] : []),
          ],
        );
        assert.deepEqual(
          projection.contextTransfers.map(
            (transfer) => [transfer.type, transfer.status, transfer.resolution?.strategy] as const,
          ),
          [
            ["provider_handoff", "consumed", "portable_context"],
            ["provider_handoff", "consumed", "delta_context"],
            ...(fallback
              ? [["provider_handoff", "resolved_portable", "portable_context"] as const]
              : []),
          ],
        );
        assert.deepEqual(
          projection.turnItems
            .filter((item) => item.type === "user_message")
            .map((item) => item.text),
          [firstPrompt, claudePrompt, returnPrompt],
        );
        assert.deepEqual(
          projection.providerThreads.map((providerThread) => [
            providerThread.driver,
            providerThread.status,
            providerThread.handoffIds.length,
          ]),
          [
            ["codex", "idle", 1],
            ["claudeAgent", "idle", 1],
          ],
        );
        assert.equal(turns[0]?.text, firstPrompt);
        assert.include(turns[1]?.text ?? "", "Context handoff (full_thread_summary):");
        assert.include(turns[1]?.text ?? "", "codex before switch");
        assert.include(turns[1]?.text ?? "", claudePrompt);
        assert.include(turns[2]?.text ?? "", "Context handoff (delta_since_target_last_seen):");
        if (fallback) {
          assert.include(turns[2]?.text ?? "", "Context handoff (full_thread_summary):");
          assert.include(turns[2]?.text ?? "", "codex before switch");
        } else {
          assert.equal(turns[2]?.nativeThreadId, turns[0]?.nativeThreadId);
          assert.notInclude(turns[2]?.text ?? "", "codex before switch");
        }
        assert.include(turns[2]?.text ?? "", "claude switched response");
        assert.include(turns[2]?.text ?? "", returnPrompt);
        assert.equal(turns[0]?.providerThreadId, turns[2]?.providerThreadId);
      }),
    ),
  );

  it.live(
    "forks an old Run portably after its provider row is rebound to a new native incarnation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const sourceThreadId = ThreadId.make("thread:rebound-fork:source");
          const targetThreadId = ThreadId.make("thread:rebound-fork:target");
          const cwd = yield* checkpointWorkspace("rebound-native-fork");
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
          const failResumeOnce = yield* Ref.make(false);
          const generation = yield* Ref.make(0);
          const registry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: {},
              responseByThreadId: {
                [sourceThreadId]: { 1: "Native A answer.", 2: "Native B answer." },
                [targetThreadId]: { 1: "Fork completed." },
              },
              capturedTurns,
              injectedHistory,
              failResumeOnce,
              nativeThreadGeneration: generation,
            }),
          ]);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("rebound:source:create"),
              threadId: sourceThreadId,
              projectId,
              title: "Rebound source",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            });
            const send = (ordinal: number, text: string) =>
              orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(`rebound:source:${ordinal}`),
                threadId: sourceThreadId,
                messageId: MessageId.make(`rebound:source:${ordinal}`),
                text,
                attachments: [],
                modelSelection: CODEX_MODEL_SELECTION,
                dispatchMode: { type: "start_immediately" },
                createdBy: "user",
                creationSource: "web",
              });
            yield* send(1, "Native A original constraint.");
            const original = yield* waitForIdle(sourceThreadId);
            const sourceRun = original.runs[0]!;
            const oldNativeId = original.providerThreads[0]!.nativeThreadRef!.nativeId;
            yield* orchestrator.dispatch({
              type: "provider-session.detach",
              commandId: CommandId.make("rebound:source:detach"),
              threadId: sourceThreadId,
              providerSessionId: original.providerSessions[0]!.id,
            });
            yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
            yield* Ref.set(failResumeOnce, true);
            yield* send(2, "Native B later context must stay outside the fork.");
            const rebound = yield* waitForIdle(sourceThreadId);
            assert.equal(rebound.providerThreads[0]!.id, original.providerThreads[0]!.id);
            assert.notEqual(rebound.providerThreads[0]!.nativeThreadRef!.nativeId, oldNativeId);
            assert.equal(
              rebound.attempts.find((attempt) => attempt.runId === sourceRun.id)?.nativeThreadId,
              oldNativeId,
            );
            yield* orchestrator.dispatch({
              type: "thread.fork",
              commandId: CommandId.make("rebound:fork"),
              sourceThreadId,
              targetThreadId,
              sourcePoint: { type: "run", runId: sourceRun.id },
              createdBy: "user",
              creationSource: "web",
            });
            const historyBeforeFork = (yield* Ref.get(injectedHistory)).length;
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("rebound:fork:message"),
              threadId: targetThreadId,
              messageId: MessageId.make("rebound:fork:message"),
              text: "Continue captured Native A work.",
              attachments: [],
              modelSelection: CODEX_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });
            const forked = yield* waitForIdle(targetThreadId);
            assert.equal(forked.runs[0]?.status, "completed");
            assert.equal(forked.contextTransfers[0]?.resolution?.strategy, "portable_context");
            assert.equal(
              forked.contextTransfers[0]?.sourcePoint.providerThreadRef?.nativeId,
              oldNativeId,
            );
            assert.isNull(forked.providerThreads[0]?.forkedFrom);
            const forkHistory = yield* encodeJson(
              (yield* Ref.get(injectedHistory)).slice(historyBeforeFork),
            );
            assert.include(forkHistory, "Native A original constraint.");
            assert.include(forkHistory, "Native A answer.");
            assert.notInclude(forkHistory, "Native B later context");
            assert.notInclude(forkHistory, "Native B answer.");
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                { name: "rebound-native-fork", runtimePolicyOverride: { cwd } },
                registry,
              ),
            ),
          );
        }),
      ),
  );

  it.live("resolves a Claude fork into portable Codex context on first dispatch", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sourceThreadId = ThreadId.make("thread:cross-provider-fork:source");
        const targetThreadId = ThreadId.make("thread:cross-provider-fork:target");
        const sourcePrompt = "Remember that the release color is violet.";
        const targetPrompt = "What release color did we choose?";
        const cwd = yield* checkpointWorkspace("cross-provider-fork");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("codex"),
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "The release color is violet." },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "I will remember violet." },
            capturedTurns,
          }),
        ]);
        const commands = [
          {
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:cross-provider-fork:create"),
            threadId: sourceThreadId,
            projectId,
            title: "Cross-provider fork source",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          },
          {
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:cross-provider-fork:source"),
            threadId: sourceThreadId,
            messageId: MessageId.make("message:cross-provider-fork:source"),
            text: sourcePrompt,
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          },
          {
            type: "thread.fork",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:cross-provider-fork:fork"),
            sourceThreadId,
            targetThreadId,
            sourcePoint: { type: "latest_stable" },
            title: "Cross-provider fork target",
          },
          {
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:cross-provider-fork:target"),
            threadId: targetThreadId,
            messageId: MessageId.make("message:cross-provider-fork:target"),
            text: targetPrompt,
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          },
        ] satisfies ReadonlyArray<OrchestrationV2Command>;

        const targetProjection = yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* orchestrator.dispatch(commands[0]!);
          yield* orchestrator.dispatch(commands[1]!);
          yield* waitForIdle(sourceThreadId);
          yield* orchestrator.dispatch(commands[2]!);
          yield* orchestrator.dispatch(commands[3]!);
          return yield* waitForIdle(targetThreadId);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "cross-provider-fork",
                runtimePolicyOverride: {
                  cwd,
                },
              },
              layerRegistry,
            ),
          ),
        );
        const turns = yield* Ref.get(capturedTurns);
        const targetTurn = turns.find((turn) => turn.threadId === targetThreadId);

        assert.deepEqual(
          targetProjection.runs.map((run) => [run.providerInstanceId, run.status]),
          [["codex", "completed"]],
        );
        assert.lengthOf(targetProjection.providerThreads, 1);
        assert.equal(targetProjection.providerThreads[0]?.driver, "codex");
        assert.isNull(targetProjection.providerThreads[0]?.forkedFrom);
        assert.deepEqual(
          targetProjection.contextTransfers.map((transfer) => [
            transfer.type,
            transfer.status,
            transfer.resolution?.strategy,
          ]),
          [["fork", "consumed", "portable_context"]],
        );
        assert.deepEqual(
          targetProjection.contextHandoffs.map((handoff) => handoff.strategy),
          ["full_thread_summary"],
        );
        assert.equal(
          targetProjection.runs[0]?.contextHandoffId,
          targetProjection.contextHandoffs[0]?.id,
        );
        assert.include(targetTurn?.text ?? "", "Context handoff (full_thread_summary):");
        assert.include(targetTurn?.text ?? "", sourcePrompt);
        assert.include(targetTurn?.text ?? "", "I will remember violet.");
        assert.include(targetTurn?.text ?? "", targetPrompt);
      }),
    ),
  );

  it.live.each([false, true])(
    "switches providers while consuming a pending cross-provider merge-back (resume failure: %s)",
    (failResume) =>
      Effect.scoped(
        Effect.gen(function* () {
          const sourceThreadId = ThreadId.make("thread:cross-provider-merge:source");
          const forkThreadId = ThreadId.make("thread:cross-provider-merge:fork");
          const firstSourcePrompt = "Remember that the first source marker is amber.";
          const secondSourcePrompt = "Remember that the second source marker is violet.";
          const forkPrompt = "Remember that the fork marker is cobalt.";
          const mergePrompt = "Report all three remembered markers.";
          const cwd = yield* checkpointWorkspace("cross-provider-merge");
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: ProviderInstanceId.make("codex"),
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: {},
              responseByThreadId: {
                [sourceThreadId]: {
                  1: "I will remember amber.",
                  3: "The markers are amber, violet, and cobalt.",
                },
                [forkThreadId]: {
                  1: "I will remember cobalt.",
                },
              },
              capturedTurns,
              failResume,
            }),
            makeTestAdapter({
              instanceId: ProviderInstanceId.make("claudeAgent"),
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: { 2: "I will remember violet." },
              capturedTurns,
            }),
          ]);
          const commands = [
            {
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:cross-provider-merge:create"),
              threadId: sourceThreadId,
              projectId,
              title: "Cross-provider merge source",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            },
            {
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:cross-provider-merge:first-source"),
              threadId: sourceThreadId,
              messageId: MessageId.make("message:cross-provider-merge:first-source"),
              text: firstSourcePrompt,
              attachments: [],
              modelSelection: CODEX_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
            },
            {
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:cross-provider-merge:second-source"),
              threadId: sourceThreadId,
              messageId: MessageId.make("message:cross-provider-merge:second-source"),
              text: secondSourcePrompt,
              attachments: [],
              modelSelection: CLAUDE_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
            },
            {
              type: "thread.fork",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:cross-provider-merge:fork"),
              sourceThreadId,
              targetThreadId: forkThreadId,
              sourcePoint: { type: "latest_stable" },
              title: "Cross-provider merge fork",
            },
            {
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:cross-provider-merge:fork-turn"),
              threadId: forkThreadId,
              messageId: MessageId.make("message:cross-provider-merge:fork-turn"),
              text: forkPrompt,
              attachments: [],
              modelSelection: CODEX_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
            },
            {
              type: "thread.merge_back",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:cross-provider-merge:merge"),
              sourceThreadId: forkThreadId,
              targetThreadId: sourceThreadId,
              sourcePoint: { type: "latest_stable" },
            },
            {
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:cross-provider-merge:consume"),
              threadId: sourceThreadId,
              messageId: MessageId.make("message:cross-provider-merge:consume"),
              text: mergePrompt,
              attachments: [],
              modelSelection: CODEX_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
            },
          ] satisfies ReadonlyArray<OrchestrationV2Command>;

          const projection = yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            yield* orchestrator.dispatch(commands[0]!);
            yield* orchestrator.dispatch(commands[1]!);
            yield* waitForIdle(sourceThreadId);
            yield* orchestrator.dispatch(commands[2]!);
            yield* waitForIdle(sourceThreadId);
            yield* orchestrator.dispatch(commands[3]!);
            yield* orchestrator.dispatch(commands[4]!);
            yield* waitForIdle(forkThreadId);
            yield* orchestrator.dispatch(commands[5]!);
            if (failResume) {
              // A persisted native ref that is not loaded in this process must
              // exercise resume rather than the session manager's warm cache.
              const beforeResume = yield* orchestrator.getThreadProjection(sourceThreadId);
              const codexThread = beforeResume.providerThreads.find(
                (thread) => thread.id === beforeResume.runs[0]?.providerThreadId,
              )!;
              yield* (yield* EventSink.EventSinkV2).write({
                events: [
                  {
                    id: EventId.make("unloaded-merge-target"),
                    type: "provider-thread.updated",
                    threadId: sourceThreadId,
                    occurredAt: yield* DateTime.now,
                    payload: {
                      ...codexThread,
                      nativeThreadRef: {
                        ...codexThread.nativeThreadRef!,
                        nativeId: "unloaded-native-merge-target",
                      },
                    },
                  },
                ],
              });
            }
            yield* orchestrator.dispatch(commands[6]!);
            return yield* waitForIdle(sourceThreadId);
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: "cross-provider-merge",
                  runtimePolicyOverride: {
                    cwd,
                  },
                },
                layerRegistry,
              ),
            ),
          );
          const turns = yield* Ref.get(capturedTurns);
          const mergedTurn = turns.findLast(
            (turn) => turn.threadId === sourceThreadId && turn.driver === "codex",
          );
          const mergeTransfer = projection.contextTransfers.find(
            (transfer) => transfer.type === "merge_back",
          );

          if (failResume)
            assert.isAtLeast(
              projection.contextHandoffs.filter(
                (handoff) => handoff.targetRunId === projection.runs.at(-1)?.id,
              ).length,
              2,
            );
          assert.isDefined(mergedTurn);
          if (failResume)
            assert.notEqual(
              projection.providerThreads.find((thread) => thread.id === mergedTurn.providerThreadId)
                ?.nativeThreadRef?.nativeId,
              "unloaded-native-merge-target",
            );
          assert.include(mergedTurn.text, "Context handoff (full_thread_summary):");
          assert.include(mergedTurn.text, firstSourcePrompt);
          assert.include(mergedTurn.text, "I will remember amber.");
          assert.include(mergedTurn.text, secondSourcePrompt);
          assert.include(mergedTurn.text, "I will remember violet.");
          assert.include(mergedTurn.text, "Context handoff (merge_back / fork_delta_summary):");
          assert.include(mergedTurn.text, forkPrompt);
          assert.include(mergedTurn.text, "I will remember cobalt.");
          assert.include(mergedTurn.text, mergePrompt);
          assert.isDefined(mergeTransfer);
          assert.equal(mergeTransfer.status, "consumed");
          assert.equal(mergeTransfer.targetProviderInstanceId, "codex");
          assert.equal(mergeTransfer.resolution?.strategy, "fork_delta_context");
        }),
      ),
  );

  it.live("routes two custom instances of the same driver independently", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const personalThreadId = ThreadId.make("thread:custom-codex-personal");
        const workThreadId = ThreadId.make("thread:custom-codex-work");
        const personalSelection = {
          instanceId: ProviderInstanceId.make("codex_personal"),
          model: "gpt-5.4",
        } satisfies ModelSelection;
        const workSelection = {
          instanceId: ProviderInstanceId.make("codex_work"),
          model: "gpt-5.4",
        } satisfies ModelSelection;
        const cwd = yield* checkpointWorkspace("custom-codex-instances");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: personalSelection.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: personalSelection,
            responseByRunOrdinal: { 1: "personal response" },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: workSelection.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: workSelection,
            responseByRunOrdinal: { 1: "work response" },
            capturedTurns,
          }),
        ]);

        const [personal, work] = yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          for (const [targetThreadId, selection, suffix] of [
            [personalThreadId, personalSelection, "personal"],
            [workThreadId, workSelection, "work"],
          ] as const) {
            yield* orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:custom-codex:${suffix}:create`),
              threadId: targetThreadId,
              projectId,
              title: `Custom Codex ${suffix}`,
              modelSelection: selection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:custom-codex:${suffix}:message`),
              threadId: targetThreadId,
              messageId: MessageId.make(`message:custom-codex:${suffix}`),
              text: `${suffix} prompt`,
              attachments: [],
              modelSelection: selection,
              dispatchMode: { type: "start_immediately" },
            });
            yield* waitForIdle(targetThreadId);
          }
          return yield* Effect.all([
            orchestrator.getThreadProjection(personalThreadId),
            orchestrator.getThreadProjection(workThreadId),
          ]);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "custom-codex-instances",
                runtimePolicyOverride: {
                  cwd,
                },
              },
              layerRegistry,
            ),
          ),
        );

        assert.equal(personal.runs[0]?.providerInstanceId, personalSelection.instanceId);
        assert.equal(
          personal.providerSessions[0]?.providerInstanceId,
          personalSelection.instanceId,
        );
        assert.equal(work.runs[0]?.providerInstanceId, workSelection.instanceId);
        assert.equal(work.providerSessions[0]?.providerInstanceId, workSelection.instanceId);
        assert.notEqual(personal.providerSessions[0]?.id, work.providerSessions[0]?.id);
        assert.deepEqual(
          (yield* Ref.get(capturedTurns)).map((turn) => [turn.threadId, turn.text]),
          [
            [personalThreadId, "personal prompt"],
            [workThreadId, "work prompt"],
          ],
        );
      }),
    ),
  );
});

describe("orchestration v2 context clearing", () => {
  /** Codex and Claude peers that record each native conversation's whole input. */
  const clearContextRuntime = Effect.fn("ClearContextTest.runtime")(function* (name: string) {
    const cwd = yield* checkpointWorkspace(name);
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const nativeHistories = new Map<string, string[]>();
    // A rewind to the thread start leaves the native conversation empty.
    const rollback: ProviderAdapter.ProviderAdapterV2SessionRuntime["rollbackThread"] = (input) =>
      Effect.sync(() => {
        assert.equal(input.target.type, "thread_start");
        nativeHistories.set(input.providerThread.nativeThreadRef!.nativeId!, []);
        return {
          providerThread: input.providerThread,
          providerTurns: [],
          messages: [],
          runtimeRequests: [],
        };
      });
    const registry = ProviderAdapterRegistry.layerFromAdapters([
      makeTestAdapter({
        instanceId: CODEX_MODEL_SELECTION.instanceId,
        driver: CODEX_DRIVER,
        capabilities: CodexProviderCapabilitiesV2,
        modelSelection: CODEX_MODEL_SELECTION,
        responseByRunOrdinal: {},
        capturedTurns,
        nativeHistories,
        injectedHistory: yield* Ref.make<ReadonlyArray<unknown>>([]),
        nativeThreadGeneration: yield* Ref.make(0),
        rollback,
      }),
      makeTestAdapter({
        instanceId: CLAUDE_MODEL_SELECTION.instanceId,
        driver: CLAUDE_DRIVER,
        capabilities: ClaudeProviderCapabilitiesV2,
        modelSelection: CLAUDE_MODEL_SELECTION,
        responseByRunOrdinal: {},
        capturedTurns,
        nativeHistories,
        nativeThreadGeneration: yield* Ref.make(0),
        rollback,
      }),
    ]);
    const layer = ProviderReplayHarness.layerWithRegistry(
      { name, runtimePolicyOverride: { cwd } },
      registry,
      { checkpointStoreLayer: CheckpointStore.layerWithoutWorkspaceState },
    );
    /** Everything the native conversation that ran the latest Turn has seen. */
    const latestNative = Effect.gen(function* () {
      const latest = (yield* Ref.get(capturedTurns)).at(-1)!;
      return {
        nativeThreadId: latest.nativeThreadId!,
        seen: nativeHistories.get(latest.nativeThreadId!)!.join("\n"),
      };
    });
    return { layer, latestNative };
  });

  const create = Effect.fn("ClearContextTest.create")(function* (targetThreadId: ThreadId) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${targetThreadId}:create`),
      threadId: targetThreadId,
      projectId,
      createdBy: "user",
      creationSource: "web",
      title: "Clear context",
      modelSelection: CODEX_MODEL_SELECTION,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
  });

  const send = Effect.fn("ClearContextTest.send")(function* (
    targetThreadId: ThreadId,
    key: string,
    text: string,
    selection: ModelSelection,
  ) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`${targetThreadId}:send:${key}`),
      threadId: targetThreadId,
      messageId: MessageId.make(`${targetThreadId}:message:${key}`),
      createdBy: "user",
      creationSource: "web",
      text,
      attachments: [],
      modelSelection: selection,
      dispatchMode: { type: "start_immediately" },
    });
    const projection = yield* waitForIdle(targetThreadId);
    yield* worker.drain();
    assert.equal(projection.runs.at(-1)?.status, "completed");
    return yield* orchestrator.getThreadProjection(targetThreadId);
  });

  const clear = Effect.fn("ClearContextTest.clear")(function* (
    targetThreadId: ThreadId,
    key: string,
  ) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.clear_context",
      commandId: CommandId.make(`${targetThreadId}:clear:${key}`),
      threadId: targetThreadId,
    });
    return yield* orchestrator.getThreadProjection(targetThreadId);
  });

  const rewindBefore = Effect.fn("ClearContextTest.rewindBefore")(function* (
    targetThreadId: ThreadId,
    runId: RunId,
  ) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* rollbackThread({
      threadId: targetThreadId,
      runId,
      requestId: CommandId.make(`${targetThreadId}:rewind:${runId}`),
    }).pipe(
      Effect.provide(
        Layer.mock(ThreadManagementService)({
          getReceipt: orchestrator.getReceipt,
          getCheckpointContext: orchestrator.getCheckpointContext,
          getThreadRecords: orchestrator.getThreadRecords,
          dispatch: orchestrator.dispatch,
        }),
      ),
      Effect.provide(IdAllocator.layer),
    );
    yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
    yield* orchestrator.streamStoredEvents.pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "run.updated" &&
          event.payload.id === runId &&
          event.payload.status === "rolled_back",
      ),
      Stream.runHead,
    );
  });

  const markers = (projection: {
    readonly turnItems: ReadonlyArray<{ readonly type: string; readonly runId: RunId | null }>;
  }) => projection.turnItems.filter((item) => item.type === "context_cleared");

  it.live("starts every Agent's next conversation fresh after a clear", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const target = ThreadId.make("clear-context:fresh");
        const { layer, latestNative } = yield* clearContextRuntime("clear-context-fresh");
        yield* Effect.gen(function* () {
          yield* create(target);
          yield* send(target, "1", "EARLIER_CODEX_CONSTRAINT", CODEX_MODEL_SELECTION);
          const firstCodex = (yield* latestNative).nativeThreadId;
          yield* send(target, "2", "EARLIER_CLAUDE_REPLY", CLAUDE_MODEL_SELECTION);
          const firstClaude = yield* latestNative;
          assert.include(firstClaude.seen, "EARLIER_CODEX_CONSTRAINT");

          const cleared = yield* clear(target, "1");
          assert.deepEqual(
            markers(cleared).map((item) => item.runId),
            [cleared.runs[1]!.id],
          );
          const active = cleared.providerThreads.find(
            (thread) => thread.id === cleared.thread.activeProviderThreadId,
          );
          assert.equal(active?.status, "not_loaded");
          assert.isNull(active?.nativeThreadRef);
          assert.isTrue(
            cleared.providerThreads
              .filter((thread) => thread.id !== active?.id)
              .every((thread) => thread.status === "closed"),
          );
          // Clearing a context that is already clear changes nothing.
          assert.lengthOf(markers(yield* clear(target, "2")), 1);

          yield* send(target, "3", "AFTER_CLEAR_CLAUDE", CLAUDE_MODEL_SELECTION);
          const freshClaude = yield* latestNative;
          assert.notEqual(freshClaude.nativeThreadId, firstClaude.nativeThreadId);
          assert.notInclude(freshClaude.seen, "EARLIER_CODEX_CONSTRAINT");
          assert.notInclude(freshClaude.seen, "EARLIER_CLAUDE_REPLY");

          const afterSwitch = yield* send(target, "4", "AFTER_CLEAR_CODEX", CODEX_MODEL_SELECTION);
          const freshCodex = yield* latestNative;
          assert.notEqual(freshCodex.nativeThreadId, firstCodex);
          assert.include(freshCodex.seen, "AFTER_CLEAR_CLAUDE");
          assert.notInclude(freshCodex.seen, "EARLIER_CODEX_CONSTRAINT");
          assert.notInclude(freshCodex.seen, "EARLIER_CLAUDE_REPLY");
          assert.deepEqual(
            afterSwitch.contextHandoffs.map((handoff) => handoff.coveredRunOrdinals),
            [
              { from: 1, to: 1 },
              { from: 3, to: 3 },
            ],
          );
        }).pipe(Effect.provide(layer));
      }),
    ),
  );

  it.live("restores the earlier context when a rewind removes the cleared Run", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const target = ThreadId.make("clear-context:rewind-past");
        const { layer, latestNative } = yield* clearContextRuntime("clear-context-rewind-past");
        yield* Effect.gen(function* () {
          yield* create(target);
          yield* send(target, "1", "KEPT_CONSTRAINT", CODEX_MODEL_SELECTION);
          const before = yield* send(target, "2", "EDITED_AWAY", CODEX_MODEL_SELECTION);
          yield* clear(target, "1");
          // The cleared conversation never started natively, so the rewind needs no provider.
          yield* rewindBefore(target, before.runs[1]!.id);
          const rewound = yield* Orchestrator.OrchestratorV2.pipe(
            Effect.flatMap((orchestrator) => orchestrator.getThreadProjection(target)),
          );
          assert.lengthOf(
            rewound.visibleTurnItems.filter(({ item }) => item.type === "context_cleared"),
            0,
          );

          yield* send(target, "3", "REPLACEMENT_MESSAGE", CODEX_MODEL_SELECTION);
          const { seen } = yield* latestNative;
          assert.include(seen, "KEPT_CONSTRAINT");
          assert.notInclude(seen, "EDITED_AWAY");
        }).pipe(Effect.provide(layer));
      }),
    ),
  );

  it.live("keeps the clear when a rewind removes only later Runs", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const target = ThreadId.make("clear-context:rewind-after");
        const { layer, latestNative } = yield* clearContextRuntime("clear-context-rewind-after");
        yield* Effect.gen(function* () {
          yield* create(target);
          yield* send(target, "1", "CLEARED_CONSTRAINT", CODEX_MODEL_SELECTION);
          yield* clear(target, "1");
          const after = yield* send(target, "2", "FIRST_AFTER_CLEAR", CODEX_MODEL_SELECTION);
          yield* rewindBefore(target, after.runs[1]!.id);
          yield* send(target, "3", "REPLACEMENT_AFTER_CLEAR", CODEX_MODEL_SELECTION);
          const { seen } = yield* latestNative;
          assert.include(seen, "REPLACEMENT_AFTER_CLEAR");
          assert.notInclude(seen, "CLEARED_CONSTRAINT");
          assert.notInclude(seen, "FIRST_AFTER_CLEAR");
        }).pipe(Effect.provide(layer));
      }),
    ),
  );

  it.live("forks carry the context as it stood at their source Run", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const source = ThreadId.make("clear-context:fork-source");
        const { layer, latestNative } = yield* clearContextRuntime("clear-context-fork");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* create(source);
          yield* send(source, "1", "BEFORE_CLEAR_WORK", CODEX_MODEL_SELECTION);
          yield* clear(source, "1");
          const sourceProjection = yield* send(
            source,
            "2",
            "AFTER_CLEAR_WORK",
            CODEX_MODEL_SELECTION,
          );
          const forkFrom = Effect.fn("ClearContextTest.forkFrom")(function* (
            key: string,
            runId: RunId,
          ) {
            const fork = ThreadId.make(`clear-context:fork-${key}`);
            yield* orchestrator.dispatch({
              type: "thread.fork",
              commandId: CommandId.make(`${fork}:fork`),
              sourceThreadId: source,
              targetThreadId: fork,
              sourcePoint: { type: "run", runId },
              title: `Fork ${key}`,
              createdBy: "user",
              creationSource: "web",
            });
            // Another Agent continues the fork, so it receives the source as portable history.
            yield* send(fork, "1", `FORK_${key}_MESSAGE`, CLAUDE_MODEL_SELECTION);
            return (yield* latestNative).seen;
          });

          const beforeClear = yield* forkFrom("before", sourceProjection.runs[0]!.id);
          assert.include(beforeClear, "BEFORE_CLEAR_WORK");
          const afterClear = yield* forkFrom("after", sourceProjection.runs[1]!.id);
          assert.include(afterClear, "AFTER_CLEAR_WORK");
          assert.notInclude(afterClear, "BEFORE_CLEAR_WORK");

          // A later Agent in each fork reads the same inherited context through its ancestry.
          for (const [key, expected, excluded] of [
            ["before", "BEFORE_CLEAR_WORK", "AFTER_CLEAR_WORK"],
            ["after", "AFTER_CLEAR_WORK", "BEFORE_CLEAR_WORK"],
          ] as const) {
            const fork = ThreadId.make(`clear-context:fork-${key}`);
            yield* send(fork, "2", `FORK_${key}_ON_CODEX`, CODEX_MODEL_SELECTION);
            const { seen } = yield* latestNative;
            assert.include(seen, expected);
            assert.include(seen, `FORK_${key}_MESSAGE`);
            assert.notInclude(seen, excluded);
          }
        }).pipe(Effect.provide(layer));
      }),
    ),
  );

  it.live("refuses to clear while a reply is running", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const target = ThreadId.make("clear-context:running");
        const cwd = yield* checkpointWorkspace("clear-context-running");
        const holdFirstTurn = yield* Deferred.make<void>();
        const releaseFirstTurn = yield* Deferred.make<void>();
        const registry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns: yield* Ref.make<ReadonlyArray<CapturedTurn>>([]),
            holdFirstTurn,
            releaseFirstTurn,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* create(target);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("clear-context:running:send"),
            threadId: target,
            messageId: MessageId.make("clear-context:running:message"),
            createdBy: "user",
            creationSource: "web",
            text: "Keep working",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          });
          yield* Deferred.await(holdFirstTurn);
          const refused = yield* Effect.flip(
            orchestrator.dispatch({
              type: "thread.clear_context",
              commandId: CommandId.make("clear-context:running:clear"),
              threadId: target,
            }),
          );
          assert.include(String(refused.cause), "Wait for the reply");
          yield* Deferred.succeed(releaseFirstTurn, undefined);
          assert.lengthOf(markers(yield* waitForIdle(target)), 0);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: "clear-context-running", runtimePolicyOverride: { cwd } },
              registry,
            ),
          ),
        );
      }),
    ),
  );
});

const contextRecoveryOutcomes = [
  "success",
  "codex",
  "restart",
  "failed",
  "no-boundary",
  "no-usage",
  "only-compact",
] as const;

describe("context recovery in the same native conversation", () => {
  it.live.each(contextRecoveryOutcomes)(
    "compacts, then continues once unless only compaction was asked for (%s)",
    (outcome) =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`context-recovery-${outcome}`);
        const codex = outcome === "codex" || outcome === "restart";
        const selection = codex ? CODEX_MODEL_SELECTION : CLAUDE_MODEL_SELECTION;
        const capturedTurns = yield* Ref.make<readonly CapturedTurn[]>([]);
        const compactEntered = yield* Deferred.make<void>();
        const releaseCompact = yield* Deferred.make<void>();
        const adapter = makeTestAdapter({
          instanceId: selection.instanceId,
          driver: codex ? CODEX_DRIVER : CLAUDE_DRIVER,
          capabilities: codex ? CodexProviderCapabilitiesV2 : ClaudeProviderCapabilitiesV2,
          modelSelection: selection,
          responseByRunOrdinal: {},
          capturedTurns,
          getModelContextWindow: () => 1_000_000,
          tokenUsageByRunOrdinal: {
            1: { usedTokens: 999_000, maxTokens: 1_000_000 },
            ...(outcome === "no-usage" ? {} : { 3: { usedTokens: 4_000, maxTokens: 1_000_000 } }),
          },
          failureClass: "transport_error",
          // These scenarios require a terminal failure before explicit context recovery.
          failureRetryable: false,
          compactBoundary: outcome !== "no-boundary",
          failedRunOrdinals: new Set(
            outcome === "failed" || outcome === "restart" ? [1, 2, 3] : [1, 2],
          ),
          failureCodeByRunOrdinal: { 2: codex ? "contextWindowExceeded" : "prompt_too_long" },
          holdRunOrdinal: 3,
          holdFirstTurn: compactEntered,
          releaseFirstTurn: releaseCompact,
        });
        const runtime = () =>
          ProviderReplayHarness.layerWithRegistry(
            { name: `context-recovery-${outcome}`, runtimePolicyOverride: { cwd } },
            ProviderAdapterRegistry.layerFromAdapters([adapter]),
            {
              databaseLayer: SqlitePersistence.layerFromPath(`${cwd}/runtime.sqlite`).pipe(
                Layer.provide(NodeServices.layer),
              ),
              checkpointStoreLayer: CheckpointStore.layerWithoutWorkspaceState,
              recoverOnStartup: true,
            },
          );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const sink = yield* EventSink.EventSinkV2;
          const waitRun = (ordinal: number, status: string) =>
            sink.stream({ afterSequence: 0, eventType: "run.updated" }).pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.threadId === threadId &&
                  event.payload.ordinal === ordinal &&
                  event.payload.status === status,
              ),
              Stream.runHead,
              Effect.timeout(ASYNC_WAIT_TIMEOUT_MS),
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create:recovery"),
            threadId,
            projectId,
            title: "Context recovery",
            modelSelection: selection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          const send = (key: string, text: string) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`send:${key}`),
              threadId,
              messageId: MessageId.make(`message:${key}`),
              text,
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });
          yield* send("first", "Work on the change");
          yield* worker.drain();
          yield* waitRun(1, "failed");
          const first = yield* orchestrator.getThreadProjection(threadId);
          const native = first.providerThreads.find(
            (row) => row.id === first.runs[0]!.providerThreadId,
          )!;
          const now = yield* DateTime.now;
          const handoff: OrchestrationV2ContextHandoff = {
            id: ContextHandoffId.make("unseen-result"),
            threadId,
            targetRunId: first.runs[0]!.id,
            fromProviderThreadIds: [],
            toProviderThreadId: native.id,
            coveredRunOrdinals: { from: 1, to: 1 },
            strategy: "manual_context",
            status: "ready",
            summaryMessageId: null,
            summaryText: "UNSEEN_RESULT",
            createdByProviderInstanceId: null,
            createdAt: now,
            updatedAt: now,
          };
          yield* sink.write({
            events: [
              {
                id: EventId.make("unseen"),
                type: "context-handoff.updated",
                threadId,
                occurredAt: now,
                payload: handoff,
              },
            ],
          });
          // The reported occupancy leaves no room, yet only the Agent knows whether it is full.
          const request =
            outcome === "only-compact" ? "/compact" : "Apply the retained request exactly once 界";
          yield* send("full", request);
          yield* worker.drain();
          yield* waitRun(2, "failed");
          const full = yield* orchestrator.getThreadProjection(threadId);
          const failed = full.runs[1]!;
          const heard = yield* Ref.get(capturedTurns);
          assert.lengthOf(heard, 2);
          assert.include(heard[1]!.text, request);
          if (outcome !== "only-compact") {
            assert.equal(
              full.contextHandoffs.find((row) => row.id === handoff.id)?.delivery?.status,
              "inline",
            );
            assert.include(heard[1]!.text, "task_read");
          }
          const recovery = {
            type: "run.context-recover" as const,
            threadId,
            failedRunId: failed.id,
            commandId: CommandId.make("recover:compact"),
          };
          const admitted = yield* orchestrator.dispatch(recovery);
          const repeated = yield* orchestrator.dispatch(recovery);
          assert.equal(repeated.sequence, admitted.sequence);
          yield* Deferred.await(compactEntered);
          assert.equal((yield* Ref.get(capturedTurns))[2]?.text, "/compact");
          yield* Deferred.succeed(releaseCompact, undefined);
          yield* waitRun(3, outcome === "failed" || outcome === "restart" ? "failed" : "completed");
          yield* worker.drain();
          if (outcome === "restart") {
            const compact = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
            const now = yield* DateTime.now;
            // Model a persisted projectionReplay completion whose retry listener did not run before exit.
            yield* sink.write({
              commandId: CommandId.make("command:runtime-reconcile:completed-compact"),
              events: [
                {
                  id: EventId.make("recovered-compact"),
                  type: "run.updated",
                  threadId,
                  runId: compact.id,
                  occurredAt: now,
                  payload: { ...compact, status: "completed" },
                },
              ],
            });
            assert.lengthOf(yield* Ref.get(capturedTurns), 3);
            return;
          }
          if (outcome === "only-compact") {
            // The person asked for nothing beyond the compaction.
            yield* sink.stream({ afterSequence: 0, eventType: "run.updated" }).pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.threadId === threadId &&
                  event.payload.contextRecovery?.phase === "complete",
              ),
              Stream.runHead,
              Effect.timeout(ASYNC_WAIT_TIMEOUT_MS),
            );
            yield* worker.drain();
            const { runs } = yield* orchestrator.getThreadProjection(threadId);
            assert.lengthOf(runs, 3);
            assert.equal(runs[2]!.contextRecovery?.phase, "complete");
            assert.lengthOf(yield* Ref.get(capturedTurns), 3);
          } else if (outcome === "success" || outcome === "codex") {
            yield* waitRun(4, "completed");
            const recovered = yield* orchestrator.getThreadProjection(threadId);
            assert.lengthOf(recovered.runs, 4);
            assert.equal(recovered.runs[1]!.status, "failed");
            assert.equal(recovered.runs[3]!.contextRecovery?.failedRunId, failed.id);
            const turns = yield* Ref.get(capturedTurns);
            assert.lengthOf(turns, 4);
            assert.equal(turns[3]!.text, "Continue where you left off.");
            assert.deepEqual(
              [...new Set(turns.map((turn) => turn.nativeThreadId))],
              [native.nativeThreadRef!.nativeId],
            );
            assert.isEmpty(
              recovered.contextTransfers.filter((transfer) => transfer.type === "provider_handoff"),
            );
            yield* orchestrator.dispatch(recovery);
            yield* worker.drain();
            assert.lengthOf(yield* Ref.get(capturedTurns), 4);
            assert.equal(
              (yield* orchestrator
                .dispatch({ ...recovery, commandId: CommandId.make("stale:recover") })
                .pipe(Effect.result))._tag,
              "Failure",
            );
          } else {
            assert.lengthOf(yield* Ref.get(capturedTurns), 3);
            const latest = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
            assert.equal(
              (yield* orchestrator
                .dispatch({
                  ...recovery,
                  commandId: CommandId.make("unsafe:retry"),
                  compactRunId: latest.id,
                })
                .pipe(Effect.result))._tag,
              "Failure",
            );
            assert.lengthOf(yield* Ref.get(capturedTurns), 3);
          }
        }).pipe(Effect.provide(runtime()));
        if (outcome !== "restart") return;
        yield* Effect.gen(function* () {
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* worker.drain();
          const projection = yield* waitForIdle(threadId);
          assert.lengthOf(projection.runs, 4);
          assert.equal(projection.runs[3]!.status, "completed");
          assert.equal(projection.runs[2]!.contextRecovery?.phase, "complete");
          const turns = yield* Ref.get(capturedTurns);
          assert.lengthOf(turns, 4);
          assert.equal(turns[3]!.text, "Continue where you left off.");
          assert.equal(turns[3]!.nativeThreadId, turns[0]!.nativeThreadId);
          yield* worker.drain();
          assert.lengthOf(yield* Ref.get(capturedTurns), 4);
        }).pipe(Effect.provide(runtime()));
      }),
  );
});

it.live.each(["idle-unload", "process-restart"] as const)(
  "continues at 804,183 / 1M without redelivering five accepted results after %s",
  (mode) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`context-incident-${mode}`);
      const capturedTurns = yield* Ref.make<readonly CapturedTurn[]>([]);
      const nativeHistories = new Map<string, string[]>();
      const registry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          nativeHistories,
          getModelContextWindow: () => 1_000_000,
          failedRunOrdinals: new Set([1]),
          failureClass: "transport_error",
          // Exercise manual continuation after a terminal failure, rather than automatic recovery.
          failureRetryable: false,
          tokenUsageByRunOrdinal: { 1: { usedTokens: 804_183, maxTokens: 1_000_000 } },
        }),
      ]);
      const runtime = () =>
        ProviderReplayHarness.layerWithRegistry(
          { name: `context-incident-${mode}`, runtimePolicyOverride: { cwd } },
          registry,
          {
            databaseLayer: SqlitePersistence.layerFromPath(`${cwd}/runtime.sqlite`).pipe(
              Layer.provide(NodeServices.layer),
            ),
            checkpointStoreLayer: CheckpointStore.layerWithoutWorkspaceState,
            recoverOnStartup: true,
          },
        );
      const send = (key: string) =>
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const sink = yield* EventSink.EventSinkV2;
          const ordinal = key === "first" ? 1 : 2;
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            threadId,
            commandId: CommandId.make(`incident:${key}`),
            messageId: MessageId.make(`incident:${key}`),
            text: key === "first" ? "Original work" : "Continue from where you left off.",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* sink.stream({ afterSequence: 0, eventType: "run.updated" }).pipe(
            Stream.filter(
              ({ event }) =>
                event.threadId === threadId &&
                event.type === "run.updated" &&
                event.payload.ordinal === ordinal &&
                event.payload.status === (ordinal === 1 ? "failed" : "completed"),
            ),
            Stream.runHead,
          );
        });
      let originalNative: string | null | undefined;
      const continueAndAssert = Effect.gen(function* () {
        yield* send("continue");
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const turns = yield* Ref.get(capturedTurns);
        assert.deepEqual(
          turns.map((turn) => turn.text),
          ["Original work", "Continue from where you left off."],
        );
        assert.equal(turns[1]!.nativeThreadId, originalNative);
        assert.isTrue(turns[1]!.nativeThreadHasTurns);
        assert.isEmpty(projection.contextTransfers);
        assert.lengthOf(projection.contextHandoffs, 5);
        assert.equal(projection.runs[0]!.status, "failed");
        assert.equal(projection.runs[1]!.contextHandoffId, null);
        assert.equal(
          projection.providerThreads.find((row) => row.nativeThreadRef?.nativeId === originalNative)
            ?.contextUsage?.usedTokens,
          804_183,
        );
      });
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const sink = yield* EventSink.EventSinkV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          threadId,
          projectId,
          commandId: CommandId.make("incident:create"),
          title: "Continue after transport failure",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* send("first");
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const first = projection.runs[0]!;
        const native = projection.providerThreads.find((row) => row.id === first.providerThreadId)!;
        originalNative = native.nativeThreadRef!.nativeId;
        const now = yield* DateTime.now;
        yield* sink.write({
          events: Array.from({ length: 5 }, (_, index) => ({
            id: EventId.make(`incident:result:${index}`),
            type: "context-handoff.updated" as const,
            threadId,
            runId: first.id,
            occurredAt: now,
            payload: {
              id: ContextHandoffId.make(`incident:result:${index}`),
              threadId,
              targetRunId: first.id,
              fromProviderThreadIds: [],
              toProviderThreadId: native.id,
              coveredRunOrdinals: { from: 1, to: 1 },
              strategy: "manual_context" as const,
              status: "ready" as const,
              summaryMessageId: null,
              summaryText: `Accepted result ${index}`,
              delivery: {
                nativeThreadId: originalNative!,
                status: "observed" as const,
                itemIds: [],
                acceptedByRunId: first.id,
              },
              createdByProviderInstanceId: null,
              createdAt: now,
              updatedAt: now,
            },
          })),
        });
        if (mode === "idle-unload") {
          const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
          yield* sessions.release({
            providerSessionId: native.providerSessionId!,
            reason: "idle_timeout",
          });
          yield* continueAndAssert;
        }
      }).pipe(Effect.provide(runtime()));
      if (mode === "process-restart") yield* continueAndAssert.pipe(Effect.provide(runtime()));
    }),
);

it.live.each(["codex", "claudeAgent"] as const)(
  "continues imported %s execution on a fresh native conversation with portable history",
  (kind) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`imported-${kind}`);
        const threadId = ThreadId.make(`thread:imported:${kind}`);
        const projectId = ProjectId.make(`project:imported:${kind}`);
        const fs = yield* FileSystem.FileSystem;
        const runtimeHome = `${cwd}/agent-runtime`;
        yield* fs.makeDirectory(runtimeHome);
        const database = SqlitePersistence.layerFromPath(
          `${runtimeHome}/agent-runtime.sqlite`,
        ).pipe(Layer.provide(NodeServices.layer));
        const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const generation = yield* Ref.make(0);
        const selection = kind === "codex" ? CODEX_MODEL_SELECTION : CLAUDE_MODEL_SELECTION;
        const adapter = makeTestAdapter({
          instanceId: selection.instanceId,
          driver: ProviderDriverKind.make(kind),
          capabilities:
            kind === "codex" ? CodexProviderCapabilitiesV2 : ClaudeProviderCapabilitiesV2,
          modelSelection: selection,
          responseByRunOrdinal: { 1: "The retained answer is violet", 2: "Continued" },
          capturedTurns: turns,
          nativeThreadGeneration: generation,
        });
        const runtime = (runEffectWorker = true) =>
          ProviderReplayHarness.layerWithRegistry(
            { name: `imported-${kind}`, runtimePolicyOverride: { cwd } },
            ProviderAdapterRegistry.layerFromAdapters([adapter]),
            { databaseLayer: database, runEffectWorker },
          ).pipe(Layer.provideMerge(database), Layer.provideMerge(NodeServices.layer));
        const send = (ordinal: number) =>
          Orchestrator.OrchestratorV2.use((owner) =>
            owner.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`imported:send:${ordinal}`),
              threadId,
              messageId: MessageId.make(`imported:message:${ordinal}`),
              text: ordinal === 1 ? "Remember violet" : "Continue",
              attachments: [],
              modelSelection: selection,
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            }),
          );
        yield* Effect.scoped(
          Effect.gen(function* () {
            const owner = yield* Orchestrator.OrchestratorV2;
            yield* owner.dispatch({
              type: "thread.create",
              commandId: CommandId.make("imported:create"),
              threadId,
              projectId,
              title: "Imported",
              modelSelection: selection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            });
            yield* send(1);
            yield* waitForIdle(threadId);
            yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
            yield* StoreCoordinate.record("source:epoch");
          }).pipe(Effect.provide(runtime())),
        );
        yield* fs.writeFileString(
          `${runtimeHome}/imported-execution.json`,
          JSON.stringify({
            version: 1,
            sourceProfileHome: "/original/profile",
            importedAt: "2026-11-01T00:00:00Z",
          }),
        );
        const projection = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* consumeImportedExecution(runtimeHome);
            assert.deepEqual(yield* StoreCoordinate.read, { coordinate: null });
            // Match production: imported native identities retire before any outbox worker starts.
            yield* EffectWorker.runDaemon.pipe(Effect.forkScoped);
            yield* send(2);
            return yield* waitForIdle(threadId);
          }).pipe(Effect.provide(runtime(false))),
        );
        const captured = yield* Ref.get(turns);
        assert.equal(captured.length, 2);
        assert.notEqual(captured[0]?.nativeThreadId, captured[1]?.nativeThreadId);
        assert.isFalse(captured[1]?.nativeThreadHasTurns ?? true);
        assert.include(captured[1]?.text ?? "", "Context handoff (full_thread_summary):");
        assert.include(captured[1]?.text ?? "", "Remember violet");
        assert.include(captured[1]?.text ?? "", "The retained answer is violet");
        assert.deepEqual(
          projection.runs.map((run) => run.status),
          ["completed", "completed"],
        );
        assert.isUndefined(projection.providerThreads[0]?.contextHandoffRequired);
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.live("continues Claude after its native history is confirmed unavailable", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("claude-missing-native");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const generation = yield* Ref.make(0);
      const registry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: { 1: "Remembered violet", 2: "Recovered" },
          capturedTurns,
          nativeThreadGeneration: generation,
          resumeError: new ProviderAdapter.ProviderAdapterResumeThreadError({
            driver: CLAUDE_DRIVER,
            providerSessionId: ProviderSessionId.make("session:missing"),
            providerThreadId: ProviderThreadId.make("provider:missing"),
            retryable: false,
            cause: new ClaudeNativeSessionUnavailableError({ sessionId: "missing" }),
          }),
        }),
      ]);
      yield* Effect.gen(function* () {
        const owner = yield* Orchestrator.OrchestratorV2;
        yield* owner.dispatch({
          type: "thread.create",
          commandId: CommandId.make("claude:missing:create"),
          threadId,
          projectId,
          title: "Claude",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        for (const ordinal of [1, 2]) {
          yield* owner.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`claude:missing:${ordinal}`),
            threadId,
            messageId: MessageId.make(`claude:missing:${ordinal}`),
            text: ordinal === 1 ? "Remember violet" : "Continue",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          const settled = yield* waitForIdle(threadId);
          if (ordinal === 1) {
            yield* owner.dispatch({
              type: "provider-session.detach",
              commandId: CommandId.make("claude:missing:unload"),
              threadId,
              providerSessionId: settled.providerSessions[0]!.id,
            });
            yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
          }
        }
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: "claude-missing-native", runtimePolicyOverride: { cwd } },
            registry,
          ),
        ),
      );
      const turns = yield* Ref.get(capturedTurns);
      assert.notEqual(turns[0]?.nativeThreadId, turns[1]?.nativeThreadId);
      assert.include(turns[1]?.text ?? "", "Remembered violet");
      assert.include(turns[1]?.text ?? "", "Context handoff (full_thread_summary):");
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
