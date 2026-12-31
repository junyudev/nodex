import type { DeliveryAttempt } from "./MessageDeliveryTiming.ts";
import { providerMessageDelivery } from "./MessageDelivery.ts";
import { DesktopTools } from "../desktopTools/DesktopTools.ts";
import type { McpProviderSessionConfig } from "@nodex/provider-core/server/mcpSession";
import { RuntimeModelPolicy } from "../nodex/ModelPolicy.ts";
import { SIDE_CHAT_DEVELOPER_INSTRUCTIONS } from "../nodex/SideChat.ts";
import { stepsReminder, subagentInstructions, threadDirectsWork } from "../nodex/Instructions.ts";
import * as BoundedQueue from "@nodex/runtime-shared/BoundedQueue";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import { AgentScope } from "@nodex/runtime-shared/AgentScope";
import * as KeyedLock from "@nodex/runtime-shared/KeyedLock";
import { resolveProjectSettings } from "@nodex/runtime-shared/projectSettings";
import {
  ModelSelection,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  OrchestrationV2RuntimeRequest,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
  type ProviderDriverKind,
  type ProviderThreadId,
  type ProviderTurnId,
  type RuntimeMode,
} from "@nodex/runtime-contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { normalizeModelMetricLabel } from "../observability/Attributes.ts";
import {
  providerSessionsTotal,
  providerTurnDuration,
  providerTurnsTotal,
  withMetrics,
} from "../observability/Metrics.ts";
import { ProviderWorkspaceMissingError } from "../provider/Errors.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as McpProviderSessions from "@nodex/provider-core/server/McpProviderSessions";
import * as ServerSettings from "../serverSettings.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import { makeProviderEventAddresses, type ProviderEventAddresses } from "./ProviderEventBuffer.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { readRecordedSubagent } from "./RecordedSubagent.ts";
import { listKeptWithNodex, stepsFinished } from "./runSteps.ts";

const DEFAULT_IDLE_CEILING_MS = 8 * 60 * 60 * 1000;
const DEFAULT_MAX_IDLE_SESSIONS = 6;
const DEFAULT_IDLE_PIN_CHECK_MS = 30 * 60 * 1000;
const DEFAULT_MAX_IDLE_PIN_MS = 4 * 60 * 60 * 1000;
// A shared runtime holds every chat's history and MCP servers in one process, so
// its idle threads need their own budget: the process pool counts it only once.
const DEFAULT_IDLE_THREAD_CEILING_MS = 3 * 60 * 60 * 1000;
const DEFAULT_MAX_IDLE_THREADS = 10;
/** A thread is loaded shortly before its turn starts; past this, no turn is coming. */
const TURN_PREPARATION_MS = 10 * 60 * 1000;
const RELEASE_SCOPE_CLOSE_TIMEOUT_MS = 30 * 1000;

const busyTurnPrefix = (providerThreadId: ProviderThreadId) => `${providerThreadId}#`;
/** The identity a turn's start and its `turn.terminal` share. */
const busyTurnKey = (providerThreadId: ProviderThreadId, runOrdinal: number) =>
  `${busyTurnPrefix(providerThreadId)}${runOrdinal}`;
const UNLOAD_THREAD_TIMEOUT_MS = 10 * 1000;

export const ProviderSessionReleaseReason = Schema.Literals([
  "idle_timeout",
  "idle_budget",
  "agent_superseded",
  "runtime_error",
  "manual_shutdown",
  "server_shutdown",
]);
export type ProviderSessionReleaseReason = typeof ProviderSessionReleaseReason.Type;

/**
 * ProviderSessionManager owns live session residency: open sessions, idle release,
 * explicit shutdown, and release-on-runtime-failure.
 *
 * It intentionally does not resurrect persisted sessions. Process-loss recovery
 * terminalizes provider-bound work and retires non-replayable effects; a later
 * user command or durable replay-safe operation opens a session lazily.
 */
/** A provider session records what failed; the release log keeps the full cause and its stack. */
const failureSummary = (cause: Cause.Cause<unknown>): string => {
  const failure = Cause.squash(cause);
  return failure instanceof Error ? failure.message : String(failure);
};

export class ProviderSessionOpenError extends Schema.TaggedError<ProviderSessionOpenError>()(
  "ProviderSessionOpenError",
  {
    instanceId: ProviderInstanceId,
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to open provider instance ${this.instanceId} session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionLookupError extends Schema.TaggedError<ProviderSessionLookupError>()(
  "ProviderSessionLookupError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to look up provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionCloseError extends Schema.TaggedError<ProviderSessionCloseError>()(
  "ProviderSessionCloseError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to close provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionReleaseError extends Schema.TaggedError<ProviderSessionReleaseError>()(
  "ProviderSessionReleaseError",
  {
    providerSessionId: ProviderSessionId,
    reason: ProviderSessionReleaseReason,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to release provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionActivityError extends Schema.TaggedError<ProviderSessionActivityError>()(
  "ProviderSessionActivityError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to update provider session activity for ${this.providerSessionId}.`;
  }
}

export class ProviderSideChatDiscardError extends Schema.TaggedError<ProviderSideChatDiscardError>()(
  "ProviderSideChatDiscardError",
  {
    threadId: ThreadId,
    cause: Schema.Defect(),
  },
) {}

export const ProviderSessionManagerV2Error = Schema.Union([
  ProviderSessionOpenError,
  ProviderWorkspaceMissingError,
  ProviderSessionLookupError,
  ProviderSessionCloseError,
  ProviderSessionReleaseError,
  ProviderSessionActivityError,
  ProviderSideChatDiscardError,
]);
export type ProviderSessionManagerV2Error = typeof ProviderSessionManagerV2Error.Type;

type ProviderTurnInput = ProviderAdapter.ProviderAdapterV2TurnInput;
type ProviderSessionPrewarm = Omit<
  ProviderAdapter.ProviderAdapterV2PrewarmInput,
  "loadLaunchContext"
>;

type PreparedHostTurn = Effect.Success<
  ReturnType<Context.Service.Shape<typeof ExecutionHost.ExecutionHost>["prepareTurn"]>
>;

export interface ManagedProviderTurnOptions {
  readonly host?: PreparedHostTurn;
  readonly timeline?: DeliveryAttempt;
}

export interface ManagedProviderSession extends ProviderAdapter.ProviderAdapterV2SessionRuntime {
  readonly prepareTurn?: (
    input: ProviderTurnInput,
  ) => Effect.Effect<PreparedHostTurn, ProviderAdapter.ProviderAdapterV2Error>;
  readonly confirmTurn?: (
    input: ProviderTurnInput,
    host: PreparedHostTurn,
  ) => Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>;
  readonly startTurn: (
    input: ProviderTurnInput,
    options?: ManagedProviderTurnOptions,
  ) => Effect.Effect<void, ProviderAdapter.ProviderAdapterV2Error>;
}

export interface ProviderSessionManagerV2Shape {
  /** Foreground Turns and native background work keep their provider configuration alive. */
  readonly busyInstances: Effect.Effect<ReadonlySet<ProviderInstanceId>>;
  /** Threads attached to each busy runtime, including native work between foreground Turns. */
  readonly busyThreads: Effect.Effect<ReadonlyMap<ProviderInstanceId, ReadonlySet<ThreadId>>>;
  readonly shutdown: Effect.Effect<void>;
  readonly open: (input: {
    readonly ephemeral?: boolean;
    readonly prewarm?: ProviderSessionPrewarm;
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly modelPolicyOrigin?: "person" | "nodex-agent" | "agent" | "automatic" | undefined;
    readonly modelSelection: ModelSelection;
    readonly runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
    readonly resumeFromSession?: OrchestrationV2ProviderSession;
    readonly initialNativeThreadId?: string;
    readonly initialProviderItemIdentityVersion?: 2;
  }) => Effect.Effect<ManagedProviderSession, ProviderSessionManagerV2Error>;
  readonly get: (
    providerSessionId: ProviderSessionId,
  ) => Effect.Effect<
    Option.Option<ProviderAdapter.ProviderAdapterV2SessionRuntime>,
    ProviderSessionManagerV2Error
  >;
  readonly discardSideChatNative: (
    threadId: ThreadId,
  ) => Effect.Effect<void, ProviderSideChatDiscardError>;
  readonly close: (
    providerSessionId: ProviderSessionId,
  ) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  /** Retire speculative processes when their execution root is paused. */
  readonly releasePrewarmed: (rootThreadId: ThreadId) => Effect.Effect<void>;
  /** Closes every live runtime owned by one provider instance. */
  readonly closeInstance: (
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  readonly release: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly reason: ProviderSessionReleaseReason;
    readonly detail?: string;
  }) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  readonly detach: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly detail?: string;
    /**
     * True for terminal detaches (thread archived or deleted): the thread's
     * MCP credentials are revoked immediately instead of surviving for a
     * potential re-attach.
     */
    readonly revokeMcpCredential?: boolean;
  }) => Effect.Effect<void, ProviderSessionManagerV2Error>;
}

export class ProviderSessionManagerV2 extends Context.Service<
  ProviderSessionManagerV2,
  ProviderSessionManagerV2Shape
>()("nodex/runtime/orchestration-v2/ProviderSessionManager/ProviderSessionManagerV2") {}

interface LiveSessionEntry {
  readonly openedForThreadId: ThreadId;
  readonly eventAddresses: ProviderEventAddresses;
  readonly attachedThreadIds: ReadonlySet<ThreadId>;
  readonly loadedProviderThreadKeyByThread: ReadonlyMap<ThreadId, string>;
  /**
   * MCP credential session id issued for each attached thread. Revocation on
   * detach/release is scoped to these ids so tearing down a superseded
   * session cannot revoke a replacement session's credential for the same
   * thread (the workspace-handoff sequence opens the replacement before the
   * outbox executes the old session's detach).
   */
  readonly mcpCredentialIdByThread: ReadonlyMap<ThreadId, string>;
  readonly supportsMultipleProviderThreads: boolean;
  readonly openedRuntimeMode: ProviderAdapter.ProviderAdapterV2RuntimePolicy["runtimeMode"];
  readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
  readonly exposedRuntime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
  readonly eventSubscribers: Ref.Ref<ReadonlyMap<number, EventSubscription>>;
  readonly terminalPublicationWaiters: Ref.Ref<ReadonlyMap<string, Deferred.Deferred<void>>>;
  readonly requestEventPermit: Semaphore.Semaphore;
  readonly scope: Scope.Closeable;
  readonly published: boolean;
  readonly prewarmRootThreadId?: ThreadId;
  readonly nativeBindingScope: Scope.Closeable;
  readonly idleGeneration: number;
  /**
   * Turns this session is running, keyed by `busyTurnKey`. A turn's start adds
   * it and its `turn.terminal` (or a failed start) removes it, so a turn can
   * only clear itself and the session is idle when the set is empty.
   */
  readonly busyTurns: ReadonlySet<string>;
  readonly lastActivityAtMs: number;
  readonly activityOrder: number;
  readonly idleFiber: Fiber.Fiber<void> | null;
  /** Set when idle release is deferred for pending background work; bounds total deferral. */
  readonly pinnedSinceMs: number | null;
  /**
   * Shared runtimes only: the provider thread each attached app thread last
   * loaded, and the timer that unloads it once it has been idle for
   * `idleThreadTimeoutMs`. Beyond `maxIdleThreads`, the longest idle go first.
   */
  readonly idleThreadUnloads: ReadonlyMap<ThreadId, IdleThreadUnload>;
}

/**
 * When an idle thread takes a place among the `maxIdleThreads`: at once, only if no turn starts
 * while one could still be in preparation, or not at all.
 */
type IdleThreadPlace = "now" | "unless-turn-starts" | "never";

interface IdleThreadUnload {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly generation: number;
  /** Runs while the thread is idle; null while something holds it loaded. */
  readonly fiber: Fiber.Fiber<void> | null;
  /** Position among the idle threads that count toward `maxIdleThreads`; null outside them. */
  readonly idleOrder: number | null;
  /** Captured before retirement; a failed ACK retry must not rediscover a new source. */
  readonly retirementTurnId?: ProviderTurnId | null;
}

/** One idle period of a shared runtime's thread; a hold or a turn ends it. */
interface IdleThread {
  readonly providerSessionId: ProviderSessionId;
  readonly threadId: ThreadId;
  readonly generation: number;
}

type EventSubscription = BoundedQueue.BoundedQueue<
  ProviderAdapter.ProviderAdapterV2Event,
  ProviderAdapter.ProviderAdapterV2Error
>;

export interface ProviderSessionManagerV2LayerOptions {
  /** Maximum inactivity before an idle provider process is released. */
  readonly idleTimeoutMs?: number;
  /** Number of unpinned idle provider processes retained across this Runtime. */
  readonly maxIdleSessions?: number;
  /** Maximum inactivity before a shared runtime unloads one of its threads. */
  readonly idleThreadTimeoutMs?: number;
  /** Number of idle threads each shared runtime keeps loaded. */
  readonly maxIdleThreads?: number;
  /** Cap on how long idle release may be deferred for pending background work. */
  readonly maxIdlePinMs?: number;
  /** Test replay harnesses can omit Nodex's MCP server from provider protocol fixtures. */
  readonly configureMcp?: boolean;
}

function releaseStatusFor(
  reason: ProviderSessionReleaseReason,
): OrchestrationV2ProviderSession["status"] {
  return reason === "runtime_error" ? "error" : "stopped";
}

function releasedRuntimeRequestStatusFor(
  reason: ProviderSessionReleaseReason,
): OrchestrationV2RuntimeRequest["status"] {
  return reason === "manual_shutdown" || reason === "server_shutdown" ? "cancelled" : "expired";
}

function sessionKey(providerSessionId: ProviderSessionId): string {
  return String(providerSessionId);
}

/**
 * Runless requests and delivery receipts outlive individual Run subscribers.
 * The session event pump persists them once, including a late acceptance echo.
 */
function sessionScopedProviderEventThreadId(
  event: ProviderAdapter.ProviderAdapterV2Event,
): ThreadId | undefined {
  switch (event.type) {
    case "message.delivery.updated":
      return event.threadId;
    case "runtime_request.updated":
      return event.runtimeRequest.providerTurnId === null ? event.threadId : undefined;
    case "node.updated":
      return event.node.runId === null && event.node.runtimeRequestId !== null
        ? event.node.threadId
        : undefined;
    case "turn_item.updated":
      return event.turnItem.runId === null &&
        (event.turnItem.type === "approval_request" || event.turnItem.type === "user_input_request")
        ? event.turnItem.threadId
        : undefined;
    default:
      return undefined;
  }
}

function providerThreadRuntimeKey(
  providerThread: Parameters<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["resumeThread"]
  >[0]["providerThread"],
): string {
  const nativeThreadRef = providerThread.nativeThreadRef;
  return nativeThreadRef === null
    ? String(providerThread.id)
    : `${nativeThreadRef.driver}:${nativeThreadRef.nativeId}`;
}

