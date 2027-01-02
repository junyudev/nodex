import { DesktopTools } from "../desktopTools/DesktopTools.ts";
import * as DesktopToolsLive from "../desktopTools/Layer.ts";
import { RuntimeApprovals } from "./RuntimeApprovals.ts";
import { makeProviderEventBuffer } from "./ProviderEventBuffer.ts";
import * as NetAddress from "effect/net/NetAddress";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it, vi } from "@effect/vitest";
import { AgentScope } from "@nodex/runtime-shared/AgentScope";
import {
  EnvironmentId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type Project,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
} from "@nodex/runtime-contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";
import { HttpServer } from "effect/http";

import { ProviderWorkspaceMissingError } from "../provider/Errors.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ModelRequestLog from "../usage/ModelRequestLog.ts";
import * as McpProviderSession from "@nodex/provider-core/server/mcpSession";
import * as McpProviderSessions from "@nodex/provider-core/server/McpProviderSessions";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import * as ProjectionStore from "./ProjectionStore.ts";
import { stepListEvents } from "./runSteps.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import * as BoundedQueue from "@nodex/runtime-shared/BoundedQueue";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import { SIDE_CHAT_DEVELOPER_INSTRUCTIONS } from "../nodex/SideChat.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as SessionPrewarm from "../nodex/SessionPrewarm.ts";
import * as ExecutionPauseState from "./ExecutionPauseState.ts";
import { subagentInstructions } from "../nodex/Instructions.ts";

const layerTestDatabase = SqlitePersistence.layerMemory;
const layerTestStores = Layer.merge(EventStore.layer, ProjectionStore.layer).pipe(
  Layer.provide(layerTestDatabase),
);
const layerTestEventSink = EventSink.layer.pipe(
  Layer.provide(Layer.mergeAll(layerTestStores, layerTestDatabase)),
);
const layerFailingReleaseEventSink = Layer.effect(
  EventSink.EventSinkV2,
  Effect.gen(function* () {
    const delegate = yield* EventSink.EventSinkV2;
    return EventSink.EventSinkV2.of({
      ...delegate,
      write: (input) =>
        input.events.some(
          (event) =>
            event.type === "provider-session.updated" &&
            (event.payload.status === "stopped" || event.payload.status === "error"),
        )
          ? Effect.fail(new EventSink.EventSinkWriteError({ eventCount: input.events.length }))
          : delegate.write(input),
    });
  }),
).pipe(Layer.provide(layerTestEventSink));

interface FlakyReleaseWrites {
  /** Which release writes fail right now. */
  readonly failing: Ref.Ref<"none" | "session" | "session-and-requests">;
  /** Receives one item per failed write. */
  readonly failures: Queue.Queue<void>;
  /** Holds runtime request writes: completes `paused`, then waits for `resume`. */
  readonly pauseRequestWrites?: {
    readonly paused: Deferred.Deferred<void>;
    readonly resume: Deferred.Deferred<void>;
  };
}

// Fails release writes with a defect, the way a failed SQL commit surfaces.
const layerFlakyReleaseEventSink = (flaky: FlakyReleaseWrites) =>
  Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const delegate = yield* EventSink.EventSinkV2;
      return EventSink.EventSinkV2.of({
        ...delegate,
        write: (input) =>
          Effect.gen(function* () {
            const failing = yield* Ref.get(flaky.failing);
            const fails = input.events.some(
              (event) =>
                (failing !== "none" &&
                  event.type === "provider-session.updated" &&
                  (event.payload.status === "stopped" || event.payload.status === "error")) ||
                (failing === "session-and-requests" && event.type === "runtime-request.updated"),
            );
            const pause = flaky.pauseRequestWrites;
            if (
              pause !== undefined &&
              input.events.some((event) => event.type === "runtime-request.updated")
            ) {
              yield* Deferred.succeed(pause.paused, undefined);
              yield* Deferred.await(pause.resume);
            }
            if (!fails) return yield* delegate.write(input);
            yield* Queue.offer(flaky.failures, undefined);
            return yield* Effect.die(new Error("simulated commit failure"));
          }),
      });
    }),
  ).pipe(Layer.provide(layerTestEventSink));

// Once armed, holds the next attach write until it is resumed, or else until the writer is
// interrupted.
const layerPausingAttachEventSink = (pause: {
  readonly armed: Ref.Ref<boolean>;
  readonly paused: Deferred.Deferred<void>;
  readonly resume?: Deferred.Deferred<void>;
}) =>
  Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const delegate = yield* EventSink.EventSinkV2;
      return EventSink.EventSinkV2.of({
        ...delegate,
        write: (input) =>
          Effect.gen(function* () {
            const attach = input.events.some((event) => event.type === "provider-session.attached");
            if (attach && (yield* Ref.getAndSet(pause.armed, false))) {
              yield* Deferred.succeed(pause.paused, undefined);
              yield* pause.resume === undefined ? Effect.never : Deferred.await(pause.resume);
            }
            return yield* delegate.write(input);
          }),
      });
    }),
  ).pipe(Layer.provide(layerTestEventSink));

const CodexCapabilities: OrchestrationV2ProviderCapabilities = CodexProviderCapabilitiesV2;
const ExclusiveCapabilities: OrchestrationV2ProviderCapabilities = {
  ...CodexCapabilities,
  sessions: {
    ...CodexCapabilities.sessions,
    supportsMultipleProviderThreadsPerSession: false,
  },
};

interface TestProviderRuntimeState {
  readonly openCount: number;
  readonly closeCount: number;
  readonly interruptCount: number;
  readonly resumeCount: number;
  readonly unloadedNativeThreadIds: ReadonlyArray<string>;
  readonly eventQueues: ReadonlyMap<
    string,
    Queue.Queue<ProviderAdapter.ProviderAdapterV2Event, Cause.Done>
  >;
}

const emptyState: TestProviderRuntimeState = {
  openCount: 0,
  closeCount: 0,
  interruptCount: 0,
  resumeCount: 0,
  unloadedNativeThreadIds: [],
  eventQueues: new Map(),
};

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

const runtimePolicy = {
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: process.cwd(),
} satisfies ProviderAdapter.ProviderAdapterV2RuntimePolicy;

function makeProviderSession(input: {
  readonly providerSessionId: ProviderSessionId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly driver?: ProviderDriverKind | undefined;
  readonly now: DateTime.Utc;
  readonly capabilities?: OrchestrationV2ProviderCapabilities;
}): OrchestrationV2ProviderSession {
  return {
    id: input.providerSessionId,
    driver: input.driver ?? CODEX_DRIVER,
    providerInstanceId: input.providerInstanceId,
    status: "ready",
    cwd: process.cwd(),
    model: "gpt-5.4",
    capabilities: input.capabilities ?? CodexCapabilities,
    createdAt: input.now,
    updatedAt: input.now,
    lastError: null,
  };
}

/**
 * Watches for the next stop this thread records. A released session leaves memory before its record
 * commits, so start watching before the release and join this before reading the projection.
 */
const watchSessionStop = Effect.fnUntraced(function* (threadId: ThreadId) {
  const eventSink = yield* EventSink.EventSinkV2;
  return yield* eventSink
    .stream({
      threadId,
      afterSequence: yield* eventSink.latestSequence({ threadId }),
      eventType: "provider-session.updated",
    })
    .pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "provider-session.updated" && event.payload.status === "stopped",
      ),
      Stream.runHead,
      Effect.forkScoped,
    );
});

function makeThreadCreatedEvent(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly threadId: ThreadId;
  readonly now: DateTime.Utc;
  readonly projectId?: ProjectId;
}) {
  return Effect.gen(function* () {
    const projectId =
      input.projectId ??
      (yield* input.idAllocator.allocate.project({
        fixtureName: "provider-session-manager",
      }));
    const providerThreadId = input.idAllocator.derive.providerThread({
      driver: CODEX_DRIVER,
      nativeThreadId: "native-thread",
    });
    const thread: OrchestrationV2AppThread = {
      createdBy: "user",
      creationSource: "web",
      id: input.threadId,
      projectId,
      title: "Provider session manager",
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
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
    };
    return {
      id: yield* input.idAllocator.allocate.event({ threadId: input.threadId }),
      type: "thread.created" as const,
      threadId: input.threadId,
      occurredAt: input.now,
      payload: thread,
    };
  });
}

function makeProviderThread(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly now: DateTime.Utc;
  readonly nativeThreadId?: string;
  readonly driver?: ProviderDriverKind;
}): OrchestrationV2ProviderThread {
  const nativeThreadId = input.nativeThreadId ?? "native-thread";
  const driver = input.driver ?? CODEX_DRIVER;
  return {
    id: input.idAllocator.derive.providerThread({
      driver,
      nativeThreadId,
    }),
    driver,
    providerInstanceId: modelSelection.instanceId,
    providerSessionId: input.providerSessionId,
    appThreadId: input.threadId,
    ownerNodeId: null,
    nativeThreadRef: {
      driver,
      nativeId: nativeThreadId,
      strength: "strong",
    },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

function unimplemented(detail: string) {
  return Effect.fail(
    new ProviderAdapter.ProviderAdapterProtocolError({
      driver: CODEX_DRIVER,
      detail,
    }),
  );
}

const makeProviderAdapter = Effect.fnUntraced(function* (
  state: Ref.Ref<TestProviderRuntimeState>,
  options: {
    readonly driver?: ProviderDriverKind;
    readonly discardThread?: ProviderAdapter.ProviderAdapterV2["Service"]["discardThread"];
    readonly failEventStream?: boolean;
    readonly observations?: ProviderAdapter.ProviderAdapterV2SessionRuntime["observations"];
    readonly reconcileTurn?: ProviderAdapter.ProviderAdapterV2SessionRuntime["reconcileTurn"];
    readonly termination?: ProviderAdapter.ProviderAdapterV2SessionRuntime["termination"];
    readonly isTransportRetired?: Effect.Effect<boolean>;
    readonly rejectRuntimeRequest?: ProviderAdapter.ProviderAdapterV2SessionRuntime["rejectRuntimeRequest"];
    readonly capabilities?: OrchestrationV2ProviderCapabilities;
    readonly instanceId?: ProviderInstanceId;
    readonly mcpConfigs?: Ref.Ref<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >;
    readonly beforeOpen?: (
      input: ProviderAdapter.ProviderAdapterV2OpenSessionInput,
    ) => Effect.Effect<void>;
    readonly hasPendingBackgroundWork?:
      | Effect.Effect<boolean>
      | ((providerSessionId: ProviderSessionId) => Effect.Effect<boolean>);
    readonly prewarm?: ProviderAdapter.ProviderAdapterV2SessionRuntime["prewarm"];
    readonly hasPendingBackgroundWorkForThread?: ProviderAdapter.ProviderAdapterV2SessionRuntime["hasPendingBackgroundWorkForThread"];
    readonly resumeThread?: Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>;
    readonly hangSessionScopeClose?: boolean;
    readonly startTurn?: Effect.Effect<void>;
    readonly turnInputs?: Ref.Ref<readonly ProviderAdapter.ProviderAdapterV2TurnInput[]>;
    readonly retireNativeOnInterrupt?: boolean;
    readonly interruptTurn?: Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>;
    readonly beforeUnload?: Effect.Effect<void>;
    /** Registers the process's closeCount finalizer before `beforeOpen` runs. */
    readonly spawnBeforeOpen?: boolean;
    /** Completed when a hanging scope close reaches its wedged finalizer. */
    readonly onScopeClose?: Effect.Effect<unknown>;
    readonly scopeClosed?: Deferred.Deferred<void>;
    readonly scopeCloseRelease?: Deferred.Deferred<void>;
  } = {},
) {
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const instanceId = options.instanceId ?? modelSelection.instanceId;
  const recordMcpConfig = Effect.fnUntraced(function* (threadId: ThreadId) {
    if (options.mcpConfigs === undefined) return;
    const config = yield* mcpSessions.read(threadId, instanceId);
    yield* Ref.update(options.mcpConfigs, (configs) => [...configs, config]);
  });
  const countClose = Effect.addFinalizer(() =>
    Ref.update(state, (current) => ({
      ...current,
      closeCount: current.closeCount + 1,
    })).pipe(
      Effect.andThen(
        options.scopeClosed === undefined
          ? Effect.void
          : Deferred.succeed(options.scopeClosed, undefined),
      ),
    ),
  );
  // Registered after countClose so it runs first on scope close, wedging the
  // close before the closeCount finalizer, like a provider process that never
  // yields its message stream.
  const hangClose = Effect.addFinalizer(() =>
    (options.onScopeClose ?? Effect.void).pipe(
      Effect.andThen(
        options.scopeCloseRelease === undefined
          ? Effect.never
          : Deferred.await(options.scopeCloseRelease),
      ),
    ),
  );
  return ProviderAdapter.ProviderAdapterV2.of({
    instanceId,
    ...(options.discardThread ? { discardThread: options.discardThread } : {}),
    driver: options.driver ?? CODEX_DRIVER,
    getCapabilities: () => Effect.succeed(options.capabilities ?? CodexCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        if (options.spawnBeforeOpen === true) {
          yield* countClose;
          if (options.hangSessionScopeClose === true) yield* hangClose;
        }
        if (options.spawnBeforeOpen === true) yield* recordMcpConfig(input.threadId);
        if (options.beforeOpen !== undefined) {
          yield* options.beforeOpen(input);
        }
        if (options.spawnBeforeOpen !== true) yield* recordMcpConfig(input.threadId);
        const now = yield* DateTime.now;
        const nativeSessionRetired = yield* Ref.make(false);
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event, Cause.Done>();
        const session = makeProviderSession({
          providerSessionId: input.providerSessionId,
          providerInstanceId: instanceId,
          driver: options.driver,
          now,
          ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }),
        });
        yield* Ref.update(state, (current) => {
          const eventQueues = new Map(current.eventQueues);
          eventQueues.set(String(input.providerSessionId), events);
          return {
            ...current,
            openCount: current.openCount + 1,
            eventQueues,
          };
        });
        if (options.spawnBeforeOpen !== true) {
          yield* countClose;
          if (options.hangSessionScopeClose === true) yield* hangClose;
        }

        return {
          instanceId,
          driver: options.driver ?? CODEX_DRIVER,
          providerSessionId: input.providerSessionId,
          providerSession: session,
          ...(options.observations === undefined ? {} : { observations: options.observations }),
          ...(options.reconcileTurn === undefined ? {} : { reconcileTurn: options.reconcileTurn }),
          ...(options.termination === undefined ? {} : { termination: options.termination }),
          ...(options.rejectRuntimeRequest === undefined
            ? {}
            : { rejectRuntimeRequest: options.rejectRuntimeRequest }),
          events: options.failEventStream
            ? Stream.fail(
                new ProviderAdapter.ProviderAdapterEventStreamError({
                  driver: CODEX_DRIVER,
                  providerSessionId: input.providerSessionId,
                  cause: "process exited",
                }),
              )
            : Stream.fromQueue(events),
          nativeSessionRetired: options.isTransportRetired ?? Ref.get(nativeSessionRetired),
          ...(options.hasPendingBackgroundWork === undefined
            ? {}
            : {
                hasPendingBackgroundWork:
                  typeof options.hasPendingBackgroundWork === "function"
                    ? options.hasPendingBackgroundWork(input.providerSessionId)
                    : options.hasPendingBackgroundWork,
              }),
          ...(options.prewarm ? { prewarm: options.prewarm } : {}),
          ...(options.hasPendingBackgroundWorkForThread === undefined
            ? {}
            : { hasPendingBackgroundWorkForThread: options.hasPendingBackgroundWorkForThread }),
          ensureThread: () => unimplemented("ensureThread unused in test"),
          resumeThread: (threadInput) =>
            Ref.update(state, (current) => ({
              ...current,
              resumeCount: current.resumeCount + 1,
            })).pipe(
              Effect.andThen(options.resumeThread ?? Effect.void),
              Effect.as(threadInput.providerThread),
            ),
          startTurn: (input) =>
            (options.turnInputs === undefined
              ? Effect.void
              : Ref.update(options.turnInputs, (turns) => [...turns, input])
            ).pipe(
              Effect.andThen(recordMcpConfig(input.threadId)),
              Effect.andThen(options.startTurn ?? Effect.void),
            ),
          steerTurn: () => Effect.void,
          interruptTurn: () =>
            Ref.update(state, (current) => ({
              ...current,
              interruptCount: current.interruptCount + 1,
            })).pipe(
              Effect.andThen(
                Ref.set(nativeSessionRetired, options.retireNativeOnInterrupt === true),
              ),
              Effect.andThen(options.interruptTurn ?? Effect.void),
            ),
          unloadThread: ({ providerThread }) =>
            (options.beforeUnload ?? Effect.void).pipe(
              Effect.andThen(
                Ref.update(state, (current) => ({
                  ...current,
                  unloadedNativeThreadIds: [
                    ...current.unloadedNativeThreadIds,
                    providerThread.nativeThreadRef?.nativeId ?? "",
                  ],
                })),
              ),
            ),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => unimplemented("readThreadSnapshot unused in test"),
          rollbackThread: () => unimplemented("rollbackThread unused in test"),
          forkThread: () => unimplemented("forkThread unused in test"),
        } satisfies ProviderAdapter.ProviderAdapterV2SessionRuntime;
      }),
  });
});

function layerTest(input: {
  readonly discardThread?: ProviderAdapter.ProviderAdapterV2["Service"]["discardThread"];
  readonly state: Ref.Ref<TestProviderRuntimeState>;
  readonly idleTimeoutMs: number;
  readonly maxIdleSessions?: number;
  readonly idleThreadTimeoutMs?: number;
  readonly maxIdleThreads?: number;
  readonly maxIdlePinMs?: number;
  readonly failEventStream?: boolean;
  readonly observations?: ProviderAdapter.ProviderAdapterV2SessionRuntime["observations"];
  readonly reconcileTurn?: ProviderAdapter.ProviderAdapterV2SessionRuntime["reconcileTurn"];
  readonly termination?: ProviderAdapter.ProviderAdapterV2SessionRuntime["termination"];
  readonly isTransportRetired?: Effect.Effect<boolean>;
  readonly rejectRuntimeRequest?: ProviderAdapter.ProviderAdapterV2SessionRuntime["rejectRuntimeRequest"];
  readonly failIngest?: boolean;
  readonly capabilities?: OrchestrationV2ProviderCapabilities;
  readonly mcpConfigs?: Ref.Ref<
    ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
  >;
  readonly beforeOpen?: (
    input: ProviderAdapter.ProviderAdapterV2OpenSessionInput,
  ) => Effect.Effect<void>;
  readonly failReleaseEventWrites?: boolean;
  readonly flakyReleaseWrites?: FlakyReleaseWrites;
  readonly pauseAttachWrite?: Parameters<typeof layerPausingAttachEventSink>[0];
  /** Once armed, holds the next credential lookup until it is interrupted. */
  readonly pauseResolve?: {
    readonly armed: Ref.Ref<boolean>;
    readonly paused: Deferred.Deferred<void>;
  };
  readonly hasPendingBackgroundWork?:
    | Effect.Effect<boolean>
    | ((providerSessionId: ProviderSessionId) => Effect.Effect<boolean>);
  readonly prewarm?: ProviderAdapter.ProviderAdapterV2SessionRuntime["prewarm"];
  readonly hasPendingBackgroundWorkForThread?: ProviderAdapter.ProviderAdapterV2SessionRuntime["hasPendingBackgroundWorkForThread"];
  readonly resumeThread?: Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>;
  readonly hangSessionScopeClose?: boolean;
  readonly startTurn?: Effect.Effect<void>;
  readonly turnInputs?: Ref.Ref<readonly ProviderAdapter.ProviderAdapterV2TurnInput[]>;
  readonly retireNativeOnInterrupt?: boolean;
  readonly interruptTurn?: Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>;
  readonly beforeUnload?: Effect.Effect<void>;
  readonly spawnBeforeOpen?: boolean;
  readonly onScopeClose?: Effect.Effect<unknown>;
  readonly scopeClosed?: Deferred.Deferred<void>;
  readonly scopeCloseRelease?: Deferred.Deferred<void>;
  readonly serverSettingsLayer?: ReturnType<typeof ServerSettings.layerTest>;
  readonly driver?: ProviderDriverKind;
  readonly otherInstanceId?: ProviderInstanceId;
  readonly projectServiceLayer?: Layer.Layer<ProjectService.ProjectService>;
}) {
  const layerConfiguredEventSink =
    input.flakyReleaseWrites !== undefined
      ? layerFlakyReleaseEventSink(input.flakyReleaseWrites)
      : input.pauseAttachWrite !== undefined
        ? layerPausingAttachEventSink(input.pauseAttachWrite)
        : input.failReleaseEventWrites
          ? layerFailingReleaseEventSink
          : layerTestEventSink;
  const layerRegistry = Layer.unwrap(
    makeProviderAdapter(input.state, {
      ...(input.driver ? { driver: input.driver } : {}),
      ...(input.discardThread ? { discardThread: input.discardThread } : {}),
      failEventStream: input.failEventStream ?? false,
      ...(input.observations === undefined ? {} : { observations: input.observations }),
      ...(input.reconcileTurn === undefined ? {} : { reconcileTurn: input.reconcileTurn }),
      ...(input.termination === undefined ? {} : { termination: input.termination }),
      ...(input.isTransportRetired === undefined
        ? {}
        : { isTransportRetired: input.isTransportRetired }),
      ...(input.rejectRuntimeRequest === undefined
        ? {}
        : { rejectRuntimeRequest: input.rejectRuntimeRequest }),
      ...(input.scopeClosed === undefined ? {} : { scopeClosed: input.scopeClosed }),
      ...(input.scopeCloseRelease === undefined
        ? {}
        : { scopeCloseRelease: input.scopeCloseRelease }),
      ...(input.capabilities === undefined ? {} : { capabilities: input.capabilities }),
      ...(input.mcpConfigs === undefined ? {} : { mcpConfigs: input.mcpConfigs }),
      ...(input.beforeOpen === undefined ? {} : { beforeOpen: input.beforeOpen }),
      ...(input.hasPendingBackgroundWork === undefined
        ? {}
        : { hasPendingBackgroundWork: input.hasPendingBackgroundWork }),
      ...(input.prewarm ? { prewarm: input.prewarm } : {}),
      ...(input.hasPendingBackgroundWorkForThread === undefined
        ? {}
        : { hasPendingBackgroundWorkForThread: input.hasPendingBackgroundWorkForThread }),
      ...(input.resumeThread === undefined ? {} : { resumeThread: input.resumeThread }),
      ...(input.hangSessionScopeClose === undefined
        ? {}
        : { hangSessionScopeClose: input.hangSessionScopeClose }),
      ...(input.startTurn === undefined ? {} : { startTurn: input.startTurn }),
      ...(input.turnInputs === undefined ? {} : { turnInputs: input.turnInputs }),
      ...(input.retireNativeOnInterrupt === undefined
        ? {}
        : { retireNativeOnInterrupt: input.retireNativeOnInterrupt }),
      ...(input.interruptTurn === undefined ? {} : { interruptTurn: input.interruptTurn }),
      ...(input.beforeUnload === undefined ? {} : { beforeUnload: input.beforeUnload }),
      ...(input.spawnBeforeOpen === undefined ? {} : { spawnBeforeOpen: input.spawnBeforeOpen }),
      ...(input.onScopeClose === undefined ? {} : { onScopeClose: input.onScopeClose }),
    }).pipe(
      Effect.flatMap(
        Effect.fnUntraced(function* (primary) {
          if (input.otherInstanceId === undefined)
            return ProviderAdapterRegistry.layerSingle(primary);
          const secondary = yield* makeProviderAdapter(input.state, {
            instanceId: input.otherInstanceId,
            driver: CLAUDE_DRIVER,
            ...(input.mcpConfigs === undefined ? {} : { mcpConfigs: input.mcpConfigs }),
          });
          return ProviderAdapterRegistry.layerFromAdapters([primary, secondary]);
        }),
      ),
    ),
  );
  const layerConfiguredMcpRegistry =
    input.pauseResolve === undefined
      ? layerTestMcpRegistry
      : layerPausingMcpRegistry(input.pauseResolve);
  const layerProviderEventIngestorTest = (
    input.failIngest
      ? Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
          ingestNormalized: () => Effect.die(new Error("artifact write failed")),
        })
      : ProviderEventIngestor.layer
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        layerConfiguredEventSink,
        IdAllocator.layer,
        layerTestStores,
        ThreadCommandExecutor.layer,
      ),
    ),
  );
  return Layer.mergeAll(
    layerTestStores,
    layerConfiguredEventSink,
    IdAllocator.layer,
    layerConfiguredMcpRegistry,
    McpProviderSessions.layer,
    ProviderSessionManager.layerWithOptions({
      idleTimeoutMs: input.idleTimeoutMs,
      ...(input.maxIdleSessions === undefined ? {} : { maxIdleSessions: input.maxIdleSessions }),
      ...(input.idleThreadTimeoutMs === undefined
        ? {}
        : { idleThreadTimeoutMs: input.idleThreadTimeoutMs }),
      ...(input.maxIdleThreads === undefined ? {} : { maxIdleThreads: input.maxIdleThreads }),
      ...(input.maxIdlePinMs === undefined ? {} : { maxIdlePinMs: input.maxIdlePinMs }),
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          layerRegistry.pipe(Layer.provideMerge(McpProviderSessions.layer)),
          layerConfiguredEventSink,
          IdAllocator.layer,
          layerProviderEventIngestorTest,
          layerConfiguredMcpRegistry,
          layerTestStores,
          ModelRequestLog.layer.pipe(Layer.provide(layerTestDatabase)),
          ...(input.serverSettingsLayer === undefined ? [] : [input.serverSettingsLayer]),
          ...(input.projectServiceLayer === undefined ? [] : [input.projectServiceLayer]),
        ),
      ),
    ),
  ).pipe(Layer.provide(NodeServices.layer));
}

const fakeHttpServer = HttpServer.HttpServer.of({
  address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
  serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
});

const fakeEnvironment = ServerEnvironment.ServerEnvironmentIdentity.of({
  getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-provider-session-manager")),
});

const layerTestMcpRegistry = Layer.effect(
  McpSessionRegistry.McpSessionRegistry,
  McpSessionRegistry.__testing.make(),
).pipe(
  Layer.provide(Layer.succeed(HttpServer.HttpServer, fakeHttpServer)),
  Layer.provide(Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, fakeEnvironment)),
  Layer.provide(NodeServices.layer),
);

const layerPausingMcpRegistry = (pause: {
  readonly armed: Ref.Ref<boolean>;
  readonly paused: Deferred.Deferred<void>;
}) =>
  Layer.effect(
    McpSessionRegistry.McpSessionRegistry,
    Effect.gen(function* () {
      const delegate = yield* McpSessionRegistry.McpSessionRegistry;
      return McpSessionRegistry.McpSessionRegistry.of({
        ...delegate,
        resolve: (rawToken) =>
          Ref.getAndSet(pause.armed, false).pipe(
            Effect.flatMap((armed) =>
              armed
                ? Deferred.succeed(pause.paused, undefined).pipe(Effect.andThen(Effect.never))
                : delegate.resolve(rawToken),
            ),
          ),
      });
    }),
  ).pipe(Layer.provide(layerTestMcpRegistry));

function makeBrowserAccessProject(projectId: ProjectId): Project {
  return {
    id: projectId,
    title: "Browser access project",
    workspaceRoot: process.cwd(),
    repositoryIdentity: null,
    faviconPath: null,
    projectIcon: null,
    defaultModelSelection: null,
    defaultThreadEnvMode: null,
    autoPull: false,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
  };
}

function runBrowserAccessScenario(input: {
  readonly enableAgentBrowserAccess: boolean;
  readonly projectOverride: boolean;
  readonly deviceOverride?: boolean;
  readonly createThread?: boolean;
  readonly projectExists?: boolean;
}) {
  return Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const projectId = ProjectId.make("project-provider-session-manager-browser-access");
    const threadId = ThreadId.make("thread-provider-session-manager-browser-access");
    const layerProjectService = Layer.mock(ProjectService.ProjectService)({
      getById: (requestedProjectId) =>
        Effect.succeed(
          input.projectExists === false
            ? Option.none()
            : Option.some(makeBrowserAccessProject(requestedProjectId)),
        ),
    });

    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      if (input.createThread !== false) {
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now, projectId })],
        });
      }
      yield* manager
        .open({ threadId, providerSessionId, modelSelection, runtimePolicy })
        .pipe(Effect.ignore);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1_000,
          mcpConfigs,
          projectServiceLayer: layerProjectService,
          serverSettingsLayer: ServerSettings.layerTest({
            enableAgentBrowserAccess: input.enableAgentBrowserAccess,
            projectSettingsOverrides: {
              [projectId]: {
                enableAgentBrowserAccess: input.projectOverride,
                ...(input.deviceOverride === undefined
                  ? {}
                  : { enableAgentDeviceAccess: input.deviceOverride }),
              },
            },
          }),
        }),
      ),
    );

    return (yield* Ref.get(mcpConfigs))[0];
  });
}

function makePendingRuntimeRequestEvents(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
}) {
  return Effect.gen(function* () {
    const requestId = yield* input.idAllocator.allocate.runtimeRequest({
      driver: CODEX_DRIVER,
      nativeRequestId: "pending-approval",
    });
    const nodeId = input.idAllocator.derive.approvalNode({ requestId });
    const node = {
      id: nodeId,
      threadId: input.threadId,
      runId: null,
      parentNodeId: null,
      rootNodeId: nodeId,
      kind: "approval_request" as const,
      status: "waiting" as const,
      countsForRun: false,
      providerThreadId: input.providerThread.id,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: requestId,
      checkpointScopeId: null,
      startedAt: input.now,
      completedAt: null,
    };
    const request = {
      id: requestId,
      nodeId,
      providerTurnId: null,
      nativeRequestRef: {
        driver: CODEX_DRIVER,
        nativeId: "pending-approval",
        strength: "strong" as const,
      },
      kind: "command" as const,
      status: "pending" as const,
      responseCapability: {
        type: "live" as const,
        providerSessionId: input.providerSessionId,
      },
      createdAt: input.now,
      resolvedAt: null,
    };
    const turnItem = {
      id: input.idAllocator.derive.approvalTurnItem({ requestId }),
      threadId: input.threadId,
      runId: null,
      nodeId,
      providerThreadId: input.providerThread.id,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "waiting" as const,
      title: null,
      startedAt: input.now,
      completedAt: null,
      updatedAt: input.now,
      type: "approval_request" as const,
      requestId,
      requestKind: "command" as const,
    };
    const events = [
      {
        id: yield* input.idAllocator.allocate.event({
          threadId: input.threadId,
          providerSessionId: input.providerSessionId,
        }),
        type: "node.updated" as const,
        threadId: input.threadId,
        nodeId,
        driver: CODEX_DRIVER,
        occurredAt: input.now,
        payload: node,
      },
      {
        id: yield* input.idAllocator.allocate.event({
          threadId: input.threadId,
          providerSessionId: input.providerSessionId,
        }),
        type: "runtime-request.updated" as const,
        threadId: input.threadId,
        nodeId,
        driver: CODEX_DRIVER,
        occurredAt: input.now,
        payload: request,
      },
      {
        id: yield* input.idAllocator.allocate.event({
          threadId: input.threadId,
          providerSessionId: input.providerSessionId,
        }),
        type: "turn-item.updated" as const,
        threadId: input.threadId,
        nodeId,
        driver: CODEX_DRIVER,
        occurredAt: input.now,
        payload: turnItem,
      },
    ] satisfies ReadonlyArray<OrchestrationV2DomainEvent>;
    const providerEvents = [
      {
        type: "runtime_request.updated" as const,
        driver: CODEX_DRIVER,
        threadId: input.threadId,
        runtimeRequest: request,
      },
      {
        type: "node.updated" as const,
        driver: CODEX_DRIVER,
        node,
      },
      {
        type: "turn_item.updated" as const,
        driver: CODEX_DRIVER,
        turnItem,
      },
    ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>;
    return { events, providerEvents, requestId, nodeId };
  });
}

it.effect("ProviderSessionManagerV2 opens independent sessions concurrently", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const openStartedCount = yield* Ref.make(0);
    const firstOpenStarted = yield* Deferred.make<void>();
    const secondOpenStarted = yield* Deferred.make<void>();
    const releaseOpens = yield* Deferred.make<void>();
    const beforeOpen = () =>
      Effect.gen(function* () {
        const openNumber = yield* Ref.modify(openStartedCount, (count) => [count + 1, count + 1]);
        yield* Deferred.succeed(openNumber === 1 ? firstOpenStarted : secondOpenStarted, undefined);
        yield* Deferred.await(releaseOpens);
      });

    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const firstThreadId = ThreadId.make("thread-provider-session-manager-concurrent-a");
      const secondThreadId = ThreadId.make("thread-provider-session-manager-concurrent-b");
      const firstProviderSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: firstThreadId,
      });
      const secondProviderSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: secondThreadId,
      });

      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
          yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
        ],
      });
      const firstFiber = yield* manager
        .open({
          threadId: firstThreadId,
          providerSessionId: firstProviderSessionId,
          modelSelection,
          runtimePolicy,
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(firstOpenStarted);
      const secondFiber = yield* manager
        .open({
          threadId: secondThreadId,
          providerSessionId: secondProviderSessionId,
          modelSelection,
          runtimePolicy,
        })
        .pipe(Effect.forkScoped);

      yield* Deferred.await(secondOpenStarted);
      assert.equal(yield* Ref.get(openStartedCount), 2);
      yield* Deferred.succeed(releaseOpens, undefined);
      const [firstRuntime, secondRuntime] = yield* Effect.all([
        Fiber.join(firstFiber),
        Fiber.join(secondFiber),
      ]);
      assert.notStrictEqual(firstRuntime, secondRuntime);
      assert.equal((yield* Ref.get(state)).openCount, 2);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          beforeOpen,
        }),
      ),
    );
  }),
);

it.effect("ProviderSessionManagerV2 closes every live session for a provider instance", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const firstThreadId = ThreadId.make("thread-provider-session-manager-logout-a");
      const secondThreadId = ThreadId.make("thread-provider-session-manager-logout-b");
      const firstProviderSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: firstThreadId,
      });
      const secondProviderSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: secondThreadId,
      });

      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
          yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
        ],
      });
      yield* manager.open({
        threadId: firstThreadId,
        providerSessionId: firstProviderSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* manager.open({
        threadId: secondThreadId,
        providerSessionId: secondProviderSessionId,
        modelSelection,
        runtimePolicy,
      });

      yield* manager.closeInstance(modelSelection.instanceId);

      assert.isTrue(Option.isNone(yield* manager.get(firstProviderSessionId)));
      assert.isTrue(Option.isNone(yield* manager.get(secondProviderSessionId)));
      assert.equal((yield* Ref.get(state)).closeCount, 2);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
        }),
      ),
    );
  }),
);

it.effect("ProviderSessionManagerV2 records provider session and turn metrics", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-metrics");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const providerThread = makeProviderThread({ idAllocator, threadId, providerSessionId, now });
      const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });

      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.startTurn({
        appThread: (yield* projectionStore.getThreadProjection(threadId)).thread,
        threadId,
        runId,
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
        rootNodeId: idAllocator.derive.rootNode({ runId }),
        providerThread,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: yield* idAllocator.allocate.message({ threadId, ordinal: 1 }),
          text: "hello",
          attachments: [],
        },
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.interruptTurn({
        providerThread,
        providerTurnId: idAllocator.derive.providerTurn({
          driver: CODEX_DRIVER,
          nativeTurnId: "native-turn",
        }),
      });
      yield* manager.close(providerSessionId);

      const snapshots = yield* Metric.snapshot;
      const has = (id: string, attributes: Readonly<Record<string, string>>) =>
        snapshots.some(
          (snapshot) =>
            snapshot.id === id &&
            Object.entries(attributes).every(
              ([key, value]) => snapshot.attributes?.[key] === value,
            ),
        );
      assert.isTrue(
        has("nodex_provider_sessions_total", {
          provider: "codex",
          operation: "open",
          outcome: "success",
        }),
      );
      assert.isTrue(
        has("nodex_provider_sessions_total", {
          provider: "codex",
          operation: "release",
          reason: "manual_shutdown",
          outcome: "success",
        }),
      );
      assert.isTrue(
        has("nodex_provider_turns_total", {
          provider: "codex",
          operation: "send",
          modelFamily: "gpt",
          outcome: "success",
        }),
      );
      assert.isTrue(has("nodex_provider_turn_duration", { provider: "codex", operation: "send" }));
      assert.isTrue(
        has("nodex_provider_turns_total", {
          provider: "codex",
          operation: "interrupt",
          outcome: "success",
        }),
      );
    });

    yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })),
      // A private registry keeps other tests' provider metrics out of the assertions.
      Effect.provideService(Metric.MetricRegistry, new Map()),
    );
  }),
);

it.effect("ProviderSessionManagerV2 opens a duplicate session only once", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const openStartedCount = yield* Ref.make(0);
    const firstOpenStarted = yield* Deferred.make<void>();
    const releaseOpen = yield* Deferred.make<void>();
    const beforeOpen = () =>
      Ref.updateAndGet(openStartedCount, (count) => count + 1).pipe(
        Effect.tap(() => Deferred.succeed(firstOpenStarted, undefined)),
        Effect.andThen(Deferred.await(releaseOpen)),
      );

    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-single-flight");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const open = manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const firstFiber = yield* open.pipe(Effect.forkScoped);
      yield* Deferred.await(firstOpenStarted);
      const secondFiber = yield* open.pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      assert.equal(yield* Ref.get(openStartedCount), 1);

      yield* Deferred.succeed(releaseOpen, undefined);
      const [firstRuntime, secondRuntime] = yield* Effect.all([
        Fiber.join(firstFiber),
        Fiber.join(secondFiber),
      ]);
      assert.equal(firstRuntime.nativeGeneration, secondRuntime.nativeGeneration);
      assert.equal((yield* Ref.get(state)).openCount, 1);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          beforeOpen,
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 starts a thread's session without its last agent's OOM kill",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const owner = ThreadId.make("thread-provider-session-manager-oom-owner");
      const joiner = ThreadId.make("thread-provider-session-manager-oom-joiner");
      // Both threads' previous agents were OOM-killed. A new session may run
      // without a scope (Cursor, OpenCode, a shared Codex session), so it must
      // not inherit that answer.
      const oomKilledThreads = new Set<string>([owner, joiner]);
      const agentScope = {
        ...AgentScope.defaultValue(),
        oomKilled: (id: string) => Effect.sync(() => oomKilledThreads.has(id)),
        clear: (id: string) => Effect.sync(() => void oomKilledThreads.delete(id)),
      };

      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId: owner,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: owner, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: joiner, now }),
          ],
        });
        yield* manager.open({ threadId: owner, providerSessionId, modelSelection, runtimePolicy });
        assert.isFalse(yield* agentScope.oomKilled(owner));

        yield* manager.open({ threadId: joiner, providerSessionId, modelSelection, runtimePolicy });
        assert.isFalse(yield* agentScope.oomKilled(joiner));

        // Reopening a session the thread already uses keeps its answer.
        oomKilledThreads.add(owner);
        yield* manager.open({ threadId: owner, providerSessionId, modelSelection, runtimePolicy });
        assert.isTrue(yield* agentScope.oomKilled(owner));
        assert.equal((yield* Ref.get(state)).openCount, 1);
      });

      yield* effect.pipe(
        Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })),
        Effect.provideService(AgentScope, agentScope),
      );
    }),
);

it.effect("ProviderSessionManagerV2 cleans up an open interrupted mid-handshake", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const handshakeStarted = yield* Deferred.make<void>();
    const holdHandshake = yield* Ref.make(true);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-interrupted-open");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });

      const opening = yield* manager
        .open({ threadId, providerSessionId, modelSelection, runtimePolicy })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(handshakeStarted);
      const issued = (yield* Ref.get(mcpConfigs)).at(-1);
      const token = issued?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(token);
      assert.isDefined(yield* registry.resolve(token!));

      // A Stop while the provider is still starting.
      yield* Fiber.interrupt(opening);

      // The process started for this open is stopped, and the credential minted
      // for it revoked.
      assert.equal((yield* Ref.get(state)).closeCount, 1);
      assert.isUndefined(yield* registry.resolve(token!));
      assert.isUndefined(yield* mcpSessions.read(threadId, modelSelection.instanceId));
      assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));

      // Nothing of the interrupted open is left behind: the next open starts a
      // fresh process with a fresh credential that a later release revokes,
      // which a leaked reservation would prevent.
      yield* Ref.set(holdHandshake, false);
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      const replacement = (yield* Ref.get(mcpConfigs)).at(-1);
      const replacementToken = replacement?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(replacementToken);
      assert.notEqual(replacementToken, token);
      const projection = yield* projectionStore.getThreadProjection(threadId);
      assert.equal(projection.providerSessions.at(-1)?.status, "ready");

      yield* manager.close(providerSessionId);
      assert.isUndefined(yield* registry.resolve(replacementToken!));
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          mcpConfigs,
          beforeOpen: () =>
            Ref.get(holdHandshake).pipe(
              Effect.flatMap((hold) =>
                hold
                  ? Deferred.succeed(handshakeStarted, undefined).pipe(Effect.andThen(Effect.never))
                  : Effect.void,
              ),
            ),
          // The process is spawned before the handshake that is interrupted.
          spawnBeforeOpen: true,
        }),
      ),
    );
  }),
);

// A Codex process serves every chat of its connection, so one that nobody listens to would leave
// all of them waiting for replies that have long arrived.
it.effect.each([
  { session: "a new session", prewarmed: false },
  { session: "a prewarmed session", prewarmed: true },
])("listens to $session although the open that published it was stopped", ({ prewarmed }) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const armed = yield* Ref.make(false);
    const paused = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-stopped-publication");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const session = { threadId, providerSessionId, modelSelection, runtimePolicy };
      if (prewarmed)
        yield* manager.open({
          ...session,
          prewarm: {
            appThread: yield* projections.getThread(threadId),
            threadId,
            providerThread: makeProviderThread({
              idAllocator,
              threadId,
              providerSessionId,
              now,
              nativeThreadId: "native-stopped-publication",
            }),
            modelSelection,
            runtimePolicy,
            nativeThreadHasTurns: false,
            isStillIdle: Effect.succeed(true),
            isExecutionAllowed: Effect.succeed(true),
          },
        });

      yield* Ref.set(armed, true);
      const opening = yield* manager.open(session).pipe(Effect.forkChild);
      yield* Deferred.await(paused);
      const stopping = yield* Fiber.interrupt(opening).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.succeed(resume, undefined);
      yield* Fiber.join(stopping);

      const runtime = yield* manager.open(session);
      const subscription = yield* runtime.subscribeEvents!(threadId);
      const { eventQueues } = yield* Ref.get(state);
      yield* Queue.offer(eventQueues.get(String(providerSessionId))!, {
        type: "provider_session.updated",
        driver: CODEX_DRIVER,
        providerSession: runtime.providerSession,
      });
      assert.isTrue(Option.isSome(yield* subscription.events.pipe(Stream.runHead)));
    }).pipe(
      Effect.provide(
        layerTest({ state, idleTimeoutMs: 60_000, pauseAttachWrite: { armed, paused, resume } }),
      ),
    );
  }),
);

it.effect("ProviderSessionManagerV2 cleans up an interrupted open whose scope close hangs", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const handshakeStarted = yield* Deferred.make<void>();
    const scopeCloseReached = yield* Deferred.make<void>();
    const releaseRetry = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-interrupted-hung-open");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });

      const opening = yield* manager
        .open({ threadId, providerSessionId, modelSelection, runtimePolicy })
        .pipe(Effect.forkChild);
      yield* Deferred.await(handshakeStarted);
      const issued = (yield* Ref.get(mcpConfigs)).at(-1);
      const token = issued?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(token);

      // The interrupt starts cleanup; the scope close then never finishes.
      const interrupter = yield* Fiber.interrupt(opening).pipe(Effect.forkChild);
      yield* Deferred.await(scopeCloseReached);

      // The session cleanup already ran, ahead of the stuck close.
      assert.isUndefined(yield* registry.resolve(token!));
      assert.isUndefined(yield* mcpSessions.read(threadId, modelSelection.instanceId));
      assert.equal((yield* Ref.get(state)).closeCount, 0);

      // The close is time-boxed, so the interrupter returns and the session's
      // open lock is free for the next open.
      yield* TestClock.adjust("30 seconds");
      yield* Fiber.join(interrupter);
      yield* Deferred.succeed(releaseRetry, undefined);
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      assert.equal((yield* Ref.get(state)).openCount, 1);

      // Its close hangs as well; release it while the test clock can still move.
      const stopping = yield* manager.shutdown.pipe(Effect.forkChild);
      yield* TestClock.adjust("30 seconds");
      yield* Fiber.join(stopping);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          mcpConfigs,
          // The first open hangs in its handshake; the retry completes.
          beforeOpen: () =>
            Deferred.isDone(handshakeStarted).pipe(
              Effect.flatMap((retry) =>
                retry
                  ? Deferred.await(releaseRetry)
                  : Deferred.succeed(handshakeStarted, undefined).pipe(
                      Effect.andThen(Effect.never),
                    ),
              ),
            ),
          spawnBeforeOpen: true,
          hangSessionScopeClose: true,
          onScopeClose: Deferred.succeed(scopeCloseReached, undefined),
        }),
      ),
    );
  }),
);