function providerThreadLoadKey(input: {
  readonly providerThread: Parameters<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["resumeThread"]
  >[0]["providerThread"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
}): string {
  return JSON.stringify({
    providerThread: providerThreadRuntimeKey(input.providerThread),
    modelSelection: input.modelSelection ?? null,
    runtimePolicy: input.runtimePolicy ?? null,
  });
}

export const layerWithOptions = (
  options: ProviderSessionManagerV2LayerOptions = {},
): Layer.Layer<
  ProviderSessionManagerV2,
  never,
  | EventSink.EventSinkV2
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | McpSessionRegistry.McpSessionRegistry
  | ProjectionStore.ProjectionStoreV2
  | ProviderEventIngestor.ProviderEventIngestorV2
  | ProviderAdapterRegistry.ProviderAdapterRegistryV2
> =>
  Layer.effect(
    ProviderSessionManagerV2,
    Effect.gen(function* () {
      const modelPolicy = yield* RuntimeModelPolicy;
      const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      const fileSystem = yield* FileSystem.FileSystem;
      const mcpSessionRegistry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      /**
       * Optional so the many focused tests that assemble this layer by hand do
       * not each need a settings stub; the production composition always
       * provides it. When present, an unreadable settings file withholds
       * browser access rather than granting it — an explicit "off" silently
       * becoming "on" would violate the user's stated choice, whereas the
       * reverse costs an agent one toolset and is visible immediately (#7083).
       */
      const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
      const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const providerEventIngestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const agentScope = yield* AgentScope;
      const executionHost = yield* ExecutionHost.ExecutionHost;
      const desktopTools = Option.getOrUndefined(yield* Effect.serviceOption(DesktopTools));
      /**
       * Where a chat's own Agent lists its steps. The person follows a delegated task on its
       * delegator's step, so its Agent gets neither the rules for steps nor `update_steps`.
       */
      const stepListFor = (
        thread: Pick<ProviderTurnInput["appThread"], "lineage">,
        providerInstanceId: ProviderInstanceId,
      ): Effect.Effect<ExecutionHost.StepList | null> =>
        thread.lineage.relationshipToParent === "subagent"
          ? Effect.succeed(null)
          : registry.get(providerInstanceId).pipe(
              Effect.flatMap((adapter) => adapter.getCapabilities()),
              Effect.map(({ planning }): ExecutionHost.StepList =>
                planning.emitsTodoList ? "provider" : "nodex",
              ),
              Effect.orElseSucceed((): ExecutionHost.StepList => "provider"),
            );
      const stepsReminderFor = ({
        threadId,
        runId,
      }: Pick<ProviderTurnInput, "threadId" | "runId">) =>
        projectionStore
          .getThreadRecords(threadId, ["turnItems"], {
            turnItemRunId: runId,
            turnItemTypes: ["todo_list"],
          })
          .pipe(
            Effect.map(({ turnItems }) => {
              const list = listKeptWithNodex(turnItems);
              return list === undefined || stepsFinished(list.steps)
                ? undefined
                : stepsReminder(list);
            }),
            Effect.catch((cause) =>
              Effect.logWarning("Could not read the steps of a compacted conversation.", {
                threadId,
                cause,
              }).pipe(Effect.as(undefined)),
            ),
          );
      const launchContextFor = Effect.fnUntraced(function* (
        thread: ProviderTurnInput["appThread"],
        providerInstanceId: ProviderInstanceId,
        host: ExecutionHost.HostTurnPreparation | undefined,
      ) {
        const instructions = thread.sideChat
          ? [host?.instructions, SIDE_CHAT_DEVELOPER_INSTRUCTIONS].filter(Boolean).join("\n\n")
          : host?.instructions;
        const orchestration = thread.sideChat
          ? undefined
          : executionHost.orchestrationInstructions?.({
              stepList: yield* stepListFor(thread, providerInstanceId),
            });
        const context: ProviderAdapter.ProviderAdapterV2LaunchContext = {
          ...(instructions === undefined ? {} : { hostInstructions: instructions }),
          ...(orchestration === undefined
            ? {}
            : {
                hostOrchestrationInstructions:
                  thread.lineage.relationshipToParent === "subagent"
                    ? `${orchestration}\n\n${subagentInstructions(thread.mayDelegate === false)}`
                    : orchestration,
              }),
          ...(host?.cliShell === undefined ? {} : { hostCliShell: host.cliShell }),
          ...(host?.sourceRoots === undefined ? {} : { hostSourceRoots: host.sourceRoots }),
        };
        return context;
      });
      const agentAccessSettings = Effect.fn("ProviderSessionManagerV2.agentAccessSettings")(
        function* (threadId: ThreadId) {
          if (Option.isNone(serverSettings))
            return executionHost.toolAvailability ?? { browser: true, device: false };
          return yield* Effect.gen(function* () {
            const settings = yield* serverSettings.value.getSettings;
            const thread = yield* projectionStore.getThread(threadId);
            const entries = Object.values(settings.projectSettingsOverrides);
            const browserOverridden = entries.some(
              (entry) => entry.enableAgentBrowserAccess !== undefined,
            );
            const deviceOverridden = entries.some(
              (entry) => entry.enableAgentDeviceAccess !== undefined,
            );
            if (browserOverridden || deviceOverridden) {
              const project = Option.isSome(projectService)
                ? yield* projectService.value.getById(thread.projectId)
                : Option.none();
              if (Option.isNone(project))
                return {
                  browser:
                    !browserOverridden &&
                    settings.enableAgentBrowserAccess &&
                    (executionHost.toolAvailability?.browser ?? true),
                  device:
                    !deviceOverridden &&
                    settings.enableAgentDeviceAccess &&
                    (executionHost.toolAvailability?.device ?? true),
                };
            }
            const effective = resolveProjectSettings(settings, thread.projectId).settings;
            return {
              browser:
                effective.enableAgentBrowserAccess &&
                (executionHost.toolAvailability?.browser ?? true),
              device:
                effective.enableAgentDeviceAccess &&
                (executionHost.toolAvailability?.device ?? true),
            };
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning(
                "Could not resolve agent access; withholding browser and device tools.",
                { threadId, cause },
              ).pipe(Effect.as({ browser: false, device: false })),
            ),
          );
        },
      );
      const layerScope = yield* Effect.scope;
      // Ctrl+C, or a stop that signals the whole process group, reaches the
      // provider CLIs with the server. They report their own background work
      // stopped before shutdown captures restart continuations, so provider
      // events after the signal are dropped; restart recovery owns that state.
      const shutdownSignal = { received: false };
      const onShutdownSignal = () => {
        shutdownSignal.received = true;
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          process.on("SIGINT", onShutdownSignal);
          process.on("SIGTERM", onShutdownSignal);
        }),
        () =>
          Effect.sync(() => {
            process.off("SIGINT", onShutdownSignal);
            process.off("SIGTERM", onShutdownSignal);
          }),
      );
      const sessions = yield* Ref.make(new Map<string, LiveSessionEntry>());
      const busyThreads = Effect.gen(function* () {
        const current = yield* Ref.get(sessions);
        const busy = new Map<ProviderInstanceId, Set<ThreadId>>();
        for (const entry of current.values()) {
          const pendingBackground =
            entry.runtime.hasPendingBackgroundWork === undefined
              ? false
              : yield* entry.runtime.hasPendingBackgroundWork.pipe(
                  Effect.orElseSucceed(() => true),
                );
          if (entry.busyTurns.size === 0 && !pendingBackground) continue;
          const attached = busy.get(entry.runtime.instanceId) ?? new Set<ThreadId>();
          for (const threadId of entry.attachedThreadIds) attached.add(threadId);
          busy.set(entry.runtime.instanceId, attached);
        }
        return busy;
      });
      // Completion proof stays with the original scope close after removing a live entry.
      // A retry cannot infer physical retirement merely from the absent entry.
      const pendingPhysicalCloses = new Map<
        ProviderSessionId,
        Set<Deferred.Deferred<Exit.Exit<void>>>
      >();
      const nextNativeGeneration = yield* Ref.make(0);
      // One retry per released entry, so a later release with the same id
      // cannot drop cleanup for threads only the earlier session served.
      const releaseRecordRetries = yield* FiberSet.make();
      const nextSubscriberId = yield* Ref.make(0);
      const sessionOpen = yield* KeyedLock.make<ProviderSessionId>();
      // Orders a thread's attach against a detach unloading it on the same session.
      const threadAttachment = yield* KeyedLock.make<string>();
      const threadAttachmentKey = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
      }) => `${input.providerSessionId}\u0000${input.threadId}`;
      const idleTimeoutMs = Math.max(1, options.idleTimeoutMs ?? DEFAULT_IDLE_CEILING_MS);
      const idlePinCheckMs = Math.min(idleTimeoutMs, DEFAULT_IDLE_PIN_CHECK_MS);
      const maxIdleSessions = Math.max(1, options.maxIdleSessions ?? DEFAULT_MAX_IDLE_SESSIONS);
      const idleThreadTimeoutMs = Math.max(
        1,
        options.idleThreadTimeoutMs ?? DEFAULT_IDLE_THREAD_CEILING_MS,
      );
      const maxIdleThreads = Math.max(1, options.maxIdleThreads ?? DEFAULT_MAX_IDLE_THREADS);
      const idlePoolChanged = yield* Queue.sliding<void>(1);
      let activityOrder = 0;
      const nativeStarts = new WeakMap<
        ProviderAdapter.ProviderAdapterV2SessionRuntime,
        "warm" | "prewarmed"
      >();
      const maxIdlePinMs = Math.max(0, options.maxIdlePinMs ?? DEFAULT_MAX_IDLE_PIN_MS);
      type PreparedMcpCredential =
        | { readonly mcpCredentialId: undefined; readonly issued: false }
        | { readonly mcpCredentialId: string; readonly issued: boolean };
      /**
       * Reservations protect a credential between prepareMcpSession handing it
       * out and the owning session entry becoming visible in `sessions`.
       * Adapters like ACP and OpenCode consume the credential eagerly during
       * openSession, so a racing release must not revoke it in that window
       * (rotating afterwards cannot repair an already-configured process).
       * The holder MUST drop the reservation once the entry is recorded or the
       * open fails.
       */
      const mcpCredentialReservations = new Map<string, number>();
      const mcpReservationKey = (threadId: ThreadId, mcpCredentialId: string) =>
        `${threadId}\0${mcpCredentialId}`;
      const reserveMcpCredential = (threadId: ThreadId, mcpCredentialId: string) => {
        const key = mcpReservationKey(threadId, mcpCredentialId);
        mcpCredentialReservations.set(key, (mcpCredentialReservations.get(key) ?? 0) + 1);
      };
      const dropMcpCredentialReservation = (threadId: ThreadId, mcpCredentialId: string) => {
        const key = mcpReservationKey(threadId, mcpCredentialId);
        const count = mcpCredentialReservations.get(key) ?? 0;
        if (count <= 1) {
          mcpCredentialReservations.delete(key);
        } else {
          mcpCredentialReservations.set(key, count - 1);
        }
      };
      const isMcpCredentialReserved = (threadId: ThreadId, mcpCredentialId: string) =>
        (mcpCredentialReservations.get(mcpReservationKey(threadId, mcpCredentialId)) ?? 0) > 0;
      const mcpPrepareLock = yield* KeyedLock.make<ThreadId>();
      type DesktopPreparation = {
        readonly driver: ProviderDriverKind;
        readonly cwd: string | null;
        readonly refresh?: boolean;
      };
      const desktopPreparationCwds = new WeakMap<McpProviderSessionConfig, string | null>();
      const withDesktopTools = Effect.fn("ProviderSessionManagerV2.prepareDesktopTools")(function* (
        config: McpProviderSessionConfig,
        preparation: DesktopPreparation | undefined,
      ) {
        if (
          !desktopTools ||
          !preparation ||
          preparation.driver === "codex" ||
          !executionHost.prepareThread ||
          (!preparation.refresh &&
            desktopPreparationCwds.get(config) === preparation.cwd &&
            (config.desktopTools === undefined || desktopTools.has(config)))
        )
          return config;
        const prepared = yield* executionHost
          .prepareThread({
            threadId: config.threadId,
            providerInstanceId: config.providerInstanceId,
            nativeDriver: preparation.driver,
            cwd: preparation.cwd,
          })
          .pipe(Effect.orElseSucceed(() => undefined));
        const shell = yield* projectionStore
          .getThreadShell(config.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        const desktop = yield* Effect.tryPromise(() =>
          desktopTools.prepare(
            config,
            config.endpoint,
            prepared?.desktopTools === undefined || !shell || shell.archivedAt || shell.deletedAt
              ? undefined
              : {
                  tools: prepared.desktopTools,
                  cwd: preparation.cwd,
                },
          ),
        ).pipe(Effect.orElseSucceed(() => undefined));
        const { desktopTools: _previous, ...base } = config;
        const updated = desktop ? { ...base, desktopTools: desktop } : base;
        desktopPreparationCwds.set(updated, preparation.cwd);
        return updated;
      });
      // A later open may have replaced the config while the previous session was closing.
      const clearMcpSession = (
        threadId: ThreadId,
        providerInstanceId: ProviderInstanceId,
        mcpCredentialId: string,
      ) =>
        mcpSessionRegistry
          .revokeProviderSession(mcpCredentialId)
          .pipe(Effect.andThen(mcpSessions.clear(threadId, providerInstanceId, mcpCredentialId)));

      const clearThreadMcpSessions = (threadId: ThreadId) =>
        mcpSessionRegistry
          .revokeThread(threadId)
          .pipe(Effect.andThen(mcpSessions.clearThread(threadId)));

      /**
       * Resolves (or mints) a provider instance's MCP credential for a Thread and returns it with a
       * reservation held; the caller must drop the reservation exactly once.
       * Serialized per thread so two concurrent prepares cannot interleave
       * their rotate steps and revoke each other's freshly minted credential.
       */
      const prepareMcpSession = (
        threadId: ThreadId,
        providerInstanceId: ProviderInstanceId,
        nativeDriver: ProviderDriverKind,
        desktopPreparation?: DesktopPreparation,
      ): Effect.Effect<PreparedMcpCredential> =>
        options.configureMcp === false
          ? mcpSessions
              .clear(threadId, providerInstanceId)
              .pipe(Effect.as<PreparedMcpCredential>({ mcpCredentialId: undefined, issued: false }))
          : mcpPrepareLock.withLock(
              threadId,
              Effect.gen(function* () {
                const hostPreparation = yield* (
                  executionHost
                    .prepareThread?.({
                      threadId,
                      providerInstanceId,
                      nativeDriver,
                      cwd: desktopPreparation?.cwd ?? null,
                      forMcp: true,
                    })
                    .pipe(Effect.orElseSucceed(() => undefined)) ?? Effect.undefined
                );
                const decisionRun = hostPreparation?.decisionRun === true;
                // Reuse a still-valid credential for this Thread and provider instance instead of
                // rotating: long-lived provider processes (codex app-server)
                // build their MCP client once per conversation and keep using
                // the credential it started with, so a thread that detaches and
                // re-attaches across a workspace handoff must come back to the
                // same token or the process's tool calls fail auth.
                const { browser: browserToolsAvailable, device: deviceToolsAvailable } =
                  yield* agentAccessSettings(threadId);
                const capabilities = new Set<
                  import("../mcp/McpInvocationContext.ts").McpCapability
                >(["orchestration", "worktree", "pull-requests"]);
                if (browserToolsAvailable) capabilities.add("preview");
                if (deviceToolsAvailable) capabilities.add("device");
                if (decisionRun) capabilities.add("decision");
                const keepsSteps = yield* projectionStore.getThread(threadId).pipe(
                  Effect.flatMap((thread) => stepListFor(thread, providerInstanceId)),
                  Effect.map((stepList) => stepList === "nodex"),
                  Effect.orElseSucceed(() => false),
                );
                if (keepsSteps) capabilities.add("steps");
                const existing = yield* mcpSessions.read(threadId, providerInstanceId);
                if (existing !== undefined) {
                  // Reserve before the async resolve so a release cannot
                  // revoke the credential between validation and reservation.
                  reserveMcpCredential(threadId, existing.providerSessionId);
                  const rawToken = existing.authorizationHeader.replace(/^Bearer\s+/, "");
                  // The caller only learns of the reservation once this returns,
                  // so a stop while resolving must drop it here.
                  const resolved = yield* mcpSessionRegistry
                    .resolve(rawToken)
                    .pipe(
                      Effect.onInterrupt(() =>
                        Effect.sync(() =>
                          dropMcpCredentialReservation(threadId, existing.providerSessionId),
                        ),
                      ),
                    );
                  if (
                    resolved !== undefined &&
                    resolved.thread.threadId === threadId &&
                    resolved.thread.providerInstanceId === providerInstanceId &&
                    // Reuse only while the credential carries the current scope.
                    resolved.capabilities.has("preview") === browserToolsAvailable &&
                    resolved.capabilities.has("device") === deviceToolsAvailable &&
                    resolved.capabilities.has("decision") === decisionRun &&
                    resolved.capabilities.has("steps") === keepsSteps
                  ) {
                    yield* withDesktopTools(existing, desktopPreparation).pipe(
                      Effect.tap((updated) =>
                        updated === existing ? Effect.void : mcpSessions.set(updated),
                      ),
                      Effect.onInterrupt(() =>
                        Effect.sync(() =>
                          dropMcpCredentialReservation(threadId, existing.providerSessionId),
                        ),
                      ),
                    );
                    return { mcpCredentialId: existing.providerSessionId, issued: false };
                  }
                  dropMcpCredentialReservation(threadId, existing.providerSessionId);
                  yield* clearMcpSession(threadId, providerInstanceId, existing.providerSessionId);
                }
                const credential = yield* mcpSessionRegistry.issue({
                  threadId,
                  providerInstanceId,
                  browserToolsAvailable,
                  capabilities,
                });
                const mcpCredentialId = credential.config.providerSessionId;
                reserveMcpCredential(threadId, mcpCredentialId);
                yield* withDesktopTools(credential.config, desktopPreparation).pipe(
                  Effect.flatMap(mcpSessions.set),
                  Effect.onInterrupt(() =>
                    Effect.sync(() => dropMcpCredentialReservation(threadId, mcpCredentialId)).pipe(
                      Effect.andThen(
                        clearMcpSession(threadId, providerInstanceId, mcpCredentialId),
                      ),
                    ),
                  ),
                );
                return { mcpCredentialId, issued: true };
              }),
            );
      const subscriptionThreads = new WeakMap<object, ThreadId>();
      const runtimeViews = new WeakMap<object, Map<ThreadId, ManagedProviderSession>>();
      /**
       * The subscribers an event or loss concerns: the replies of its thread and of the
       * threads it descends from. An attached thread with none has nothing to inform.
       * Unknown ownership reaches everyone, never nobody.
       */
      const subscribersOf = (entry: LiveSessionEntry, threadId: ThreadId | undefined) =>
        Effect.gen(function* () {
          const subscribers = Array.from(yield* Ref.get(entry.eventSubscribers));
          if (threadId === undefined) return subscribers;
          const lineage = entry.eventAddresses.lineage(threadId);
          const owners = subscribers.filter(([, queue]) => {
            const owner = subscriptionThreads.get(queue);
            return owner !== undefined && lineage.has(owner);
          });
          if (owners.length > 0) return owners;
          const attached =
            (yield* Ref.get(sessions)).get(sessionKey(entry.runtime.providerSessionId))
              ?.attachedThreadIds ?? entry.attachedThreadIds;
          return Array.from(lineage).some((id) => attached.has(id)) ? [] : subscribers;
        });
      const dropSubscriber = (entry: LiveSessionEntry, id: number) =>
        Ref.update(entry.eventSubscribers, (latest) => {
          const next = new Map(latest);
          next.delete(id);
          return next;
        });
      const publishToSubscribers = (
        entry: LiveSessionEntry,
        event: ProviderAdapter.ProviderAdapterV2Event,
      ) =>
        subscribersOf(entry, entry.eventAddresses.resolve(event)).pipe(
          Effect.flatMap((subscribers) =>
            Effect.forEach(
              subscribers,
              ([id, queue]) =>
                BoundedQueue.offer(queue, event).pipe(
                  Effect.flatMap((offered) => (offered ? Effect.void : dropSubscriber(entry, id))),
                ),
              { discard: true },
            ),
          ),
        );

      const failSubscribers = (entry: LiveSessionEntry, cause: unknown) =>
        Effect.gen(function* () {
          const error = new ProviderAdapter.ProviderAdapterEventStreamError({
            driver: entry.runtime.driver,
            providerSessionId: entry.runtime.providerSessionId,
            cause,
          });
          const subscribers = yield* Ref.getAndSet(entry.eventSubscribers, new Map());
          yield* Effect.forEach(
            subscribers.values(),
            (queue) => BoundedQueue.failAfterDrain(queue, error),
            { discard: true },
          );
        });

      const closeSubscribers = (entry: LiveSessionEntry) =>
        Effect.gen(function* () {
          const subscribers = yield* Ref.getAndSet(entry.eventSubscribers, new Map());
          yield* Effect.forEach(
            subscribers.values(),
            (queue) => BoundedQueue.clear(queue).pipe(Effect.andThen(BoundedQueue.end(queue))),
            { discard: true },
          );
        });

      // Preserve already-published terminal events while ending subscriptions.
      // Server shutdown intentionally clears them; a provider-announced Stop
      // must let consumers drain them before the stream completes.
      const endSubscribers = (entry: LiveSessionEntry) =>
        Effect.gen(function* () {
          const subscribers = yield* Ref.getAndSet(entry.eventSubscribers, new Map());
          yield* Effect.forEach(subscribers.values(), (queue) => BoundedQueue.end(queue), {
            discard: true,
          });
        });

      const cancelIdleFiber = (fiber: Fiber.Fiber<void> | null) =>
        fiber === null ? Effect.void : Fiber.interrupt(fiber).pipe(Effect.ignore);

      const writeProviderSessionEvents = (input: {
        readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
        readonly threadIds: Iterable<ThreadId>;
        readonly type: "provider-session.attached" | "provider-session.updated";
        readonly payload: OrchestrationV2ProviderSession;
        readonly detachReason?: ProviderSessionReleaseReason;
      }) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const events = yield* Effect.forEach(input.threadIds, (threadId) =>
            Effect.gen(function* () {
              const sessionEvent = {
                id: yield* idAllocator.allocate.event({
                  threadId,
                  providerSessionId: input.runtime.providerSessionId,
                }),
                type: input.type,
                threadId,
                driver: input.runtime.driver,
                providerInstanceId: input.runtime.instanceId,
                occurredAt: now,
                payload: input.payload,
              } satisfies OrchestrationV2DomainEvent;
              if (input.detachReason === undefined) return [sessionEvent];
              return [
                sessionEvent,
                {
                  ...sessionEvent,
                  id: yield* idAllocator.allocate.event({
                    threadId,
                    providerSessionId: input.runtime.providerSessionId,
                  }),
                  type: "provider-session.detached",
                  payload: {
                    providerSessionId: input.runtime.providerSessionId,
                    detachedAt: now,
                    reason: input.detachReason,
                  },
                } satisfies OrchestrationV2DomainEvent,
              ];
            }),
          );
          if (events.length > 0) {
            yield* eventSink.write({ events: events.flat() });
          }
        });

      const writeReleasedSessionEvents = (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        readonly detail?: string;
      }) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          const payload: OrchestrationV2ProviderSession = {
            ...input.entry.runtime.providerSession,
            status: releaseStatusFor(input.reason),
            updatedAt: now,
            lastError:
              input.reason === "runtime_error"
                ? (input.detail ?? "Provider runtime failed.")
                : null,
          };
          yield* writeProviderSessionEvents({
            runtime: input.entry.runtime,
            threadIds:
              input.entry.attachedThreadIds.size > 0
                ? input.entry.attachedThreadIds
                : [input.entry.openedForThreadId],
            type: "provider-session.updated",
            payload,
            ...(input.reason === "agent_superseded" ? { detachReason: input.reason } : {}),
          });
        });

      const writeReleasedRuntimeRequestEvents = (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        /** Requests created later belong to a replacement session with the same id. */
        readonly releasedAt: DateTime.Utc;
      }) =>
        Effect.gen(function* () {
          const providerSessionId = input.entry.runtime.providerSessionId;
          const now = yield* DateTime.now;
          const status = releasedRuntimeRequestStatusFor(input.reason);
          const reason =
            input.reason === "runtime_error"
              ? "Provider session failed before this runtime request was resolved."
              : "Provider session was closed before this runtime request was resolved.";

          const events: Array<OrchestrationV2DomainEvent> = [];
          for (const threadId of input.entry.attachedThreadIds) {
            const projection = yield* projectionStore.getThreadRecords(
              threadId,
              ["runtimeRequests", "nodes", "turnItems"],
              { turnItemTypes: ["approval_request", "user_input_request"] },
            );
            const releasedRequests = projection.runtimeRequests.filter(
              (request) =>
                request.status === "pending" &&
                request.responseCapability.type === "live" &&
                request.responseCapability.providerSessionId === providerSessionId &&
                DateTime.isLessThanOrEqualTo(request.createdAt, input.releasedAt),
            );

            for (const request of releasedRequests) {
              events.push({
                id: yield* idAllocator.allocate.event({
                  threadId,
                  providerSessionId,
                }),
                type: "runtime-request.updated",
                threadId,
                nodeId: request.nodeId,
                driver: input.entry.runtime.driver,
                occurredAt: now,
                payload: {
                  ...request,
                  status,
                  responseCapability: {
                    type: "not_resumable",
                    reason,
                  },
                  resolvedAt: now,
                },
              });

              const requestNode = projection.nodes.find((node) => node.id === request.nodeId);
              if (requestNode !== undefined) {
                events.push({
                  id: yield* idAllocator.allocate.event({
                    threadId,
                    providerSessionId,
                  }),
                  type: "node.updated",
                  threadId,
                  ...(requestNode.runId === null ? {} : { runId: requestNode.runId }),
                  nodeId: requestNode.id,
                  driver: input.entry.runtime.driver,
                  occurredAt: now,
                  payload: {
                    ...requestNode,
                    status: input.reason === "runtime_error" ? "failed" : "cancelled",
                    completedAt: now,
                  },
                });
              }

              const turnItem = projection.turnItems.find(
                (item) =>
                  (item.type === "approval_request" || item.type === "user_input_request") &&
                  item.requestId === request.id,
              );
              if (turnItem !== undefined) {
                events.push({
                  id: yield* idAllocator.allocate.event({
                    threadId,
                    providerSessionId,
                  }),
                  type: "turn-item.updated",
                  threadId,
                  ...(turnItem.runId === null ? {} : { runId: turnItem.runId }),
                  ...(turnItem.nodeId === null ? {} : { nodeId: turnItem.nodeId }),
                  driver: input.entry.runtime.driver,
                  occurredAt: now,
                  payload: {
                    ...turnItem,
                    status: input.reason === "runtime_error" ? "failed" : "cancelled",
                    completedAt: now,
                    updatedAt: now,
                  },
                });
              }
            }
          }

          if (events.length > 0) {
            yield* eventSink.write({ events, guardProviderRequestUpdates: true });
          }
        });

      // Records a released session as stopped and resolves the live runtime
      // requests it left. Each write runs even if the other fails. Once a
      // replacement session opens with the same id, it owns the session status,
      // so only the requests are settled.
      const writeReleaseRecords = (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        readonly detail?: string;
        readonly releasedAt: DateTime.Utc;
        readonly replaced: boolean;
      }) =>
        Effect.all(
          [
            input.replaced
              ? Effect.succeed(Exit.void)
              : Effect.exit(writeReleasedSessionEvents(input)),
            Effect.exit(
              writeReleasedRuntimeRequestEvents(input).pipe(
                input.entry.requestEventPermit.withPermits(1),
              ),
            ),
          ],
          { concurrency: 1 },
        ).pipe(Effect.flatMap(Exit.asVoidAll));

      // The session already left the live map, so a later release finds
      // nothing to do. Without a retry the UI would keep a ready session and
      // answerable approvals until a server restart. Each attempt holds the
      // session's open lock, so it sees a replacement that opened meanwhile.
      const retryReleaseRecords = (
        input: Omit<Parameters<typeof writeReleaseRecords>[0], "replaced">,
      ) => {
        const providerSessionId = input.entry.runtime.providerSessionId;
        const attempt = Effect.gen(function* () {
          const exit = yield* Effect.exit(
            sessionOpen.withLock(
              providerSessionId,
              Effect.gen(function* () {
                const replaced = (yield* Ref.get(sessions)).has(sessionKey(providerSessionId));
                yield* writeReleaseRecords({ ...input, replaced });
              }),
            ),
          );
          if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return yield* exit;
          yield* Effect.logWarning("orchestration-v2.provider-session-release-records-failed", {
            providerSessionId,
            cause: exit.cause,
          });
          // A failed SQL commit is a defect, so every failure but interruption
          // is retried.
          return yield* Effect.fail(exit.cause);
        });
        return attempt.pipe(
          Effect.retry({
            schedule: Schedule.exponential("1 second").pipe(
              Schedule.modifyDelay(({ duration }) =>
                Effect.succeed(Duration.min(duration, Duration.seconds(30))),
              ),
            ),
          }),
          Effect.delay("1 second"),
          FiberSet.run(releaseRecordRetries),
        );
      };

      const logReleaseFailure =
        (providerSessionId: ProviderSessionId) =>
        <E, R>(release: Effect.Effect<void, E, R>) =>
          release.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.provider-session-release-failed", {
                providerSessionId,
                cause,
              }),
            ),
          );

      // Removes the live entry and reads the request cleanup cutoff while
      // holding the entry's request permit. A request the event pump is
      // persisting for this runtime lands before the cutoff, and once the
      // entry is gone the pump persists no more for it. A replacement's
      // requests come after its own open.
      const removeLiveEntry = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly onlyIfIdleGeneration?: number;
        readonly onlyIfUnpublished?: true;
        readonly expectedRuntime?: ProviderAdapter.ProviderAdapterV2SessionRuntime;
      }): Effect.Effect<readonly [Option.Option<LiveSessionEntry>, DateTime.Utc]> =>
        Effect.gen(function* () {
          const key = sessionKey(input.providerSessionId);
          const candidate = (yield* Ref.get(sessions)).get(key);
          if (
            candidate === undefined ||
            (input.expectedRuntime !== undefined && candidate.runtime !== input.expectedRuntime)
          ) {
            return [Option.none<LiveSessionEntry>(), yield* DateTime.now] as const;
          }
          const removed = yield* Effect.zip(
            Ref.modify(sessions, (current) => {
              const existing = current.get(key);
              if (existing !== candidate) {
                return [existing === undefined ? "gone" : "changed", current] as const;
              }
              if (input.onlyIfUnpublished && existing.published) return ["kept", current] as const;
              if (
                input.onlyIfIdleGeneration !== undefined &&
                (existing.busyTurns.size > 0 ||
                  existing.idleGeneration !== input.onlyIfIdleGeneration)
              ) {
                return ["kept", current] as const;
              }
              const updated = new Map(current);
              updated.delete(key);
              return ["removed", updated] as const;
            }),
            DateTime.now,
          ).pipe(candidate.requestEventPermit.withPermits(1));
          const [outcome, releasedAt] = removed;
          // Another entry took this id while the permit was held; release it instead.
          if (outcome === "changed") return yield* removeLiveEntry(input);
          return [
            outcome === "removed" ? Option.some(candidate) : Option.none<LiveSessionEntry>(),
            releasedAt,
          ] as const;
        });

      // Scope close can wedge on a misbehaving adapter finalizer (e.g. a
      // provider process that never yields its message stream). Time-box it so
      // the caller, and any lock or worker it holds, moves on and leaves a
      // diagnosable trail. A close that finishes late is still logged.
      const closeScopeWithin = (
        scope: Scope.Closeable,
        annotations: { readonly providerSessionId?: ProviderSessionId; readonly reason: string },
      ) =>
        Effect.gen(function* () {
          const completion = yield* Deferred.make<Exit.Exit<void>>();
          if (annotations.providerSessionId !== undefined) {
            const pending = pendingPhysicalCloses.get(annotations.providerSessionId) ?? new Set();
            pending.add(completion);
            pendingPhysicalCloses.set(annotations.providerSessionId, pending);
          }
          const closeFiber = yield* Scope.close(scope, Exit.void).pipe(
            Effect.exit,
            Effect.tap((exit) => Deferred.succeed(completion, exit)),
            Effect.forkDetach({ startImmediately: true }),
          );
          const closeExit = yield* Fiber.join(closeFiber).pipe(
            Effect.timeoutOption(RELEASE_SCOPE_CLOSE_TIMEOUT_MS),
          );
          if (
            annotations.providerSessionId !== undefined &&
            Option.isSome(closeExit) &&
            Exit.isSuccess(closeExit.value)
          ) {
            const pending = pendingPhysicalCloses.get(annotations.providerSessionId);
            pending?.delete(completion);
            if (pending?.size === 0) pendingPhysicalCloses.delete(annotations.providerSessionId);
          }
          if (Option.isNone(closeExit)) {
            yield* Effect.logWarning("orchestration-v2.provider-session-scope-close-timeout", {
              ...annotations,
              timeoutMs: RELEASE_SCOPE_CLOSE_TIMEOUT_MS,
            });
            yield* Fiber.join(closeFiber).pipe(
              Effect.flatMap((exit) =>
                Exit.isFailure(exit)
                  ? Effect.logWarning("orchestration-v2.provider-session-scope-close-failed", {
                      ...annotations,
                      cause: exit.cause,
                    })
                  : Effect.sync(() => {
                      if (annotations.providerSessionId === undefined) return;
                      const pending = pendingPhysicalCloses.get(annotations.providerSessionId);
                      pending?.delete(completion);
                      if (pending?.size === 0)
                        pendingPhysicalCloses.delete(annotations.providerSessionId);
                    }).pipe(
                      Effect.andThen(
                        Effect.logInfo(
                          "orchestration-v2.provider-session-scope-close-completed-late",
                          annotations,
                        ),
                      ),
                    ),
              ),
              Effect.forkDetach,
            );
          }
          return closeExit;
        });

      const confirmPhysicalClose = (providerSessionId: ProviderSessionId) =>
        Effect.gen(function* () {
          for (const completion of pendingPhysicalCloses.get(providerSessionId) ?? []) {
            if (!(yield* Deferred.isDone(completion)))
              return yield* Effect.fail(
                new Error("The original provider source has not confirmed retirement"),
              );
            const exit = yield* Deferred.await(completion);
            if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause);
            pendingPhysicalCloses.get(providerSessionId)?.delete(completion);
          }
          if (pendingPhysicalCloses.get(providerSessionId)?.size === 0)
            pendingPhysicalCloses.delete(providerSessionId);
        });

      const releaseEntry = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly reason: ProviderSessionReleaseReason;
        readonly detail?: string;
        readonly cause?: Cause.Cause<ProviderAdapter.ProviderAdapterV2Error>;
        readonly cancelIdleFiber?: boolean;
        readonly onlyIfIdleGeneration?: number;
        readonly onlyIfUnpublished?: true;
        readonly gracefulSubscribers?: boolean;
        readonly terminalPublished?: Deferred.Deferred<void>;
        readonly expectedRuntime?: ProviderAdapter.ProviderAdapterV2SessionRuntime;
      }) =>
        Effect.acquireUseRelease(
          removeLiveEntry(input),
          ([entry, releasedAt]) =>
            Option.match(entry, {
              onNone: () => Effect.void,
              onSome: (entry) =>
                Effect.gen(function* () {
                  if (input.reason === "runtime_error") {
                    yield* Effect.logError("orchestration-v2.driver-session.runtime-retired", {
                      providerSessionId: input.providerSessionId,
                      cause: input.cause ?? input.detail,
                    });
                  }
                  if (input.cancelIdleFiber !== false) {
                    yield* cancelIdleFiber(entry.idleFiber);
                  }
                  if (input.expectedRuntime !== undefined) {
                    // Expire source proof and authentication before a potentially
                    // slow native finalizer can hold the cancelled incarnation open.
                    yield* Scope.close(entry.nativeBindingScope, Exit.void);
                    yield* Effect.forEach(
                      entry.mcpCredentialIdByThread,
                      ([threadId, credentialId]) =>
                        clearMcpSession(threadId, entry.runtime.instanceId, credentialId),
                      { discard: true },
                    );
                  }
                  if (input.gracefulSubscribers === true) {
                    if (input.terminalPublished !== undefined) {
                      // Native Stop already queued its terminal frame. Revoke
                      // tools immediately, then let that exact frame reach its
                      // subscribers before ending the physical connection.
                      yield* Deferred.await(input.terminalPublished).pipe(
                        Effect.timeoutOption("2 seconds"),
                        Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
                      );
                    }
                    yield* endSubscribers(entry);
                  } else if (input.reason === "server_shutdown") {
                    yield* closeSubscribers(entry);
                  } else {
                    yield* failSubscribers(
                      entry,
                      input.cause ?? input.detail ?? `Provider session released: ${input.reason}.`,
                    );
                  }
                  const closeExit = yield* closeScopeWithin(entry.scope, {
                    providerSessionId: input.providerSessionId,
                    reason: input.reason,
                  });
                  if (!entry.published) return;
                  const records = {
                    entry,
                    reason: input.reason,
                    ...(input.detail === undefined ? {} : { detail: input.detail }),
                    releasedAt,
                  };
                  const recorded = yield* Effect.exit(
                    writeReleaseRecords({ ...records, replaced: false }),
                  );
                  if (Exit.isFailure(recorded)) {
                    yield* retryReleaseRecords(records);
                    return yield* recorded;
                  }
                  if (Option.isSome(closeExit) && Exit.isFailure(closeExit.value)) {
                    return yield* Effect.failCause(closeExit.value.cause);
                  }
                }).pipe(
                  withMetrics({
                    counter: providerSessionsTotal,
                    attributes: {
                      provider: entry.runtime.driver,
                      operation: "release",
                      reason: input.reason,
                    },
                  }),
                ),
            }),
          ([entry]) =>
            Option.match(entry, {
              onNone: () => Effect.void,
              onSome: (entry) =>
                // Revoke every credential this session recorded, including for
                // threads that detached without re-attaching: the provider
                // process is gone, so nothing holds them anymore. Skip threads
                // a live replacement session took over, since credential reuse
                // means the replacement may hold this very credential.
                Ref.get(sessions).pipe(
                  Effect.flatMap((current) =>
                    Effect.forEach(
                      entry.mcpCredentialIdByThread,
                      ([threadId, mcpCredentialId]) => {
                        // Id-sensitive: a stale record for the same thread but
                        // a DIFFERENT credential (left behind by an old session
                        // the thread rotated away from) must not veto revoking
                        // this session's own credential, or it leaks forever.
                        // A reservation means an in-flight open is configuring
                        // a provider process with this credential right now;
                        // revoking it here would strand that process (eager
                        // adapters cannot pick up a rotated token).
                        const heldElsewhere =
                          isMcpCredentialReserved(threadId, mcpCredentialId) ||
                          Array.from(current.values()).some(
                            (other) =>
                              other !== entry &&
                              other.runtime.instanceId === entry.runtime.instanceId &&
                              (other.attachedThreadIds.has(threadId) ||
                                other.mcpCredentialIdByThread.get(threadId) === mcpCredentialId),
                          );
                        return heldElsewhere
                          ? Effect.void
                          : clearMcpSession(threadId, entry.runtime.instanceId, mcpCredentialId);
                      },
                      { discard: true },
                    ),
                  ),
                ),
            }),
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.fail(
              new ProviderSessionReleaseError({
                providerSessionId: input.providerSessionId,
                reason: input.reason,
                cause,
              }),
            ),
          ),
        );

      const isSupersededDedicatedSession = Effect.fnUntraced(function* (entry: LiveSessionEntry) {
        if (
          entry.supportsMultipleProviderThreads ||
          !entry.published ||
          entry.attachedThreadIds.size === 0
        ) {
          return false;
        }
        const instanceId = entry.runtime.instanceId;
        const currentThread = yield* Effect.findFirst(entry.attachedThreadIds, (threadId) =>
          projectionStore.getThread(threadId).pipe(
            Effect.map((thread) => thread.providerInstanceId === instanceId),
            // A failed read cannot establish that this Thread changed Agents.
            Effect.orElseSucceed(() => true),
          ),
        );
        return Option.isNone(currentThread);
      });

      // Annotated to break the releaseIfStillIdle <-> scheduleIdleReleaseInternal
      // inference cycle introduced by the pin re-arm below.
      const releaseIfStillIdle = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly generation: number;
      }): Effect.Effect<void> =>
        Effect.gen(function* () {
          const current = yield* Ref.get(sessions);
          const key = sessionKey(input.providerSessionId);
          const entry = current.get(key);
          if (
            entry === undefined ||
            entry.busyTurns.size > 0 ||
            entry.idleGeneration !== input.generation
          ) {
            return;
          }
          // Capture runtime identity before yielding: a replacement session
          // can reuse the same providerSessionId while this fiber is parked.
          const probedRuntime = entry.runtime;
          const hasPendingWork =
            probedRuntime.hasPendingBackgroundWork === undefined
              ? false
              : yield* probedRuntime.hasPendingBackgroundWork.pipe(
                  Effect.catchCause(() => Effect.succeed(undefined)),
                );
          const now = yield* Clock.currentTimeMillis;
          if (hasPendingWork) {
            const pinnedSinceMs = entry.pinnedSinceMs ?? entry.lastActivityAtMs + idlePinCheckMs;
            if (now - pinnedSinceMs < maxIdlePinMs) {
              const shouldContinuePin = yield* Ref.modify(sessions, (latest) => {
                const latestEntry = latest.get(key);
                if (
                  latestEntry === undefined ||
                  latestEntry.busyTurns.size > 0 ||
                  latestEntry.idleGeneration !== input.generation ||
                  latestEntry.runtime !== probedRuntime
                ) {
                  return [false, latest] as const;
                }
                const updated = new Map(latest);
                updated.set(key, { ...latestEntry, pinnedSinceMs });
                return [true, updated] as const;
              });
              if (!shouldContinuePin) {
                // Generation or runtime advanced while we probed pending work;
                // the current owner of the entry owns idle release.
                return;
              }
              yield* Effect.logInfo("orchestration-v2.driver-session.idle-release-deferred", {
                providerSessionId: input.providerSessionId,
                pinnedForMs: now - pinnedSinceMs,
              });
              // Re-check on this fiber after another idle window. Do not call
              // scheduleIdleReleaseInternal: that cancels entry.idleFiber, which
              // is this fiber, and can self-deadlock on Fiber.interrupt.
              yield* Effect.sleep(Duration.millis(idlePinCheckMs));
              return yield* releaseIfStillIdle(input);
            }
            yield* Effect.logWarning("orchestration-v2.driver-session.idle-release-pin-expired", {
              providerSessionId: input.providerSessionId,
              pinnedForMs: now - pinnedSinceMs,
            });
          }
          const remainingMs = entry.lastActivityAtMs + idleTimeoutMs - now;
          const keepWarm = yield* sessionOpen.withLock(
            input.providerSessionId,
            Effect.gen(function* () {
              const latest = (yield* Ref.get(sessions)).get(key);
              if (
                latest?.runtime !== probedRuntime ||
                latest.busyTurns.size > 0 ||
                latest.idleGeneration !== input.generation
              ) {
                return false;
              }
              const superseded =
                hasPendingWork === false && (yield* isSupersededDedicatedSession(latest));
              if (!hasPendingWork && !superseded && remainingMs > 0) return true;
              // The projection read can yield to a turn start. Release checks
              // the generation again, and a reopen waits for the release records.
              yield* releaseEntry({
                providerSessionId: input.providerSessionId,
                reason: superseded ? "agent_superseded" : "idle_timeout",
                cancelIdleFiber: false,
                onlyIfIdleGeneration: input.generation,
                expectedRuntime: probedRuntime,
              }).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("orchestration-v2.driver-session.idle-release-failed", {
                    providerSessionId: input.providerSessionId,
                    cause,
                  }),
                ),
              );
              return false;
            }),
          );
          if (keepWarm) {
            yield* Effect.sleep(Duration.millis(remainingMs));
            return yield* releaseIfStillIdle(input);
          }
        });

      // One sweep at a time. A completion or an open during a sweep schedules
      // another pass, and the exact-generation fence protects reactivated entries.
      const pruneIdlePool = Effect.gen(function* () {
        const idle = [...(yield* Ref.get(sessions)).values()]
          .filter((entry) => entry.idleFiber !== null && entry.busyTurns.size === 0)
          .sort((a, b) => a.activityOrder - b.activityOrder);
        if (idle.length <= maxIdleSessions) return;

        const evictable = yield* Effect.filter(idle, (entry) =>
          (entry.runtime.hasPendingBackgroundWork ?? Effect.succeed(false)).pipe(
            Effect.orElseSucceed(() => true),
            Effect.map((pinned) => !pinned),
          ),
        );
        const excess = evictable.length - maxIdleSessions;
        if (excess <= 0) return;
        for (const entry of evictable.slice(0, excess)) {
          const providerSessionId = entry.runtime.providerSessionId;
          yield* sessionOpen.withLock(
            providerSessionId,
            releaseEntry({
              providerSessionId,
              reason: "idle_budget",
              onlyIfIdleGeneration: entry.idleGeneration,
              expectedRuntime: entry.runtime,
            }).pipe(logReleaseFailure(providerSessionId)),
          );
        }
      });
      yield* Queue.take(idlePoolChanged).pipe(
        Effect.andThen(pruneIdlePool),
        Effect.andThen(Effect.suspend(() => pruneIdleThreads)),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not trim idle provider sessions", { cause }),
        ),
        Effect.forever,
        Effect.forkIn(layerScope),
      );

      const withActivityError = <A, E, R>(
        providerSessionId: ProviderSessionId,
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, ProviderSessionActivityError, R> =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.fail(
              new ProviderSessionActivityError({
                providerSessionId,
                cause,
              }),
            ),
          ),
        );

      // Provider activity restarts the pin budget, so background work that keeps
      // reporting progress (a long Claude workflow) is never cut off; only work
      // that went silent for maxIdlePinMs is released.
      const scheduleIdleReleaseInternal = (
        providerSessionId: ProviderSessionId,
        options?: { readonly providerActivity?: boolean; readonly nativeGeneration?: number },
      ) =>
        Effect.gen(function* () {
          const key = sessionKey(providerSessionId);
          const lastActivityAtMs = yield* Clock.currentTimeMillis;
          const next = yield* Ref.modify(sessions, (latest) => {
            const entry = latest.get(key);
            if (
              entry === undefined ||
              entry.busyTurns.size > 0 ||
              (options?.nativeGeneration !== undefined &&
                entry.exposedRuntime.nativeGeneration !== options.nativeGeneration)
            ) {
              return [undefined, latest] as const;
            }
            const updated = new Map(latest);
            const generation = entry.idleGeneration + 1;
            updated.set(key, {
              ...entry,
              idleGeneration: generation,
              idleFiber: null,
              lastActivityAtMs,
              activityOrder: ++activityOrder,
              ...(options?.providerActivity === true ? { pinnedSinceMs: null } : {}),
            });
            return [
              { previous: entry.idleFiber, generation, runtime: entry.runtime },
              updated,
            ] as const;
          });
          if (!next) return;
          yield* cancelIdleFiber(next.previous);
          const idleFiber = yield* Effect.sleep(Duration.millis(idlePinCheckMs)).pipe(
            Effect.andThen(releaseIfStillIdle({ providerSessionId, generation: next.generation })),
            Effect.forkIn(layerScope),
          );
          const registered = yield* Ref.modify(sessions, (latest) => {
            const entry = latest.get(key);
            if (
              entry === undefined ||
              entry.runtime !== next.runtime ||
              entry.idleGeneration !== next.generation ||
              entry.busyTurns.size > 0
            )
              return [false, latest] as const;
            return [true, new Map(latest).set(key, { ...entry, idleFiber })] as const;
          });
          if (!registered) return yield* cancelIdleFiber(idleFiber);
          yield* Queue.offer(idlePoolChanged, undefined);
        });

      const scheduleIdleRelease = (providerSessionId: ProviderSessionId) =>
        withActivityError(providerSessionId, scheduleIdleReleaseInternal(providerSessionId));

      const touchActivity = (
        providerSessionId: ProviderSessionId,
        options?: { readonly providerActivity?: boolean },
      ) =>
        withActivityError(
          providerSessionId,
          Effect.gen(function* () {
            const lastActivityAtMs = yield* Clock.currentTimeMillis;
            yield* Ref.update(sessions, (current) => {
              const entry = current.get(sessionKey(providerSessionId));
              if (entry === undefined) {
                return current;
              }
              const updated = new Map(current);
              updated.set(sessionKey(providerSessionId), {
                ...entry,
                lastActivityAtMs,
              });
              return updated;
            });
            yield* scheduleIdleReleaseInternal(providerSessionId, options);
          }),
        );

      /** Returns the runtime the thread was attached to, or undefined if it already was. */
      const attachThread = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
      }) =>
        withActivityError(
          input.providerSessionId,
          Ref.modify(sessions, (current) => {
            const entry = current.get(sessionKey(input.providerSessionId));
            if (entry === undefined || entry.attachedThreadIds.has(input.threadId)) {
              return [undefined, current] as const;
            }
            const updated = new Map(current);
            updated.set(sessionKey(input.providerSessionId), {
              ...entry,
              attachedThreadIds: new Set([...entry.attachedThreadIds, input.threadId]),
            });
            return [entry.runtime, updated] as const;
          }),
        );

      /**
       * Undoes an attach to `runtime`. A replacement session that reopened under
       * the same id since is left alone.
       */
      const removeThreadAttachment = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
      }) =>
        Ref.update(sessions, (current) => {
          const key = sessionKey(input.providerSessionId);
          const entry = current.get(key);
          if (
            entry === undefined ||
            entry.runtime !== input.runtime ||
            !entry.attachedThreadIds.has(input.threadId)
          ) {
            return current;
          }
          const attachedThreadIds = new Set(entry.attachedThreadIds);
          attachedThreadIds.delete(input.threadId);
          const loadedProviderThreadKeyByThread = new Map(entry.loadedProviderThreadKeyByThread);
          loadedProviderThreadKeyByThread.delete(input.threadId);
          const updated = new Map(current);
          updated.set(key, {
            ...entry,
            attachedThreadIds,
            loadedProviderThreadKeyByThread,
          });
          return updated;
        });

      const isProviderThreadLoaded = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerThreadKey: string;
      }) =>
        Ref.get(sessions).pipe(
          Effect.map(
            (current) =>
              current
                .get(sessionKey(input.providerSessionId))
                ?.loadedProviderThreadKeyByThread.get(input.threadId) === input.providerThreadKey,
          ),
        );

      const markProviderThreadLoaded = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerThreadKey: string;
        readonly providerThread: OrchestrationV2ProviderThread;
      }) =>
        Ref.update(sessions, (current) => {
          const key = sessionKey(input.providerSessionId);
          const entry = current.get(key);
          if (entry === undefined) {
            return current;
          }
          const loadedProviderThreadKeyByThread = new Map(entry.loadedProviderThreadKeyByThread);
          loadedProviderThreadKeyByThread.set(input.threadId, input.providerThreadKey);
          const idleThreadUnloads = new Map(entry.idleThreadUnloads);
          const previous = idleThreadUnloads.get(input.threadId);
          if (entry.supportsMultipleProviderThreads)
            idleThreadUnloads.set(input.threadId, {
              providerThread: input.providerThread,
              generation: previous?.generation ?? 0,
              fiber: previous?.fiber ?? null,
              idleOrder: null,
            });
          const updated = new Map(current);
          updated.set(key, { ...entry, loadedProviderThreadKeyByThread, idleThreadUnloads });
          return updated;
        }).pipe(
          // Not every load is followed by a turn: opening a chat loads it too, to
          // predict the next message. The budget must leave it alone only while its
          // turn may still be in preparation.
          Effect.andThen(
            scheduleThreadUnload(
              input.providerSessionId,
              input.providerThread.id,
              "unless-turn-starts",
            ),
          ),
        );

      const ensureThreadAttached = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerInstanceId: ProviderInstanceId;
        readonly desktopPreparation?: DesktopPreparation | undefined;
      }) =>
        Effect.suspend(() => {
          let attachedTo: ProviderAdapter.ProviderAdapterV2SessionRuntime | undefined;
          let preparedForCleanup: PreparedMcpCredential | undefined;
          let reservationDropped = false;
          const dropReservation = () => {
            if (!reservationDropped && preparedForCleanup?.mcpCredentialId !== undefined) {
              reservationDropped = true;
              dropMcpCredentialReservation(input.threadId, preparedForCleanup.mcpCredentialId);
            }
          };
          // The whole attach, including undoing a failed one, holds the
          // thread's lock: a concurrent attach of the same thread waits, so it
          // never sees an attachment that this call is about to roll back.
          const attach = Effect.gen(function* () {
            const attached = yield* attachThread(input).pipe(
              // Recorded with no gap for an interrupt: cleanup undoes only an
              // attach this call made, never one an earlier open made.
              Effect.tap((runtime) => Effect.sync(() => (attachedTo = runtime))),
              Effect.uninterruptible,
            );
            const key = sessionKey(input.providerSessionId);
            const entry = (yield* Ref.get(sessions)).get(key);
            if (entry === undefined) return;

            if (attached === undefined) {
              if (options.configureMcp === false) return;
              // Keep the attached process's credential and refresh its desktop configuration.
              // If the credential is gone, fall through to preparation and bind the replacement.
              const usable = yield* mcpPrepareLock.withLock(
                input.threadId,
                Effect.gen(function* () {
                  const existing = yield* mcpSessions.read(
                    input.threadId,
                    input.providerInstanceId,
                  );
                  if (
                    existing === undefined ||
                    entry.mcpCredentialIdByThread.get(input.threadId) !== existing.providerSessionId
                  )
                    return false;
                  const resolved = yield* mcpSessionRegistry.resolve(
                    existing.authorizationHeader.replace(/^Bearer\s+/, ""),
                  );
                  if (resolved === undefined) return false;
                  const updated = yield* withDesktopTools(existing, input.desktopPreparation);
                  if (updated !== existing) yield* mcpSessions.set(updated);
                  return true;
                }),
              );
              if (usable) return;
            }

            const prepared = yield* prepareMcpSession(
              input.threadId,
              input.providerInstanceId,
              entry.runtime.driver,
              input.desktopPreparation,
            );
            preparedForCleanup = prepared;
            const { mcpCredentialId } = prepared;
            if (
              mcpCredentialId !== undefined &&
              entry.mcpCredentialIdByThread.get(input.threadId) !== mcpCredentialId
            ) {
              if (
                entry.exposedRuntime.nativeGeneration !== undefined &&
                executionHost.registerNativeSession !== undefined
              ) {
                yield* executionHost
                  .registerNativeSession({
                    credentialId: mcpCredentialId,
                    providerSessionId: input.providerSessionId,
                    nativeGeneration: entry.exposedRuntime.nativeGeneration,
                  })
                  .pipe(Effect.provideService(Scope.Scope, entry.nativeBindingScope));
              }
              yield* Ref.update(sessions, (current) => {
                const latest = current.get(key);
                if (latest?.runtime !== entry.runtime) return current;
                const mcpCredentialIdByThread = new Map(latest.mcpCredentialIdByThread);
                mcpCredentialIdByThread.set(input.threadId, mcpCredentialId);
                return new Map(current).set(key, { ...latest, mcpCredentialIdByThread });
              });
            }
            if (attached === undefined) return;
            yield* withActivityError(
              input.providerSessionId,
              writeProviderSessionEvents({
                runtime: entry.runtime,
                threadIds: [input.threadId],
                type: "provider-session.attached",
                payload: entry.runtime.providerSession,
              }),
            );
          }).pipe(
            // Undo only a new attachment. A repair of an existing attachment can
            // also fail before recording its new credential.
            Effect.onError(() => {
              const rollback =
                attachedTo === undefined
                  ? Effect.void
                  : removeThreadAttachment({ ...input, runtime: attachedTo });
              return rollback.pipe(
                Effect.andThen(
                  Effect.gen(function* () {
                    dropReservation();
                    // Another live process of the same instance may hold a
                    // reused credential across a workspace handoff.
                    if (preparedForCleanup?.issued !== true) return;
                    const { mcpCredentialId } = preparedForCleanup;
                    if (isMcpCredentialReserved(input.threadId, mcpCredentialId)) return;
                    const current = yield* Ref.get(sessions);
                    const heldElsewhere = Array.from(current.values()).some(
                      (other) =>
                        other.runtime.instanceId === input.providerInstanceId &&
                        other.runtime !== attachedTo &&
                        other.mcpCredentialIdByThread.get(input.threadId) === mcpCredentialId,
                    );
                    if (!heldElsewhere)
                      yield* clearMcpSession(
                        input.threadId,
                        input.providerInstanceId,
                        mcpCredentialId,
                      );
                  }),
                ),
              );
            }),
          );
          return threadAttachment.withLock(threadAttachmentKey(input), attach).pipe(
            // The entry's own record (written above while the thread is
            // attached) guards the credential from here on; the reservation
            // is only needed until then. Ensuring covers defects/interrupts.
            Effect.ensuring(Effect.sync(dropReservation)),
          );
        });

      const markBusy = (providerSessionId: ProviderSessionId, turnKey: string) =>
        withActivityError(
          providerSessionId,
          Effect.gen(function* () {
            const key = sessionKey(providerSessionId);
            const now = yield* Clock.currentTimeMillis;
            const idleFiber = yield* Ref.modify(sessions, (current) => {
              const entry = current.get(key);
              if (entry === undefined) {
                return [null, current] as const;
              }
              const updated = new Map(current);
              updated.set(key, {
                ...entry,
                busyTurns: new Set(entry.busyTurns).add(turnKey),
                idleGeneration: entry.idleGeneration + 1,
                idleFiber: null,
                lastActivityAtMs: now,
                pinnedSinceMs: null,
              });
              return [entry.idleFiber, updated] as const;
            });
            yield* cancelIdleFiber(idleFiber);
          }),
        );

      // Clearing a turn that is not marked busy (one whose failed start already
      // cleared it, or a subagent turn the manager never started) only
      // records activity.
      const markIdle = (
        providerSessionId: ProviderSessionId,
        providerThreadId: ProviderThreadId,
        runOrdinal: number,
        place?: IdleThreadPlace,
      ) =>
        withActivityError(
          providerSessionId,
          Effect.gen(function* () {
            const key = sessionKey(providerSessionId);
            const now = yield* Clock.currentTimeMillis;
            yield* Ref.update(sessions, (current) => {
              const entry = current.get(key);
              if (entry === undefined) {
                return current;
              }
              const busyTurns = new Set(entry.busyTurns);
              busyTurns.delete(busyTurnKey(providerThreadId, runOrdinal));
              const updated = new Map(current);
              updated.set(key, {
                ...entry,
                busyTurns,
                lastActivityAtMs: now,
              });
              return updated;
            });
            yield* scheduleIdleReleaseInternal(providerSessionId);
            yield* scheduleThreadUnload(providerSessionId, providerThreadId, place);
          }),
        );

      const hasBusyTurn = (entry: LiveSessionEntry, providerThreadId: ProviderThreadId) => {
        const prefix = busyTurnPrefix(providerThreadId);
        for (const turnKey of entry.busyTurns) {
          if (turnKey.startsWith(prefix)) return true;
        }
        return false;
      };

      const updateIdleThreadUnload = (
        providerSessionId: ProviderSessionId,
        threadId: ThreadId,
        update: (current: IdleThreadUnload | undefined) => IdleThreadUnload | undefined,
      ) =>
        Ref.modify(sessions, (current) => {
          const key = sessionKey(providerSessionId);
          const entry = current.get(key);
          if (entry === undefined) return [undefined, current] as const;
          const previous = entry.idleThreadUnloads.get(threadId);
          const next = update(previous);
          const idleThreadUnloads = new Map(entry.idleThreadUnloads);
          if (next === undefined) idleThreadUnloads.delete(threadId);
          else idleThreadUnloads.set(threadId, next);
          const updated = new Map(current);
          updated.set(key, { ...entry, idleThreadUnloads });
          return [previous, updated] as const;
        });

      /**
       * Starts tracking the provider thread an app thread runs its turns on, and
       * stops any unload pending for it. Called before the thread is resumed or
       * given a turn, so an unload cannot land between a resume that found the
       * thread loaded and the turn that relies on it.
       */
      const holdThreadLoaded = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerThread: OrchestrationV2ProviderThread;
      }) =>
        Effect.gen(function* () {
          const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
          if (
            entry === undefined ||
            !entry.supportsMultipleProviderThreads ||
            entry.exposedRuntime.unloadThread === undefined ||
            input.providerThread.nativeThreadRef === null
          ) {
            return;
          }
          const previous = yield* updateIdleThreadUnload(
            input.providerSessionId,
            input.threadId,
            (current) => ({
              providerThread: input.providerThread,
              generation: (current?.generation ?? 0) + 1,
              fiber: null,
              idleOrder: null,
            }),
          );
          yield* cancelIdleFiber(previous?.fiber ?? null);
        });

      /**
       * A shared runtime never goes idle while any of its threads is in use, so
       * its threads idle one by one: a thread with no turn for
       * `idleThreadTimeoutMs`, or the longest idle beyond `maxIdleThreads`, is
       * unloaded from the runtime, along with the native MCP servers it started.
       * Its next turn's resume loads it again.
       */
      const scheduleThreadUnload = (
        providerSessionId: ProviderSessionId,
        providerThreadId: ProviderThreadId,
        place: IdleThreadPlace = "now",
      ) =>
        Effect.gen(function* () {
          const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
          if (entry === undefined || hasBusyTurn(entry, providerThreadId)) return;
          const tracked = Array.from(entry.idleThreadUnloads).find(
            ([, pending]) => pending.providerThread.id === providerThreadId,
          );
          if (tracked === undefined) return;
          const [threadId, pending] = tracked;
          const generation = pending.generation + 1;
          const idleOrder = ++activityOrder;
          const preparationMs = Math.min(idleThreadTimeoutMs, TURN_PREPARATION_MS);
          const idle =
            place === "unless-turn-starts"
              ? Effect.sleep(Duration.millis(preparationMs)).pipe(
                  Effect.andThen(
                    updateIdleThreadUnload(providerSessionId, threadId, (current) =>
                      current?.generation === generation ? { ...current, idleOrder } : current,
                    ),
                  ),
                  Effect.andThen(Queue.offer(idlePoolChanged, undefined)),
                  Effect.andThen(
                    Effect.sleep(Duration.millis(idleThreadTimeoutMs - preparationMs)),
                  ),
                )
              : Effect.sleep(Duration.millis(idleThreadTimeoutMs));
          const fiber = yield* idle.pipe(
            Effect.andThen(unloadExpiredThread({ providerSessionId, threadId, generation })),
            Effect.forkIn(layerScope),
          );
          // A turn that started meanwhile already moved the generation on.
          const previous = yield* updateIdleThreadUnload(providerSessionId, threadId, (current) =>
            current?.generation === pending.generation
              ? {
                  ...current,
                  generation,
                  fiber,
                  idleOrder: place === "now" ? idleOrder : null,
                }
              : current,
          );
          if (previous?.generation !== pending.generation) return yield* cancelIdleFiber(fiber);
          yield* cancelIdleFiber(previous.fiber);
          yield* Queue.offer(idlePoolChanged, undefined);
        });

      // Unloading stops the native thread's background terminals, so a thread
      // still running background work stays loaded and outside the budget.
      const threadHasPendingWork = (entry: LiveSessionEntry, thread: IdleThreadUnload) =>
        (
          entry.runtime.hasPendingBackgroundWorkForThread?.(thread.providerThread) ??
          Effect.succeed(false)
        ).pipe(Effect.catchCause(() => Effect.succeed(false)));

      const unloadIdleThread = (input: IdleThread) =>
        threadAttachment.withLock(
          threadAttachmentKey(input),
          Effect.gen(function* () {
            const key = sessionKey(input.providerSessionId);
            const entry = (yield* Ref.get(sessions)).get(key);
            const pending = entry?.idleThreadUnloads.get(input.threadId);
            const unloadThread = entry?.exposedRuntime.unloadThread;
            if (
              entry === undefined ||
              pending === undefined ||
              pending.generation !== input.generation ||
              unloadThread === undefined ||
              !entry.attachedThreadIds.has(input.threadId) ||
              hasBusyTurn(entry, pending.providerThread.id)
            ) {
              return "skipped" as const;
            }
            if (yield* threadHasPendingWork(entry, pending)) return "deferred" as const;
            const unloading = yield* Ref.modify(sessions, (current) => {
              const latest = current.get(key);
              if (
                latest?.runtime !== entry.runtime ||
                latest.idleThreadUnloads.get(input.threadId)?.generation !== input.generation
              ) {
                return [false, current] as const;
              }
              const loadedProviderThreadKeyByThread = new Map(
                latest.loadedProviderThreadKeyByThread,
              );
              loadedProviderThreadKeyByThread.delete(input.threadId);
              const idleThreadUnloads = new Map(latest.idleThreadUnloads);
              idleThreadUnloads.delete(input.threadId);
              const updated = new Map(current);
              updated.set(key, {
                ...latest,
                loadedProviderThreadKeyByThread,
                idleThreadUnloads,
              });
              return [true, updated] as const;
            });
            if (!unloading) return "skipped" as const;
            yield* unloadThread({ providerThread: pending.providerThread }).pipe(
              Effect.timeout(UNLOAD_THREAD_TIMEOUT_MS),
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.driver-session.idle-unload-failed", {
                  providerSessionId: input.providerSessionId,
                  threadId: input.threadId,
                  providerThreadId: pending.providerThread.id,
                  cause,
                }),
              ),
            );
            return "unloaded" as const;
          }),
        );

      const unloadExpiredThread = (input: IdleThread): Effect.Effect<void> =>
        Effect.gen(function* () {
          // Re-check on this fiber after another idle window, outside the
          // lock so the thread's next attach is not held up meanwhile.
          while ((yield* unloadIdleThread(input)) === "deferred")
            yield* Effect.sleep(Duration.millis(idleThreadTimeoutMs));
        });

      const pruneIdleThreads = Effect.gen(function* () {
        for (const entry of (yield* Ref.get(sessions)).values()) {
          const idle = [...entry.idleThreadUnloads]
            .flatMap(([threadId, thread]) =>
              thread.idleOrder === null ? [] : [{ threadId, thread, order: thread.idleOrder }],
            )
            .sort((a, b) => a.order - b.order);
          if (idle.length <= maxIdleThreads) continue;
          const evictable = yield* Effect.filter(idle, ({ thread }) =>
            threadHasPendingWork(entry, thread).pipe(Effect.map((pinned) => !pinned)),
          );
          const excess = Math.max(0, evictable.length - maxIdleThreads);
          for (const { threadId, thread } of evictable.slice(0, excess)) {
            const outcome = yield* unloadIdleThread({
              providerSessionId: entry.runtime.providerSessionId,
              threadId,
              generation: thread.generation,
            });
            if (outcome === "unloaded") yield* cancelIdleFiber(thread.fiber);
          }
        }
      });

      const observeActivity = (
        providerSessionId: ProviderSessionId,
        activity: Effect.Effect<void, ProviderSessionActivityError>,
      ) =>
        activity.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.driver-session.activity-failed", {
              providerSessionId,
              cause,
            }),
          ),
        );

      const makeEventSubscription = (
        subscribers: Ref.Ref<ReadonlyMap<number, EventSubscription>>,
        runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
        threadId: ThreadId,
      ): Effect.Effect<ProviderAdapter.ProviderAdapterV2EventSubscription> =>
        Effect.gen(function* () {
          const queue = yield* BoundedQueue.make<
            ProviderAdapter.ProviderAdapterV2Event,
            ProviderAdapter.ProviderAdapterV2Error
          >({
            label: "Provider event subscription",
            ...BoundedQueue.AGENT_OUTPUT_BUDGET,
            sizeOf: ProviderAdapter.providerEventBytes,
            joining: ProviderAdapter.joiningProgress,
            mapOverflow: (cause) =>
              new ProviderAdapter.ProviderAdapterEventStreamError({
                driver: runtime.driver,
                providerSessionId: runtime.providerSessionId,
                cause,
              }),
          });
          subscriptionThreads.set(queue, threadId);
          const subscriberId = yield* Ref.getAndUpdate(nextSubscriberId, (value) => value + 1);
          yield* Ref.update(subscribers, (current) => {
            const updated = new Map(current);
            updated.set(subscriberId, queue);
            return updated;
          });
          const close = Ref.modify(subscribers, (current) => {
            if (!current.has(subscriberId)) {
              return [false, current] as const;
            }
            const updated = new Map(current);
            updated.delete(subscriberId);
            return [true, updated] as const;
          }).pipe(
            Effect.flatMap((removed) =>
              removed
                ? BoundedQueue.clear(queue).pipe(
                    Effect.andThen(BoundedQueue.end(queue)),
                    Effect.asVoid,
                  )
                : Effect.void,
            ),
          );
          const events = BoundedQueue.stream(queue).pipe(Stream.ensuring(close));
          return { events, close } satisfies ProviderAdapter.ProviderAdapterV2EventSubscription;
        });

      const decorateRuntime = (
        runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
        nativeGeneration: number,
        eventSubscribers: Ref.Ref<ReadonlyMap<number, EventSubscription>>,
        terminalPublicationWaiters: LiveSessionEntry["terminalPublicationWaiters"],
        threadId: ThreadId,
      ): ManagedProviderSession => {
        const cached = runtimeViews.get(runtime)?.get(threadId);
        if (cached !== undefined) return cached;
        const providerSessionId = runtime.providerSessionId;
        const subscribeEvents = Effect.fnUntraced(function* (subscriber: ThreadId) {
          const current = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
          if (current?.runtime === runtime)
            return yield* makeEventSubscription(eventSubscribers, runtime, subscriber);
          return {
            events: Stream.fail(
              new ProviderAdapter.ProviderAdapterEventStreamError({
                driver: runtime.driver,
                providerSessionId,
                cause: "The provider session is no longer available for observation.",
              }),
            ),
            close: Effect.void,
          };
        });
        const isCurrentRuntime = Effect.map(
          Ref.get(sessions),
          (current) => current.get(sessionKey(providerSessionId))?.runtime === runtime,
        );
        const requireCurrentRuntime = Effect.gen(function* () {
          const retired =
            runtime.nativeSessionRetired === undefined
              ? false
              : yield* runtime.nativeSessionRetired;
          if ((yield* isCurrentRuntime) && !retired) return;
          return yield* new ProviderAdapter.ProviderAdapterProtocolError({
            driver: runtime.driver,
            detail: "Native session incarnation is no longer active.",
          });
        });
        // Every provider's turn operations pass through here, so this is where they are
        // counted. Only turn starts are timed: until the provider accepts the turn.
        const turnMetrics = (operation: string, model?: string) =>
          withMetrics({
            counter: providerTurnsTotal,
            ...(operation === "send" ? { timer: providerTurnDuration } : {}),
            attributes: {
              provider: runtime.driver,
              operation,
              modelFamily: normalizeModelMetricLabel(model),
            },
          });
        const accountForReconciledTerminal = (
          reconciled: ProviderAdapter.ProviderAdapterV2TurnReconciliation,
        ) =>
          Effect.flatMap(isCurrentRuntime, (current) =>
            current
              ? Effect.forEach(
                  reconciled.events,
                  (event) =>
                    event.type === "turn.terminal"
                      ? observeActivity(
                          providerSessionId,
                          markIdle(providerSessionId, event.providerThreadId, event.runOrdinal),
                        )
                      : Effect.void,
                  { discard: true },
                )
              : Effect.void,
          );
        const reconciled = (
          answer: ReturnType<
            NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["reconcileTurn"]>
          >,
        ) =>
          answer.pipe(
            // A released session has nobody left to answer, and a turn it still counts as running
            // went with it. What it saw of a turn that ended stands.
            Effect.catch((error) =>
              Effect.flatMap(isCurrentRuntime, (current) =>
                current
                  ? Effect.fail(error)
                  : Effect.succeed({ status: "process_gone" as const, events: [] }),
              ),
            ),
            Effect.flatMap((told) =>
              told.status !== "active"
                ? Effect.succeed(told)
                : Effect.map(isCurrentRuntime, (current) =>
                    current ? told : { ...told, status: "process_gone" as const },
                  ),
            ),
            Effect.tap(accountForReconciledTerminal),
          );
        const turnStartError = (input: ProviderTurnInput) => (cause: unknown) =>
          new ProviderAdapter.ProviderAdapterTurnStartError({
            driver: runtime.driver,
            threadId: input.threadId,
            providerThreadId: input.providerThread.id,
            runId: input.runId,
            cause,
          });
        const prepareHost = (input: ProviderTurnInput) =>
          executionHost
            .prepareTurn({
              nativeDriver: runtime.driver,
              projectId: input.appThread.projectId,
              threadId: input.threadId,
              runId: input.runId,
              attemptId: input.attemptId,
              providerInstanceId: runtime.instanceId,
              providerSessionId,
              providerThreadId: input.providerThread.id,
              nativeGeneration,
              nativeThreadRef: input.providerThread.nativeThreadRef,
              cwd: input.runtimePolicy.cwd ?? null,
            })
            .pipe(Effect.mapError(turnStartError(input)));
        const attachForTurn = (input: ProviderTurnInput) =>
          observeActivity(
            providerSessionId,
            ensureThreadAttached({
              providerSessionId,
              threadId: input.threadId,
              providerInstanceId: runtime.instanceId,
              desktopPreparation: {
                driver: runtime.driver,
                cwd: input.runtimePolicy.cwd ?? null,
                refresh: !ProviderAdapter.attachesToAgentWake(input),
              },
            }),
          );
        const validateTurnSource = (input: ProviderTurnInput) =>
          input.nativeInput !== undefined &&
          (input.nativeInput.runtimeGeneration !== executionHost.runtimeGeneration ||
            input.nativeInput.nativeGeneration !== nativeGeneration ||
            input.nativeInput.providerSessionId !== providerSessionId)
            ? Effect.fail(
                new ProviderAdapter.ProviderAdapterProtocolError({
                  driver: runtime.driver,
                  detail: "Observed native Turn source retired",
                }),
              )
            : Effect.void;
        const assertTurnModel = (input: ProviderTurnInput) =>
          modelPolicy
            .assert(input.modelSelection, input.modelPolicyOrigin ?? "automatic")
            .pipe(Effect.mapError(turnStartError(input)));
        // The initial open/load already establishes native identity for the Host.
        // Refreshing the attached Thread's MCP config is independent of attribution.
        const prepareTurn = (input: ProviderTurnInput) =>
          validateTurnSource(input).pipe(
            Effect.andThen(requireCurrentRuntime),
            Effect.andThen(assertTurnModel(input)),
            Effect.andThen(
              Effect.all([attachForTurn(input), Effect.exit(prepareHost(input))], {
                concurrency: 2,
              }),
            ),
            Effect.flatMap(([, host]) => host),
          );
        const view: ManagedProviderSession = {
          ...runtime,
          nativeGeneration,
          ...(runtime.codexNative === undefined
            ? {}
            : {
                codexNative: {
                  ...runtime.codexNative,
                  initialize: requireCurrentRuntime.pipe(
                    Effect.andThen(runtime.codexNative.initialize),
                  ),
                  request: (method, params) =>
                    requireCurrentRuntime.pipe(
                      Effect.andThen(runtime.codexNative!.request(method, params)),
                    ),
                  retain: (nativeThreadId) => runtime.codexNative!.retain(nativeThreadId),
                } satisfies import("@nodex/provider-core/server/nativeInteraction").CodexNativeInteraction,
              }),
          ...(runtime.reconcileTurn === undefined
            ? {}
            : { reconcileTurn: (input) => reconciled(runtime.reconcileTurn!(input)) }),
          ...(runtime.reconcileTurnByAttempt === undefined
            ? {}
            : {
                reconcileTurnByAttempt: (input) =>
                  reconciled(runtime.reconcileTurnByAttempt!(input)),
              }),
          subscribeEvents,
          events: Stream.unwrap(
            subscribeEvents(threadId).pipe(Effect.map((subscription) => subscription.events)),
          ),
          ...(runtime.controlGoal === undefined
            ? {}
            : {
                controlGoal: (input) =>
                  requireCurrentRuntime.pipe(Effect.andThen(runtime.controlGoal!(input))),
              }),
          ensureThread: (input) =>
            observeActivity(
              providerSessionId,
              ensureThreadAttached({
                providerSessionId,
                threadId: input.threadId,
                providerInstanceId: runtime.instanceId,
                desktopPreparation:
                  input.runtimePolicy === undefined
                    ? undefined
                    : { driver: runtime.driver, cwd: input.runtimePolicy.cwd ?? null },
              }),
            ).pipe(
              Effect.andThen(requireCurrentRuntime),
              Effect.andThen(runtime.ensureThread(input)),
              Effect.tap((providerThread) =>
                markProviderThreadLoaded({
                  providerSessionId,
                  providerThread,
                  threadId: input.threadId,
                  providerThreadKey: providerThreadLoadKey({
                    providerThread,
                    modelSelection: input.modelSelection,
                    runtimePolicy: input.runtimePolicy,
                  }),
                }),
              ),
            ),
          resumeThread: (input) => {
            const threadId = input.threadId ?? input.providerThread.appThreadId;
            if (threadId === null || threadId === undefined) {
              return requireCurrentRuntime.pipe(Effect.andThen(runtime.resumeThread(input)));
            }
            const providerThreadKey = providerThreadLoadKey({
              providerThread: input.providerThread,
              ...(input.modelSelection === undefined
                ? {}
                : { modelSelection: input.modelSelection }),
              ...(input.runtimePolicy === undefined ? {} : { runtimePolicy: input.runtimePolicy }),
            });
            return observeActivity(
              providerSessionId,
              ensureThreadAttached({
                providerSessionId,
                threadId,
                providerInstanceId: runtime.instanceId,
                desktopPreparation:
                  input.runtimePolicy === undefined
                    ? undefined
                    : { driver: runtime.driver, cwd: input.runtimePolicy.cwd ?? null },
              }),
            ).pipe(
              Effect.andThen(requireCurrentRuntime),
              Effect.andThen(
                holdThreadLoaded({
                  providerSessionId,
                  threadId,
                  providerThread: input.providerThread,
                }),
              ),
              Effect.andThen(
                isProviderThreadLoaded({ providerSessionId, threadId, providerThreadKey }),
              ),
              Effect.flatMap((loaded) =>
                loaded
                  ? Effect.succeed(input.providerThread)
                  : projectionStore
                      .getPendingMessageDeliveries(threadId, input.providerThread.id)
                      .pipe(
                        Effect.mapError(
                          (cause) =>
                            new ProviderAdapter.ProviderAdapterResumeThreadError({
                              driver: runtime.driver,
                              providerSessionId,
                              providerThreadId: input.providerThread.id,
                              cause,
                            }),
                        ),
                        Effect.flatMap((messages) =>
                          runtime.resumeThread({
                            ...input,
                            pendingDeliveries: messages.map((message) =>
                              providerMessageDelivery(message, runtime.driver),
                            ),
                          }),
                        ),
                      ),
              ),
              Effect.tap((providerThread) =>
                markProviderThreadLoaded({
                  providerSessionId,
                  providerThread,
                  threadId,
                  providerThreadKey: providerThreadLoadKey({
                    providerThread,
                    ...(input.modelSelection === undefined
                      ? {}
                      : { modelSelection: input.modelSelection }),
                    ...(input.runtimePolicy === undefined
                      ? {}
                      : { runtimePolicy: input.runtimePolicy }),
                  }),
                }),
              ),
              // The hold stopped the unload this thread was waiting for.
              Effect.onError(() =>
                scheduleThreadUnload(providerSessionId, input.providerThread.id),
              ),
            );
          },
          forkThread: (input) =>
            observeActivity(
              providerSessionId,
              ensureThreadAttached({
                providerSessionId,
                threadId: input.targetThreadId,
                providerInstanceId: runtime.instanceId,
                desktopPreparation:
                  input.runtimePolicy === undefined
                    ? undefined
                    : { driver: runtime.driver, cwd: input.runtimePolicy.cwd ?? null },
              }),
            ).pipe(
              Effect.andThen(requireCurrentRuntime),
              Effect.andThen(runtime.forkThread(input)),
              Effect.tap((providerThread) =>
                markProviderThreadLoaded({
                  providerSessionId,
                  providerThread,
                  threadId: input.targetThreadId,
                  providerThreadKey: providerThreadLoadKey({
                    providerThread,
                    ...(input.modelSelection === undefined
                      ? {}
                      : { modelSelection: input.modelSelection }),
                    ...(input.runtimePolicy === undefined
                      ? {}
                      : { runtimePolicy: input.runtimePolicy }),
                  }),
                }),
              ),
            ),
          prepareTurn,
          confirmTurn: (input, host) =>
            host.identity && executionHost.confirmTurn
              ? executionHost
                  .confirmTurn(host.identity)
                  .pipe(Effect.mapError(turnStartError(input)))
              : Effect.void,
          startTurn: (input, options) =>
            validateTurnSource(input).pipe(
              Effect.andThen(options?.host === undefined ? attachForTurn(input) : Effect.void),
              Effect.andThen(assertTurnModel(input)),
              Effect.andThen(requireCurrentRuntime),
              // A start that fails or is stopped may never emit turn.terminal,
              // so it clears its own turn or the session never goes idle. If
              // the adapter emits the terminal anyway, clearing the same turn
              // again changes nothing, so another thread's turn on a shared
              // session stays busy either way.
              Effect.andThen(
                holdThreadLoaded({
                  providerSessionId,
                  threadId: input.threadId,
                  providerThread: input.providerThread,
                }),
              ),
              Effect.andThen(
                Effect.acquireUseRelease(
                  observeActivity(
                    providerSessionId,
                    markBusy(
                      providerSessionId,
                      busyTurnKey(input.providerThread.id, input.runOrdinal),
                    ),
                  ),
                  () =>
                    (options?.host === undefined
                      ? prepareHost(input)
                      : Effect.succeed(options.host)
                    ).pipe(
                      Effect.flatMap((host) => {
                        const identity = host.identity;
                        const prepareDesktopToolPolicy =
                          desktopTools?.managesSandbox && identity && runtime.driver !== "codex"
                            ? (mode: RuntimeMode) =>
                                Effect.sync(() =>
                                  desktopTools.prepareRun(identity, mode, host.sourceRoots ?? []),
                                )
                            : undefined;
                        // OpenCode's rules come directly from the admitted policy. Claude and ACP
                        // can narrow it when configuring their native session.
                        const openCode = runtime.driver === "opencode";
                        // Whether the turn found its native process warm, for its timeline.
                        let nativeStart: ProviderAdapter.ProviderNativeStart | undefined;
                        const reportNativeStart = (
                          observation: ProviderAdapter.ProviderNativeStartObservation,
                        ) => {
                          nativeStart = observation.nativeStart;
                          input.reportNativeStart?.(observation);
                        };
                        const starting = Effect.suspend(() => {
                          // Claude measures its lazily opened SDK query. Other providers
                          // start one native process per scoped Runtime.
                          if (runtime.driver !== "claudeAgent") {
                            reportNativeStart({ nativeStart: nativeStarts.get(runtime) ?? "cold" });
                            nativeStarts.set(runtime, "warm");
                          }
                          return launchContextFor(input.appThread, runtime.instanceId, host).pipe(
                            Effect.flatMap((launchContext) =>
                              runtime.startTurn({
                                ...input,
                                reportNativeStart,
                                ...(!openCode && prepareDesktopToolPolicy
                                  ? { prepareDesktopToolPolicy }
                                  : {}),
                                ...(host.identity === undefined
                                  ? {}
                                  : { hostExecutionIdentity: host.identity }),
                                stepsReminder: stepsReminderFor(input),
                                ...launchContext,
                              }),
                            ),
                          );
                        }).pipe(
                          Effect.tap(
                            () =>
                              options?.timeline?.markAccepted(runtime.driver, nativeStart) ??
                              Effect.void,
                          ),
                        );
                        const dispatch = (options?.timeline?.markEntered ?? Effect.void).pipe(
                          Effect.andThen(starting),
                        );
                        return openCode && prepareDesktopToolPolicy
                          ? Effect.andThen(
                              prepareDesktopToolPolicy(input.runtimePolicy.runtimeMode),
                              dispatch,
                            )
                          : dispatch;
                      }),
                      turnMetrics("send", input.modelSelection.model),
                    ),
                  // The Agent may still be running a turn whose start failed here, so
                  // the thread takes no place among the idle ones until a turn ends.
                  (_, exit) =>
                    Exit.isFailure(exit)
                      ? observeActivity(
                          providerSessionId,
                          markIdle(
                            providerSessionId,
                            input.providerThread.id,
                            input.runOrdinal,
                            "never",
                          ),
                        )
                      : Effect.void,
                ),
              ),
            ),
          ...(runtime.compactThread === undefined
            ? {}
            : {
                compactThread: (input: Parameters<typeof runtime.startTurn>[0]) =>
                  modelPolicy
                    .assert(input.modelSelection, input.modelPolicyOrigin ?? "automatic")
                    .pipe(
                      Effect.mapError(
                        (cause) =>
                          new ProviderAdapter.ProviderAdapterTurnStartError({
                            driver: runtime.driver,
                            threadId: input.threadId,
                            providerThreadId: input.providerThread.id,
                            runId: input.runId,
                            cause,
                          }),
                      ),
                      Effect.andThen(runtime.compactThread!(input)),
                    ),
              }),
          steerTurn: (input) =>
            Effect.gen(function* () {
              const records = yield* projectionStore.getThreadRecords(input.threadId, ["runs"], {
                runIds: [input.runId],
              });
              yield* modelPolicy.assert(
                records.runs[0]?.modelSelection ?? {
                  instanceId: runtime.instanceId,
                  model: runtime.providerSession.model ?? records.thread.modelSelection.model,
                },
                input.modelPolicyOrigin ?? "automatic",
              );
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: runtime.driver,
                    detail: cause.message,
                    cause,
                  }),
              ),
              Effect.andThen(
                observeActivity(providerSessionId, touchActivity(providerSessionId)).pipe(
                  Effect.andThen(requireCurrentRuntime),
                  Effect.andThen(runtime.steerTurn(input).pipe(turnMetrics("steer"))),
                ),
              ),
            ),
          interruptTurn: (input) =>
            Effect.acquireUseRelease(
              Deferred.make<void>().pipe(
                Effect.flatMap((fresh) =>
                  Ref.modify(terminalPublicationWaiters, (current) => {
                    const existing = current.get(String(input.providerTurnId));
                    if (existing !== undefined) return [existing, current] as const;
                    return [
                      fresh,
                      new Map(current).set(String(input.providerTurnId), fresh),
                    ] as const;
                  }),
                ),
              ),
              (terminalPublished) =>
                observeActivity(providerSessionId, touchActivity(providerSessionId)).pipe(
                  Effect.andThen(runtime.interruptTurn(input).pipe(turnMetrics("interrupt"))),
                  Effect.onExit(() =>
                    runtime.nativeSessionRetired === undefined
                      ? Effect.void
                      : runtime.nativeSessionRetired.pipe(
                          Effect.flatMap((retired) =>
                            retired
                              ? sessionOpen
                                  .withLock(
                                    providerSessionId,
                                    releaseEntry({
                                      providerSessionId,
                                      reason: "manual_shutdown",
                                      expectedRuntime: runtime,
                                      gracefulSubscribers: true,
                                      terminalPublished,
                                      detail:
                                        "Native session cancelled; its incarnation was retired.",
                                    }),
                                  )
                                  .pipe(
                                    Effect.mapError(
                                      (cause) =>
                                        new ProviderAdapter.ProviderAdapterInterruptError({
                                          driver: runtime.driver,
                                          providerThreadId: input.providerThread.id,
                                          providerTurnId: input.providerTurnId,
                                          cause,
                                        }),
                                    ),
                                  )
                              : Effect.void,
                          ),
                        ),
                  ),
                ),
              (terminalPublished) =>
                Ref.update(terminalPublicationWaiters, (current) => {
                  if (current.get(String(input.providerTurnId)) !== terminalPublished)
                    return current;
                  const updated = new Map(current);
                  updated.delete(String(input.providerTurnId));
                  return updated;
                }),
            ),
          respondToRuntimeRequest: (input) =>
            Effect.gen(function* () {
              const context = yield* projectionStore.getRuntimeResponseContext(
                threadId,
                input.requestId,
              );
              const runId = context.node?.runId;
              const records = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
                runIds: runId ? [runId] : [],
              });
              yield* modelPolicy.assert(
                records.runs[0]?.modelSelection ?? {
                  instanceId: runtime.instanceId,
                  model:
                    context.session?.model ??
                    runtime.providerSession.model ??
                    records.thread.modelSelection.model,
                },
                input.modelPolicyOrigin ?? "automatic",
              );
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: runtime.driver,
                    detail: cause.message,
                    cause,
                  }),
              ),
              Effect.andThen(
                observeActivity(providerSessionId, touchActivity(providerSessionId)).pipe(
                  Effect.andThen(requireCurrentRuntime),
                  Effect.andThen(
                    runtime
                      .respondToRuntimeRequest(input)
                      .pipe(turnMetrics("runtime-request-response")),
                  ),
                ),
              ),
            ),
        };
        const views = runtimeViews.get(runtime) ?? new Map();
        views.set(threadId, view);
        runtimeViews.set(runtime, views);
        return view;
      };

      const persistProviderSessionUpdate = (
        entry: LiveSessionEntry,
        event: Extract<
          ProviderAdapter.ProviderAdapterV2Event,
          { readonly type: "provider_session.updated" }
        >,
      ) =>
        Effect.gen(function* () {
          const current = (yield* Ref.get(sessions)).get(
            sessionKey(entry.runtime.providerSessionId),
          );
          if (current?.runtime !== entry.runtime) {
            return;
          }
          yield* writeProviderSessionEvents({
            runtime: entry.runtime,
            threadIds: current.attachedThreadIds,
            type: "provider-session.updated",
            payload: event.providerSession,
          });
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.driver-session.status-persist-failed", {
              providerSessionId: entry.runtime.providerSessionId,
              cause,
            }),
          ),
        );

      const startEventPump = (entry: LiveSessionEntry) => {
        let stoppedByProvider = false;
        const observations =
          entry.runtime.observations ??
          entry.runtime.events.pipe(
            Stream.map((event): ProviderAdapter.ProviderAdapterV2Observation => ({
              type: "event",
              event,
            })),
          );
        const pump = observations.pipe(
          Stream.runForEach((signal) => {
            if (signal.type === "observation_loss")
              return Effect.logWarning("orchestration-v2.driver-session.thread-observation-lost", {
                providerSessionId: entry.runtime.providerSessionId,
                threadId: signal.threadId,
                cause: signal.cause,
              }).pipe(
                Effect.andThen(subscribersOf(entry, signal.threadId)),
                Effect.flatMap((affected) =>
                  Effect.forEach(
                    affected,
                    ([id, queue]) =>
                      BoundedQueue.fail(queue, signal.cause).pipe(
                        Effect.andThen(dropSubscriber(entry, id)),
                      ),
                    { discard: true },
                  ),
                ),
              );
            const event = signal.event;
            if (shutdownSignal.received) return Effect.void;
            if (
              event.type === "provider_session.updated" &&
              event.providerSession.status === "stopped"
            ) {
              stoppedByProvider = true;
            }
            return observeActivity(
              entry.runtime.providerSessionId,
              event.type === "turn.terminal"
                ? markIdle(
                    entry.runtime.providerSessionId,
                    event.providerThreadId,
                    event.runOrdinal,
                  )
                : touchActivity(entry.runtime.providerSessionId, { providerActivity: true }),
            ).pipe(
              Effect.andThen(
                event.type === "provider_session.updated"
                  ? persistProviderSessionUpdate(entry, event)
                  : Effect.void,
              ),
              Effect.andThen(
                Effect.gen(function* () {
                  // Some providers can block before a run subscriber exists
                  // (project trust, login, or session-switch hooks). Persist
                  // their runless request artifacts directly so the normal Nodex
                  // request UI can answer them and unblock session setup.
                  const threadId = sessionScopedProviderEventThreadId(event);
                  if (threadId !== undefined) {
                    yield* Effect.gen(function* () {
                      const current = (yield* Ref.get(sessions)).get(
                        sessionKey(entry.runtime.providerSessionId),
                      );
                      if (current?.runtime !== entry.runtime) return;
                      yield* providerEventIngestor
                        .ingestNormalized({
                          providerSessionId: entry.runtime.providerSessionId,
                          providerInstanceId: entry.runtime.instanceId,
                          threadId,
                          event,
                        })
                        .pipe(
                          Effect.catchCause((cause) =>
                            Cause.hasInterruptsOnly(cause)
                              ? Effect.interrupt
                              : Effect.logError(
                                  "orchestration-v2.driver-session.artifact-ingest-failed",
                                  {
                                    providerSessionId: entry.runtime.providerSessionId,
                                    threadId,
                                    eventType: event.type,
                                    cause,
                                  },
                                ).pipe(
                                  Effect.andThen(
                                    event.type === "runtime_request.updated" &&
                                      event.runtimeRequest.status === "pending"
                                      ? (entry.runtime.rejectRuntimeRequest?.(
                                          event.runtimeRequest.id,
                                          cause,
                                        ) ?? Effect.void)
                                      : Effect.void,
                                  ),
                                ),
                          ),
                        );
                    }).pipe(entry.requestEventPermit.withPermits(1));
                    return;
                  }
                  yield* publishToSubscribers(entry, event);
                  if (event.type === "turn.terminal") {
                    const waiter = (yield* Ref.get(entry.terminalPublicationWaiters)).get(
                      String(event.providerTurnId),
                    );
                    if (waiter !== undefined) yield* Deferred.succeed(waiter, undefined);
                  }
                }),
              ),
            );
          }),
          Effect.exit,
          Effect.flatMap((exit) =>
            Effect.gen(function* () {
              // A provider that exits on the shutdown signal is released by shutdown.
              if (shutdownSignal.received) return;
              const current = (yield* Ref.get(sessions)).get(
                sessionKey(entry.runtime.providerSessionId),
              );
              if (current?.runtime !== entry.runtime) {
                return;
              }
              if (stoppedByProvider && Exit.isSuccess(exit)) {
                yield* releaseEntry({
                  providerSessionId: entry.runtime.providerSessionId,
                  reason: "manual_shutdown",
                  gracefulSubscribers: true,
                }).pipe(logReleaseFailure(entry.runtime.providerSessionId));
                return;
              }
              const transportRetired =
                entry.runtime.nativeSessionRetired === undefined
                  ? false
                  : yield* entry.runtime.nativeSessionRetired;
              const outcome =
                entry.runtime.termination !== undefined && transportRetired
                  ? yield* Effect.exit(entry.runtime.termination)
                  : exit;
              const cause = Exit.isFailure(outcome)
                ? outcome.cause
                : Cause.fail(
                    new ProviderAdapter.ProviderAdapterEventStreamError({
                      driver: entry.runtime.driver,
                      providerSessionId: entry.runtime.providerSessionId,
                      cause: "Provider event stream ended unexpectedly.",
                    }),
                  );
              if (entry.runtime.termination !== undefined && !transportRetired) {
                yield* Effect.logWarning("orchestration-v2.driver-session.observation-lost", {
                  providerSessionId: entry.runtime.providerSessionId,
                  cause,
                });
                const subscribers = yield* Ref.getAndSet(entry.eventSubscribers, new Map());
                yield* Effect.forEach(
                  subscribers.values(),
                  (queue) => BoundedQueue.failCause(queue, cause),
                  { discard: true },
                );
                yield* Effect.sleep("100 millis");
                return;
              }
              yield* releaseEntry({
                providerSessionId: entry.runtime.providerSessionId,
                reason: "runtime_error",
                cause,
                detail: failureSummary(cause),
              }).pipe(logReleaseFailure(entry.runtime.providerSessionId));
            }),
          ),
        );
        return pump.pipe(
          Effect.repeat({
            while: () =>
              Ref.get(sessions).pipe(
                Effect.map(
                  (current) =>
                    current.get(sessionKey(entry.runtime.providerSessionId))?.runtime ===
                    entry.runtime,
                ),
              ),
          }),
          Effect.forkIn(layerScope),
        );
      };

      // Parent of every session scope. On layer close, shutdown releases the
      // live sessions first, then closes any session whose open is still in
      // flight, time-boxed so a stuck adapter cannot hold up server shutdown.
      // Parallel, so one session whose close hangs does not stop the rest from
      // closing within the time box.
      const sessionScopes = yield* Scope.make("parallel");
      const shutdown = Effect.gen(function* () {
        const activeSessions = [...(yield* Ref.get(sessions)).values()];
        yield* Effect.forEach(
          activeSessions,
          (entry) =>
            releaseEntry({
              providerSessionId: entry.runtime.providerSessionId,
              reason: "server_shutdown",
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.driver-session.shutdown-release-failed", {
                  providerSessionId: entry.runtime.providerSessionId,
                  cause,
                }),
              ),
            ),
          { concurrency: "unbounded", discard: true },
        );
      });
      yield* Effect.addFinalizer(() =>
        shutdown.pipe(
          Effect.ensuring(closeScopeWithin(sessionScopes, { reason: "server_shutdown" })),
        ),
      );

      /**
       * Lets chats use a session, first of all the one that opens it. They count on hearing it, so
       * its event pump starts in the same uninterruptible step, whatever becomes of that open.
       * Returns false for a session that has been released meanwhile.
       */
      const publishEntry = (session: {
        readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
        readonly exposedRuntime: ManagedProviderSession;
        readonly threadId: ThreadId;
      }) =>
        Effect.gen(function* () {
          const { runtime, exposedRuntime, threadId } = session;
          const published = yield* Ref.modify(sessions, (current) => {
            const key = sessionKey(runtime.providerSessionId);
            const entry = current.get(key);
            if (entry?.runtime !== runtime) return [undefined, current] as const;
            const published: LiveSessionEntry = {
              ...entry,
              exposedRuntime,
              openedForThreadId: threadId,
              // A shared app-server may first serve a different Thread
              // than the one that requested its speculative startup.
              attachedThreadIds: entry.attachedThreadIds.has(threadId)
                ? entry.attachedThreadIds
                : new Set(),
              published: true,
            };
            return [published, new Map(current).set(key, published)] as const;
          });
          if (published === undefined) return false;
          if (published.attachedThreadIds.has(threadId))
            yield* writeProviderSessionEvents({
              runtime,
              threadIds: [threadId],
              type: "provider-session.attached",
              payload: runtime.providerSession,
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logError("orchestration-v2.driver-session.attach-persist-failed", {
                  providerSessionId: runtime.providerSessionId,
                  cause,
                }),
              ),
            );
          yield* startEventPump(published);
          return true;
        }).pipe(Effect.uninterruptible);

      const prewarmEntry = (entry: LiveSessionEntry, input: ProviderSessionPrewarm) =>
        Effect.gen(function* () {
          const loadLaunchContext = Effect.gen(function* () {
            const prepared = yield* (
              executionHost.prepareThread?.({
                threadId: input.threadId,
                providerInstanceId: input.modelSelection.instanceId,
                nativeDriver: input.providerThread.driver,
                cwd: input.runtimePolicy.cwd,
                prewarm: {
                  rootThreadId: input.appThread.lineage.rootThreadId,
                  directsWork: threadDirectsWork(input.appThread),
                },
              }) ?? Effect.succeed(undefined)
            );
            const launch = prepared?.launch;
            if (launch === undefined && executionHost.threadCreationOwner === "host")
              return yield* new ExecutionHost.ExecutionHostError({
                operation: "thread.prepare",
                message: "The host did not supply a launch configuration for prewarm.",
              });
            return {
              ...(yield* launchContextFor(input.appThread, entry.runtime.instanceId, launch)),
              ...(launch === undefined ? {} : { pluginProjectId: input.appThread.projectId }),
            };
          });
          yield* entry.runtime.prewarm?.({ ...input, loadLaunchContext }) ?? Effect.void;
          if (!(yield* input.isExecutionAllowed))
            return yield* Effect.fail("Execution became unavailable during prewarm.");
        }).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderSessionOpenError({
                instanceId: entry.runtime.instanceId,
                providerSessionId: entry.runtime.providerSessionId,
                cause,
              }),
          ),
        );

      /**
       * Starts an Agent's process for a session. An interrupt undoes what the open has begun, or
       * else waits for a complete session, heard and released once idle, that the next open finds.
       */
      const startSession = (
        input: Parameters<ProviderSessionManagerV2Shape["open"]>[0],
        adapter: ProviderAdapter.ProviderAdapterV2["Service"],
      ) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const key = sessionKey(input.providerSessionId);
            const prepared = yield* restore(
              prepareMcpSession(input.threadId, input.modelSelection.instanceId, adapter.driver, {
                driver: adapter.driver,
                cwd: input.runtimePolicy.cwd ?? null,
              }),
            );
            const mcpCredentialId = prepared.mcpCredentialId;
            // The reservation from prepare protects the credential (which
            // eager adapters bake into the provider process during
            // openSession) from racing releases until this session's entry
            // is recorded below. Dropped exactly once on every path.
            let reservationDropped = mcpCredentialId === undefined;
            const dropReservation = Effect.sync(() => {
              if (!reservationDropped && mcpCredentialId !== undefined) {
                reservationDropped = true;
                dropMcpCredentialReservation(input.threadId, mcpCredentialId);
              }
            });
            const sessionScope = yield* Scope.fork(sessionScopes);
            const nativeBindingScope = yield* Scope.fork(sessionScope);
            const nativeGeneration = yield* Ref.updateAndGet(
              nextNativeGeneration,
              (current) => current + 1,
            );
            const requestEventPermit = yield* Semaphore.make(1);
            const reportBackgroundTasks: NonNullable<
              ProviderAdapter.ProviderAdapterV2OpenSessionInput["reportBackgroundTasks"]
            > = (providerThread) =>
              Effect.gen(function* () {
                const current = (yield* Ref.get(sessions)).get(key);
                const threadId = providerThread.appThreadId;
                if (
                  shutdownSignal.received ||
                  current?.exposedRuntime.nativeGeneration !== nativeGeneration ||
                  threadId === null ||
                  providerThread.providerSessionId !== input.providerSessionId
                )
                  return { bound: false, changed: false };
                return yield* eventSink.writeProviderBackgroundTasks({
                  id: yield* idAllocator.allocate.event({
                    threadId,
                    providerSessionId: input.providerSessionId,
                  }),
                  type: "provider-thread.updated",
                  threadId,
                  driver: providerThread.driver,
                  providerInstanceId: providerThread.providerInstanceId,
                  occurredAt: yield* DateTime.now,
                  payload: providerThread,
                });
              }).pipe(
                Effect.retry({ times: 2 }),
                Effect.orDie,
                requestEventPermit.withPermits(1),
                // Direct roster reports bypass the event pump's activity tracking.
                Effect.tap(({ changed }) =>
                  changed
                    ? scheduleIdleReleaseInternal(input.providerSessionId, {
                        providerActivity: true,
                        nativeGeneration,
                      })
                    : Effect.void,
                ),
                Effect.map(({ bound }) => bound),
              );
            const runtime = yield* restore(
              Effect.gen(function* () {
                if (
                  mcpCredentialId !== undefined &&
                  executionHost.registerNativeSession !== undefined
                ) {
                  yield* executionHost
                    .registerNativeSession({
                      credentialId: mcpCredentialId,
                      providerSessionId: input.providerSessionId,
                      nativeGeneration,
                    })
                    .pipe(Effect.provideService(Scope.Scope, nativeBindingScope));
                }
                // The previous session's agent scope must not explain this
                // session's failures, even when this provider runs without one.
                yield* agentScope.clear(input.threadId);
                return yield* adapter
                  .openSession({
                    ...(input.ephemeral ? { ephemeral: true } : {}),
                    threadId: input.threadId,
                    providerSessionId: input.providerSessionId,
                    reportBackgroundTasks,
                    recordedSubagent: (childThreadId) =>
                      readRecordedSubagent(projectionStore, childThreadId),
                    modelSelection: input.modelSelection,
                    runtimePolicy: input.runtimePolicy,
                    ...(input.resumeFromSession === undefined
                      ? {}
                      : { resumeFromSession: input.resumeFromSession }),
                    ...(input.initialNativeThreadId === undefined
                      ? {}
                      : { initialNativeThreadId: input.initialNativeThreadId }),
                    ...(input.initialProviderItemIdentityVersion === undefined
                      ? {}
                      : {
                          initialProviderItemIdentityVersion:
                            input.initialProviderItemIdentityVersion,
                        }),
                  })
                  .pipe(
                    // Keep lazy adapter acquisition on this manager's configured host.
                    Effect.provideService(ExecutionHost.ExecutionHost, executionHost),
                    Effect.provideService(Scope.Scope, sessionScope),
                  );
              }),
            ).pipe(
              // Any failure, including a Stop that interrupts a slow
              // handshake, stops the provider process this open started.
              // The session cleanup runs first, and the close is
              // time-boxed: this runs under the session's open lock, so an
              // adapter finalizer that never finishes must not hold the
              // interrupter, the lock, or later opens.
              Effect.onError(() =>
                dropReservation.pipe(
                  // Clear only a session this open freshly set up: a reused
                  // one is held by another live provider process and must
                  // survive this open's failure.
                  Effect.andThen(
                    prepared.issued
                      ? clearMcpSession(
                          input.threadId,
                          input.modelSelection.instanceId,
                          prepared.mcpCredentialId,
                        )
                      : Effect.void,
                  ),
                  Effect.ensuring(
                    closeScopeWithin(sessionScope, {
                      providerSessionId: input.providerSessionId,
                      reason: "open_failed",
                    }),
                  ),
                ),
              ),
              Effect.mapError(
                (cause) =>
                  new ProviderSessionOpenError({
                    instanceId: input.modelSelection.instanceId,
                    providerSessionId: input.providerSessionId,
                    cause,
                  }),
              ),
              withMetrics({
                counter: providerSessionsTotal,
                attributes: { provider: adapter.driver, operation: "open" },
              }),
            );
            const eventSubscribers = yield* Ref.make<ReadonlyMap<number, EventSubscription>>(
              new Map(),
            );
            const terminalPublicationWaiters = yield* Ref.make<
              ReadonlyMap<string, Deferred.Deferred<void>>
            >(new Map());
            const exposedRuntime = decorateRuntime(
              runtime,
              nativeGeneration,
              eventSubscribers,
              terminalPublicationWaiters,
              input.threadId,
            );
            const now = yield* Clock.currentTimeMillis;
            const entry: LiveSessionEntry = {
              eventAddresses: makeProviderEventAddresses(),
              openedRuntimeMode: input.runtimePolicy.runtimeMode,
              attachedThreadIds: new Set([input.threadId]),
              loadedProviderThreadKeyByThread: new Map(),
              mcpCredentialIdByThread:
                mcpCredentialId === undefined
                  ? new Map()
                  : new Map([[input.threadId, mcpCredentialId]]),
              supportsMultipleProviderThreads:
                runtime.providerSession.capabilities.sessions
                  .supportsMultipleProviderThreadsPerSession,
              runtime,
              exposedRuntime,
              eventSubscribers,
              terminalPublicationWaiters,
              openedForThreadId: input.threadId,
              requestEventPermit,
              scope: sessionScope,
              published: false,
              ...(input.prewarm === undefined
                ? {}
                : { prewarmRootThreadId: input.prewarm.appThread.lineage.rootThreadId }),
              nativeBindingScope,
              idleGeneration: 0,
              busyTurns: new Set(),
              lastActivityAtMs: now,
              activityOrder: ++activityOrder,
              idleFiber: null,
              pinnedSinceMs: null,
              idleThreadUnloads: new Map(),
            };
            yield* Ref.update(sessions, (current) => {
              const updated = new Map(current);
              updated.set(key, entry);
              return updated;
            });
            // The entry now guards the credential via its recorded id, so
            // the pre-open reservation can be dropped.
            yield* dropReservation;
            if (input.prewarm !== undefined) {
              yield* restore(prewarmEntry(entry, input.prewarm)).pipe(
                Effect.andThen(scheduleIdleRelease(input.providerSessionId)),
                Effect.onError(() =>
                  releaseEntry({
                    providerSessionId: input.providerSessionId,
                    reason: "manual_shutdown",
                    expectedRuntime: runtime,
                  }).pipe(logReleaseFailure(input.providerSessionId)),
                ),
              );
              nativeStarts.set(runtime, "prewarmed");
            } else {
              yield* publishEntry({ runtime, exposedRuntime, threadId: input.threadId });
              yield* scheduleIdleRelease(input.providerSessionId);
            }
            return exposedRuntime;
          }),
        );

      const service: ProviderSessionManagerV2Shape = ProviderSessionManagerV2.of({
        discardSideChatNative: (threadId) =>
          Effect.gen(function* () {
            const records = yield* projectionStore.getThreadRecords(threadId, ["providerThreads"]);
            if (!records.thread.sideChat || records.thread.deletedAt === null) return;
            const owned = records.providerThreads.filter(
              (thread) =>
                thread.appThreadId === threadId &&
                thread.ownerNodeId === null &&
                thread.nativeThreadRef !== null,
            );
            for (const sessionId of new Set(
              owned.flatMap((thread) =>
                thread.providerSessionId === null ? [] : [thread.providerSessionId],
              ),
            ))
              yield* service.detach({
                providerSessionId: sessionId,
                threadId,
                detail: "Side chat deleted.",
                revokeMcpCredential: true,
              });
            const seen = new Set<string>();
            for (const providerThread of owned) {
              const key = `${providerThread.providerInstanceId}:${providerThread.nativeThreadRef!.nativeId}`;
              if (seen.has(key)) continue;
              seen.add(key);
              const adapter = yield* registry.get(providerThread.providerInstanceId);
              if (!adapter.discardThread) continue;
              yield* adapter.discardThread({
                providerThread,
                runtimePolicy: {
                  runtimeMode: records.thread.runtimeMode,
                  interactionMode: records.thread.interactionMode,
                  cwd: records.thread.worktreePath,
                },
              });
            }
          }).pipe(
            Effect.mapError((cause) => new ProviderSideChatDiscardError({ threadId, cause })),
          ),
        busyThreads,
        busyInstances: busyThreads.pipe(Effect.map((busy) => new Set(busy.keys()))),
        shutdown,
        open: (input) =>
          sessionOpen.withLock(
            input.providerSessionId,
            Effect.gen(function* () {
              if (
                input.prewarm &&
                !(yield* input.prewarm.isStillIdle.pipe(Effect.orElseSucceed(() => false)))
              ) {
                return yield* new ProviderSessionOpenError({
                  instanceId: input.modelSelection.instanceId,
                  providerSessionId: input.providerSessionId,
                  cause: "The Thread became ineligible before prewarm.",
                });
              }
              yield* modelPolicy
                .assert(input.modelSelection, input.modelPolicyOrigin ?? "automatic")
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new ProviderSessionOpenError({
                        instanceId: input.modelSelection.instanceId,
                        providerSessionId: input.providerSessionId,
                        cause,
                      }),
                  ),
                );
              const cwd = input.runtimePolicy.cwd;
              if (cwd !== null) {
                const workspaceIsDirectory = yield* fileSystem.stat(cwd).pipe(
                  Effect.map((stat) => stat.type === "Directory"),
                  Effect.catch((error) =>
                    Effect.succeed(input.prewarm === undefined && error.reason._tag !== "NotFound"),
                  ),
                );
                if (!workspaceIsDirectory) {
                  return yield* new ProviderWorkspaceMissingError({
                    threadId: input.threadId,
                    cwd,
                  });
                }
              }
              const key = sessionKey(input.providerSessionId);
              const existing = (yield* Ref.get(sessions)).get(key);
              const retired =
                existing?.runtime.nativeSessionRetired === undefined
                  ? false
                  : yield* existing.runtime.nativeSessionRetired;
              const policyChanged =
                existing !== undefined &&
                !existing.runtime.providerSession.capabilities.sessions
                  .supportsRuntimeModeSwitchInSession &&
                existing.openedRuntimeMode !== input.runtimePolicy.runtimeMode;
              const pendingBackground =
                policyChanged && existing.runtime.hasPendingBackgroundWork !== undefined
                  ? yield* existing.runtime.hasPendingBackgroundWork
                  : false;
              if (policyChanged && (existing.busyTurns.size > 0 || pendingBackground)) {
                return yield* new ProviderSessionOpenError({
                  instanceId: input.modelSelection.instanceId,
                  providerSessionId: input.providerSessionId,
                  cause: "The provider session is still running with its previous runtime mode.",
                });
              }
              if (
                input.prewarm &&
                existing &&
                (existing.busyTurns.size > 0 || policyChanged || (retired && existing.published))
              ) {
                return existing.exposedRuntime;
              }
              if (existing !== undefined && (retired || policyChanged)) {
                yield* releaseEntry({
                  providerSessionId: input.providerSessionId,
                  reason: "manual_shutdown",
                  expectedRuntime: existing.runtime,
                  ...(policyChanged ? { onlyIfIdleGeneration: existing.idleGeneration } : {}),
                  detail: policyChanged
                    ? "Runtime mode changed before the next turn."
                    : "Native session incarnation ended before reuse.",
                });
              }
              if (policyChanged && (yield* Ref.get(sessions)).get(key) === existing) {
                return yield* new ProviderSessionOpenError({
                  instanceId: input.modelSelection.instanceId,
                  providerSessionId: input.providerSessionId,
                  cause: "The provider session became active before its runtime mode could change.",
                });
              }
              if (existing !== undefined && !retired && !policyChanged) {
                const attached = existing.attachedThreadIds.has(input.threadId);
                if (!attached && !existing.supportsMultipleProviderThreads) {
                  return yield* new ProviderSessionOpenError({
                    instanceId: input.modelSelection.instanceId,
                    providerSessionId: input.providerSessionId,
                    cause: `Provider ${existing.runtime.driver} does not support attaching multiple app threads to one session.`,
                  });
                }
                if (input.prewarm) {
                  if (attached) yield* prewarmEntry(existing, input.prewarm);
                  return existing.exposedRuntime;
                }
                const exposedRuntime = decorateRuntime(
                  existing.runtime,
                  existing.exposedRuntime.nativeGeneration!,
                  existing.eventSubscribers,
                  existing.terminalPublicationWaiters,
                  input.threadId,
                );
                if (
                  !existing.published &&
                  !(yield* publishEntry({
                    runtime: existing.runtime,
                    exposedRuntime,
                    threadId: input.threadId,
                  }))
                )
                  return yield* new ProviderSessionOpenError({
                    instanceId: input.modelSelection.instanceId,
                    providerSessionId: input.providerSessionId,
                    cause: "The prewarmed process retired before it could be used.",
                  });
                // Joining a shared session is a new session for this thread.
                if (!attached) yield* agentScope.clear(input.threadId);
                yield* ensureThreadAttached({
                  providerSessionId: input.providerSessionId,
                  threadId: input.threadId,
                  providerInstanceId: existing.runtime.instanceId,
                  desktopPreparation: {
                    driver: existing.runtime.driver,
                    cwd: input.runtimePolicy.cwd ?? null,
                  },
                });
                yield* touchActivity(input.providerSessionId);
                return exposedRuntime;
              }

              const adapter = yield* registry.get(input.modelSelection.instanceId).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderSessionOpenError({
                      instanceId: input.modelSelection.instanceId,
                      providerSessionId: input.providerSessionId,
                      cause,
                    }),
                ),
              );
              return yield* startSession(input, adapter);
            }),
          ),
        get: (providerSessionId) =>
          Effect.gen(function* () {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
            if (entry === undefined || !entry.published) {
              return Option.none<ProviderAdapter.ProviderAdapterV2SessionRuntime>();
            }
            yield* touchActivity(providerSessionId);
            return Option.some(entry.exposedRuntime);
          }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderSessionLookupError({
                  providerSessionId,
                  cause,
                }),
            ),
          ),
        close: (providerSessionId) =>
          releaseEntry({ providerSessionId, reason: "manual_shutdown" }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderSessionCloseError({
                  providerSessionId,
                  cause,
                }),
            ),
          ),
        releasePrewarmed: (rootThreadId) =>
          Effect.gen(function* () {
            const pending = [...(yield* Ref.get(sessions)).values()].filter(
              (entry) => !entry.published && entry.prewarmRootThreadId === rootThreadId,
            );
            yield* Effect.forEach(
              pending,
              (entry) => {
                const providerSessionId = entry.runtime.providerSessionId;
                return releaseEntry({
                  providerSessionId,
                  reason: "manual_shutdown",
                  onlyIfUnpublished: true,
                  expectedRuntime: entry.runtime,
                }).pipe(logReleaseFailure(providerSessionId));
              },
              { discard: true },
            );
          }),
        closeInstance: (instanceId) =>
          Effect.gen(function* () {
            const active = [...(yield* Ref.get(sessions)).values()].filter(
              (entry) => entry.runtime.instanceId === instanceId,
            );
            const outcomes = yield* Effect.forEach(
              active,
              (entry) =>
                releaseEntry({
                  providerSessionId: entry.runtime.providerSessionId,
                  reason: "manual_shutdown",
                  detail: `Provider instance ${instanceId} logged out.`,
                }).pipe(Effect.exit),
              { concurrency: "unbounded" },
            );
            const failure = outcomes.find(Exit.isFailure);
            if (failure !== undefined && Exit.isFailure(failure)) {
              return yield* Effect.failCause(failure.cause);
            }
          }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderSessionCloseError({
                  providerSessionId: ProviderSessionId.make(
                    `provider-session:provider-instance:${instanceId}`,
                  ),
                  cause,
                }),
            ),
          ),
        release: releaseEntry,
        detach: (input) =>
          Effect.gen(function* () {
            const key = sessionKey(input.providerSessionId);
            const currentEntry = (yield* Ref.get(sessions)).get(key);
            let detachedProviderThreads: ReadonlyArray<OrchestrationV2ProviderThread> = [];
            const terminal = input.revokeMcpCredential === true;
            if (terminal) {
              yield* clearThreadMcpSessions(input.threadId);
              yield* confirmPhysicalClose(input.providerSessionId);
            }
            if (currentEntry?.supportsMultipleProviderThreads === true) {
              const retire = Effect.gen(function* () {
                const entry = (yield* Ref.get(sessions)).get(key);
                if (entry?.runtime !== currentEntry.runtime) return;
                const retained = entry.idleThreadUnloads.get(input.threadId);
                const captured =
                  retained?.retirementTurnId !== undefined
                    ? {
                        providerThread: retained.providerThread,
                        providerTurnId: retained.retirementTurnId,
                      }
                    : yield* projectionStore
                        .getProviderRetirementContext(
                          input.threadId,
                          input.providerSessionId,
                          retained?.providerThread.id,
                        )
                        .pipe(
                          Effect.map((context) => ({
                            providerThread: retained?.providerThread ?? context.providerThread,
                            providerTurnId: context.providerTurn?.id ?? null,
                          })),
                        );
                const providerThread = captured.providerThread;
                if (providerThread === undefined || providerThread.nativeThreadRef === null) return;
                detachedProviderThreads = [providerThread];
                if (terminal) {
                  const previous = yield* updateIdleThreadUnload(
                    input.providerSessionId,
                    input.threadId,
                    (current) => ({
                      providerThread,
                      retirementTurnId: captured.providerTurnId,
                      generation: (current?.generation ?? 0) + 1,
                      fiber: null,
                      idleOrder: null,
                    }),
                  );
                  yield* cancelIdleFiber(previous?.fiber ?? null);
                }
                if (captured.providerTurnId !== null) {
                  const interrupted = entry.exposedRuntime.interruptTurn({
                    providerThread,
                    providerTurnId: captured.providerTurnId,
                    requestRuntimeRestart: true,
                    ...(terminal ? { requireTerminalAcknowledgement: true } : {}),
                  });
                  yield* terminal
                    ? interrupted
                    : interrupted.pipe(
                        Effect.catchCause((cause) =>
                          Effect.logWarning(
                            "orchestration-v2.driver-session.detach-interrupt-failed",
                            {
                              providerSessionId: input.providerSessionId,
                              threadId: input.threadId,
                              cause,
                            },
                          ),
                        ),
                      );
                }
                if (!terminal) return;
                const pending = entry.runtime.hasPendingBackgroundWorkForThread;
                if (pending !== undefined && (yield* pending(providerThread)))
                  return yield* Effect.fail(
                    new Error("The original native source still has background execution"),
                  );
                const unload = entry.exposedRuntime.unloadThread;
                if (unload === undefined)
                  return yield* Effect.fail(
                    new Error("The provider cannot retire its loaded thread"),
                  );
                // ACK only after native execution and background work have stopped.
                // Keep the original handle in this owner until this succeeds.
                yield* unload({ providerThread }).pipe(Effect.timeout(UNLOAD_THREAD_TIMEOUT_MS));
              });
              yield* terminal
                ? threadAttachment.withLock(threadAttachmentKey(input), retire)
                : retire;
            }
            const detachResult = yield* Ref.modify(sessions, (current) => {
              const entry = current.get(key);
              if (entry === undefined || !entry.attachedThreadIds.has(input.threadId)) {
                return [
                  Option.none<{
                    readonly entry: LiveSessionEntry;
                    readonly idleUnloadFiber: Fiber.Fiber<void> | null;
                  }>(),
                  current,
                ] as const;
              }
              const attachedThreadIds = new Set(entry.attachedThreadIds);
              attachedThreadIds.delete(input.threadId);
              const loadedProviderThreadKeyByThread = new Map(
                entry.loadedProviderThreadKeyByThread,
              );
              loadedProviderThreadKeyByThread.delete(input.threadId);
              // For a plain (workspace-change) detach, the credential id stays
              // recorded: the thread may re-attach and reuse it, and
              // releaseEntry revokes it when the provider process finally goes
              // away. A terminal detach (archive/delete) prunes the record so
              // nothing vetoes the revocation below.
              const mcpCredentialIdByThread =
                input.revokeMcpCredential === true
                  ? (() => {
                      const pruned = new Map(entry.mcpCredentialIdByThread);
                      pruned.delete(input.threadId);
                      return pruned;
                    })()
                  : entry.mcpCredentialIdByThread;
              // The detach unloads the thread itself below.
              const idleThreadUnloads = new Map(entry.idleThreadUnloads);
              idleThreadUnloads.delete(input.threadId);
              const updatedEntry = {
                ...entry,
                attachedThreadIds,
                loadedProviderThreadKeyByThread,
                mcpCredentialIdByThread,
                idleThreadUnloads,
              };
              const updated = new Map(current);
              updated.set(key, updatedEntry);
              return [
                Option.some({
                  entry: updatedEntry,
                  idleUnloadFiber: entry.idleThreadUnloads.get(input.threadId)?.fiber ?? null,
                }),
                updated,
              ] as const;
            });
            if (Option.isSome(detachResult)) {
              yield* cancelIdleFiber(detachResult.value.idleUnloadFiber);
            }
            const detached = Option.map(detachResult, (result) => result.entry);
            // Plain detaches deliberately do not revoke: a detached thread's
            // provider process may still be alive (shared multi-thread codex
            // session across a workspace handoff) and holds its MCP client's
            // credential for the thread it will re-attach with. Credentials
            // are revoked when the session entry is released (process gone)
            // or rotated on the next attach if they stopped resolving.
            // Terminal detaches (thread archived or deleted) revoke the
            // thread's credentials immediately, even on a retry where the
            // entry is already gone: there is no legitimate future re-attach,
            // and the token must not outlive the thread.
            if (input.revokeMcpCredential === true) {
              yield* clearThreadMcpSessions(input.threadId);
            }
            if (Option.isNone(detached)) {
              if (terminal) yield* confirmPhysicalClose(input.providerSessionId);
              return;
            }
            if (
              detached.value.attachedThreadIds.size === 0 &&
              !detached.value.supportsMultipleProviderThreads
            ) {
              yield* releaseEntry({
                providerSessionId: input.providerSessionId,
                reason: "manual_shutdown",
                ...(input.detail === undefined ? {} : { detail: input.detail }),
              });
              if (terminal) yield* confirmPhysicalClose(input.providerSessionId);
              return;
            }
            // The shared runtime stays up for other threads, so unload this
            // thread's native state rather than leaving it (and its MCP
            // servers) resident until the whole runtime is released.
            const unloadThread = detached.value.exposedRuntime.unloadThread;
            if (
              !terminal &&
              detached.value.supportsMultipleProviderThreads &&
              unloadThread !== undefined
            ) {
              // Serialized with re-attachment: a thread whose next turn
              // attaches first stays loaded, and one that attaches during the
              // unload waits for it, so its resume reloads the native thread.
              yield* threadAttachment.withLock(
                threadAttachmentKey(input),
                Effect.gen(function* () {
                  const entry = (yield* Ref.get(sessions)).get(key);
                  if (
                    entry?.runtime !== detached.value.runtime ||
                    entry.attachedThreadIds.has(input.threadId)
                  ) {
                    return;
                  }
                  yield* Effect.forEach(
                    detachedProviderThreads.filter((thread) => thread.nativeThreadRef !== null),
                    (providerThread) =>
                      unloadThread({ providerThread }).pipe(
                        // Bounded so a wedged provider cannot hold up the
                        // thread's next attach.
                        Effect.timeout(UNLOAD_THREAD_TIMEOUT_MS),
                        Effect.catchCause((cause) =>
                          Effect.logWarning(
                            "orchestration-v2.driver-session.detach-unload-failed",
                            {
                              providerSessionId: input.providerSessionId,
                              threadId: input.threadId,
                              providerThreadId: providerThread.id,
                              cause,
                            },
                          ),
                        ),
                      ),
                    { concurrency: 1, discard: true },
                  );
                }),
              );
            }
            yield* scheduleIdleRelease(input.providerSessionId);
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.fail(
                new ProviderSessionReleaseError({
                  providerSessionId: input.providerSessionId,
                  reason: "manual_shutdown",
                  cause,
                }),
              ),
            ),
          ),
      } satisfies ProviderSessionManagerV2Shape);
      return service;
    }),
  );

export const layer = layerWithOptions();