it.effect("ProviderSessionManagerV2 releases an idle session whose turn start was stopped", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const startTurnReached = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-stopped-turn-start");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
      const starting = yield* runtime
        .startTurn({
          appThread: (yield* projectionStore.getThreadProjection(threadId)).thread,
          threadId,
          runId,
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
          rootNodeId: idAllocator.derive.rootNode({ runId }),
          providerThread: makeProviderThread({ idAllocator, threadId, providerSessionId, now }),
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: yield* idAllocator.allocate.message({ threadId, ordinal: 1 }),
            text: "stopped before the provider accepted it",
            attachments: [],
          },
          modelSelection,
          runtimePolicy,
        })
        .pipe(Effect.forkChild);
      yield* Deferred.await(startTurnReached);

      // Stop lands while the provider is still accepting the turn. No terminal
      // event follows, so the session must count itself idle again.
      yield* Fiber.interrupt(starting);
      yield* TestClock.adjust("2 seconds");
      yield* Effect.yieldNow;
      assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
      assert.equal((yield* Ref.get(state)).closeCount, 1);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1000,
          startTurn: Deferred.succeed(startTurnReached, undefined).pipe(
            Effect.andThen(Effect.never),
          ),
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 keeps a shared session busy when another thread's start is stopped early",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const projectId = ProjectId.make("project-provider-session-manager-shared-stopped-start");
      // Blocks the next project read, so a re-attach can be stopped before its
      // start marks the session busy.
      const holdProjectRead = yield* Ref.make(false);
      const projectReadHeld = yield* Deferred.make<void>();
      const projectServiceLayer = Layer.mock(ProjectService.ProjectService)({
        getById: (requestedProjectId) =>
          Ref.get(holdProjectRead).pipe(
            Effect.flatMap((hold) =>
              hold
                ? Deferred.succeed(projectReadHeld, undefined).pipe(Effect.andThen(Effect.never))
                : Effect.succeed(Option.some(makeBrowserAccessProject(requestedProjectId))),
            ),
          ),
      });
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadA = ThreadId.make("thread-provider-session-manager-shared-stopped-a");
        const threadB = ThreadId.make("thread-provider-session-manager-shared-stopped-b");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: threadA, now, projectId }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: threadB, now, projectId }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: threadA,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* manager.open({
          threadId: threadB,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const startTurn = (threadId: ThreadId) =>
          Effect.gen(function* () {
            const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
            return yield* runtime.startTurn({
              appThread: (yield* projectionStore.getThreadProjection(threadId)).thread,
              threadId,
              runId,
              runOrdinal: 1,
              providerTurnOrdinal: 1,
              attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
              rootNodeId: idAllocator.derive.rootNode({ runId }),
              providerThread: makeProviderThread({ idAllocator, threadId, providerSessionId, now }),
              message: {
                createdBy: "user",
                creationSource: "web",
                messageId: yield* idAllocator.allocate.message({ threadId, ordinal: 1 }),
                text: "turn",
                attachments: [],
              },
              modelSelection,
              runtimePolicy,
            });
          });

        // B's turn is accepted and still running.
        yield* startTurn(threadB);

        // A detaches, and its next start is stopped while re-attaching, before
        // it marks the session busy.
        yield* manager.detach({ providerSessionId, threadId: threadA });
        yield* Ref.set(holdProjectRead, true);
        const startingA = yield* startTurn(threadA).pipe(Effect.forkChild);
        yield* Deferred.await(projectReadHeld);
        yield* Fiber.interrupt(startingA);

        // B's running turn keeps the session busy past the idle timeout.
        yield* TestClock.adjust("2 seconds");
        yield* Effect.yieldNow;
        assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
        assert.equal((yield* Ref.get(state)).closeCount, 0);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1000,
            projectServiceLayer,
            serverSettingsLayer: ServerSettings.layerTest({
              projectSettingsOverrides: { [projectId]: { enableAgentBrowserAccess: true } },
            }),
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 keeps a shared session busy when a stopped start still ends its turn",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      // A's adapter start installs its turn, then is stopped mid-request; like
      // OpenCode2, the adapter still ends that turn with turn.terminal later.
      const holdStart = yield* Ref.make(false);
      const startHeld = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadA = ThreadId.make("thread-provider-session-manager-stopped-ended-a");
        const threadB = ThreadId.make("thread-provider-session-manager-stopped-ended-b");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: threadA, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: threadB, now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: threadA,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* manager.open({
          threadId: threadB,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const providerThreadOf = (threadId: ThreadId) =>
          makeProviderThread({
            idAllocator,
            threadId,
            providerSessionId,
            now,
            nativeThreadId: `native-${threadId}`,
          });
        const startTurn = (threadId: ThreadId) =>
          Effect.gen(function* () {
            const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
            return yield* runtime.startTurn({
              appThread: (yield* projectionStore.getThreadProjection(threadId)).thread,
              threadId,
              runId,
              runOrdinal: 1,
              providerTurnOrdinal: 1,
              attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
              rootNodeId: idAllocator.derive.rootNode({ runId }),
              providerThread: providerThreadOf(threadId),
              message: {
                createdBy: "user",
                creationSource: "web",
                messageId: yield* idAllocator.allocate.message({ threadId, ordinal: 1 }),
                text: "turn",
                attachments: [],
              },
              modelSelection,
              runtimePolicy,
            });
          });

        // B's turn is accepted and still running.
        yield* startTurn(threadB);

        // A's start is stopped after the adapter began the turn.
        yield* Ref.set(holdStart, true);
        const startingA = yield* startTurn(threadA).pipe(Effect.forkChild);
        yield* Deferred.await(startHeld);
        yield* Fiber.interrupt(startingA);

        // The adapter ends A's turn anyway.
        const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(queue);
        yield* Queue.offer(queue!, {
          type: "turn.terminal",
          driver: CODEX_DRIVER,
          providerThreadId: providerThreadOf(threadA).id,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: CODEX_DRIVER,
            nativeTurnId: "native-turn-stopped-a",
          }),
          runOrdinal: 1,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });

        // B's running turn keeps the session busy past the idle timeout.
        yield* TestClock.adjust("2 seconds");
        yield* Effect.yieldNow;
        assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
        assert.equal((yield* Ref.get(state)).closeCount, 0);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1000,
            startTurn: Ref.get(holdStart).pipe(
              Effect.flatMap((hold) =>
                hold
                  ? Deferred.succeed(startHeld, undefined).pipe(Effect.andThen(Effect.never))
                  : Effect.void,
              ),
            ),
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 stops a session still opening when its layer shuts down", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const handshakeStarted = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-shutdown-during-open");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      // Detached, like an open the layer does not own: only the session
      // scope's parent can stop its process when the layer closes.
      yield* manager
        .open({ threadId, providerSessionId, modelSelection, runtimePolicy })
        .pipe(Effect.forkDetach);
      yield* Deferred.await(handshakeStarted);
      assert.equal((yield* Ref.get(state)).closeCount, 0);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          beforeOpen: () =>
            Deferred.succeed(handshakeStarted, undefined).pipe(Effect.andThen(Effect.never)),
          spawnBeforeOpen: true,
        }),
      ),
    );

    assert.equal((yield* Ref.get(state)).closeCount, 1);
  }),
);

it.effect("ProviderSessionManagerV2 releases live sessions when its layer shuts down", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-shutdown");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });

      const liveState = yield* Ref.get(state);
      assert.equal(liveState.openCount, 1);
      assert.equal(liveState.closeCount, 0);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
        }),
      ),
    );

    assert.equal((yield* Ref.get(state)).closeCount, 1);
  }),
);

it.effect(
  "ProviderSessionManagerV2 ends every session at once on shutdown, and its turns with it",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const told = yield* Ref.make<"active" | "completed">("active");
      // Each close waits for the other to begin, so one after the other they would never end.
      const closing = yield* Ref.make(0);
      const bothClosing = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const ids = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const turns = yield* Effect.forEach(["first", "second"], (name) =>
          Effect.gen(function* () {
            const threadId = ThreadId.make(`thread-provider-session-manager-shutdown-${name}`);
            const providerSessionId = yield* ids.allocate.providerSession({
              providerInstanceId: modelSelection.instanceId,
              threadId,
            });
            yield* eventSink.write({
              events: [yield* makeThreadCreatedEvent({ idAllocator: ids, threadId, now })],
            });
            const session = yield* manager.open({
              threadId,
              providerSessionId,
              modelSelection,
              runtimePolicy,
            });
            return session.reconcileTurn!({
              providerThread: makeProviderThread({
                idAllocator: ids,
                threadId,
                providerSessionId,
                now,
                nativeThreadId: name,
              }),
              providerTurnId: ids.derive.providerTurn({ driver: CODEX_DRIVER, nativeTurnId: name }),
            }).pipe(Effect.map(({ status }) => status));
          }),
        );
        assert.deepEqual(yield* Effect.all(turns), ["active", "active"]);

        yield* manager.shutdown;
        assert.deepEqual(yield* Effect.all(turns), ["process_gone", "process_gone"]);

        // What a session saw of a turn that ended stands.
        yield* Ref.set(told, "completed");
        assert.deepEqual(yield* Effect.all(turns), ["completed", "completed"]);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            hangSessionScopeClose: true,
            onScopeClose: Ref.updateAndGet(closing, (count) => count + 1).pipe(
              Effect.andThen((count) =>
                count === 2 ? Deferred.succeed(bothClosing, undefined) : Effect.void,
              ),
            ),
            scopeCloseRelease: bothClosing,
            reconcileTurn: () => Effect.map(Ref.get(told), (status) => ({ status, events: [] })),
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 closes event subscriptions normally on server shutdown", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-shutdown-subscription");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const bufferedSubscription = yield* runtime.subscribeEvents!(threadId);
      const activeSubscription = yield* runtime.subscribeEvents!(threadId);
      const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(adapterQueue);
      yield* Queue.offer(adapterQueue!, {
        type: "provider_session.updated",
        driver: CODEX_DRIVER,
        providerSession: runtime.providerSession,
      });
      assert.isTrue(Option.isSome(yield* activeSubscription.events.pipe(Stream.runHead)));

      yield* manager.shutdown;

      assert.isEmpty(yield* bufferedSubscription.events.pipe(Stream.runCollect));
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })));
  }),
);

it.effect("ProviderSessionManagerV2 drains subscribers when the provider stops", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-provider-stop");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const subscription = yield* runtime.subscribeEvents!(threadId);
      const collected = yield* subscription.events.pipe(Stream.runCollect, Effect.forkScoped);
      const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(adapterQueue);
      const providerThreadId = idAllocator.derive.providerThread({
        driver: CODEX_DRIVER,
        nativeThreadId: "provider-stop-thread",
      });
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: CODEX_DRIVER,
        nativeTurnId: "provider-stop-turn",
      });
      yield* Queue.offer(adapterQueue!, {
        type: "turn.terminal",
        driver: CODEX_DRIVER,
        providerThreadId,
        providerTurnId,
        runOrdinal: 1,
        status: "completed",
        failure: null,
        threadDisposition: "reusable",
      });
      yield* Queue.offer(adapterQueue!, {
        type: "provider_session.updated",
        driver: CODEX_DRIVER,
        providerSession: {
          ...runtime.providerSession,
          status: "stopped",
          updatedAt: now,
        },
      });
      yield* Queue.end(adapterQueue!);

      const events = Array.from(yield* Fiber.join(collected));
      assert.deepEqual(
        events.map((event) => event.type),
        ["turn.terminal", "provider_session.updated"],
      );
      assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
      assert.equal((yield* Ref.get(state)).closeCount, 1);
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })));
  }),
);

it.effect(
  "ProviderSessionManagerV2 issues MCP credentials before opening and revokes them on close",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-mcp");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        const captured = (yield* Ref.get(mcpConfigs))[0];
        assert.isDefined(captured);
        assert.equal(captured?.threadId, threadId);
        assert.equal(captured?.providerInstanceId, modelSelection.instanceId);
        assert.equal(captured?.endpoint, "http://127.0.0.1:43123/mcp");
        const token = captured?.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.isDefined(token);
        const resolved = yield* registry.resolve(token!);
        assert.equal(resolved?.thread.threadId, threadId);
        assert.deepEqual(
          resolved?.capabilities,
          new Set(["preview", "orchestration", "worktree", "pull-requests", "steps"]),
        );

        yield* manager.close(providerSessionId);
        assert.isUndefined(yield* mcpSessions.read(threadId, modelSelection.instanceId));
        assert.isUndefined(yield* registry.resolve(token!));
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1_000,
            mcpConfigs,
          }),
        ),
      );
    }),
);

it.effect("a chat switching Agents preserves each native Session's MCP credential", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const otherSelection = {
      instanceId: ProviderInstanceId.make("other-agent"),
      model: "other-model",
    } satisfies ModelSelection;
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-switch-agent-mcp");
      const open = (selection: ModelSelection) =>
        manager.open({
          threadId,
          providerSessionId: idAllocator.derive.providerSession({
            providerInstanceId: selection.instanceId,
          }),
          modelSelection: selection,
          runtimePolicy,
        });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* open(modelSelection);
      const other = yield* open(otherSelection);
      const resumed = yield* open(modelSelection);
      const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
      yield* resumed.startTurn({
        appThread: (yield* projectionStore.getThreadProjection(threadId)).thread,
        threadId,
        runId,
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
        rootNodeId: idAllocator.derive.rootNode({ runId }),
        providerThread: makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId: resumed.providerSessionId,
          now,
        }),
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: yield* idAllocator.allocate.message({ threadId, ordinal: 1 }),
          text: "Continue with the original Agent",
          attachments: [],
        },
        modelSelection,
        runtimePolicy,
      });

      const [original, switched, switchedBack] = yield* Ref.get(mcpConfigs);
      assert.isDefined(original);
      assert.isDefined(switched);
      assert.equal(switchedBack?.providerSessionId, original!.providerSessionId);
      assert.notEqual(switched!.providerSessionId, original!.providerSessionId);
      const originalToken = original!.authorizationHeader.replace(/^Bearer\s+/, "");
      const switchedToken = switched!.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.equal(
        (yield* registry.resolve(originalToken))?.thread.providerInstanceId,
        modelSelection.instanceId,
      );
      assert.equal(
        (yield* registry.resolve(switchedToken))?.thread.providerInstanceId,
        otherSelection.instanceId,
      );

      yield* manager.close(other.providerSessionId);
      assert.isUndefined(yield* registry.resolve(switchedToken));
      assert.equal(
        (yield* registry.resolve(originalToken))?.thread.providerInstanceId,
        modelSelection.instanceId,
      );
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1_000,
          mcpConfigs,
          otherInstanceId: otherSelection.instanceId,
        }),
      ),
    );
  }),
);

it.effect.each(["available", "failed", "absent"] as const)(
  "publishes a local provider's Desktop Tools configuration when preparation is %s",
  (availability) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const cwds: Array<string | null> = [];
      const driver = ProviderDriverKind.make("acpRegistry");
      const host = ExecutionHost.ExecutionHost.of({
        prepareTurn: () => Effect.succeed({}),
        prepareThread: ({ cwd, forMcp }) => {
          if (forMcp) return Effect.succeed({});
          cwds.push(cwd);
          if (availability === "failed")
            return Effect.fail(
              new ExecutionHost.ExecutionHostError({
                operation: "thread.prepare",
                message: "unavailable",
              }),
            );
          return Effect.succeed(
            availability === "absent"
              ? {}
              : {
                  desktopTools: {
                    server: { key: "unused", command: "unused", args: [], env: {} },
                    pluginRoots: [],
                  },
                },
          );
        },
      });
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const tools = yield* DesktopTools;
        const threadId = ThreadId.make("thread-desktop-tools-prepare");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const now = yield* DateTime.now;
        const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now });
        yield* eventSink.write({ events: [created] });
        const open = (cwd: string) =>
          manager.open({
            threadId,
            providerSessionId,
            modelSelection,
            runtimePolicy: { ...runtimePolicy, cwd },
          });
        yield* open(".");
        const captured = (yield* Ref.get(mcpConfigs))[0];
        assert.isDefined(captured);
        assert.deepEqual(
          captured?.desktopTools,
          availability === "available"
            ? {
                endpoint: "http://127.0.0.1:43123/mcp/node_repl",
                pluginRoots: [],
                skills: [],
              }
            : undefined,
        );
        yield* open(".");
        yield* open("..");
        assert.deepEqual(cwds, [".", ".."]);
        assert.equal(tools.has(captured), availability === "available");
        if (availability !== "available") return;
        const launch = {
          tools: {
            server: { key: "unused", command: "unused", args: [], env: {} },
            pluginRoots: [],
          },
          cwd: "..",
        };
        // The Runtime owner observes committed lifecycle events independently of a provider.
        for (const type of ["thread.archived", "thread.deleted"] as const) {
          yield* Effect.promise(async (): Promise<void> => {
            assert.isDefined(await tools.prepare(captured, captured.endpoint, launch));
          });
          yield* eventSink.write({
            events: [
              {
                id: yield* idAllocator.allocate.event({ threadId }),
                type,
                threadId,
                occurredAt: now,
                payload: {
                  ...created.payload,
                  archivedAt: now,
                  deletedAt: type === "thread.deleted" ? now : null,
                },
              },
            ],
          });
          yield* Effect.promise(() => vi.waitFor(() => assert.isFalse(tools.has(captured))));
        }
      }).pipe(
        Effect.provide(
          layerTest({ state, idleTimeoutMs: 1_000, driver, mcpConfigs }).pipe(
            Layer.provideMerge(
              DesktopToolsLive.layer(process.cwd()).pipe(
                Layer.provide(Layer.merge(layerTestEventSink, layerTestStores)),
                // Provisioning asks nobody; a card here would be a bug.
                Layer.provide(
                  Layer.succeed(RuntimeApprovals, {
                    ask: () => Effect.die("unexpected approval"),
                    isAllowedForChat: () => Effect.succeed(false),
                    allowForChat: () => Effect.void,
                  }),
                ),
              ),
            ),
            Layer.provide(Layer.succeed(ExecutionHost.ExecutionHost, host)),
          ),
        ),
      );
    }),
);

it.effect.each([false, true])(
  "retires a cancelled native incarnation and restores its Session with fresh credentials (cancel failure: %s)",
  (cancelFails) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const configs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const activeBindings = yield* Ref.make<ReadonlySet<number>>(new Set());
      yield* Effect.gen(function* () {
        const ids = yield* IdAllocator.IdAllocatorV2;
        const sink = yield* EventSink.EventSinkV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const threadId = ThreadId.make(`thread-native-cancel-${cancelFails}`);
        const providerSessionId = yield* ids.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const now = yield* DateTime.now;
        const providerThread = makeProviderThread({
          idAllocator: ids,
          threadId,
          providerSessionId,
          now,
          nativeThreadId: "durable-native-session",
        });
        yield* sink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator: ids, threadId, now })],
        });
        const open = {
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
          initialNativeThreadId: "durable-native-session",
        };
        const original = yield* manager.open(open);
        const oldToken = (yield* Ref.get(configs))[0]!.authorizationHeader.replace(
          /^Bearer\s+/,
          "",
        );
        assert.isDefined(yield* registry.resolve(oldToken));
        const cancelled = yield* original
          .interruptTurn({
            providerThread,
            providerTurnId: ids.derive.providerTurn({
              driver: CODEX_DRIVER,
              nativeTurnId: "old-turn",
            }),
          })
          .pipe(Effect.exit);
        assert.equal(Exit.isFailure(cancelled), cancelFails);
        assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
        assert.isUndefined(yield* registry.resolve(oldToken));
        assert.isUndefined(yield* mcpSessions.read(threadId, modelSelection.instanceId));
        assert.deepEqual([...(yield* Ref.get(activeBindings))], []);
        assert.equal((yield* Ref.get(state)).closeCount, 1);
        const replacement = yield* manager.open(open);
        assert.notEqual(replacement, original);
        assert.isAbove(replacement.nativeGeneration!, original.nativeGeneration!);
        const newToken = (yield* Ref.get(configs))[1]!.authorizationHeader.replace(
          /^Bearer\s+/,
          "",
        );
        assert.notEqual(newToken, oldToken);
        assert.isDefined(yield* registry.resolve(newToken));
        const restored = yield* replacement.resumeThread({ threadId, providerThread });
        assert.deepEqual(restored.nativeThreadRef, providerThread.nativeThreadRef);
        assert.equal((yield* Ref.get(state)).resumeCount, 1);
        // A retained handle cannot operate the replacement or revive its old bearer.
        assert.isTrue(
          Exit.isFailure(
            yield* original.resumeThread({ threadId, providerThread }).pipe(Effect.exit),
          ),
        );
        yield* original
          .interruptTurn({
            providerThread,
            providerTurnId: ids.derive.providerTurn({
              driver: CODEX_DRIVER,
              nativeTurnId: "old-turn",
            }),
          })
          .pipe(Effect.exit);
        assert.equal(Option.getOrUndefined(yield* manager.get(providerSessionId)), replacement);
        assert.isDefined(yield* registry.resolve(newToken));
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            mcpConfigs: configs,
            retireNativeOnInterrupt: true,
            ...(cancelFails ? { interruptTurn: unimplemented("native cancellation failed") } : {}),
          }),
        ),
        Effect.provideService(ExecutionHost.ExecutionHost, {
          prepareTurn: () => Effect.succeed({}),
          registerNativeSession: ({ nativeGeneration }) =>
            Effect.acquireRelease(
              Ref.update(activeBindings, (current) => new Set([...current, nativeGeneration])),
              () =>
                Ref.update(
                  activeBindings,
                  (current) =>
                    new Set([...current].filter((generation) => generation !== nativeGeneration)),
                ),
            ),
        }),
      );
    }),
);

it.effect(
  "keeps the native incarnation and background credentials when interruption sends no native cancellation",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const configs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      yield* Effect.gen(function* () {
        const ids = yield* IdAllocator.IdAllocatorV2;
        const sink = yield* EventSink.EventSinkV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const threadId = ThreadId.make("thread-native-background-preserved");
        const providerSessionId = yield* ids.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const now = yield* DateTime.now;
        const providerThread = makeProviderThread({
          idAllocator: ids,
          threadId,
          providerSessionId,
          now,
        });
        yield* sink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator: ids, threadId, now })],
        });
        const open = { threadId, providerSessionId, modelSelection, runtimePolicy };
        const runtime = yield* manager.open(open);
        const token = (yield* Ref.get(configs))[0]!.authorizationHeader.replace(/^Bearer\s+/, "");
        yield* runtime.interruptTurn({
          providerThread,
          providerTurnId: ids.derive.providerTurn({
            driver: CODEX_DRIVER,
            nativeTurnId: "settled-turn",
          }),
        });
        assert.equal(yield* manager.open(open), runtime);
        assert.equal((yield* Ref.get(state)).openCount, 1);
        assert.equal((yield* Ref.get(state)).closeCount, 0);
        assert.isDefined(yield* registry.resolve(token));
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            mcpConfigs: configs,
            hasPendingBackgroundWork: Effect.succeed(true),
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 withholds the preview capability when agent browser access is off",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-no-browser");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        const captured = (yield* Ref.get(mcpConfigs))[0];
        assert.isDefined(captured);
        assert.equal(captured?.browserToolsAvailable, false);
        const token = captured?.authorizationHeader.replace(/^Bearer\s+/, "");
        const resolved = yield* registry.resolve(token!);
        assert.deepEqual(
          resolved?.capabilities,
          new Set(["orchestration", "worktree", "pull-requests", "steps"]),
        );

        yield* manager.close(providerSessionId);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1_000,
            mcpConfigs,
            // orDie: the test layer's settings-normalization error cannot
            // occur for a literal override and the slot requires error never.
            serverSettingsLayer: ServerSettings.layerTest({
              enableAgentBrowserAccess: false,
            }).pipe(Layer.orDie),
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 honors a project browser-access opt-out", () =>
  Effect.gen(function* () {
    const captured = yield* runBrowserAccessScenario({
      enableAgentBrowserAccess: true,
      projectOverride: false,
    });
    assert.isDefined(captured);
    assert.equal(captured?.browserToolsAvailable, false);
  }),
);

it.effect("ProviderSessionManagerV2 honors a project browser-access opt-in", () =>
  Effect.gen(function* () {
    const captured = yield* runBrowserAccessScenario({
      enableAgentBrowserAccess: false,
      projectOverride: true,
    });
    assert.isDefined(captured);
    assert.equal(captured?.browserToolsAvailable, true);
  }),
);

it.effect("ProviderSessionManagerV2 fails browser access closed for a missing project", () =>
  Effect.gen(function* () {
    const captured = yield* runBrowserAccessScenario({
      enableAgentBrowserAccess: true,
      projectOverride: true,
      projectExists: false,
    });
    assert.isDefined(captured);
    assert.equal(captured?.browserToolsAvailable, false);
  }),
);

it.effect("ProviderSessionManagerV2 fails browser access closed for a missing thread", () =>
  Effect.gen(function* () {
    const captured = yield* runBrowserAccessScenario({
      enableAgentBrowserAccess: true,
      projectOverride: true,
      createThread: false,
    });
    assert.isDefined(captured);
    assert.equal(captured?.browserToolsAvailable, false);
  }),
);

it.effect("ProviderSessionManagerV2 revokes MCP credentials when release persistence fails", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-mcp-release-failure");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });

      const captured = (yield* Ref.get(mcpConfigs))[0];
      const token = captured?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(token);
      assert.isDefined(yield* registry.resolve(token!));

      const closeError = yield* manager.close(providerSessionId).pipe(Effect.flip);
      assert.equal(closeError._tag, "ProviderSessionCloseError");
      assert.isUndefined(yield* mcpSessions.read(threadId, modelSelection.instanceId));
      assert.isUndefined(yield* registry.resolve(token!));
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1_000,
          mcpConfigs,
          failReleaseEventWrites: true,
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 keeps a thread attached when an earlier attach of it is interrupted",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const armed = yield* Ref.make(false);
      const paused = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const owner = ThreadId.make("thread-provider-session-manager-attach-race-owner");
        const threadId = ThreadId.make("thread-provider-session-manager-attach-race");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: owner, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId, now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: owner,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const resume = runtime.resumeThread({
          threadId,
          providerThread: makeProviderThread({
            idAllocator,
            threadId,
            providerSessionId,
            now,
            nativeThreadId: "native-attach-race",
          }),
        });

        // The first attach of the thread is stopped after attaching it, while
        // a second attach of the same thread is already on its way.
        yield* Ref.set(armed, true);
        const first = yield* resume.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(paused);
        const second = yield* resume.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Fiber.interrupt(first);
        yield* Fiber.join(second);

        // The second attach owns the thread's attachment and credential.
        const config = yield* mcpSessions.read(threadId, modelSelection.instanceId);
        assert.isDefined(config);
        const token = config!.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.equal((yield* registry.resolve(token))?.thread.threadId, threadId);
      }).pipe(
        Effect.provide(
          layerTest({ state, idleTimeoutMs: 60_000, pauseAttachWrite: { armed, paused } }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 keeps a replacement session's attachment when a stale attach is interrupted",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const armed = yield* Ref.make(false);
      const paused = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const eventStore = yield* EventStore.EventStoreV2;
        const now = yield* DateTime.now;
        const owner = ThreadId.make("thread-provider-session-manager-stale-attach-owner");
        const threadId = ThreadId.make("thread-provider-session-manager-stale-attach");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: owner, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId, now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: owner,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        // An attach of the thread to this session stalls mid-write...
        yield* Ref.set(armed, true);
        const stale = yield* runtime
          .resumeThread({
            threadId,
            providerThread: makeProviderThread({
              idAllocator,
              threadId,
              providerSessionId,
              now,
              nativeThreadId: "native-stale-attach",
            }),
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(paused);

        // ...while the session is replaced and the thread opens the new one.
        yield* manager.release({ providerSessionId, reason: "runtime_error" });
        const replacement = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const config = yield* mcpSessions.read(threadId, modelSelection.instanceId);
        assert.isDefined(config);

        yield* Fiber.interrupt(stale);

        // The replacement keeps the thread and its credential.
        assert.equal(
          (yield* mcpSessions.read(threadId, modelSelection.instanceId))?.providerSessionId,
          config!.providerSessionId,
        );
        const token = config!.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.equal((yield* registry.resolve(token))?.thread.threadId, threadId);
        // Still attached: resuming on the replacement does not attach the thread again.
        const attachedEvents = eventStore
          .read({ threadId, eventType: "provider-session.attached" })
          .pipe(
            Stream.runCollect,
            Effect.map((events) => events.length),
          );
        const attachedBefore = yield* attachedEvents;
        yield* replacement.resumeThread({
          threadId,
          providerThread: makeProviderThread({
            idAllocator,
            threadId,
            providerSessionId,
            now,
            nativeThreadId: "native-stale-attach",
          }),
        });
        assert.equal(yield* attachedEvents, attachedBefore);
      }).pipe(
        Effect.provide(
          layerTest({ state, idleTimeoutMs: 60_000, pauseAttachWrite: { armed, paused } }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 revokes a reused credential after a resume stopped while checking it",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const armed = yield* Ref.make(false);
      const paused = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const owner = ThreadId.make("thread-provider-session-manager-resolve-stop-owner");
        const threadId = ThreadId.make("thread-provider-session-manager-resolve-stop");
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: owner, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId, now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: owner,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const resume = runtime.resumeThread({
          threadId,
          providerThread: makeProviderThread({
            idAllocator,
            threadId,
            providerSessionId,
            now,
            nativeThreadId: "native-resolve-stop",
          }),
        });
        // The thread gets a credential, then detaches and keeps it for a re-attach.
        yield* resume;
        yield* manager.detach({ providerSessionId, threadId });
        const config = yield* mcpSessions.read(threadId, modelSelection.instanceId);
        assert.isDefined(config);
        const token = config!.authorizationHeader.replace(/^Bearer\s+/, "");

        // A re-attach is stopped while it checks whether that credential is reusable.
        yield* Ref.set(armed, true);
        const stopped = yield* resume.pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(paused);
        yield* Fiber.interrupt(stopped);

        // Nothing holds the credential now, so a terminal release revokes it.
        yield* manager.release({ providerSessionId, reason: "manual_shutdown" });
        assert.isUndefined(yield* registry.resolve(token));
      }).pipe(
        Effect.provide(
          layerTest({ state, idleTimeoutMs: 60_000, pauseResolve: { armed, paused } }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 duplicate detach preserves replacement MCP credentials", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-replacement-mcp");
      const oldSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const replacementSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({
        threadId,
        providerSessionId: oldSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* manager.detach({ providerSessionId: oldSessionId, threadId });
      yield* manager.open({
        threadId,
        providerSessionId: replacementSessionId,
        modelSelection,
        runtimePolicy,
      });

      const replacement = (yield* Ref.get(mcpConfigs)).at(-1);
      assert.isDefined(replacement);
      const replacementToken = replacement?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(replacementToken);
      assert.equal(
        (yield* mcpSessions.read(threadId, modelSelection.instanceId))?.providerSessionId,
        replacement?.providerSessionId,
      );

      yield* manager.detach({ providerSessionId: oldSessionId, threadId });

      assert.equal(
        (yield* mcpSessions.read(threadId, modelSelection.instanceId))?.providerSessionId,
        replacement?.providerSessionId,
      );
      assert.equal((yield* registry.resolve(replacementToken!))?.thread.threadId, threadId);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1_000,
          capabilities: ExclusiveCapabilities,
          mcpConfigs,
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 detach of a superseded live session preserves replacement MCP credentials",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-superseded-mcp");
        const oldSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const replacementSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({
          threadId,
          providerSessionId: oldSessionId,
          modelSelection,
          runtimePolicy,
        });
        // The replacement opens while the old session is still attached: this is
        // the workspace-handoff sequence, where the queued continuation run can
        // start its session before the outbox executes the old session's detach.
        yield* manager.open({
          threadId,
          providerSessionId: replacementSessionId,
          modelSelection,
          runtimePolicy,
        });

        const replacement = (yield* Ref.get(mcpConfigs)).at(-1);
        assert.isDefined(replacement);
        const replacementToken = replacement?.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.isDefined(replacementToken);
        assert.equal(
          (yield* mcpSessions.read(threadId, modelSelection.instanceId))?.providerSessionId,
          replacement?.providerSessionId,
        );

        // First (non-duplicate) detach of the superseded session must not revoke
        // the replacement's credential or clear its config slot.
        yield* manager.detach({ providerSessionId: oldSessionId, threadId });

        assert.equal(
          (yield* mcpSessions.read(threadId, modelSelection.instanceId))?.providerSessionId,
          replacement?.providerSessionId,
        );
        assert.equal((yield* registry.resolve(replacementToken!))?.thread.threadId, threadId);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1_000,
            capabilities: ExclusiveCapabilities,
            mcpConfigs,
          }),
        ),
      );
    }),
);

it.effect.each([false, true])(
  "ProviderSessionManagerV2 rotates an MCP credential on re-attach when decision access changes: %s",
  (decisionAccessChanges) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const decisionRun = yield* Ref.make(true);
      const host = ExecutionHost.ExecutionHost.of({
        prepareTurn: () => Effect.succeed({}),
        prepareThread: ({ forMcp }) =>
          forMcp
            ? Ref.get(decisionRun).pipe(
                Effect.map((enabled) => (enabled ? { decisionRun: true } : {})),
              )
            : Effect.succeed({}),
      });
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-stable-mcp");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        const original = (yield* Ref.get(mcpConfigs)).at(-1);
        assert.isDefined(original);
        const originalToken = original?.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.isDefined(originalToken);
        assert.isTrue((yield* registry.resolve(originalToken!))?.capabilities.has("decision"));

        // Workspace-change handoff on a shared multi-thread session (codex):
        // the thread detaches while the provider process keeps running, and the
        // process's MCP client keeps using the credential it was started with.
        yield* manager.detach({ providerSessionId, threadId, detail: "Workspace changed." });
        assert.equal(
          (yield* registry.resolve(originalToken!))?.thread.threadId,
          threadId,
          "detach must not revoke the credential the live provider process still holds",
        );

        yield* Ref.set(decisionRun, !decisionAccessChanges);
        // Continue on the same provider process and re-check the credential's scope.
        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const current = yield* mcpSessions.read(threadId, modelSelection.instanceId);
        const currentToken = current?.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.isDefined(currentToken);
        assert.equal(
          current?.providerSessionId === original?.providerSessionId,
          !decisionAccessChanges,
        );
        assert.equal(
          (yield* registry.resolve(currentToken!))?.capabilities.has("decision"),
          !decisionAccessChanges,
        );
        if (decisionAccessChanges) assert.isUndefined(yield* registry.resolve(originalToken!));

        // Releasing the session (provider process gone) still revokes.
        yield* manager.close(providerSessionId);
        assert.isUndefined(yield* registry.resolve(currentToken!));
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1_000,
            mcpConfigs,
          }).pipe(Layer.provide(Layer.succeed(ExecutionHost.ExecutionHost, host))),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 revokes a rotated credential despite a stale record on another live session",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-stale-record");
        const s1 = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const s2 = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        // S1 (shared session) records credential C1 for the thread, then the
        // thread detaches; S1 stays alive with the stale record.
        yield* manager.open({ threadId, providerSessionId: s1, modelSelection, runtimePolicy });
        yield* manager.detach({ providerSessionId: s1, threadId });

        // The credential dies externally, so S2's attach must rotate to C2.
        yield* registry.revokeThread(threadId);
        yield* manager.open({ threadId, providerSessionId: s2, modelSelection, runtimePolicy });
        const rotated = yield* mcpSessions.read(threadId, modelSelection.instanceId);
        assert.isDefined(rotated);
        const rotatedToken = rotated?.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.isDefined(yield* registry.resolve(rotatedToken!));

        // Releasing S2 must revoke C2 even though S1 still carries a stale
        // record (of dead C1) for the same thread.
        yield* manager.close(s2);
        assert.isUndefined(
          yield* registry.resolve(rotatedToken!),
          "stale record on S1 must not veto revoking S2's rotated credential",
        );
        yield* manager.close(s1);
      });

      yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1_000, mcpConfigs })));
    }),
);

it.effect(
  "ProviderSessionManagerV2 protects a reused credential from a predecessor release during open",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const duringOpen = yield* Ref.make<Effect.Effect<void>>(Effect.void);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-open-race");
        const s1 = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const s2 = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({ threadId, providerSessionId: s1, modelSelection, runtimePolicy });
        const original = (yield* Ref.get(mcpConfigs)).at(-1);
        const originalToken = original?.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.isDefined(originalToken);
        yield* manager.detach({ providerSessionId: s1, threadId });

        // While S2's provider process is spawning (after prepare reused the
        // credential, before the entry is visible), the predecessor session
        // releases. Eager adapters (ACP, OpenCode) bake the credential into
        // the process during openSession, so the release must not revoke it;
        // rotating afterwards cannot repair those adapters.
        yield* Ref.set(duringOpen, manager.close(s1).pipe(Effect.orDie));
        yield* manager.open({ threadId, providerSessionId: s2, modelSelection, runtimePolicy });

        const slot = yield* mcpSessions.read(threadId, modelSelection.instanceId);
        assert.equal(
          slot?.providerSessionId,
          original?.providerSessionId,
          "the credential the adapter was configured with must remain current",
        );
        assert.equal(
          (yield* registry.resolve(originalToken!))?.thread.threadId,
          threadId,
          "the predecessor release must not revoke a credential reserved by an in-flight open",
        );
        yield* manager.close(s2);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1_000,
            mcpConfigs,
            beforeOpen: (input) =>
              input.providerSessionId === undefined
                ? Effect.void
                : Ref.get(duringOpen).pipe(
                    Effect.flatten,
                    Effect.tap(() => Ref.set(duringOpen, Effect.void)),
                  ),
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 terminal detach revokes the thread's MCP credential", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-terminal-detach");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      const issued = (yield* Ref.get(mcpConfigs)).at(-1);
      const token = issued?.authorizationHeader.replace(/^Bearer\s+/, "");
      assert.isDefined(yield* registry.resolve(token!));

      // Archive/delete detaches carry revokeMcpCredential: the token must die
      // with the thread even though the shared provider process lives on.
      yield* manager.detach({
        providerSessionId,
        threadId,
        detail: "Thread deleted.",
        revokeMcpCredential: true,
      });
      assert.isUndefined(yield* registry.resolve(token!));
      assert.isUndefined(yield* mcpSessions.read(threadId, modelSelection.instanceId));
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1_000, mcpConfigs })));
  }),
);

it.effect("evicts the least recently used idle process and preserves a pinned process", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const closed = yield* Deferred.make<void>();
    const pinnedId = ProviderSessionId.make("pinned");
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const open = Effect.fnUntraced(function* (providerSessionId: ProviderSessionId) {
        const threadId = ThreadId.make(`thread:${providerSessionId}`);
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId, now: yield* DateTime.now }),
          ],
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      });
      const recentlyUsed = ProviderSessionId.make("recently-used");
      const oldest = ProviderSessionId.make("oldest");
      const newest = ProviderSessionId.make("newest");
      yield* open(pinnedId);
      yield* TestClock.adjust("1 second");
      yield* open(recentlyUsed);
      yield* TestClock.adjust("1 second");
      yield* open(oldest);
      yield* TestClock.adjust("1 second");
      assert.isTrue(Option.isSome(yield* manager.get(recentlyUsed)));
      yield* open(newest);

      yield* Deferred.await(closed);
      assert.isTrue(Option.isNone(yield* manager.get(oldest)));
      assert.isTrue(Option.isSome(yield* manager.get(pinnedId)));
      assert.isTrue(Option.isSome(yield* manager.get(recentlyUsed)));
      assert.isTrue(Option.isSome(yield* manager.get(newest)));
      assert.equal((yield* Ref.get(state)).closeCount, 1);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          scopeClosed: closed,
          idleTimeoutMs: 60_000,
          maxIdleSessions: 2,
          hasPendingBackgroundWork: (sessionId) => Effect.succeed(sessionId === pinnedId),
        }),
      ),
    );
  }),
);

// Each Agent that resumes a native Thread prewarms under its own driver identity.
it.effect.each([CODEX_DRIVER, CLAUDE_DRIVER])(
  "coalesces %s prewarms without publication and refuses a paused Thread",
  (driver) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const entered = yield* Deferred.make<void>();
      const ready = yield* Deferred.make<void>();
      const warmedThreads = yield* Ref.make<readonly ThreadId[]>([]);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const prewarm = yield* SessionPrewarm.make();
        const seed = Effect.fnUntraced(function* (threadId: ThreadId, nativeThreadId: string) {
          const now = yield* DateTime.now;
          const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now });
          const providerSessionId = ProviderSessionId.make(`provider-session:${threadId}`);
          const providerThread = makeProviderThread({
            idAllocator,
            threadId,
            providerSessionId,
            now,
            nativeThreadId,
            driver,
          });
          yield* eventSink.write({
            events: [
              {
                ...created,
                payload: { ...created.payload, activeProviderThreadId: providerThread.id },
              },
              {
                id: yield* idAllocator.allocate.event({ threadId }),
                type: "provider-thread.updated",
                threadId,
                driver,
                providerInstanceId: modelSelection.instanceId,
                occurredAt: now,
                payload: providerThread,
              },
            ],
          });
          return { threadId, rootThreadId: threadId };
        });
        const active = yield* seed(ThreadId.make("thread:warm"), "native:warm");
        const paused = yield* seed(ThreadId.make("thread:paused"), "native:paused");
        yield* ExecutionPauseState.initialize([paused.threadId]);
        yield* prewarm(paused);
        assert.equal((yield* Ref.get(state)).openCount, 0);

        const first = yield* prewarm(active).pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        const second = yield* prewarm(active).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.succeed(ready, undefined);
        yield* Fiber.join(first);
        yield* Fiber.join(second);

        assert.deepEqual(yield* Ref.get(warmedThreads), [active.threadId]);
        assert.equal((yield* Ref.get(state)).openCount, 1);
        const projection = yield* projections.getThreadProjection(active.threadId);
        assert.isEmpty(projection.runs);
        assert.isEmpty(projection.turnItems);
        assert.isEmpty(projection.providerSessions);
        yield* manager.releasePrewarmed(active.rootThreadId);
        assert.equal((yield* Ref.get(state)).closeCount, 1);
        assert.isEmpty((yield* projections.getThreadProjection(active.threadId)).providerSessions);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            layerTest({
              state,
              driver,
              idleTimeoutMs: 60_000,
              prewarm: ({ threadId }) =>
                Ref.update(warmedThreads, (threads) => [...threads, threadId]).pipe(
                  Effect.andThen(Deferred.succeed(entered, undefined)),
                  Effect.andThen(Deferred.await(ready)),
                ),
            }),
            RuntimePolicy.layer,
            layerTestDatabase,
          ),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 releases idle sessions without sweeping all sessions", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = yield* idAllocator.allocate.project({
        fixtureName: "provider-session-manager-idle",
      });
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-idle",
        projectId,
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });

      const stopped = yield* watchSessionStop(threadId);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(stopped);

      const liveSession = yield* manager.get(providerSessionId);
      const runtimeState = yield* Ref.get(state);
      const projection = yield* projectionStore.getThreadProjection(threadId);

      assert.isTrue(Option.isNone(liveSession));
      assert.equal(runtimeState.openCount, 1);
      assert.equal(runtimeState.closeCount, 1);
      assert.equal(projection.providerSessions.at(-1)?.status, "stopped");
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
  }),
);

it.effect.each([
  { name: "at the first idle check", pinned: false, switchBack: false },
  {
    name: "at the first idle check after background work finishes",
    pinned: true,
    switchBack: false,
  },
  { name: "only if the chat has not switched back", pinned: false, switchBack: true },
])("releases a superseded dedicated session $name", ({ pinned, switchBack }) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const pendingWork = yield* Ref.make(pinned);
    const reportRoster =
      yield* Deferred.make<
        NonNullable<ProviderAdapter.ProviderAdapterV2OpenSessionInput["reportBackgroundTasks"]>
      >();
    const otherSelection = {
      instanceId: ProviderInstanceId.make("other-agent"),
      model: "other-model",
    } satisfies ModelSelection;
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const eventStore = yield* EventStore.EventStoreV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-superseded-session");
      const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const open = (selection: ModelSelection, providerSessionId: ProviderSessionId) =>
        manager.open({
          threadId,
          providerSessionId,
          modelSelection: selection,
          runtimePolicy,
        });
      const switchAgent = Effect.fnUntraced(function* (selection: ModelSelection) {
        const switchedAt = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "thread.provider-switched",
              threadId,
              providerInstanceId: selection.instanceId,
              occurredAt: switchedAt,
              payload: {
                ...created.payload,
                providerInstanceId: selection.instanceId,
                modelSelection: selection,
                updatedAt: switchedAt,
              },
            },
          ],
        });
      });
      const sessions = projectionStore
        .getThreadRecords(threadId, ["providerSessions"])
        .pipe(Effect.map((projection) => projection.providerSessions));

      yield* eventSink.write({ events: [created] });
      const original = yield* open(modelSelection, providerSessionId);
      const providerThread = makeProviderThread({ idAllocator, threadId, providerSessionId, now });
      yield* eventSink.write({
        events: [
          {
            id: yield* idAllocator.allocate.event({ threadId }),
            type: "provider-thread.updated",
            threadId,
            occurredAt: now,
            payload: {
              ...providerThread,
              ...(pinned ? { pendingBackgroundTasks: [{ taskId: "shell", kind: "command" }] } : {}),
            },
          },
        ],
      });
      yield* switchAgent(otherSelection);
      const other = yield* open(
        otherSelection,
        idAllocator.derive.providerSession({ providerInstanceId: otherSelection.instanceId }),
      );

      yield* TestClock.adjust(switchBack ? "20 minutes" : "29 minutes");
      assert.equal((yield* sessions).find(({ id }) => id === providerSessionId)?.status, "ready");
      if (switchBack) {
        yield* switchAgent(modelSelection);
        const reused = yield* open(modelSelection, providerSessionId);
        assert.equal(reused.nativeGeneration, original.nativeGeneration);
        yield* TestClock.adjust("30 minutes");
        assert.equal((yield* sessions).find(({ id }) => id === providerSessionId)?.status, "ready");
        assert.equal((yield* Ref.get(state)).openCount, 2);
        return;
      }

      const released = yield* eventSink
        .stream({
          threadId,
          afterSequence: yield* eventSink.latestSequence({ threadId }),
          eventType: "provider-session.detached",
        })
        .pipe(Stream.runHead, Effect.forkScoped);
      yield* TestClock.adjust("1 minute");
      if (pinned) {
        assert.equal((yield* sessions).find(({ id }) => id === providerSessionId)?.status, "ready");
        yield* TestClock.adjust("15 minutes");
        yield* Ref.set(pendingWork, false);
        const report = yield* Deferred.await(reportRoster);
        assert.isTrue(yield* report({ ...providerThread, pendingBackgroundTasks: [] }));
        // Completion is activity. The old pin check at minute 60 must not release it.
        yield* TestClock.adjust("29 minutes");
        assert.equal((yield* sessions).find(({ id }) => id === providerSessionId)?.status, "ready");
        yield* TestClock.adjust("1 minute");
      }

      yield* Fiber.join(released);
      assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
      assert.equal((yield* Ref.get(state)).closeCount, 1);
      const bound = yield* sessions;
      assert.isFalse(bound.some(({ id }) => id === providerSessionId));
      assert.equal(bound.find(({ id }) => id === other.providerSessionId)?.status, "ready");
      const events = yield* eventStore.read({ threadId }).pipe(Stream.runCollect);
      assert.isTrue(
        events.some(
          ({ event }) =>
            event.type === "provider-session.updated" &&
            event.payload.id === providerSessionId &&
            event.payload.status === "stopped",
        ),
      );
      assert.isTrue(
        events.some(
          ({ event }) =>
            event.type === "provider-session.detached" &&
            event.payload.providerSessionId === providerSessionId &&
            event.payload.reason === "agent_superseded",
        ),
      );
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 8 * 60 * 60 * 1000,
          capabilities: ExclusiveCapabilities,
          otherInstanceId: otherSelection.instanceId,
          hasPendingBackgroundWork: Ref.get(pendingWork),
          beforeOpen: ({ reportBackgroundTasks }) =>
            Deferred.succeed(reportRoster, reportBackgroundTasks!).pipe(Effect.asVoid),
        }),
      ),
    );
  }),
);

it.effect("ProviderSessionManagerV2 persists release when session scope close hangs", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-hung-close",
        projectId: yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-hung-close",
        }),
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });

      yield* TestClock.adjust("1 second");
      yield* Effect.yieldNow;
      assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));

      const stopped = yield* watchSessionStop(threadId);
      yield* TestClock.adjust("30 seconds");
      yield* Fiber.join(stopped);
      const projection = yield* projectionStore.getThreadProjection(threadId);
      assert.equal(projection.providerSessions.at(-1)?.status, "stopped");
      assert.equal((yield* Ref.get(state)).closeCount, 0);
    });

    yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 1000, hangSessionScopeClose: true })),
    );
  }),
);

it.effect("ProviderSessionManagerV2 defers idle release while background work is pending", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const pendingWork = yield* Ref.make(true);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-idle-pin",
        projectId: yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-idle-pin",
        }),
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });

      assert.deepEqual(
        yield* manager.busyThreads,
        new Map([[modelSelection.instanceId, new Set([threadId])]]),
      );
      assert.deepEqual(yield* manager.busyInstances, new Set([modelSelection.instanceId]));

      yield* TestClock.adjust("3 seconds");
      yield* Effect.yieldNow;
      assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
      assert.equal((yield* Ref.get(state)).closeCount, 0);

      yield* Ref.set(pendingWork, false);
      assert.equal((yield* manager.busyThreads).size, 0);
      yield* TestClock.adjust("1 second");
      yield* Effect.yieldNow;
      assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
      assert.equal((yield* Ref.get(state)).closeCount, 1);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1000,
          hasPendingBackgroundWork: Ref.get(pendingWork),
        }),
      ),
    );
  }),
);

it.effect("ProviderSessionManagerV2 releases pinned idle sessions once the pin cap expires", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-pin-cap",
        projectId: yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-pin-cap",
        }),
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });

      yield* TestClock.adjust("3 seconds");
      yield* Effect.yieldNow;
      assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));

      yield* TestClock.adjust("1 second");
      yield* Effect.yieldNow;
      assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
      assert.equal((yield* Ref.get(state)).closeCount, 1);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1000,
          maxIdlePinMs: 3000,
          hasPendingBackgroundWork: Effect.succeed(true),
        }),
      ),
    );
  }),
);

it.effect("ProviderSessionManagerV2 keeps pinned work that reports progress", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-pin-progress",
        projectId: yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-pin-progress",
        }),
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const adapterQueue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(adapterQueue);
      const nextUpdate = Effect.gen(function* () {
        const afterSequence = yield* eventSink.latestSequence({ threadId });
        return yield* eventSink
          .stream({ threadId, afterSequence, eventType: "provider-session.updated" })
          .pipe(Stream.runHead, Effect.forkScoped);
      });

      // A long workflow keeps reporting progress well past the pin cap.
      for (let tick = 0; tick < 12; tick += 1) {
        yield* TestClock.adjust("1500 millis");
        const recorded = yield* nextUpdate;
        yield* Queue.offer(adapterQueue!, {
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: runtime.providerSession,
        });
        yield* Fiber.join(recorded);
      }
      assert.equal((yield* Ref.get(state)).closeCount, 0);

      // Work that goes silent past the cap is still stopped.
      const stopped = yield* nextUpdate;
      for (let tick = 0; tick < 6; tick += 1) yield* TestClock.adjust("1 second");
      yield* Fiber.join(stopped);
      assert.equal((yield* Ref.get(state)).closeCount, 1);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1000,
          maxIdlePinMs: 3000,
          hasPendingBackgroundWork: Effect.succeed(true),
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 does not idle-release a session that turns busy during the pending-work check",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const firstCheck = yield* Ref.make(true);
      const checkEntered = yield* Deferred.make<void>();
      const checkGate = yield* Deferred.make<void>();
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-busy-during-check",
        });
        const threadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-busy-during-check",
          projectId,
        });
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const providerThread = makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
        });
        const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
        const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
        const rootNodeId = idAllocator.derive.rootNode({ runId });
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: CODEX_DRIVER,
          nativeTurnId: "native-turn-busy-during-check",
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* runtime.events.pipe(Stream.runDrain, Effect.forkScoped);
        const appThread = (yield* projectionStore.getThreadProjection(threadId)).thread;

        yield* TestClock.adjust("1 second");
        yield* Deferred.await(checkEntered);

        // The release fiber is parked inside the pending-work check, so the
        // idle decision it already made is stale once this turn marks the
        // session busy.
        const turnFiber = yield* runtime
          .startTurn({
            appThread,
            threadId,
            runId,
            runOrdinal: 1,
            providerTurnOrdinal: 1,
            attemptId,
            rootNodeId,
            providerThread,
            message: {
              createdBy: "user",
              creationSource: "web",
              messageId: yield* idAllocator.allocate.message({ threadId, ordinal: 1 }),
              text: "hello",
              attachments: [],
            },
            modelSelection,
            runtimePolicy,
          })
          .pipe(Effect.forkDetach);
        for (let i = 0; i < 10; i += 1) {
          yield* Effect.yieldNow;
        }
        yield* Deferred.succeed(checkGate, undefined);
        yield* Fiber.join(turnFiber);
        yield* Effect.yieldNow;

        assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
        assert.equal((yield* Ref.get(state)).closeCount, 0);

        const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(queue);
        yield* Queue.offer(queue!, {
          type: "turn.terminal",
          driver: CODEX_DRIVER,
          providerThreadId: providerThread.id,
          providerTurnId,
          runOrdinal: 1,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* TestClock.adjust("1 second");
        yield* Effect.yieldNow;
        assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1000,
            // Uninterruptible so the markBusy-triggered interrupt cannot land
            // inside the check, mirroring an adapter that masks interruption
            // while inspecting its own state.
            hasPendingBackgroundWork: Effect.uninterruptible(
              Effect.gen(function* () {
                if (yield* Ref.getAndSet(firstCheck, false)) {
                  yield* Deferred.succeed(checkEntered, undefined);
                  yield* Deferred.await(checkGate);
                }
                return false;
              }),
            ),
          }),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 does not apply a stale idle pin to a replacement session", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const firstCheck = yield* Ref.make(true);
    const checkEntered = yield* Deferred.make<void>();
    const checkGate = yield* Deferred.make<void>();
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-stale-pin",
        projectId: yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-stale-pin",
        }),
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });

      // Park the first idle fiber inside an uninterruptible pending-work probe.
      yield* TestClock.adjust("1 second");
      yield* Deferred.await(checkEntered);

      // close removes the map entry first, then waits to interrupt the idle
      // fiber (still uninterruptible). That window lets a replacement open
      // under the same providerSessionId before the stale probe finishes.
      const closeFiber = yield* manager.close(providerSessionId).pipe(Effect.forkDetach);
      for (let i = 0; i < 20; i += 1) {
        yield* Effect.yieldNow;
      }
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      assert.equal((yield* Ref.get(state)).openCount, 2);

      // Stale probe reports pending work against the old runtime; the pin
      // stamp must no-op on the replacement (runtime / generation mismatch).
      yield* Deferred.succeed(checkGate, undefined);
      yield* Fiber.join(closeFiber);
      for (let i = 0; i < 10; i += 1) {
        yield* Effect.yieldNow;
      }

      assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
      assert.equal((yield* Ref.get(state)).closeCount, 1);

      // Replacement has no pending background work. After one idle window it
      // must release. A stale pin stamp would have deferred release until
      // maxIdlePinMs.
      yield* TestClock.adjust("1 second");
      yield* Effect.yieldNow;
      assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
      assert.equal((yield* Ref.get(state)).closeCount, 2);
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1000,
          maxIdlePinMs: 60_000,
          hasPendingBackgroundWork: Effect.uninterruptible(
            Effect.gen(function* () {
              if (yield* Ref.getAndSet(firstCheck, false)) {
                yield* Deferred.succeed(checkEntered, undefined);
                yield* Deferred.await(checkGate);
                return true;
              }
              return false;
            }),
          ),
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 keeps active sessions alive until the provider turn terminates",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-active",
        });
        const threadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-active",
          projectId,
        });
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const providerThread = makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
        });
        const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
        const attemptId = idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 });
        const rootNodeId = idAllocator.derive.rootNode({ runId });
        const providerTurnId = idAllocator.derive.providerTurn({
          driver: CODEX_DRIVER,
          nativeTurnId: "native-turn",
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* runtime.events.pipe(Stream.runDrain, Effect.forkScoped);
        const appThread = (yield* projectionStore.getThreadProjection(threadId)).thread;
        yield* runtime.startTurn({
          appThread,
          threadId,
          runId,
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId,
          rootNodeId,
          providerThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: yield* idAllocator.allocate.message({ threadId, ordinal: 1 }),
            text: "hello",
            attachments: [],
          },
          modelSelection,
          runtimePolicy,
        });

        yield* TestClock.adjust("2 seconds");
        yield* Effect.yieldNow;
        assert.equal((yield* Ref.get(state)).closeCount, 0);

        const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(queue);
        const stopped = yield* watchSessionStop(threadId);
        yield* Queue.offer(queue!, {
          type: "turn.terminal",
          driver: CODEX_DRIVER,
          providerThreadId: providerThread.id,
          providerTurnId,
          runOrdinal: 1,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* TestClock.adjust("1 second");
        yield* Fiber.join(stopped);

        const liveSession = yield* manager.get(providerSessionId);
        const projection = yield* projectionStore.getThreadProjection(threadId);
        assert.isTrue(Option.isNone(liveSession));
        assert.equal((yield* Ref.get(state)).closeCount, 1);
        assert.equal(projection.providerSessions.at(-1)?.status, "stopped");
      });

      yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
    }),
);

it.effect("ProviderSessionManagerV2 uses the same release path for runtime failures", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = yield* idAllocator.allocate.project({
        fixtureName: "provider-session-manager-runtime-error",
      });
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-runtime-error",
        projectId,
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* manager.release({
        providerSessionId,
        reason: "runtime_error",
        detail: "process exited",
      });

      const liveSession = yield* manager.get(providerSessionId);
      const runtimeState = yield* Ref.get(state);
      const projection = yield* projectionStore.getThreadProjection(threadId);

      assert.isTrue(Option.isNone(liveSession));
      assert.equal(runtimeState.closeCount, 1);
      assert.equal(projection.providerSessions.at(-1)?.status, "error");
      assert.equal(projection.providerSessions.at(-1)?.lastError, "process exited");
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
  }),
);

it.effect("ProviderSessionManagerV2 releases sessions when provider event streams fail", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = yield* idAllocator.allocate.project({
        fixtureName: "provider-session-manager-stream-error",
      });
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-stream-error",
        projectId,
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* runtime.events.pipe(Stream.runDrain, Effect.ignore, Effect.forkScoped);
      yield* eventSink
        .stream({ threadId, afterSequence: 0, eventType: "provider-session.updated" })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "provider-session.updated" && event.payload.status === "error",
          ),
          Stream.runHead,
        );

      const liveSession = yield* manager.get(providerSessionId);
      const runtimeState = yield* Ref.get(state);
      const projection = yield* projectionStore.getThreadProjection(threadId);

      assert.isTrue(Option.isNone(liveSession));
      assert.equal(runtimeState.closeCount, 1);
      assert.equal(projection.providerSessions.at(-1)?.status, "error");
    });

    yield* effect.pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 1000,
          failEventStream: true,
        }),
      ),
    );
  }),
);

it.effect("ProviderSessionManagerV2 marks pending runtime requests non-live on release", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = yield* idAllocator.allocate.project({
        fixtureName: "provider-session-manager-request-expire",
      });
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-request-expire",
        projectId,
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const providerThread = makeProviderThread({
        idAllocator,
        threadId,
        providerSessionId,
        now,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const pendingRequest = yield* makePendingRuntimeRequestEvents({
        idAllocator,
        threadId,
        providerSessionId,
        providerThread,
        now,
      });
      yield* eventSink.write({ events: pendingRequest.events });
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* manager.release({
        providerSessionId,
        reason: "runtime_error",
        detail: "process exited",
      });

      const projection = yield* projectionStore.getThreadProjection(threadId);
      const request = projection.runtimeRequests.at(-1);
      const requestNode = projection.nodes.find((node) => node.id === request?.nodeId);
      const requestTurnItem = projection.turnItems.find(
        (item) => item.type === "approval_request" && item.requestId === request?.id,
      );

      assert.equal(request?.status, "expired");
      assert.equal(request?.responseCapability.type, "not_resumable");
      assert.equal(requestNode?.status, "failed");
      assert.equal(requestTurnItem?.status, "failed");
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
  }),
);
it.effect("ProviderSessionManagerV2 retries release records that failed to persist", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const flaky: FlakyReleaseWrites = {
      failing: yield* Ref.make<"none" | "session" | "session-and-requests">("session"),
      failures: yield* Queue.unbounded<void>(),
    };
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-release-retry");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const providerThread = makeProviderThread({ idAllocator, threadId, providerSessionId, now });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const pendingRequest = yield* makePendingRuntimeRequestEvents({
        idAllocator,
        threadId,
        providerSessionId,
        providerThread,
        now,
      });
      yield* eventSink.write({ events: pendingRequest.events });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });

      assert.isTrue(Exit.isFailure(yield* Effect.exit(manager.close(providerSessionId))));
      yield* Queue.take(flaky.failures);
      // The failed session write does not keep the approval answerable.
      const afterClose = yield* projectionStore.getThreadProjection(threadId);
      assert.equal(afterClose.runtimeRequests.at(-1)?.responseCapability.type, "not_resumable");
      assert.equal(afterClose.providerSessions.at(-1)?.status, "ready");

      // The first retry fails as well, and the retries continue.
      yield* TestClock.adjust("1 second");
      yield* Queue.take(flaky.failures);
      yield* Ref.set(flaky.failing, "none");
      const stopped = yield* watchSessionStop(threadId);
      // The next retry starts its timer once the failed write has rolled back.
      yield* TestClock.adjust("1 second").pipe(
        Effect.andThen(Effect.yieldNow),
        Effect.repeat({ until: () => stopped.pollUnsafe() !== undefined }),
      );
      yield* Fiber.join(stopped);

      const afterRetry = yield* projectionStore.getThreadProjection(threadId);
      assert.equal(afterRetry.providerSessions.at(-1)?.status, "stopped");
    });

    yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, flakyReleaseWrites: flaky })),
    );
  }),
);

it.effect("ProviderSessionManagerV2 release retries leave a replacement session alone", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const flaky: FlakyReleaseWrites = {
      failing: yield* Ref.make<"none" | "session" | "session-and-requests">("none"),
      failures: yield* Queue.unbounded<void>(),
    };
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread-provider-session-manager-release-replacement");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const writePendingRequest = Effect.gen(function* () {
        const now = yield* DateTime.now;
        const request = yield* makePendingRuntimeRequestEvents({
          idAllocator,
          threadId,
          providerSessionId,
          providerThread: makeProviderThread({ idAllocator, threadId, providerSessionId, now }),
          now,
        });
        yield* eventSink.write({ events: request.events });
        return request.requestId;
      });
      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId, now: yield* DateTime.now }),
        ],
      });
      const oldRequestId = yield* writePendingRequest;
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      yield* Ref.set(flaky.failing, "session-and-requests");
      assert.isTrue(Exit.isFailure(yield* Effect.exit(manager.close(providerSessionId))));
      yield* Queue.take(flaky.failures);
      yield* Queue.take(flaky.failures);
      yield* Ref.set(flaky.failing, "none");

      // A replacement opens with the same id before the retry runs.
      yield* TestClock.adjust("500 millis");
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      const newRequestId = yield* writePendingRequest;
      const replacementStatus = (yield* projectionStore.getThreadProjection(
        threadId,
      )).providerSessions.at(-1)?.status;
      const settled = yield* eventSink
        .stream({
          threadId,
          afterSequence: yield* eventSink.latestSequence({ threadId }),
          eventType: "runtime-request.updated",
        })
        .pipe(Stream.runHead, Effect.forkScoped);
      yield* TestClock.adjust("500 millis");
      yield* Fiber.join(settled);

      const projection = yield* projectionStore.getThreadProjection(threadId);
      const request = (id: typeof oldRequestId) =>
        projection.runtimeRequests.find((candidate) => candidate.id === id);
      assert.equal(request(oldRequestId)?.responseCapability.type, "not_resumable");
      assert.equal(request(newRequestId)?.responseCapability.type, "live");
      assert.equal(projection.providerSessions.at(-1)?.status, replacementStatus);
    });

    yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, flakyReleaseWrites: flaky })),
    );
  }),
);

it.effect("ProviderSessionManagerV2 keeps each failed release's cleanup", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const flaky: FlakyReleaseWrites = {
      failing: yield* Ref.make<"none" | "session" | "session-and-requests">("none"),
      failures: yield* Queue.unbounded<void>(),
    };
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const firstThreadId = ThreadId.make("thread-provider-session-manager-release-each-a");
      const secondThreadId = ThreadId.make("thread-provider-session-manager-release-each-b");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: firstThreadId,
      });
      yield* eventSink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
          yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
        ],
      });
      const secondThreadRequest = yield* makePendingRuntimeRequestEvents({
        idAllocator,
        threadId: secondThreadId,
        providerSessionId,
        providerThread: makeProviderThread({
          idAllocator,
          threadId: secondThreadId,
          providerSessionId,
          now,
        }),
        now,
      });
      yield* eventSink.write({ events: secondThreadRequest.events });
      const failRelease = (failedWrites: number) =>
        Effect.gen(function* () {
          yield* Ref.set(flaky.failing, "session-and-requests");
          assert.isTrue(Exit.isFailure(yield* Effect.exit(manager.close(providerSessionId))));
          yield* Effect.repeat(Queue.take(flaky.failures), { times: failedWrites - 1 });
          yield* Ref.set(flaky.failing, "none");
        });

      // The first session serves both threads. Its replacement serves one.
      yield* manager.open({
        threadId: firstThreadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* manager.open({
        threadId: secondThreadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      // Both the session write and the second thread's request write fail.
      yield* failRelease(2);
      yield* TestClock.adjust("500 millis");
      yield* manager.open({
        threadId: firstThreadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      // Only the session write fails: the first thread has no requests.
      yield* failRelease(1);

      const settled = yield* eventSink
        .stream({
          threadId: secondThreadId,
          afterSequence: yield* eventSink.latestSequence({ threadId: secondThreadId }),
          eventType: "runtime-request.updated",
        })
        .pipe(Stream.runHead, Effect.forkScoped);
      yield* TestClock.adjust("500 millis");
      yield* Fiber.join(settled);

      const projection = yield* projectionStore.getThreadProjection(secondThreadId);
      assert.equal(projection.runtimeRequests.at(-1)?.responseCapability.type, "not_resumable");
    });

    yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, flakyReleaseWrites: flaky })),
    );
  }),
);

it.effect("ProviderSessionManagerV2 settles a request the event pump persists during release", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const flaky: FlakyReleaseWrites = {
      failing: yield* Ref.make<"none" | "session" | "session-and-requests">("none"),
      failures: yield* Queue.unbounded<void>(),
      pauseRequestWrites: {
        paused: yield* Deferred.make<void>(),
        resume: yield* Deferred.make<void>(),
      },
    };
    const pause = flaky.pauseRequestWrites!;
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-release-pump");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      // The runtime creates the request a moment after the release starts.
      const createdAt = DateTime.add(now, { seconds: 1 });
      const pendingRequest = yield* makePendingRuntimeRequestEvents({
        idAllocator,
        threadId,
        providerSessionId,
        providerThread: makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now: createdAt,
        }),
        now: createdAt,
      });
      const adapterEvents = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(adapterEvents);
      yield* Queue.offerAll(adapterEvents!, pendingRequest.providerEvents);
      // The event pump holds the request permit while it persists the request.
      yield* Deferred.await(pause.paused);
      const closed = yield* manager
        .close(providerSessionId)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* TestClock.adjust("1 second");
      yield* Deferred.succeed(pause.resume, undefined);
      yield* Fiber.join(closed);

      const projection = yield* projectionStore.getThreadProjection(threadId);
      const request = projection.runtimeRequests.find(
        (candidate) => candidate.id === pendingRequest.requestId,
      );
      assert.equal(request?.responseCapability.type, "not_resumable");
    });

    yield* effect.pipe(
      Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, flakyReleaseWrites: flaky })),
    );
  }),
);

it.effect("ProviderSessionManagerV2 terminalizes a pending input transcript item on release", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = yield* idAllocator.allocate.project({
        fixtureName: "provider-session-manager-request-expire",
      });
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-request-expire",
        projectId,
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const providerThread = makeProviderThread({
        idAllocator,
        threadId,
        providerSessionId,
        now,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const pendingRequest = yield* makePendingRuntimeRequestEvents({
        idAllocator,
        threadId,
        providerSessionId,
        providerThread,
        now,
      });
      yield* eventSink.write({
        events: pendingRequest.events.map((event) =>
          event.type === "turn-item.updated"
            ? { ...event, payload: { ...event.payload, type: "user_input_request", questions: [] } }
            : event,
        ),
      });
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      yield* manager.release({
        providerSessionId,
        reason: "runtime_error",
        detail: "process exited",
      });

      const projection = yield* projectionStore.getThreadProjection(threadId);
      const request = projection.runtimeRequests.at(-1);
      const requestNode = projection.nodes.find((node) => node.id === request?.nodeId);
      const requestTurnItem = projection.turnItems.find(
        (item) => item.type === "user_input_request" && item.requestId === request?.id,
      );

      assert.equal(request?.status, "expired");
      assert.equal(request?.responseCapability.type, "not_resumable");
      assert.equal(requestNode?.status, "failed");
      assert.equal(requestTurnItem?.status, "failed");
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
  }),
);

it.effect("ProviderSessionManagerV2 persists Session information questions without a Run", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = yield* idAllocator.allocate.project({
        fixtureName: "provider-session-manager-session-request",
      });
      const threadId = yield* idAllocator.allocate.thread({
        fixtureName: "provider-session-manager-session-request",
        projectId,
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const providerThread = makeProviderThread({
        idAllocator,
        threadId,
        providerSessionId,
        now,
      });

      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const pendingRequest = yield* makePendingRuntimeRequestEvents({
        idAllocator,
        threadId,
        providerSessionId,
        providerThread,
        now,
      });
      const afterSequence = yield* eventSink.latestSequence({ threadId });
      const persistedFiber = yield* eventSink.stream({ threadId, afterSequence }).pipe(
        Stream.filter(
          (stored) =>
            stored.event.type === "runtime-request.updated" ||
            stored.event.type === "node.updated" ||
            stored.event.type === "turn-item.updated",
        ),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkScoped,
      );
      const adapterEvents = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
      assert.isDefined(adapterEvents);
      const questionEvents = pendingRequest.providerEvents.map((event) => {
        if (event.type === "runtime_request.updated") {
          return {
            ...event,
            runtimeRequest: { ...event.runtimeRequest, kind: "user_input" as const },
          };
        }
        if (event.type === "node.updated") {
          return {
            ...event,
            node: { ...event.node, kind: "user_input_request" as const, providerThreadId: null },
          };
        }
        return {
          ...event,
          turnItem: {
            ...event.turnItem,
            providerThreadId: null,
            type: "user_input_request" as const,
            questions: [
              {
                id: "destination",
                header: "Destination",
                question: "Where should the background task save its result?",
                options: [],
              },
            ],
          },
        };
      });
      yield* Queue.offerAll(adapterEvents!, questionEvents);
      const persisted = Array.from(yield* Fiber.join(persistedFiber));

      assert.sameMembers(
        persisted.map((stored) => stored.event.type),
        ["runtime-request.updated", "node.updated", "turn-item.updated"],
      );
      const projection = yield* projectionStore.getThreadProjection(threadId);
      const request = projection.runtimeRequests.find(
        (candidate) => candidate.id === pendingRequest.requestId,
      );
      const node = projection.nodes.find((candidate) => candidate.id === pendingRequest.nodeId);
      const turnItem = projection.turnItems.find(
        (candidate) =>
          candidate.type === "user_input_request" &&
          candidate.requestId === pendingRequest.requestId,
      );
      assert.equal(request?.status, "pending");
      assert.equal(request?.kind, "user_input");
      assert.equal(request?.providerTurnId, null);
      assert.equal(node?.runId, null);
      assert.equal(node?.status, "waiting");
      assert.equal(node?.providerThreadId, null);
      assert.equal(turnItem?.runId, null);
      assert.equal(turnItem?.status, "waiting");
    });

    yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
  }),
);

it.effect(
  "ProviderSessionManagerV2 preserves item identity during eager native session activation",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-request-expire",
        });
        const threadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-request-expire",
          projectId,
        });
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const providerThread = makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* eventSink.write({
          events: (yield* makePendingRuntimeRequestEvents({
            idAllocator,
            threadId,
            providerSessionId,
            providerThread,
            now,
          })).events,
        });
        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
          initialNativeThreadId: "native-import",
          initialProviderItemIdentityVersion: 2,
        });
        yield* manager.release({
          providerSessionId,
          reason: "runtime_error",
          detail: "process exited",
        });

        const projection = yield* projectionStore.getThreadProjection(threadId);
        const request = projection.runtimeRequests.at(-1);
        const requestNode = projection.nodes.find((node) => node.id === request?.nodeId);
        const requestTurnItem = projection.turnItems.find(
          (item) => item.type === "approval_request" && item.requestId === request?.id,
        );

        assert.equal(request?.status, "expired");
        assert.equal(request?.responseCapability.type, "not_resumable");
        assert.equal(requestNode?.status, "failed");
        assert.equal(requestTurnItem?.status, "failed");
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1000,
            beforeOpen: (input) =>
              Effect.sync(() => assert.equal(input.initialProviderItemIdentityVersion, 2)),
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 keeps a multi-thread session alive until all turns finish",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-multi-thread-active",
        });
        const firstThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-multi-thread-active-a",
          projectId,
        });
        const secondThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-multi-thread-active-b",
          projectId,
        });
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId: firstThreadId,
        });
        // Each thread has its own native thread on the shared session.
        const firstProviderThread = makeProviderThread({
          idAllocator,
          threadId: firstThreadId,
          providerSessionId,
          now,
          nativeThreadId: "native-thread-a",
        });
        const secondProviderThread = makeProviderThread({
          idAllocator,
          threadId: secondThreadId,
          providerSessionId,
          now,
          nativeThreadId: "native-thread-b",
        });
        const firstRunId = idAllocator.derive.run({ threadId: firstThreadId, ordinal: 1 });
        const secondRunId = idAllocator.derive.run({ threadId: secondThreadId, ordinal: 1 });
        const firstProviderTurnId = idAllocator.derive.providerTurn({
          driver: CODEX_DRIVER,
          nativeTurnId: "native-turn-a",
        });
        const secondProviderTurnId = idAllocator.derive.providerTurn({
          driver: CODEX_DRIVER,
          nativeTurnId: "native-turn-b",
        });

        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
          ],
        });
        const runtime = yield* manager.open({
          threadId: firstThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* manager.open({
          threadId: secondThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* runtime.events.pipe(Stream.runDrain, Effect.forkScoped);
        const firstAppThread = (yield* projectionStore.getThreadProjection(firstThreadId)).thread;
        const secondAppThread = (yield* projectionStore.getThreadProjection(secondThreadId)).thread;
        yield* runtime.startTurn({
          appThread: firstAppThread,
          threadId: firstThreadId,
          runId: firstRunId,
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: idAllocator.derive.runAttempt({ runId: firstRunId, attemptOrdinal: 1 }),
          rootNodeId: idAllocator.derive.rootNode({ runId: firstRunId }),
          providerThread: firstProviderThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: yield* idAllocator.allocate.message({ threadId: firstThreadId, ordinal: 1 }),
            text: "first",
            attachments: [],
          },
          modelSelection,
          runtimePolicy,
        });
        yield* runtime.startTurn({
          appThread: secondAppThread,
          threadId: secondThreadId,
          runId: secondRunId,
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: idAllocator.derive.runAttempt({ runId: secondRunId, attemptOrdinal: 1 }),
          rootNodeId: idAllocator.derive.rootNode({ runId: secondRunId }),
          providerThread: secondProviderThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: yield* idAllocator.allocate.message({
              threadId: secondThreadId,
              ordinal: 1,
            }),
            text: "second",
            attachments: [],
          },
          modelSelection,
          runtimePolicy,
        });

        const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(queue);
        yield* Queue.offer(queue!, {
          type: "turn.terminal",
          driver: CODEX_DRIVER,
          providerThreadId: firstProviderThread.id,
          providerTurnId: firstProviderTurnId,
          runOrdinal: 1,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* TestClock.adjust("2 seconds");
        yield* Effect.yieldNow;
        assert.equal((yield* Ref.get(state)).closeCount, 0);

        yield* Queue.offer(queue!, {
          type: "turn.terminal",
          driver: CODEX_DRIVER,
          providerThreadId: secondProviderThread.id,
          providerTurnId: secondProviderTurnId,
          runOrdinal: 1,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* TestClock.adjust("1 second");
        yield* Effect.yieldNow;
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      });

      yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
    }),
);

it.effect(
  "ProviderSessionManagerV2 opens one shared runtime, broadcasts events, and detaches threads independently",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-shared-runtime",
        });
        const firstThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-shared-runtime-a",
          projectId,
        });
        const secondThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-shared-runtime-b",
          projectId,
        });
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });

        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
          ],
        });
        const firstProviderThread = makeProviderThread({
          idAllocator,
          threadId: firstThreadId,
          providerSessionId,
          now,
        });
        const secondProviderThread = makeProviderThread({
          idAllocator,
          threadId: secondThreadId,
          providerSessionId,
          now,
          nativeThreadId: "native-thread-b",
        });
        const firstRunId = idAllocator.derive.run({ threadId: firstThreadId, ordinal: 1 });
        yield* eventSink.write({
          events: [
            {
              id: yield* idAllocator.allocate.event({ threadId: firstThreadId }),
              type: "provider-thread.updated",
              threadId: firstThreadId,
              driver: CODEX_DRIVER,
              occurredAt: now,
              payload: firstProviderThread,
            },
            {
              id: yield* idAllocator.allocate.event({ threadId: firstThreadId }),
              type: "provider-turn.updated",
              threadId: firstThreadId,
              runId: firstRunId,
              driver: CODEX_DRIVER,
              occurredAt: now,
              payload: {
                id: idAllocator.derive.providerTurn({
                  driver: CODEX_DRIVER,
                  nativeTurnId: "native-turn-shared-runtime-a",
                }),
                providerThreadId: firstProviderThread.id,
                nodeId: idAllocator.derive.rootNode({ runId: firstRunId }),
                runAttemptId: null,
                nativeTurnRef: null,
                ordinal: 1,
                status: "running",
                startedAt: now,
                completedAt: null,
              },
            },
          ],
        });
        const firstRuntime = yield* manager.open({
          threadId: firstThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const secondRuntime = yield* manager.open({
          threadId: secondThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        assert.equal(firstRuntime.nativeGeneration, secondRuntime.nativeGeneration);
        assert.equal((yield* Ref.get(state)).openCount, 1);
        const resumeSecondThread = secondRuntime.resumeThread({
          providerThread: secondProviderThread,
          threadId: secondThreadId,
          modelSelection,
          runtimePolicy,
        });
        yield* resumeSecondThread;
        yield* resumeSecondThread;
        assert.equal((yield* Ref.get(state)).resumeCount, 1);
        yield* secondRuntime.resumeThread({
          providerThread: secondProviderThread,
          threadId: secondThreadId,
          modelSelection: { ...modelSelection, model: "gpt-5.4-mini" },
          runtimePolicy,
        });
        assert.equal((yield* Ref.get(state)).resumeCount, 2);
        yield* resumeSecondThread;
        assert.equal((yield* Ref.get(state)).resumeCount, 3);
        const subscribe = firstRuntime.subscribeEvents;
        assert.isDefined(subscribe);
        if (subscribe === undefined) return;
        const firstSubscription = yield* subscribe(firstThreadId);
        const secondSubscription = yield* subscribe(secondThreadId);
        const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.isDefined(queue);
        yield* Queue.offer(queue!, {
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: firstRuntime.providerSession,
        });
        const received = yield* Effect.all([
          firstSubscription.events.pipe(Stream.runHead),
          secondSubscription.events.pipe(Stream.runHead),
        ]);
        assert.isTrue(received.every(Option.isSome));
        assert.isTrue(
          received.every(
            (event) => Option.isSome(event) && event.value.type === "provider_session.updated",
          ),
        );

        yield* manager.detach({ providerSessionId, threadId: secondThreadId });
        yield* manager.open({
          threadId: secondThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        yield* resumeSecondThread;
        assert.equal((yield* Ref.get(state)).resumeCount, 4);

        // The physical owner retains the resumed source even before its metadata is persisted.
        assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, ["native-thread-b"]);

        yield* manager.detach({ providerSessionId, threadId: firstThreadId });
        assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
        assert.equal((yield* Ref.get(state)).closeCount, 0);
        assert.equal((yield* Ref.get(state)).interruptCount, 1);
        // The runtime stays up for the second thread; the first thread's
        // native state is unloaded after its turn is interrupted.
        assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, [
          "native-thread-b",
          "native-thread",
        ]);

        yield* manager.detach({ providerSessionId, threadId: secondThreadId });
        yield* TestClock.adjust("1 second");
        yield* Effect.yieldNow;
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      });

      yield* effect.pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 1000 })));
    }),
);

it.effect(
  "ProviderSessionManagerV2 re-attaching a thread waits for its in-flight unload, then reloads it",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const unloadStarted = yield* Deferred.make<void>();
      const releaseUnload = yield* Deferred.make<void>();
      // Resumes the provider had served when the unload actually reached it.
      let resumesBeforeUnload: number | undefined;
      // The unload parks after detach removed the attachment, leaving the
      // window in which the same thread's next turn re-attaches it.
      const beforeUnload = Effect.gen(function* () {
        yield* Deferred.succeed(unloadStarted, undefined);
        yield* Deferred.await(releaseUnload);
        resumesBeforeUnload = (yield* Ref.get(state)).resumeCount;
      });
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-unload-race",
        });
        const threadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-unload-race-a",
          projectId,
        });
        const otherThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-unload-race-b",
          projectId,
        });
        const providerSessionId = idAllocator.derive.providerSession({
          providerInstanceId: modelSelection.instanceId,
        });
        const providerThread = makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: otherThreadId, now }),
            {
              id: yield* idAllocator.allocate.event({ threadId }),
              type: "provider-thread.updated",
              threadId,
              driver: CODEX_DRIVER,
              occurredAt: now,
              payload: providerThread,
            },
          ],
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        // A second thread keeps the shared runtime up after the detach.
        yield* manager.open({
          threadId: otherThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        // Resuming re-attaches the thread to the shared runtime.
        const resume = runtime.resumeThread({
          providerThread,
          threadId,
          modelSelection,
          runtimePolicy,
        });
        yield* resume;

        const detach = yield* manager
          .detach({ providerSessionId, threadId })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(unloadStarted);
        // The same thread's next turn re-attaches while the unload is parked.
        // Give it room to run: unfixed, it reaches the provider's resume
        // here; serialized, it waits for the unload.
        const reattach = yield* resume.pipe(Effect.forkScoped);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Deferred.succeed(releaseUnload, undefined);
        yield* Fiber.join(detach);
        yield* Fiber.join(reattach);

        // The unload reached the provider before the re-attached resume, so
        // that resume reloads the thread instead of being torn down after it.
        assert.equal(resumesBeforeUnload, 1);
        assert.equal((yield* Ref.get(state)).resumeCount, 2);
        assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, ["native-thread"]);
        assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
      });

      yield* effect.pipe(
        Effect.provide(layerTest({ state, idleTimeoutMs: 1000, beforeUnload })),
        Effect.scoped,
      );
    }),
);

function runIdleThreadUnloadScenario(
  name: string,
  scenario: (input: {
    readonly state: Ref.Ref<TestProviderRuntimeState>;
    readonly manager: ProviderSessionManager.ProviderSessionManagerV2Shape;
    readonly providerSessionId: ProviderSessionId;
    readonly threadA: ThreadId;
    /** Attaches one more chat to the shared runtime. */
    readonly openThread: (suffix: string) => Effect.Effect<ThreadId>;
    /** Starts run `ordinal` on a thread and returns once the provider accepted it. */
    readonly startTurn: (threadId: ThreadId, ordinal: number) => Effect.Effect<void>;
    /** Ends run `ordinal` on a thread and waits for the session to process it. */
    readonly endTurn: (threadId: ThreadId, ordinal: number) => Effect.Effect<void>;
    /** Reaches the provider when the thread is not loaded with this model. */
    readonly resume: (threadId: ThreadId, model?: string) => Effect.Effect<void>;
  }) => Effect.Effect<void, ProviderSessionManager.ProviderSessionManagerV2Error>,
  options: Pick<
    Parameters<typeof layerTest>[0],
    | "hasPendingBackgroundWorkForThread"
    | "idleThreadTimeoutMs"
    | "maxIdleThreads"
    | "resumeThread"
    | "startTurn"
  > = {},
) {
  return Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const providerSessionId = idAllocator.derive.providerSession({
        providerInstanceId: modelSelection.instanceId,
      });
      const attach = (suffix: string) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make(`thread-provider-session-manager-${name}-${suffix}`);
          yield* eventSink.write({
            events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
          });
          const runtime = yield* manager.open({
            threadId,
            providerSessionId,
            modelSelection,
            runtimePolicy,
          });
          return { threadId, runtime };
        }).pipe(Effect.orDie);
      const { threadId: threadA, runtime } = yield* attach("a");
      const { threadId: threadB } = yield* attach("b");
      const openThread = (suffix: string) =>
        attach(suffix).pipe(Effect.map(({ threadId }) => threadId));
      const providerThreadOf = (threadId: ThreadId) =>
        makeProviderThread({
          idAllocator,
          threadId,
          providerSessionId,
          now,
          nativeThreadId: `native-${threadId}`,
        });
      const resume = (threadId: ThreadId, model = modelSelection.model) =>
        runtime
          .resumeThread({
            providerThread: providerThreadOf(threadId),
            threadId,
            modelSelection: { ...modelSelection, model },
            runtimePolicy,
          })
          .pipe(Effect.asVoid, Effect.orDie);
      const startTurn = (threadId: ThreadId, ordinal: number) =>
        Effect.gen(function* () {
          yield* resume(threadId);
          const runId = idAllocator.derive.run({ threadId, ordinal });
          yield* runtime.startTurn({
            appThread: (yield* projectionStore.getThreadProjection(threadId)).thread,
            threadId,
            runId,
            runOrdinal: ordinal,
            providerTurnOrdinal: ordinal,
            attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
            rootNodeId: idAllocator.derive.rootNode({ runId }),
            providerThread: providerThreadOf(threadId),
            message: {
              createdBy: "user",
              creationSource: "web",
              messageId: yield* idAllocator.allocate.message({ threadId, ordinal }),
              text: "turn",
              attachments: [],
            },
            modelSelection,
            runtimePolicy,
          });
        }).pipe(Effect.orDie);
      const subscribe = runtime.subscribeEvents;
      assert.isDefined(subscribe);
      const endTurn = (threadId: ThreadId, ordinal: number) =>
        Effect.scoped(
          Effect.gen(function* () {
            // The pump hands an event to subscribers only after the session
            // has processed it, so receiving it is the receipt.
            const subscription = yield* Effect.acquireRelease(
              subscribe!(threadId),
              (sub) => sub.close,
            );
            const received = yield* subscription.events.pipe(
              Stream.filter((event) => event.type === "turn.terminal"),
              Stream.runHead,
              Effect.forkScoped,
            );
            const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
            assert.isDefined(queue);
            yield* Queue.offer(queue!, {
              type: "turn.terminal",
              driver: CODEX_DRIVER,
              providerThreadId: providerThreadOf(threadId).id,
              providerTurnId: idAllocator.derive.providerTurn({
                driver: CODEX_DRIVER,
                nativeTurnId: `native-turn-${threadId}-${ordinal}`,
              }),
              runOrdinal: ordinal,
              status: "completed",
              failure: null,
              threadDisposition: "reusable",
            });
            yield* Fiber.join(received);
          }),
        ).pipe(Effect.orDie);

      // B's running turn keeps the shared runtime itself busy throughout.
      yield* startTurn(threadB, 1);
      yield* scenario({
        state,
        manager,
        providerSessionId,
        threadA,
        openThread,
        startTurn,
        endTurn,
        resume,
      });
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          idleThreadTimeoutMs: 1000,
          ...options,
        }),
      ),
    );
  });
}

it.effect(
  "ProviderSessionManagerV2 unloads a shared-runtime thread left idle, and reloads it on its next turn",
  () =>
    runIdleThreadUnloadScenario(
      "idle-unload",
      ({ state, manager, providerSessionId, threadA, startTurn, endTurn, resume }) =>
        Effect.gen(function* () {
          yield* startTurn(threadA, 1);
          assert.equal((yield* Ref.get(state)).resumeCount, 2);
          yield* endTurn(threadA, 1);

          // A follow-up before the timeout keeps the thread loaded.
          yield* TestClock.adjust("500 millis");
          yield* startTurn(threadA, 2);
          yield* TestClock.adjust("1 second");
          assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, []);

          // Idle for the full timeout after its last turn, A is unloaded while
          // the runtime stays up for B.
          yield* endTurn(threadA, 2);
          yield* TestClock.adjust("1 second");
          assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, [`native-${threadA}`]);
          assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
          assert.equal((yield* Ref.get(state)).closeCount, 0);

          // The next turn's resume reaches the provider and reloads A.
          const resumes = (yield* Ref.get(state)).resumeCount;
          yield* resume(threadA);
          assert.equal((yield* Ref.get(state)).resumeCount, resumes + 1);
        }),
    ),
);

it.effect(
  "ProviderSessionManagerV2 keeps an idle shared-runtime thread loaded while its background work runs",
  () =>
    Effect.gen(function* () {
      const pendingWork = yield* Ref.make(true);
      yield* runIdleThreadUnloadScenario(
        "idle-unload-pinned",
        ({ state, threadA, startTurn, endTurn }) =>
          Effect.gen(function* () {
            yield* startTurn(threadA, 1);
            yield* endTurn(threadA, 1);
            yield* TestClock.adjust("3 seconds");
            assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, []);

            yield* Ref.set(pendingWork, false);
            yield* TestClock.adjust("1 second");
            assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, [
              `native-${threadA}`,
            ]);
          }),
        { hasPendingBackgroundWorkForThread: () => Ref.get(pendingWork) },
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 unloads the longest idle shared-runtime threads beyond the budget",
  () =>
    runIdleThreadUnloadScenario(
      "idle-budget",
      ({ state, openThread, startTurn, endTurn, resume }) =>
        Effect.gen(function* () {
          const unloaded = Ref.get(state).pipe(
            Effect.map((current) => current.unloadedNativeThreadIds),
          );
          const finishTurn = (threadId: ThreadId, ordinal: number) =>
            startTurn(threadId, ordinal).pipe(
              Effect.andThen(endTurn(threadId, ordinal)),
              Effect.andThen(TestClock.adjust("1 millis")),
            );
          const pinned = yield* openThread("pinned");
          const first = yield* openThread("first");
          const second = yield* openThread("second");
          const third = yield* openThread("third");
          const loading = yield* openThread("loading");

          // The pinned thread is the oldest, but neither goes nor takes a place.
          yield* finishTurn(pinned, 1);
          yield* finishTurn(first, 1);
          yield* finishTurn(second, 1);
          assert.deepEqual(yield* unloaded, []);

          // A follow-up makes the first thread the most recent of the three.
          yield* finishTurn(first, 2);
          yield* finishTurn(third, 1);
          assert.deepEqual(yield* unloaded, [`native-${second}`]);

          // A thread loaded for a turn that has not started takes no place, and
          // expires on its own if the turn never comes.
          yield* resume(loading);
          yield* TestClock.adjust("1 millis");
          assert.deepEqual(yield* unloaded, [`native-${second}`]);
          yield* TestClock.adjust("1 second");
          assert.sameMembers(
            [...(yield* unloaded)],
            [second, first, third, loading].map((threadId) => `native-${threadId}`),
          );
        }),
      {
        maxIdleThreads: 2,
        hasPendingBackgroundWorkForThread: (thread) =>
          Effect.succeed(thread.nativeThreadRef?.nativeId?.endsWith("-pinned") ?? false),
      },
    ),
);

it.effect("ProviderSessionManagerV2 counts a thread loaded without a turn toward the budget", () =>
  runIdleThreadUnloadScenario(
    "idle-budget-opened",
    ({ state, openThread, startTurn, endTurn, resume }) =>
      Effect.gen(function* () {
        const unloaded = Ref.get(state).pipe(
          Effect.map((current) => current.unloadedNativeThreadIds),
        );
        const threads = yield* Effect.forEach(["first", "second", "third"], openThread);
        const [first, second, third] = threads as [ThreadId, ThreadId, ThreadId];

        // Predicting the next message loads a thread again right after its turn.
        for (const threadId of [first, second]) {
          yield* startTurn(threadId, 1);
          yield* endTurn(threadId, 1);
          yield* resume(threadId);
          yield* TestClock.adjust("1 minute");
        }
        // Opening an old chat loads it for the same reason.
        yield* resume(third);
        yield* TestClock.adjust("9 minutes");
        assert.deepEqual(yield* unloaded, []);
        yield* TestClock.adjust("1 minute");
        assert.deepEqual(yield* unloaded, [`native-${first}`]);
      }),
    { idleThreadTimeoutMs: 60 * 60_000, maxIdleThreads: 2 },
  ),
);

it.effect(
  "ProviderSessionManagerV2 keeps a thread whose turn failed to start out of the budget",
  () =>
    Effect.gen(function* () {
      const failure = yield* Ref.make(false);
      yield* runIdleThreadUnloadScenario(
        "idle-budget-failed-start",
        ({ state, threadA, openThread, startTurn, endTurn }) =>
          Effect.gen(function* () {
            const unloaded = Ref.get(state).pipe(
              Effect.map((current) => current.unloadedNativeThreadIds),
            );
            const other = yield* openThread("other");
            yield* Ref.set(failure, true);
            assert.isTrue(Exit.isFailure(yield* Effect.exit(startTurn(threadA, 1))));
            yield* Ref.set(failure, false);

            // The provider may still be running that turn, so a newer idle thread
            // does not push it out.
            yield* startTurn(other, 1);
            yield* endTurn(other, 1);
            yield* TestClock.adjust("1 millis");
            assert.deepEqual(yield* unloaded, []);
            yield* TestClock.adjust("1 second");
            assert.sameMembers([...(yield* unloaded)], [`native-${threadA}`, `native-${other}`]);
          }),
        {
          maxIdleThreads: 1,
          startTurn: Effect.gen(function* () {
            if (yield* Ref.get(failure)) return yield* Effect.die("start failed");
          }),
        },
      );
    }),
);

it.effect("ProviderSessionManagerV2 still unloads an idle thread whose resume failed", () =>
  Effect.gen(function* () {
    const failure = yield* Ref.make(false);
    yield* runIdleThreadUnloadScenario(
      "idle-unload-failed-resume",
      ({ state, threadA, startTurn, endTurn, resume }) =>
        Effect.gen(function* () {
          yield* startTurn(threadA, 1);
          yield* endTurn(threadA, 1);
          yield* Ref.set(failure, true);
          assert.isTrue(Exit.isFailure(yield* Effect.exit(resume(threadA, "gpt-5.4-mini"))));
          yield* TestClock.adjust("1 second");
          assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, [`native-${threadA}`]);
        }),
      {
        resumeThread: Effect.gen(function* () {
          if (yield* Ref.get(failure)) return yield* unimplemented("resumeThread");
        }),
      },
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 rejects a second thread when the provider runtime is exclusive",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const projectId = yield* idAllocator.allocate.project({
          fixtureName: "provider-session-manager-exclusive-runtime",
        });
        const firstThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-exclusive-runtime-a",
          projectId,
        });
        const secondThreadId = yield* idAllocator.allocate.thread({
          fixtureName: "provider-session-manager-exclusive-runtime-b",
          projectId,
        });
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId: firstThreadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({ idAllocator, threadId: firstThreadId, now }),
            yield* makeThreadCreatedEvent({ idAllocator, threadId: secondThreadId, now }),
          ],
        });

        yield* manager.open({
          threadId: firstThreadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const error = yield* manager
          .open({
            threadId: secondThreadId,
            providerSessionId,
            modelSelection,
            runtimePolicy,
          })
          .pipe(Effect.flip);

        assert.equal(error._tag, "ProviderSessionOpenError");
        assert.equal((yield* Ref.get(state)).openCount, 1);
      });

      yield* effect.pipe(
        Effect.provide(
          layerTest({ state, idleTimeoutMs: 1000, capabilities: ExclusiveCapabilities }),
        ),
      );
    }),
);

it.effect.each(["missing", "file"] as const)(
  "rejects a %s workspace before opening a provider session",
  (workspaceState) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped();
      const cwd = `${root}/workspace`;
      if (workspaceState === "file") yield* fileSystem.writeFileString(cwd, "not a directory");
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const threadId = ThreadId.make(`thread-${workspaceState}-workspace`);
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({
              idAllocator,
              threadId,
              now: yield* DateTime.now,
            }),
          ],
        });
        const error = yield* manager
          .open({
            threadId,
            providerSessionId,
            modelSelection,
            runtimePolicy: { ...runtimePolicy, cwd },
          })
          .pipe(Effect.flip);
        assert.instanceOf(error, ProviderWorkspaceMissingError);
        assert.include(error.message, cwd);
        assert.include(error.message, "Restore the folder at this path before retrying.");
        assert.equal((yield* Ref.get(state)).openCount, 0);
        assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
        assert.deepEqual(
          (yield* projectionStore.getThreadProjection(threadId)).providerSessions,
          [],
        );
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "rejects a deleted workspace before reusing a live session without changing its state",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped();
      const cwd = `${root}/workspace`;
      yield* fileSystem.makeDirectory(cwd);
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const threadId = ThreadId.make("thread-deleted-live-workspace");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [
            yield* makeThreadCreatedEvent({
              idAllocator,
              threadId,
              now: yield* DateTime.now,
            }),
          ],
        });
        const input = {
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy: { ...runtimePolicy, cwd },
        };
        const runtime = yield* manager.open(input);
        const before = yield* projectionStore.getThreadProjection(threadId);
        yield* fileSystem.remove(cwd, { recursive: true });
        const error = yield* manager.open(input).pipe(Effect.flip);
        assert.instanceOf(error, ProviderWorkspaceMissingError);
        assert.equal((yield* Ref.get(state)).openCount, 1);
        assert.equal((yield* Ref.get(state)).closeCount, 0);
        assert.strictEqual(Option.getOrThrow(yield* manager.get(providerSessionId)), runtime);
        assert.deepEqual(
          (yield* projectionStore.getThreadProjection(threadId)).providerSessions,
          before.providerSessions,
        );
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60_000 })));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "ProviderSessionManagerV2 applies project device access independently of browser access",
  () =>
    Effect.gen(function* () {
      const enabled = yield* runBrowserAccessScenario({
        enableAgentBrowserAccess: false,
        projectOverride: false,
        deviceOverride: true,
      });
      assert.isTrue(enabled?.capabilities?.has("device"));
      assert.isFalse(enabled?.browserToolsAvailable);
      const denied = yield* runBrowserAccessScenario({
        enableAgentBrowserAccess: false,
        projectOverride: false,
        deviceOverride: true,
        projectExists: false,
      });
      assert.isFalse(denied?.capabilities?.has("device"));
    }),
);

it.effect("lazy native acquisition keeps the execution host captured by the manager Layer", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const nativeCalls: string[] = [];
    const configuredHost: Context.Service.Shape<typeof ExecutionHost.ExecutionHost> = {
      prepareTurn: () => Effect.succeed({}),
      captureNativeToolCall: () => Effect.succeed("native-call-token"),
    };
    yield* Effect.gen(function* () {
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const ids = yield* IdAllocator.IdAllocatorV2;
      const threadId = ThreadId.make("lazy-host-thread");
      yield* manager.open({
        threadId,
        providerSessionId: yield* ids.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        }),
        modelSelection,
        runtimePolicy,
      });
      assert.deepEqual(nativeCalls, ["captured-source"]);
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          beforeOpen: () =>
            Effect.gen(function* () {
              const acquired = yield* ExecutionHost.ExecutionHost;
              assert.strictEqual(acquired, configuredHost);
              assert.isDefined(acquired.captureNativeToolCall);
              nativeCalls.push("captured-source");
            }),
        }).pipe(Layer.provide(Layer.succeed(ExecutionHost.ExecutionHost, configuredHost))),
      ),
    );
  }),
);

it.effect("awaits admission of the exact host Turn before native execution", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const nativeStarted = yield* Ref.make(false);
    const turnInputs = yield* Ref.make<readonly ProviderAdapter.ProviderAdapterV2TurnInput[]>([]);
    const hostEntered = yield* Deferred.make<ExecutionHost.HostTurnIdentity>();
    const hostAccepted = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const ids = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const sink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const projectId = yield* ids.allocate.project({ fixtureName: "host-turn-admission" });
      const threadId = yield* ids.allocate.thread({
        fixtureName: "host-turn-admission",
        projectId,
      });
      const providerSessionId = yield* ids.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const providerThread = makeProviderThread({
        idAllocator: ids,
        threadId,
        providerSessionId,
        now,
      });
      const runId = ids.derive.run({ threadId, ordinal: 1 });
      const attemptId = ids.derive.runAttempt({ runId, attemptOrdinal: 1 });
      yield* sink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator: ids, threadId, projectId, now })],
      });
      const runtime = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const appThread = yield* projections.getThread(threadId);
      const turnInput: ProviderAdapter.ProviderAdapterV2TurnInput = {
        appThread,
        threadId,
        runId,
        attemptId,
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        rootNodeId: ids.derive.rootNode({ runId }),
        providerThread,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: yield* ids.allocate.message({ threadId, ordinal: 1 }),
          text: "Help with this Page.",
          attachments: [],
        },
        modelSelection,
        runtimePolicy,
      };
      for (const source of [
        { runtimeGeneration: "retired-runtime", nativeGeneration: runtime.nativeGeneration! },
        { runtimeGeneration: "current-runtime", nativeGeneration: runtime.nativeGeneration! + 1 },
      ]) {
        const rejected = yield* runtime
          .startTurn({
            ...turnInput,
            nativeInput: {
              ...source,
              providerSessionId,
              nativeThreadId: "native",
              nativeTurnId: "observed",
            },
          })
          .pipe(Effect.result);
        assert.equal(rejected._tag, "Failure");
      }
      assert.isFalse(yield* Ref.get(nativeStarted));
      assert.isFalse(yield* Deferred.isDone(hostEntered));
      const pending = yield* runtime
        .startTurn({
          ...turnInput,
          nativeInput: {
            runtimeGeneration: "current-runtime",
            nativeGeneration: runtime.nativeGeneration!,
            providerSessionId,
            nativeThreadId: "native",
            nativeTurnId: "observed",
          },
        })
        .pipe(Effect.forkChild);
      const admitted = yield* Deferred.await(hostEntered);
      assert.equal(admitted.projectId, projectId);
      assert.equal(admitted.threadId, threadId);
      assert.equal(admitted.runId, runId);
      assert.equal(admitted.attemptId, attemptId);
      assert.equal(admitted.providerSessionId, providerSessionId);
      assert.equal(admitted.providerThreadId, providerThread.id);
      assert.equal(admitted.nativeGeneration, runtime.nativeGeneration);
      assert.isFalse(yield* Ref.get(nativeStarted));
      yield* Deferred.succeed(hostAccepted, undefined);
      yield* Fiber.join(pending);
      assert.isTrue(yield* Ref.get(nativeStarted));
      assert.deepEqual(
        (yield* Ref.get(turnInputs)).map((turn) => turn.hostSourceRoots),
        [["/project/frontend", "/project/backend"]],
      );
    }).pipe(
      Effect.provide(
        layerTest({
          state,
          idleTimeoutMs: 60_000,
          startTurn: Ref.set(nativeStarted, true),
          turnInputs,
        }),
      ),
      Effect.provideService(ExecutionHost.ExecutionHost, {
        runtimeGeneration: "current-runtime",
        prepareTurn: (turn) =>
          Deferred.succeed(hostEntered, turn).pipe(
            Effect.andThen(Deferred.await(hostAccepted)),
            Effect.as({
              instructions: "Host context ready.",
              sourceRoots: ["/project/frontend", "/project/backend"],
            }),
          ),
      }),
    );
  }),
);

it.effect.each(["lead", "side", "promoted", "subagent", "withheld"] as const)(
  "ProviderSessionManagerV2 supplies one side policy and each Thread's own guidance, %s",
  (kind) =>
    Effect.gen(function* () {
      const side = kind === "side";
      const subagent = kind === "subagent" || kind === "withheld";
      const state = yield* Ref.make(emptyState);
      const turnInputs = yield* Ref.make<readonly ProviderAdapter.ProviderAdapterV2TurnInput[]>([]);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      yield* Effect.gen(function* () {
        const ids = yield* IdAllocator.IdAllocatorV2;
        const sink = yield* EventSink.EventSinkV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("host-side-policy");
        const created = yield* makeThreadCreatedEvent({ idAllocator: ids, threadId, now });
        const appThread: OrchestrationV2AppThread = {
          ...created.payload,
          ...(side
            ? {
                sideChat: {
                  sourceThreadId: ThreadId.make("policy-source"),
                  sourceRunId: null,
                  nativeFork: false,
                },
              }
            : {}),
          ...(subagent
            ? {
                lineage: {
                  parentThreadId: ThreadId.make("policy-lead"),
                  relationshipToParent: "subagent" as const,
                  rootThreadId: ThreadId.make("policy-lead"),
                },
              }
            : {}),
          ...(kind === "withheld" ? { mayDelegate: false } : {}),
          ...(kind === "promoted"
            ? ({ capturedContext: true, promotedSideChatContext: "retained" } as const)
            : {}),
        };
        yield* sink.write({ events: [{ ...created, payload: appThread }] });
        const providerSessionId = yield* ids.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const runId = ids.derive.run({ threadId, ordinal: 1 });
        yield* runtime.startTurn({
          appThread,
          threadId,
          runId,
          attemptId: ids.derive.runAttempt({ runId, attemptOrdinal: 1 }),
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          rootNodeId: ids.derive.rootNode({ runId }),
          providerThread: makeProviderThread({
            idAllocator: ids,
            threadId,
            providerSessionId,
            now,
          }),
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: yield* ids.allocate.message({ threadId, ordinal: 1 }),
            text: "Explain the captured finding.",
            attachments: [],
          },
          modelSelection,
          runtimePolicy,
        });
        const [turn] = yield* Ref.get(turnInputs);
        assert.isDefined(turn);
        assert.equal(
          turn!.hostInstructions,
          side
            ? `Host context ready.\n\n${SIDE_CHAT_DEVELOPER_INSTRUCTIONS}`
            : "Host context ready.",
        );
        // A subagent learns its place in the work tree, and whether its delegator withheld more.
        // The person follows it on its delegator's step, so it hears nothing of listing steps.
        assert.equal(
          turn!.hostOrchestrationInstructions,
          side
            ? undefined
            : subagent
              ? `Use delegate_task. Steps: none.\n\n${subagentInstructions(kind === "withheld")}`
              : "Use delegate_task. Steps: nodex.",
        );
        const [mcpConfig] = yield* Ref.get(mcpConfigs);
        const caller = yield* registry.resolve(
          mcpConfig!.authorizationHeader.replace(/^Bearer\s+/, ""),
        );
        assert.equal(caller?.capabilities.has("steps"), !subagent);
        // Read when the conversation compacts, so the reminder tells how the list stands by then.
        assert.isUndefined(yield* turn!.stepsReminder!);
        const keepSteps = (build: "running" | "completed") =>
          Effect.forEach(
            stepListEvents(
              {
                id: ids.derive.runSignalTurnItem({ runId, signal: "steps" }),
                threadId,
                runId,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "todo_list",
                planId: ids.derive.runSteps({ runId }),
                steps: [
                  { id: "step-1", text: "Look", status: "completed" },
                  { id: "step-2", text: "Build", status: build },
                ],
              },
              modelSelection.instanceId,
              now,
            ),
            (event) => Effect.map(ids.allocate.event({ threadId }), (id) => ({ ...event, id })),
          ).pipe(Effect.flatMap((events) => sink.write({ events })));
        yield* keepSteps("running");
        assert.include(yield* turn!.stepsReminder!, "2. [in progress] Build");
        yield* keepSteps("completed");
        assert.isUndefined(yield* turn!.stepsReminder!);
        const combined = [turn!.hostInstructions, turn!.hostOrchestrationInstructions].join("\n");
        assert.equal(combined.split(SIDE_CHAT_DEVELOPER_INSTRUCTIONS).length - 1, side ? 1 : 0);
      }).pipe(
        Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, turnInputs, mcpConfigs })),
        Effect.provideService(ExecutionHost.ExecutionHost, {
          runtimeGeneration: "policy-runtime",
          orchestrationInstructions: ({ stepList }) =>
            `Use delegate_task. Steps: ${stepList ?? "none"}.`,
          prepareTurn: () => Effect.succeed({ instructions: "Host context ready." }),
        }),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 replaces an overflowing subscription without stopping its native session or siblings",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const closed = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const ids = yield* IdAllocator.IdAllocatorV2;
        const sink = yield* EventSink.EventSinkV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const threadId = ThreadId.make("thread-native-pressure");
        const providerSessionId = yield* ids.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        const now = yield* DateTime.now;
        yield* sink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator: ids, threadId, now })],
        });
        const input = { threadId, providerSessionId, modelSelection, runtimePolicy };
        const original = yield* manager.open(input);
        const stalled = yield* original.subscribeEvents!(threadId);
        const sibling = yield* original.subscribeEvents!(threadId);
        const received = yield* Ref.make(0);
        const pressureEvents = BoundedQueue.AGENT_OUTPUT_BUDGET.maxBytes / 2 ** 20;
        const pressurePublished = yield* Deferred.make<void>();
        const siblingResult = yield* sibling.events.pipe(
          Stream.runForEach(() =>
            Ref.updateAndGet(received, (count) => count + 1).pipe(
              Effect.flatMap((count) =>
                count > pressureEvents
                  ? Deferred.succeed(pressurePublished, undefined).pipe(Effect.asVoid)
                  : Effect.void,
              ),
            ),
          ),
          Effect.exit,
          Effect.forkScoped,
        );
        const source = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId))!;
        const providerSession = { ...original.providerSession, lastError: "x".repeat(2 ** 20) };
        for (let i = 0; i <= pressureEvents; i++)
          yield* Queue.offer(source, {
            type: "provider_session.updated",
            driver: CODEX_DRIVER,
            providerSession,
          });
        yield* Deferred.await(pressurePublished);
        const failed = yield* Effect.exit(stalled.events.pipe(Stream.runCollect));
        assert.isTrue(Exit.isFailure(failed));
        assert.equal((yield* Ref.get(state)).closeCount, 0);
        assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
        const recovered = yield* manager.open(input);
        assert.strictEqual(recovered, original);
        assert.equal(recovered.nativeGeneration, original.nativeGeneration);
        assert.isAbove(yield* Ref.get(received), 0);
        const subscription = yield* recovered.subscribeEvents!(threadId);
        yield* manager.close(providerSessionId);
        assert.isTrue(
          Exit.isFailure(yield* Effect.exit(subscription.events.pipe(Stream.runCollect))),
        );
        assert.equal((yield* Ref.get(state)).closeCount, 1);
        assert.isTrue(Exit.isFailure(yield* Fiber.join(siblingResult)));
        const staleSubscription = yield* original.subscribeEvents!(threadId);
        assert.isTrue(
          Exit.isFailure(yield* Effect.exit(staleSubscription.events.pipe(Stream.runCollect))),
        );
      }).pipe(Effect.provide(layerTest({ state, idleTimeoutMs: 60_000, scopeClosed: closed })));
    }),
);

for (const failure of ["throw", "timeout"] as const) {
  it.effect(
    `terminal retirement retains its exact source after ${failure} and ignores cold history`,
    () =>
      Effect.gen(function* () {
        const state = yield* Ref.make(emptyState);
        const allowUnload = yield* Ref.make(false);
        const unloadStarted = yield* Deferred.make<void>();
        let attempts = 0;
        const beforeUnload = Effect.gen(function* () {
          attempts++;
          yield* Deferred.succeed(unloadStarted, undefined);
          if (yield* Ref.get(allowUnload)) return;
          if (failure === "throw") return yield* Effect.die(new Error("native unload rejected"));
          yield* Effect.never;
        });
        const effect = Effect.gen(function* () {
          const sink = yield* EventSink.EventSinkV2;
          const ids = yield* IdAllocator.IdAllocatorV2;
          const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
          const sql = yield* SqlClient.SqlClient;
          const store = yield* ProjectionStore.ProjectionStoreV2;
          const now = yield* DateTime.now;
          const projectId = yield* ids.allocate.project({ fixtureName: `retirement-${failure}` });
          const threadId = yield* ids.allocate.thread({
            fixtureName: `retirement-${failure}`,
            projectId,
          });
          const otherThreadId = yield* ids.allocate.thread({
            fixtureName: `retirement-other-${failure}`,
            projectId,
          });
          const providerSessionId = ids.derive.providerSession({
            providerInstanceId: modelSelection.instanceId,
          });
          const providerThread = makeProviderThread({
            idAllocator: ids,
            threadId,
            providerSessionId,
            now,
          });
          yield* sink.write({
            events: [
              yield* makeThreadCreatedEvent({ idAllocator: ids, threadId, now }),
              yield* makeThreadCreatedEvent({ idAllocator: ids, threadId: otherThreadId, now }),
              {
                id: yield* ids.allocate.event({ threadId }),
                type: "provider-thread.updated",
                threadId,
                driver: CODEX_DRIVER,
                occurredAt: now,
                payload: providerThread,
              },
            ],
          });
          const runtime = yield* manager.open({
            threadId,
            providerSessionId,
            modelSelection,
            runtimePolicy,
          });
          yield* manager.open({
            threadId: otherThreadId,
            providerSessionId,
            modelSelection,
            runtimePolicy,
          });
          yield* runtime.resumeThread({ providerThread, threadId, modelSelection, runtimePolicy });
          // Storage-scale fixture: a retirement must read only the actual loaded root and its last turn.
          const cold = JSON.stringify({ COLD_RETIREMENT_HISTORY: "x".repeat(64 * 1024) });
          yield* sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 1000)
          INSERT INTO orchestration_v2_projection_provider_turns
            (provider_turn_id,thread_id,provider_thread_id,node_id,run_attempt_id,ordinal,status,started_at,completed_at,payload_json)
          SELECT 'cold-retirement:' || i, ${threadId}, ${providerThread.id}, 'cold-node', NULL, i, 'completed', NULL, NULL, ${cold} FROM n`;
          const lastTurnId = ids.derive.providerTurn({
            driver: CODEX_DRIVER,
            nativeTurnId: "retire-last",
          });
          yield* sink.write({
            events: [
              {
                id: yield* ids.allocate.event({ threadId }),
                type: "provider-turn.updated",
                threadId,
                driver: CODEX_DRIVER,
                occurredAt: now,
                payload: {
                  id: lastTurnId,
                  providerThreadId: providerThread.id,
                  nodeId: ids.derive.rootNode({ runId: ids.derive.run({ threadId, ordinal: 1 }) }),
                  runAttemptId: null,
                  nativeTurnRef: null,
                  ordinal: 1001,
                  status: "completed",
                  startedAt: now,
                  completedAt: now,
                },
              },
            ],
          });
          const parsed: string[] = [];
          const original = JSON.parse;
          const trace = vi.spyOn(JSON, "parse").mockImplementation((value, reviver) => {
            if (typeof value === "string" && value.includes("COLD_RETIREMENT_HISTORY"))
              parsed.push(value);
            return original(value, reviver);
          });
          try {
            const point = yield* store.getProviderRetirementContext(
              threadId,
              providerSessionId,
              providerThread.id,
            );
            assert.equal(point.providerThread?.id, providerThread.id);
            assert.equal(point.providerTurn?.id, lastTurnId);
            const plan = yield* sql<{
              detail: string;
            }>`EXPLAIN QUERY PLAN SELECT payload_json FROM orchestration_v2_projection_provider_turns
            WHERE thread_id = ${threadId} AND provider_thread_id = ${providerThread.id} ORDER BY ordinal DESC LIMIT 1`;
            assert.isTrue(
              plan.some((row) =>
                row.detail.includes(
                  "orchestration_v2_projection_provider_turns_thread_ordinal_idx",
                ),
              ),
            );
            const detach = { threadId, providerSessionId, revokeMcpCredential: true };
            const first = yield* manager.detach(detach).pipe(Effect.result, Effect.forkScoped);
            yield* Deferred.await(unloadStarted);
            if (failure === "timeout") yield* TestClock.adjust("10 seconds");
            assert.equal((yield* Fiber.join(first))._tag, "Failure");
            assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
            // Core projections and credentials may already be detached. The physical owner
            // must retain the old handle rather than rediscovering a replacement on retry.
            yield* sql`DELETE FROM orchestration_v2_projection_provider_turns WHERE thread_id = ${threadId}`;
            yield* sql`DELETE FROM orchestration_v2_projection_provider_threads WHERE provider_thread_id = ${providerThread.id}`;
            yield* Ref.set(allowUnload, true);
            yield* manager.detach(detach);
            assert.equal(attempts, 2);
            assert.equal((yield* Ref.get(state)).interruptCount, 2);
            assert.deepEqual((yield* Ref.get(state)).unloadedNativeThreadIds, ["native-thread"]);
            assert.deepEqual(parsed, []);
            assert.isTrue(
              Option.isSome(yield* manager.get(providerSessionId)),
              "An unrelated shared Thread stays live",
            );
          } finally {
            trace.mockRestore();
          }
        });
        yield* effect.pipe(
          Effect.provide(
            layerTest({ state, idleTimeoutMs: 600000, beforeUnload }).pipe(
              Layer.provideMerge(layerTestDatabase),
            ),
          ),
          Effect.scoped,
        );
      }),
  );
}

it.effect(
  "terminal retirement cannot forget a pending nonshared scope close, including a late ACK",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const closeStarted = yield* Deferred.make<void>();
      const closeRelease = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();
      const effect = Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const ids = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const projectId = yield* ids.allocate.project({ fixtureName: "retirement-close" });
        const threadId = yield* ids.allocate.thread({ fixtureName: "retirement-close", projectId });
        const providerSessionId = yield* ids.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* sink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator: ids, threadId, now })],
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
        const input = { threadId, providerSessionId, revokeMcpCredential: true };
        const first = yield* manager.detach(input).pipe(Effect.result, Effect.forkScoped);
        yield* Deferred.await(closeStarted);
        assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
        assert.equal((yield* manager.detach(input).pipe(Effect.result))._tag, "Failure");
        yield* TestClock.adjust("30 seconds");
        assert.equal((yield* Fiber.join(first))._tag, "Failure");
        assert.equal((yield* manager.detach(input).pipe(Effect.result))._tag, "Failure");
        yield* Deferred.succeed(closeRelease, undefined);
        yield* Deferred.await(closed);
        yield* Effect.yieldNow;
        yield* manager.detach(input);
        assert.equal((yield* Ref.get(state)).closeCount, 1);
      });
      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1000,
            capabilities: {
              ...CodexCapabilities,
              sessions: {
                ...CodexCapabilities.sessions,
                supportsMultipleProviderThreadsPerSession: false,
              },
            },
            hangSessionScopeClose: true,
            onScopeClose: Deferred.succeed(closeStarted, undefined),
            scopeCloseRelease: closeRelease,
            scopeClosed: closed,
          }),
        ),
        Effect.scoped,
      );
    }),
);

it.effect(
  "discard retries only side-owned native incarnations without starting a provider runtime",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const discarded: string[] = [];
      let fail = true;
      const effect = Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const ids = yield* IdAllocator.IdAllocatorV2;
        const now = yield* DateTime.now;
        const sourceId = ThreadId.make("source-kept");
        const sideId = ThreadId.make("side-discarded");
        const source = yield* makeThreadCreatedEvent({ idAllocator: ids, threadId: sourceId, now });
        const side = yield* makeThreadCreatedEvent({ idAllocator: ids, threadId: sideId, now });
        const thread = {
          ...side.payload,
          sideChat: { sourceThreadId: sourceId, sourceRunId: null, nativeFork: false },
        };
        yield* sink.write({ events: [source, { ...side, payload: thread }] });
        for (const [owner, nativeId] of [
          [sourceId, "parent-native"],
          [sideId, "side-old"],
          [sideId, "side-new"],
        ] as const) {
          const sessionId = yield* ids.allocate.providerSession({
            threadId: owner,
            providerInstanceId: modelSelection.instanceId,
          });
          const providerThread = makeProviderThread({
            idAllocator: ids,
            threadId: owner,
            providerSessionId: sessionId,
            now,
            nativeThreadId: nativeId,
          });
          yield* sink.write({
            events: [
              {
                id: yield* ids.allocate.event({ threadId: owner }),
                type: "provider-thread.updated",
                threadId: owner,
                occurredAt: now,
                payload: providerThread,
              },
            ],
          });
        }
        yield* manager.discardSideChatNative(sourceId);
        yield* manager.discardSideChatNative(sideId);
        assert.deepEqual(discarded, []);
        yield* sink.write({
          events: [
            {
              id: yield* ids.allocate.event({ threadId: sideId }),
              type: "thread.deleted",
              threadId: sideId,
              occurredAt: now,
              payload: { ...thread, deletedAt: now },
            },
          ],
        });
        assert.equal(
          (yield* manager.discardSideChatNative(sideId).pipe(Effect.result))._tag,
          "Failure",
        );
        fail = false;
        yield* manager.discardSideChatNative(sideId);
        assert.deepEqual(new Set(discarded), new Set(["side-old", "side-new"]));
        assert.equal((yield* Ref.get(state)).openCount, 0);
      });
      yield* effect.pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 1000,
            discardThread: ({ providerThread }) =>
              Effect.suspend(() => {
                discarded.push(providerThread.nativeThreadRef!.nativeId!);
                return fail ? unimplemented("temporary delete failed") : Effect.void;
              }),
          }),
        ),
      );
    }),
);

it.effect.each([false, true])(
  "runtime mode changes reopen only before idle reuse when in-session switching is %s",
  (inSession) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const background = yield* Ref.make(false);
      yield* Effect.gen(function* () {
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const ids = yield* IdAllocator.IdAllocatorV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make(`thread:runtime-mode:${inSession}`);
        const providerSessionId = yield* ids.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator: ids, threadId, now })],
        });
        const opened = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const thread = yield* (yield* ProjectionStore.ProjectionStoreV2).getThread(threadId);
        const providerThread = makeProviderThread({
          idAllocator: ids,
          threadId,
          providerSessionId,
          now,
        });
        const runId = ids.derive.run({ threadId, ordinal: 1 });
        yield* opened.startTurn({
          appThread: thread,
          threadId,
          runId,
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: ids.derive.runAttempt({ runId, attemptOrdinal: 1 }),
          rootNodeId: ids.derive.rootNode({ runId }),
          providerThread,
          modelSelection,
          runtimePolicy,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: yield* ids.allocate.message({ threadId, ordinal: 1 }),
            text: "Work",
            attachments: [],
          },
        });
        yield* eventSink.write({
          events: [
            {
              id: yield* ids.allocate.event({ threadId }),
              threadId,
              occurredAt: now,
              type: "thread.runtime-mode-updated",
              payload: { ...thread, runtimeMode: "approval-required" },
            },
          ],
        });
        assert.equal((yield* Ref.get(state)).closeCount, 0);
        assert.equal((yield* Ref.get(state)).interruptCount, 0);
        assert.equal((yield* Ref.get(state)).openCount, 1);
        const whileRunning = yield* manager
          .open({
            threadId,
            providerSessionId,
            modelSelection,
            runtimePolicy: { ...runtimePolicy, runtimeMode: "approval-required" },
          })
          .pipe(Effect.result);
        assert.equal(whileRunning._tag, inSession ? "Success" : "Failure");
        assert.equal((yield* Ref.get(state)).closeCount, 0);
        const subscription = yield* opened.subscribeEvents!(threadId);
        const terminal = subscription.events.pipe(Stream.take(1), Stream.runDrain);
        yield* Queue.offer((yield* Ref.get(state)).eventQueues.get(String(providerSessionId))!, {
          type: "turn.terminal",
          driver: CODEX_DRIVER,
          providerThreadId: providerThread.id,
          providerTurnId: ids.derive.providerTurn({
            driver: CODEX_DRIVER,
            nativeTurnId: "mode-switch",
          }),
          runOrdinal: 1,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* terminal;
        yield* subscription.close;
        if (!inSession) {
          yield* Ref.set(background, true);
          assert.equal(
            (yield* manager
              .open({
                threadId,
                providerSessionId,
                modelSelection,
                runtimePolicy: { ...runtimePolicy, runtimeMode: "approval-required" },
              })
              .pipe(Effect.result))._tag,
            "Failure",
          );
          assert.equal((yield* Ref.get(state)).closeCount, 0);
          yield* Ref.set(background, false);
        }
        const next = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy: { ...runtimePolicy, runtimeMode: "approval-required" },
        });
        assert.equal(next === opened, inSession);
        assert.equal((yield* Ref.get(state)).openCount, inSession ? 1 : 2);
        assert.equal((yield* Ref.get(state)).closeCount, inSession ? 0 : 1);
        assert.equal((yield* Ref.get(state)).interruptCount, 0);
        // Reusing the newly applied policy does not reopen repeatedly.
        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy: { ...runtimePolicy, runtimeMode: "approval-required" },
        });
        assert.equal((yield* Ref.get(state)).openCount, inSession ? 1 : 2);
      }).pipe(
        Effect.provide(
          layerTest({
            state,
            idleTimeoutMs: 60_000,
            hasPendingBackgroundWork: Ref.get(background),
            capabilities: {
              ...ExclusiveCapabilities,
              sessions: {
                ...ExclusiveCapabilities.sessions,
                supportsRuntimeModeSwitchInSession: inSession,
              },
            },
          }),
        ),
      );
    }),
);

for (const fault of ["count", "bytes", "continuation", "persistence", "transport"] as const) {
  it.effect(`contains shared-session ${fault} faults at their owning boundary`, () =>
    Effect.scoped(
      Effect.gen(function* () {
        const state = yield* Ref.make(emptyState);
        const died = yield* Deferred.make<never, ProviderAdapter.ProviderAdapterEventStreamError>();
        const rejected = yield* Queue.unbounded<unknown>();
        const buffer = yield* makeProviderEventBuffer({
          maxItems: fault === "persistence" ? 512 : 2,
          maxBytes: 8 * 1024,
          mapOverflow: (cause) =>
            new ProviderAdapter.ProviderAdapterEventStreamError({
              driver: CODEX_DRIVER,
              providerSessionId: ProviderSessionId.make("shared"),
              cause,
            }),
        });
        yield* Effect.gen(function* () {
          const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
          const sink = yield* EventSink.EventSinkV2;
          const ids = yield* IdAllocator.IdAllocatorV2;
          const now = yield* DateTime.now;
          const a = ThreadId.make(`containment:${fault}:a`),
            b = ThreadId.make(`containment:${fault}:b`);
          const providerSessionId = ids.derive.providerSession({
            providerInstanceId: modelSelection.instanceId,
          });
          yield* sink.write({
            events: [
              yield* makeThreadCreatedEvent({ idAllocator: ids, threadId: a, now }),
              yield* makeThreadCreatedEvent({ idAllocator: ids, threadId: b, now }),
            ],
          });
          const open = (threadId: ThreadId) =>
            manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
          const first = yield* open(a),
            sibling = yield* open(b);
          const firstSubscription = yield* first.subscribeEvents!(a);
          const siblingSubscription = yield* sibling.subscribeEvents!(b);
          const siblingEvents = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
          const siblingObserver = yield* siblingSubscription.events.pipe(
            Stream.runForEach((event) => Queue.offer(siblingEvents, event)),
            Effect.exit,
            Effect.forkScoped,
          );
          const threadA = makeProviderThread({
            idAllocator: ids,
            threadId: a,
            providerSessionId,
            now,
            nativeThreadId: "thread-a",
          });
          const threadB = makeProviderThread({
            idAllocator: ids,
            threadId: b,
            providerSessionId,
            now,
            nativeThreadId: "thread-b",
          });
          yield* buffer.offer({
            type: "provider_thread.updated",
            driver: CODEX_DRIVER,
            providerThread: threadA,
          });
          yield* buffer.offer({
            type: "provider_thread.updated",
            driver: CODEX_DRIVER,
            providerThread: threadB,
          });
          yield* Queue.take(siblingEvents);
          if (fault === "count") {
            const runId = ids.derive.run({ threadId: a, ordinal: 1 });
            yield* first.startTurn({
              appThread: yield* ProjectionStore.ProjectionStoreV2.use((store) =>
                store.getThread(a),
              ),
              threadId: a,
              runId,
              runOrdinal: 1,
              providerTurnOrdinal: 1,
              attemptId: ids.derive.runAttempt({ runId, attemptOrdinal: 1 }),
              rootNodeId: ids.derive.rootNode({ runId }),
              providerThread: threadA,
              message: {
                createdBy: "user",
                creationSource: "web",
                messageId: yield* ids.allocate.message({ threadId: a, ordinal: 1 }),
                text: "Work",
                attachments: [],
              },
              modelSelection,
              runtimePolicy,
            });
            assert.isTrue((yield* manager.busyInstances).has(modelSelection.instanceId));
          }
          const actual = new Error("actual native pipe failure");
          if (fault === "transport") {
            const failure = new ProviderAdapter.ProviderAdapterEventStreamError({
              driver: CODEX_DRIVER,
              providerSessionId,
              cause: actual,
            });
            yield* Deferred.fail(died, failure);
            yield* buffer.fail(failure);
            const result = yield* Effect.exit(firstSubscription.events.pipe(Stream.runDrain));
            assert.isTrue(Exit.isFailure(result));
            if (Exit.isFailure(result)) {
              let cause: unknown = Cause.squash(result.cause);
              for (let i = 0; i < 8 && cause !== actual; i++)
                cause = Cause.isCause(cause)
                  ? Cause.squash(cause)
                  : (cause as { cause?: unknown })?.cause;
              assert.strictEqual(cause, actual);
            }
            assert.isTrue(Exit.isFailure(yield* Fiber.join(siblingObserver)));
            yield* sink
              .stream({ threadId: a, afterSequence: 0, eventType: "provider-session.updated" })
              .pipe(
                Stream.filter(
                  ({ event }) =>
                    event.type === "provider-session.updated" && event.payload.status === "error",
                ),
                Stream.runHead,
              );
            assert.isTrue(Option.isNone(yield* manager.get(providerSessionId)));
            assert.equal((yield* Ref.get(state)).closeCount, 1);
            return;
          }
          if (fault === "persistence") {
            const pending = yield* makePendingRuntimeRequestEvents({
              idAllocator: ids,
              threadId: a,
              providerSessionId,
              providerThread: threadA,
              now,
            });
            for (const event of pending.providerEvents) yield* buffer.offer(event);
            assert.equal(yield* Queue.take(rejected), pending.requestId);
          } else if (fault === "continuation") {
            yield* buffer.lose(
              a,
              new ProviderAdapter.ProviderAdapterEventStreamError({
                driver: CODEX_DRIVER,
                providerSessionId,
                cause: new Error("continuation mailbox full"),
              }),
            );
          } else {
            // Admit synchronously without yielding to the pump, simulating a native burst.
            const burst = Array.from({ length: fault === "count" ? 3 : 1 }, () =>
              buffer.offer({
                type: "provider_thread.updated",
                driver: CODEX_DRIVER,
                providerThread: {
                  ...threadA,
                  nativeThreadRef: {
                    ...threadA.nativeThreadRef!,
                    nativeId: fault === "bytes" ? "x".repeat(9 * 1024) : "thread-a",
                  },
                },
              }),
            );
            yield* Effect.all(burst);
          }
          if (fault !== "persistence") {
            assert.isTrue(
              Exit.isFailure(yield* Effect.exit(firstSubscription.events.pipe(Stream.runDrain))),
            );
            if (fault === "count") {
              yield* first.reconcileTurn!({
                providerThread: threadA,
                providerTurnId: ids.derive.providerTurn({
                  driver: CODEX_DRIVER,
                  nativeTurnId: "reconciled",
                }),
              });
              assert.isFalse((yield* manager.busyInstances).has(modelSelection.instanceId));
            }
            const fresh = yield* (yield* open(a)).subscribeEvents!(a);
            yield* buffer.offer({
              type: "provider_thread.updated",
              driver: CODEX_DRIVER,
              providerThread: threadA,
            });
            assert.isTrue(Option.isSome(yield* fresh.events.pipe(Stream.runHead)));
          }
          yield* buffer.offer({
            type: "provider_thread.updated",
            driver: CODEX_DRIVER,
            providerThread: threadB,
          });
          assert.equal((yield* Queue.take(siblingEvents)).type, "provider_thread.updated");
          assert.equal((yield* Ref.get(state)).openCount, 1);
          assert.equal((yield* Ref.get(state)).closeCount, 0);
          assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
        }).pipe(
          Effect.provide(
            layerTest({
              state,
              idleTimeoutMs: 60_000,
              observations: buffer.observations,
              termination: Deferred.await(died),
              isTransportRetired: Deferred.isDone(died),
              reconcileTurn: ({ providerThread, providerTurnId }) =>
                Effect.succeed({
                  status: "completed",
                  events: [
                    {
                      type: "turn.terminal",
                      driver: CODEX_DRIVER,
                      providerThreadId: providerThread.id,
                      providerTurnId,
                      runOrdinal: 1,
                      status: "completed",
                      failure: null,
                      threadDisposition: "reusable",
                    },
                  ],
                }),
              failIngest: fault === "persistence",
              rejectRuntimeRequest: (id) => Queue.offer(rejected, id).pipe(Effect.asVoid),
            }),
          ),
        );
      }),
    ),
  );
}

for (const fault of ["failure", "unexpected end"] as const) {
  it.effect(`reattaches a locally lost source after ${fault} without retiring its process`, () =>
    Effect.scoped(
      Effect.gen(function* () {
        const state = yield* Ref.make(emptyState);
        const lose = yield* Deferred.make<void>();
        const source = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Observation>();
        const loss = new ProviderAdapter.ProviderAdapterEventStreamError({
          driver: CODEX_DRIVER,
          providerSessionId: ProviderSessionId.make("shared"),
          cause: new Error("local observer failed"),
        });
        let subscriptions = 0;
        const observations = Stream.unwrap(
          Effect.sync(() =>
            ++subscriptions === 1
              ? Stream.fromEffect(Deferred.await(lose)).pipe(
                  Stream.drain,
                  Stream.concat(fault === "failure" ? Stream.fail(loss) : Stream.empty),
                )
              : Stream.fromQueue(source),
          ),
        );
        yield* Effect.gen(function* () {
          const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
          const sink = yield* EventSink.EventSinkV2;
          const ids = yield* IdAllocator.IdAllocatorV2;
          const threadId = ThreadId.make(`local-source:${fault}`);
          const providerSessionId = ids.derive.providerSession({
            providerInstanceId: modelSelection.instanceId,
          });
          yield* sink.write({
            events: [
              yield* makeThreadCreatedEvent({
                idAllocator: ids,
                threadId,
                now: yield* DateTime.now,
              }),
            ],
          });
          const runtime = yield* manager.open({
            threadId,
            providerSessionId,
            modelSelection,
            runtimePolicy,
          });
          const before = yield* runtime.subscribeEvents!(threadId);
          yield* Deferred.succeed(lose, undefined);
          assert.isTrue(Exit.isFailure(yield* Effect.exit(before.events.pipe(Stream.runDrain))));
          assert.equal((yield* Ref.get(state)).closeCount, 0);
          assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
          const after = yield* runtime.subscribeEvents!(threadId);
          yield* TestClock.adjust("100 millis");
          yield* Queue.offer(source, {
            type: "event",
            event: {
              type: "provider_session.updated",
              driver: CODEX_DRIVER,
              providerSession: runtime.providerSession,
            },
          });
          assert.isTrue(Option.isSome(yield* after.events.pipe(Stream.runHead)));
          assert.equal(subscriptions, 2);
          assert.equal((yield* Ref.get(state)).openCount, 1);
        }).pipe(
          Effect.provide(
            layerTest({ state, idleTimeoutMs: 60_000, observations, termination: Effect.never }),
          ),
        );
      }),
    ),
  );
}

for (const lossAddress of ["unmapped child", "undefined", "known ancestor"] as const) {
  it.effect(`addresses native child events and loss to their owners, with ${lossAddress}`, () =>
    Effect.scoped(
      Effect.gen(function* () {
        const state = yield* Ref.make(emptyState);
        const observations = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Observation>();
        yield* Effect.gen(function* () {
          const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
          const sink = yield* EventSink.EventSinkV2;
          const ids = yield* IdAllocator.IdAllocatorV2;
          const now = yield* DateTime.now;
          const parentId = ThreadId.make("unmapped-native-child:parent");
          const siblingId = ThreadId.make("unmapped-native-child:sibling");
          const childId = ThreadId.make("unmapped-native-child:child");
          const providerSessionId = ids.derive.providerSession({
            providerInstanceId: modelSelection.instanceId,
          });
          yield* sink.write({
            events: [
              yield* makeThreadCreatedEvent({ idAllocator: ids, threadId: parentId, now }),
              yield* makeThreadCreatedEvent({ idAllocator: ids, threadId: siblingId, now }),
            ],
          });
          const open = (threadId: ThreadId) =>
            manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
          const parent = yield* open(parentId);
          const sibling = yield* open(siblingId);
          const subscriptions = [
            yield* parent.subscribeEvents!(parentId),
            yield* parent.subscribeEvents!(parentId),
            yield* sibling.subscribeEvents!(siblingId),
          ];
          const observers = yield* Effect.forEach(subscriptions, (subscription) =>
            Effect.gen(function* () {
              const received = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
              const result = yield* subscription.events.pipe(
                Stream.runForEach((event) => Queue.offer(received, event)),
                Effect.exit,
                Effect.forkScoped,
              );
              return { received, result };
            }),
          );
          const childThread = makeProviderThread({
            idAllocator: ids,
            threadId: childId,
            providerSessionId,
            now,
            nativeThreadId: "unmapped-native-child",
          });
          const childTurnId = ids.derive.providerTurn({
            driver: CODEX_DRIVER,
            nativeTurnId: "unmapped-native-child-turn",
          });
          // The current session never observed the child's lineage or provider-thread metadata.
          const events: ProviderAdapter.ProviderAdapterV2Event[] = [
            {
              type: "provider_turn.updated",
              driver: CODEX_DRIVER,
              threadId: childId,
              providerTurn: {
                id: childTurnId,
                providerThreadId: childThread.id,
                nodeId: ids.derive.rootNode({
                  runId: ids.derive.run({ threadId: childId, ordinal: 1 }),
                }),
                runAttemptId: null,
                nativeTurnRef: {
                  driver: CODEX_DRIVER,
                  nativeId: "unmapped-native-child-turn",
                  strength: "strong",
                },
                ordinal: 1,
                status: "running",
                startedAt: now,
                completedAt: null,
              },
            },
            {
              type: "turn.terminal",
              driver: CODEX_DRIVER,
              providerThreadId: childThread.id,
              providerTurnId: childTurnId,
              runOrdinal: 1,
              status: "completed",
              failure: null,
              threadDisposition: "reusable",
            },
          ];
          if (lossAddress === "known ancestor") {
            const child = yield* makeThreadCreatedEvent({
              idAllocator: ids,
              threadId: childId,
              now,
            });
            events.unshift({
              type: "app_thread.created",
              driver: CODEX_DRIVER,
              appThread: {
                ...child.payload,
                lineage: {
                  parentThreadId: parentId,
                  relationshipToParent: "subagent",
                  rootThreadId: parentId,
                },
              },
            });
          }
          for (const event of events) yield* Queue.offer(observations, { type: "event", event });
          // Only a child whose parent is known has an owner; any other reaches every reply.
          const affected = lossAddress === "known ancestor" ? observers.slice(0, 2) : observers;
          for (const observer of affected) {
            const received = yield* Effect.forEach(events, () => Queue.take(observer.received));
            assert.deepEqual(received, events);
          }
          const cause = new ProviderAdapter.ProviderAdapterEventStreamError({
            driver: CODEX_DRIVER,
            providerSessionId,
            cause: new Error("native child observation lost"),
          });
          yield* Queue.offer(observations, {
            type: "observation_loss",
            threadId: lossAddress === "undefined" ? undefined : childId,
            cause,
          });
          for (const observer of affected) {
            const failed = yield* Fiber.join(observer.result);
            assert.isTrue(Exit.isFailure(failed));
            if (Exit.isFailure(failed)) assert.strictEqual(Cause.squash(failed.cause), cause);
          }
          if (lossAddress === "known ancestor") {
            const event: ProviderAdapter.ProviderAdapterV2Event = {
              type: "provider_session.updated",
              driver: CODEX_DRIVER,
              providerSession: sibling.providerSession,
            };
            // Work of a chat without a running reply concerns no other chat's reply.
            yield* Queue.offer(observations, { type: "event", event: events[1]! });
            yield* Queue.offer(observations, { type: "event", event });
            assert.deepEqual(yield* Queue.take(observers[2]!.received), event);
          }
          assert.equal((yield* Ref.get(state)).closeCount, 0);
          assert.isTrue(Option.isSome(yield* manager.get(providerSessionId)));
        }).pipe(
          Effect.provide(
            layerTest({
              state,
              idleTimeoutMs: 60_000,
              observations: Stream.fromQueue(observations),
              termination: Effect.never,
            }),
          ),
        );
      }),
    ),
  );
}
