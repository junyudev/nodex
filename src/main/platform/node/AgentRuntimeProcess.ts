import { NODEX_FAILURE_CODES } from "@nodex/agent-runtime/failure-cause";
import { withoutAgentShell } from "./agent-shell-environment";
import { deferChildNodeOptions } from "@nodex/agent-runtime/node-startup";
import {
  AGENT_RUNTIME_STARTUP_FAILURE_REASONS,
  AGENT_RUNTIME_SHUTDOWN_TIMEOUT_MS,
  AGENT_RUNTIME_FORCE_KILL_AFTER_MS,
  reapAgentRuntimeServers,
} from "@nodex/agent-runtime/process-lifecycle";
import * as Exit from "effect/Exit";
import {
  decodeAgentAcpFailure,
  isAgentRuntimeCancellableRequest,
  isAgentRuntimeWatchedRead,
  type AgentAcpFailure,
} from "@nodex/agent-runtime/contracts";
import { randomUUID } from "node:crypto";
import {
  type AgentRuntimeBootstrap,
  type AgentHostRequest,
  type AgentHostResult,
  type AgentRuntimeConfiguration,
  type AgentRuntimeIdentity,
  type AgentRuntimeMethod,
  type AgentRuntimeNotification,
  type AgentRuntimeOperations,
  type AgentRuntimeRequestClass,
} from "@nodex/agent-runtime/contracts";
import * as Clock from "effect/Clock";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  classifyAgentRuntimeLiveness,
  nextAgentRuntimeSilentTicks,
  type AgentRuntimeLiveness,
} from "./agent-runtime-liveness";
import * as Deferred from "effect/Deferred";
import * as Cause from "effect/Cause";
import type { Done } from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Scope from "effect/Scope";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { z } from "zod";
import { desktopToolAttachmentSchema } from "../../../shared/desktop-tool-attachment";
import { createAgentRuntimeFrameDecoder } from "./agent-runtime-framing";
import { classifyRuntimeFrame } from "../../../shared/diagnostics/runtime-work";
import { AgentRuntimeWorkId, AgentRuntimeWorkLedger } from "../../agent-runtime/AgentRuntimeWork";
import { CoreRequestClass } from "../../core-runtime/CoreRequestClass";
import { MainStreamBursts } from "../../diagnostics/stream-bursts";
import { processRoles } from "../../process-telemetry/process-roles";
import { appToolsHostCallTimeoutMs } from "@nodex/app-tools-mcp/manifest";
import { agentProcessLaunch, type AgentRunner } from "../../../host/HostAgentPolicy";
import {
  isAgentRuntimeStartFailure,
  type AgentRuntimeStartFailure,
} from "../../../host/HostDiagnostics";

export const RUNTIME_HOME_BUSY = "runtime-home-busy";
const runtimeHomeBusyFrame = z.object({
  type: z.literal(RUNTIME_HOME_BUSY),
  pid: z.number().int().positive().nullable(),
  startedAt: z.iso.datetime().nullable(),
});

const startupFailureFrame = z.object({
  type: z.literal("startup-failed"),
  reason: z.enum(AGENT_RUNTIME_STARTUP_FAILURE_REASONS),
});

const MAXIMUM_FRAME_BYTES = 16 * 1024 * 1024;
/**
 * An 8 MiB young generation keeps ready memory about 60 MiB below V8's default sizing without
 * measurable streaming cost; smaller spaces double scavenge CPU under sustained deltas.
 */
export const AGENT_RUNTIME_NODE_FLAGS = ["--max-semi-space-size=8"] as const;
/** Per request class, so background work never holds the slots a person's request needs. */
const MAXIMUM_PENDING_REQUESTS = 64;
const MAXIMUM_WAITING_REQUESTS = 1024;
const LIVENESS_TICK_MS = 5_000;
/** Several health reports per tick, so one late report never reads as silence. */
const HEALTH_REPORTS_PER_TICK = 5;
/** The process's watchdog writes health reports here, apart from stdout and its backpressure. */
const HEALTH_FD = 3;
const SLOW_REQUEST_MS = 10_000;
/** How long the end of a starting process may take to follow the end of its output or input. */
const STARTUP_EXIT_GRACE = Duration.millis(500);
// Scope release must finish even when the engine cannot answer shutdown.
const SHUTDOWN_TIMEOUT = Duration.millis(AGENT_RUNTIME_SHUTDOWN_TIMEOUT_MS);

const MAXIMUM_PENDING_HOST_REQUESTS = 128;
const identitySchema = z.object({
  runtimeId: z.string().min(1),
  runtimeGeneration: z.string().min(1),
  schemaVersion: z.number().int().nonnegative(),
  databasePath: z.string().min(1),
  mcpEndpoint: z.string().url(),
  lastSequence: z.number().int().nonnegative(),
});
const healthSchema = z.object({
  type: z.literal("health"),
  lagMs: z.number().nonnegative(),
  active: z.number().int().nonnegative(),
  waiting: z.number().int().nonnegative(),
});
/** Whose words Mods are shown, which the Runtime decided at admission. */
const messageSenderSchema = z.enum(["person", "automation", "agent"]);
const modRefsSchema = z.array(z.object({ modId: z.string().min(1), name: z.string().min(1) }));
const replySchema = z.discriminatedUnion("success", [
  z.object({ id: z.string(), success: z.literal(true), output: z.unknown() }),
  z.object({
    id: z.string(),
    success: z.literal(false),
    error: z.object({
      message: z.string(),
      tag: z.string().optional(),
      code: z.string().optional(),
      retryable: z.boolean().optional(),
      reason: z.string().optional(),
      heldBy: modRefsSchema.optional(),
      acp: z
        .unknown()
        .transform((value, context) => {
          const failure = decodeAgentAcpFailure(value);
          if (failure) return failure;
          context.addIssue({ code: "custom", message: "Invalid ACP failure envelope" });
          return z.NEVER;
        })
        .optional(),
    }),
  }),
]);
type PluginsOpenRequest = Extract<AgentHostRequest, { operation: "plugins.open" }>["request"];

const hostIdentitySchema = z.object({
  runtimeId: z.string().min(1),
  runtimeGeneration: z.string().min(1),
});
const hostToolIdentitySchema = z.union([
  hostIdentitySchema
    .extend({ threadId: z.string().min(1), runId: z.string().min(1) })
    .passthrough(),
  hostIdentitySchema
    .extend({
      threadId: z.string().min(1),
      source: z.literal("native-session"),
      runId: z.null(),
      attemptId: z.null(),
      incarnationId: z.string().min(1),
      providerSessionId: z.string().min(1),
      nativeGeneration: z.number().int().positive(),
    })
    .passthrough(),
]);
const hostRequestSchema = z.discriminatedUnion("operation", [
  z.object({
    type: z.literal("host.request"),
    id: z.string().min(1),
    operation: z.literal("session.promote-side-chat"),
    identity: hostIdentitySchema,
    threadId: z.string().min(1),
    promotion: z.object({
      sessionId: z.string().min(1),
      requestId: z.string().min(1),
      operationId: z.string().min(1),
      memberProof: z.string().min(1).optional(),
    }),
  }),
  z.object({
    type: z.literal("host.request"),
    id: z.string().min(1),
    operation: z.literal("message.admit"),
    identity: hostIdentitySchema,
    message: z.object({
      rootThreadId: z.string().min(1),
      messageId: z.string().min(1),
      requester: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("member"), proof: z.string().min(1).optional() }),
        z.object({
          kind: z.literal("agent"),
          threadId: z.string().min(1),
          rootThreadId: z.string().min(1).optional(),
          runId: z.string().nullable(),
        }),
        z.object({ kind: z.literal("continuation"), runId: z.string().min(1) }),
        z.object({ kind: z.literal("automation") }),
      ]),
    }),
  }),
  z.object({
    type: z.literal("host.request"),
    id: z.string().min(1),
    operation: z.literal("message.check"),
    identity: hostIdentitySchema,
    message: z.object({
      rootThreadId: z.string().min(1),
      from: messageSenderSchema,
      text: z.string(),
      parts: z.array(z.string()),
      without: z.array(z.string().min(1)),
      rewritable: z.boolean(),
    }),
  }),
  z.object({
    type: z.literal("host.request"),
    id: z.string().min(1),
    operation: z.literal("message.rewrite"),
    identity: hostIdentitySchema,
    message: z.object({
      rootThreadId: z.string().min(1),
      messageId: z.string().min(1),
      from: messageSenderSchema,
      without: z.array(z.string().min(1)),
      text: z.string(),
      rewriting: modRefsSchema,
    }),
  }),
  z.object({
    type: z.literal("host.request"),
    id: z.string().min(1),
    operation: z.literal("plugins.open"),
    identity: hostIdentitySchema,
    attachmentId: z.uuid(),
    // Decoding drops a field it does not know, so each one the Runtime can send is named here.
    request: z.object({
      threadId: z.string().min(1),
      projectId: z.string().min(1).nullable(),
      backend: z.enum(["codex", "claude", "acp", "opencode", "antigravity"]),
      onlyPluginIds: z.array(z.string().min(1)).optional(),
      sourceThreadId: z.string().min(1).optional(),
    } satisfies Record<keyof PluginsOpenRequest, z.ZodType>),
  }),
  z.object({
    type: z.literal("host.request"),
    id: z.string().min(1),
    operation: z.literal("plugins.revision"),
    identity: hostIdentitySchema,
    attachmentId: z.uuid(),
  }),
  z.object({
    type: z.literal("host.request"),
    id: z.string().min(1),
    operation: z.literal("plugins.close"),
    identity: hostIdentitySchema,
    attachmentId: z.uuid(),
  }),
  z
    .object({
      type: z.literal("host.request"),
      id: z.string().min(1),
      operation: z.enum(["turn.prepare", "turn.confirm"]),
      identity: hostIdentitySchema
        .extend({ threadId: z.string().min(1), runId: z.string().min(1) })
        .passthrough(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal("host.request"),
      id: z.string().min(1),
      operation: z.literal("tool.call"),
      identity: hostToolIdentitySchema,
      desktopToolAttachment: desktopToolAttachmentSchema.optional(),
    })
    .passthrough(),
  z.object({
    type: z.literal("host.request"),
    id: z.string().min(1),
    operation: z.literal("desktop.skill-roots"),
    cwd: z.string().nullable(),
    identity: hostIdentitySchema.extend({
      providerInstanceId: z.string().min(1),
      nativeDriver: z.string().min(1),
    }),
  }),
  z.object({
    type: z.literal("host.request"),
    id: z.string().min(1),
    operation: z.literal("thread.prepare"),
    forMcp: z.literal(true).optional(),
    prewarm: z
      .object({
        rootThreadId: z.string().min(1),
        guidance: z
          .object({ nodex: z.boolean(), personal: z.boolean(), directsWork: z.boolean() })
          .strict(),
      })
      .strict()
      .optional(),
    nodexTools: z.literal(false).optional(),
    audioModels: z.array(z.string().min(1)).optional(),
    identity: hostIdentitySchema.extend({
      threadId: z.string().min(1),
      providerInstanceId: z.string().min(1),
      nativeDriver: z.string().min(1),
    }),
    cwd: z.string().nullable(),
  }),
  z.object({
    type: z.literal("host.request"),
    id: z.string().min(1),
    operation: z.literal("turn.native"),
    identity: hostIdentitySchema
      .extend({ threadId: z.string().min(1), runId: z.string().min(1) })
      .passthrough(),
    nativeThreadId: z.string().min(1),
    nativeTurnId: z.string().min(1),
    turnKey: z.string().optional(),
    phase: z.enum(["started", "ended", "activity"]),
    completed: z.boolean().optional(),
    activity: z.unknown().optional(),
  }),
]);
// An engine frame this schema rejects ends the connection, so every host operation is admitted.
type UnadmittedHostOperation = Exclude<
  AgentHostRequest["operation"],
  z.infer<typeof hostRequestSchema>["operation"]
>;
const everyHostOperationAdmitted: [UnadmittedHostOperation] extends [never]
  ? true
  : UnadmittedHostOperation = true;
void everyHostOperationAdmitted;
const nativeSourceSchema = z.object({
  runtimeGeneration: z.string(),
  threadId: z.string(),
  providerSessionId: z.string(),
  nativeGeneration: z.number().int(),
  providerThreadId: z.string(),
  nativeThreadId: z.string(),
});
const typedFrameSchema = z.discriminatedUnion("type", [
  runtimeHomeBusyFrame,
  startupFailureFrame,
  z.object({
    type: z.literal("host.cancel"),
    id: z.string().min(1),
    runtimeId: z.string().min(1),
    runtimeGeneration: z.string().min(1),
  }),
  z.object({
    type: z.literal("native.voice.event"),
    claimId: z.string(),
    source: nativeSourceSchema,
    notification: z.object({ method: z.string(), params: z.unknown() }),
  }),
  z.object({
    type: z.literal("native.voice.closed"),
    claimId: z.string(),
    source: nativeSourceSchema,
  }),
  z.object({
    type: z.literal("product-analytics"),
    name: z.string().min(1).max(128),
    properties: z.record(z.string(), z.unknown()),
  }),
  z.object({ type: z.literal("ready"), identity: identitySchema }),
  z.object({ type: z.literal("prediction.changed"), threadId: z.string() }),
  z.object({ type: z.literal("providers.changed") }),
  z.object({
    type: z.literal("event"),
    subscriptionId: z.string(),
    event: z.object({ sequence: z.number().int().nonnegative(), event: z.unknown() }).passthrough(),
  }),
  z.object({
    type: z.literal("event.invalidation"),
    subscriptionId: z.string(),
    sequence: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("event.resume"),
    subscriptionId: z.string(),
    resume: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("items"),
        sequence: z.number().int().nonnegative(),
        items: z.array(z.unknown()),
      }),
      z
        .object({
          kind: z.literal("snapshot"),
          snapshotSequence: z.number().int().nonnegative(),
          projection: z.unknown(),
        })
        .passthrough(),
    ]),
  }),
  z.object({
    type: z.literal("event.item-patch"),
    subscriptionId: z.string(),
    sequence: z.number().int().nonnegative(),
    patch: z.object({ itemId: z.string() }).passthrough(),
  }),
  z.object({ type: z.literal("event.error"), subscriptionId: z.string(), message: z.string() }),
  z.object({
    type: z.literal("activity"),
    rootThreadId: z.string().min(1),
    sequence: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("execution.native-session.closed"),
    runtimeId: z.string().min(1),
    runtimeGeneration: z.string().min(1),
    providerSessionId: z.string().min(1),
    nativeGeneration: z.number().int().positive(),
    incarnationId: z.string().min(1),
  }),
  z.object({
    type: z.literal("execution.lifecycle"),
    subscriptionId: z.string(),
    runtimeGeneration: z.string(),
    sequence: z.number().int().nonnegative(),
    threadId: z.string(),
    eventType: z.enum(["run.updated", "thread.deleted"]),
    runId: z.string().optional(),
    runStatus: z.string().optional(),
  }),
  hostRequestSchema,
]);

/** Replies have no type field. Typed frames select their validator using the wire discriminator. */
export function decodeAgentRuntimeTransportFrame(value: unknown) {
  return typeof value === "object" && value !== null && "type" in value
    ? typedFrameSchema.safeParse(value)
    : replySchema.safeParse(value);
}

export class AgentRuntimeProcessError extends Schema.TaggedError<AgentRuntimeProcessError>()(
  "AgentRuntimeProcessError",
  {
    reason: Schema.Literals([
      "closed",
      "protocol",
      "pressure",
      "host-deadline",
      "rejected",
      "start",
    ]),
    message: Schema.String,
    /** The engine failure's tag when the engine rejected a request. */
    engineTag: Schema.optional(Schema.String),
    code: Schema.optional(Schema.String),
    retryable: Schema.optional(Schema.Boolean),
    engineReason: Schema.optional(Schema.String),
    /** The Mods whose guards stopped the request's message; `message` is their reason. */
    heldBy: Schema.optional(
      Schema.Array(Schema.Struct({ modId: Schema.String, name: Schema.String })),
    ),
    acp: Schema.optional(
      Schema.declare<AgentAcpFailure>(
        (value): value is AgentAcpFailure => decodeAgentAcpFailure(value) !== null,
      ),
    ),
    /**
     * What the Host observed, in fixed terms, when this failure ends a start. Every failure the
     * process raises before readiness sets it, so a failed start never needs inference.
     */
    startFailure: Schema.optional(
      Schema.declare<AgentRuntimeStartFailure>(isAgentRuntimeStartFailure),
    ),
    /** The code the process exited with, when it ended on its own with one. */
    exitCode: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const invalidTransportFrame = () =>
  new AgentRuntimeProcessError({
    reason: "protocol",
    message: "Agent Runtime returned an invalid transport frame",
    startFailure: "protocol-failed",
  });

export interface AgentRuntimeProcessOptions {
  readonly executable: string;
  /** Node options for the execution process itself; the environment's never configure it. */
  readonly nodeArguments?: readonly string[];
  readonly agentRunner?: AgentRunner;
  readonly entryPath: string;
  readonly configuration: AgentRuntimeConfiguration;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly profileHome?: string;
  /** Internal scheduler interval; production uses the default. */
  readonly livenessTickMs?: number;
  readonly host: (request: AgentHostRequest) => Effect.Effect<unknown, Error>;
  readonly predictionChanged?: (threadId: string) => Effect.Effect<void>;
  readonly providerCatalogChanged?: Effect.Effect<void>;
  readonly productEvent?: (
    name: string,
    properties: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<void>;
}

export interface AgentRuntimeProcessDelivery {
  readonly delivery: number;
  readonly notification: AgentRuntimeNotification;
}

export interface AgentRuntimeProcessConnection {
  readonly identity: AgentRuntimeIdentity;
  readonly terminated: Effect.Effect<AgentRuntimeProcessError>;
  /** Current liveness followed by changes; neither lag nor silence ever retires the process. */
  readonly liveness: Stream.Stream<AgentRuntimeLiveness>;
  /**
   * Names the reads a window waits to see over its own connection to the process, replacing the
   * ones it named before. They judge the process as Main's own watched reads do: their answers
   * never pass through Main, so it would otherwise not know that anyone waits.
   */
  readonly watchReads: (windowId: number, reads: readonly string[]) => Effect.Effect<void>;
  readonly request: <M extends AgentRuntimeMethod>(
    method: M,
    input: AgentRuntimeOperations[M]["input"],
  ) => Effect.Effect<AgentRuntimeOperations[M]["output"], AgentRuntimeProcessError>;
  /** A skipped delivery requires resuming persisted events from the owner's cursor. */
  readonly notifications: Stream.Stream<AgentRuntimeProcessDelivery>;
  /** Acquire before replay admission; constructing a lazy Stream does not subscribe. */
  readonly subscribeNotifications: Effect.Effect<
    Stream.Stream<AgentRuntimeProcessDelivery>,
    never,
    Scope.Scope
  >;
  /** Independent metadata delivery budget; transcript bursts cannot evict lifecycle observations. */
  readonly subscribeExecutionNotifications: Effect.Effect<
    Stream.Stream<AgentRuntimeProcessDelivery>,
    never,
    Scope.Scope
  >;
}

/** The process, pending replies, input queue and host callbacks share the caller's Scope. */
export const acquireAgentRuntimeProcess = Effect.fn("AgentRuntimeProcess.acquire")(function* (
  options: AgentRuntimeProcessOptions,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const tickMs = options.livenessTickMs ?? LIVENESS_TICK_MS;
  const input = yield* Queue.make<Uint8Array, Done>({ capacity: 8 });
  // Event consumers cannot hold up control replies or the awaited Host preparation.
  // Sliding delivery is bounded; its independent counter makes every gap observable.
  const notifications = yield* PubSub.sliding<{
    readonly delivery: number;
    readonly notification: AgentRuntimeNotification;
  }>(256);
  const notificationDelivery = yield* Ref.make(0);
  const executionNotifications = yield* PubSub.sliding<AgentRuntimeProcessDelivery>(64);
  const executionDelivery = yield* Ref.make(0);
  const hostRequests = yield* Ref.make<ReadonlyMap<string, Deferred.Deferred<void>>>(new Map());
  const ready = yield* Deferred.make<AgentRuntimeIdentity, AgentRuntimeProcessError>();
  const terminated = yield* Deferred.make<AgentRuntimeProcessError>();
  type Pending = {
    readonly reply: Deferred.Deferred<unknown, AgentRuntimeProcessError>;
    readonly admitted: Deferred.Deferred<void, AgentRuntimeProcessError>;
    readonly bypass: boolean;
    readonly requestClass: AgentRuntimeRequestClass;
    /**
     * The tick a watched read began, including its time waiting for admission. Cleared when its
     * caller stops waiting: its slot stays until the reply, but nobody is looking at it anymore.
     */
    readStartedTick: number | null;
  };
  const liveness = yield* SubscriptionRef.make<AgentRuntimeLiveness>("ready");
  let receivedReady = false;
  let silentTicks = 0;
  let tick = 0;
  // Silence is judged only once the process has reported, and per tick from the latest report.
  let healthReported = false;
  let healthThisTick = false;
  let health: Omit<z.infer<typeof healthSchema>, "type"> = { lagMs: 0, active: 0, waiting: 0 };
  interface ProcessState {
    readonly closed: AgentRuntimeProcessError | null;
    readonly pending: ReadonlyMap<string, Pending>;
    readonly waiting: ReadonlyMap<string, Pending>;
  }
  const state = yield* Ref.make<ProcessState>({
    closed: null,
    pending: new Map(),
    waiting: new Map(),
  });
  /** Reads each window waits for over its own connection, with the tick Main first heard of them. */
  const windowReads = new Map<number, ReadonlyMap<string, number>>();
  const someoneWaits = (current: ProcessState) =>
    current.pending.size + current.waiting.size + windowReads.size > 0;
  const reportLiveness = Effect.gen(function* () {
    const current = yield* Ref.get(state);
    const readStartedTicks = [
      ...[...current.pending.values(), ...current.waiting.values()].flatMap(
        (entry) => entry.readStartedTick ?? [],
      ),
      ...[...windowReads.values()].flatMap((reads) => [...reads.values()]),
    ];
    const oldestReadAgeTicks = tick - Math.min(tick, ...readStartedTicks);
    const next = classifyAgentRuntimeLiveness({
      pending: someoneWaits(current),
      silentTicks,
      lagMs: health.lagMs,
      oldestReadAgeTicks,
    });
    // Ticks, reports and replies re-evaluate concurrently; only a real change publishes.
    const previous = yield* SubscriptionRef.modifySome(liveness, (current) =>
      current === next ? [current, Option.none()] : [current, Option.some(next)],
    );
    if (previous === next) return;
    yield* Effect.logWarning(`Agent Runtime became ${next}`).pipe(
      Effect.annotateLogs({
        previous,
        lagMs: health.lagMs,
        silentTicks,
        oldestReadAgeTicks,
        engineActive: health.active,
        engineWaiting: health.waiting,
        hostPending: current.pending.size,
        hostWaiting: current.waiting.size,
        windowReads: [...windowReads.values()].reduce((total, reads) => total + reads.size, 0),
      }),
    );
  });
  /** Degrading waits for a tick; a report or reply can restore readiness at once. */
  const recheckLiveness = SubscriptionRef.get(liveness).pipe(
    Effect.flatMap((current) => (current === "ready" ? Effect.void : reportLiveness)),
  );
  const watchReads: AgentRuntimeProcessConnection["watchReads"] = (windowId, reads) =>
    Effect.suspend(() => {
      const known = windowReads.get(windowId);
      if (reads.length === 0) windowReads.delete(windowId);
      else windowReads.set(windowId, new Map(reads.map((id) => [id, known?.get(id) ?? tick])));
      return recheckLiveness;
    });
  const scope = yield* Effect.scope;
  const ledger = yield* AgentRuntimeWorkLedger;
  // Window work by request, and by observation: an observation is its request's ID, so replay that
  // arrives ahead of the observe reply is attributed too.
  const attribution = ledger
    ? {
        requests: new Map<string, { readonly method: AgentRuntimeMethod; readonly work: string }>(),
        observations: new Map<string, string>(),
      }
    : null;
  const encode = (value: unknown) => {
    const bytes = new TextEncoder().encode(`${JSON.stringify(value)}\n`);
    if (bytes.byteLength > MAXIMUM_FRAME_BYTES)
      throw new Error("Agent Runtime request exceeds the transport budget");
    return bytes;
  };
  const send = (value: unknown) =>
    Effect.try({
      try: () => encode(value),
      catch: (cause) =>
        new AgentRuntimeProcessError({
          reason: "protocol",
          message: "Invalid runtime request",
          cause,
        }),
    }).pipe(Effect.flatMap((bytes) => Queue.offer(input, bytes).pipe(Effect.as(bytes.byteLength))));

  const close = Effect.fn("AgentRuntimeProcess.close")(function* (error: AgentRuntimeProcessError) {
    const previous = yield* Ref.getAndUpdate(state, (current) => ({
      closed: current.closed ?? error,
      pending: new Map(),
      waiting: new Map(),
    }));
    yield* Deferred.fail(ready, error);
    yield* Deferred.succeed(terminated, previous.closed ?? error);
    yield* Effect.forEach(
      [...previous.pending.values(), ...previous.waiting.values()],
      (entry) =>
        Deferred.fail(entry.admitted, error).pipe(
          Effect.andThen(Deferred.fail(entry.reply, error)),
        ),
      { discard: true },
    );
    yield* Effect.forEach(
      (yield* Ref.get(hostRequests)).values(),
      (cancelled) => Deferred.succeed(cancelled, undefined),
      { discard: true },
    ).pipe(Effect.uninterruptible);
  });

  // The first frame configures providers before readiness; it is queued ahead of every request.
  yield* send({
    type: "bootstrap",
    composerPredictions: options.configuration.composerPredictions,
    automaticWorkAtOnce: options.configuration.automaticWorkAtOnce,
    pausedThreadIds: options.configuration.pausedThreadIds,
    providers: options.configuration.providers,
    modelPolicy: options.configuration.modelPolicy,
    subagentsMayDelegate: options.configuration.subagentsMayDelegate,
    continueAfterUsageLimits: options.configuration.continueAfterUsageLimits,
    ...(options.configuration.host
      ? {
          hostTools: options.configuration.host.tools,
          hostSessionPlugins: options.configuration.host.sessionPlugins,
        }
      : {}),
  } satisfies AgentRuntimeBootstrap).pipe(
    Effect.mapError(
      (cause) =>
        new AgentRuntimeProcessError({
          reason: "start",
          message: "Agent Runtime startup configuration could not be encoded",
          startFailure: "host-preparation-failed",
          cause,
        }),
    ),
  );
  const launch = agentProcessLaunch(
    options.executable,
    [
      ...AGENT_RUNTIME_NODE_FLAGS,
      ...(options.nodeArguments ?? []),
      options.entryPath,
      "--home",
      options.configuration.home,
      "--cwd",
      options.configuration.cwd,
      "--health-fd",
      String(HEALTH_FD),
      "--health-interval-ms",
      String(Math.max(1, Math.floor(tickMs / HEALTH_REPORTS_PER_TICK))),
    ],
    options.agentRunner,
  );
  const processScope = yield* Scope.fork(scope);
  const process = yield* spawner
    .spawn(
      ChildProcess.make(launch.executable, launch.args, {
        cwd: options.configuration.cwd,
        detached: true,
        killSignal: "SIGTERM",
        forceKillAfter: Duration.millis(AGENT_RUNTIME_FORCE_KILL_AFTER_MS),
        // Exactly the composed environment; provider credentials arrive over stdin instead.
        env: deferChildNodeOptions(
          {
            ...withoutAgentShell({ ...options.environment }),
            NODEX_AGENT_PROFILE_HOME: options.profileHome,
          },
          globalThis.process.platform,
        ),
        extendEnv: false,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
        additionalFds: { [`fd${HEALTH_FD}`]: { type: "output" } },
      }),
    )
    .pipe(
      Effect.provideService(Scope.Scope, processScope),
      Effect.mapError(
        (cause) =>
          new AgentRuntimeProcessError({
            reason: "start",
            message: "Agent Runtime could not start",
            startFailure: "process-spawn-failed",
            cause,
          }),
      ),
    );
  const unlist = processRoles.enlist("agent-runtime", process.pid);
  yield* Scope.addFinalizer(processScope, Effect.sync(unlist));

  // A slot belongs to engine work until its reply, even if its caller stops waiting.
  const release = (id: string) =>
    Effect.gen(function* () {
      const promoted = yield* Ref.modify(state, (current) => {
        const entry = current.pending.get(id);
        const pending = new Map(current.pending);
        const waiting = new Map(current.waiting);
        pending.delete(id);
        waiting.delete(id);
        // The freed slot belongs to its class, whose next request takes it.
        const next =
          entry && !entry.bypass
            ? [...waiting].find(([, candidate]) => candidate.requestClass === entry.requestClass)
            : undefined;
        if (next) {
          waiting.delete(next[0]);
          pending.set(...next);
        }
        return [next?.[1], { ...current, pending, waiting }] as const;
      });
      if (promoted) yield* Deferred.succeed(promoted.admitted, undefined);
    });

  const analytics =
    yield* Queue.dropping<Extract<AgentRuntimeNotification, { type: "product-analytics" }>>(256);
  const catalog = yield* Queue.sliding<void>(1);
  const runSideEffect = <A>(queue: Queue.Queue<A>, handle: (value: A) => Effect.Effect<void>) =>
    Stream.fromQueue(queue).pipe(
      Stream.runForEach((value) =>
        Effect.suspend(() => handle(value)).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning("Agent Runtime notification side effect failed", cause),
          ),
        ),
      ),
      Effect.forkIn(scope),
    );

  const { productEvent, providerCatalogChanged } = options;
  if (productEvent)
    yield* runSideEffect(analytics, (event) => productEvent(event.name, event.properties));
  if (providerCatalogChanged) yield* runSideEffect(catalog, () => providerCatalogChanged);

  const accept = Effect.fn("AgentRuntimeProcess.accept")(function* (value: unknown) {
    const decoded = decodeAgentRuntimeTransportFrame(value);
    if (!decoded.success) return yield* invalidTransportFrame();
    const frame = decoded.data;
    if (!("type" in frame)) {
      const waiter = yield* Ref.get(state).pipe(
        Effect.map((current) => current.pending.get(frame.id)),
      );
      if (!waiter) return;
      yield* release(frame.id);
      yield* recheckLiveness;
      if (frame.success) {
        yield* Deferred.succeed(waiter.reply, frame.output);
        return;
      }
      yield* Deferred.fail(
        waiter.reply,
        new AgentRuntimeProcessError({
          reason: "rejected",
          message: frame.error.message,
          ...(frame.error.code === undefined ? {} : { code: frame.error.code }),
          ...(frame.error.retryable === undefined ? {} : { retryable: frame.error.retryable }),
          ...(frame.error.tag === undefined ? {} : { engineTag: frame.error.tag }),
          ...(frame.error.reason === undefined ? {} : { engineReason: frame.error.reason }),
          ...(frame.error.heldBy === undefined ? {} : { heldBy: frame.error.heldBy }),
          ...(frame.error.acp === undefined ? {} : { acp: frame.error.acp }),
        }),
      );
      return;
    }
    if (frame.type === RUNTIME_HOME_BUSY) {
      if (receivedReady) return yield* invalidTransportFrame();
      const { pid, startedAt } = frame;
      const owner = [pid === null ? null : `pid ${pid}`, startedAt ? `started ${startedAt}` : null]
        .filter(Boolean)
        .join(", ");
      const message =
        pid === null
          ? "Another Nodex is starting or stopping Agents for this Profile. Try again shortly."
          : `Another Nodex is already running Agents for this Profile (${owner}). Quit it and try again.`;
      yield* close(
        new AgentRuntimeProcessError({ reason: "start", code: RUNTIME_HOME_BUSY, message }),
      );
      return;
    }
    if (frame.type === "startup-failed") {
      if (receivedReady) return yield* invalidTransportFrame();
      yield* close(
        new AgentRuntimeProcessError({
          reason: "start",
          startFailure: frame.reason,
          message: "Agent Runtime failed before readiness",
        }),
      );
      return;
    }
    const notification = frame as AgentRuntimeNotification;
    if (notification.type === "ready") {
      receivedReady = true;
      yield* Deferred.succeed(ready, notification.identity);
      return;
    }
    if (notification.type === "prediction.changed") {
      if (options.predictionChanged) yield* options.predictionChanged(notification.threadId);
      return;
    }
    if (notification.type === "providers.changed") {
      if (providerCatalogChanged) yield* Queue.offer(catalog, undefined);
      return;
    }
    if (notification.type === "product-analytics") {
      if (productEvent) yield* Queue.offer(analytics, notification);
      return;
    }
    if (notification.type === "host.cancel") {
      const identity = yield* Deferred.await(ready);
      if (
        notification.runtimeId !== identity.runtimeId ||
        notification.runtimeGeneration !== identity.runtimeGeneration
      )
        return;
      const cancelled = (yield* Ref.get(hostRequests)).get(notification.id);
      if (cancelled) yield* Deferred.succeed(cancelled, undefined);
      return;
    }
    if (notification.type !== "host.request") {
      if (
        notification.type === "execution.lifecycle" ||
        notification.type === "execution.native-session.closed" ||
        notification.type === "activity" ||
        notification.type === "event.error"
      ) {
        const delivery = yield* Ref.updateAndGet(executionDelivery, (current) => current + 1);
        yield* PubSub.publish(executionNotifications, { delivery, notification });
      }
      const delivery = yield* Ref.updateAndGet(notificationDelivery, (current) => current + 1);
      yield* PubSub.publish(notifications, { delivery, notification });
      return;
    }
    const cancelled = yield* Deferred.make<void>();
    const admitted = yield* Ref.modify(hostRequests, (current) => {
      if (current.has(notification.id) || current.size >= MAXIMUM_PENDING_HOST_REQUESTS)
        return [false, current] as const;
      return [true, new Map(current).set(notification.id, cancelled)] as const;
    });
    if (!admitted)
      return yield* new AgentRuntimeProcessError({
        reason: "pressure",
        message: "Agent Runtime Host request capacity is exhausted",
        startFailure: "protocol-failed",
      });
    const work =
      notification.operation === "tool.call"
        ? options.host(notification).pipe(
            Effect.timeoutOrElse({
              duration: appToolsHostCallTimeoutMs(
                notification.tool,
                notification.input !== null &&
                  typeof notification.input === "object" &&
                  !Array.isArray(notification.input)
                  ? (notification.input as Record<string, unknown>)
                  : {},
              ),
              orElse: () =>
                Effect.fail(
                  new AgentRuntimeProcessError({
                    reason: "host-deadline",
                    message: "Application tool host deadline elapsed",
                  }),
                ),
            }),
          )
        : options.host(notification);
    yield* Effect.raceFirst(
      work.pipe(
        Effect.matchEffect({
          onSuccess: (output) =>
            send({
              type: "host.result",
              id: notification.id,
              success: true,
              output,
            } satisfies AgentHostResult),
          onFailure: (error) =>
            send({
              type: "host.result",
              id: notification.id,
              success: false,
              error: {
                message: error.message,
                ...("code" in error &&
                (error.code === NODEX_FAILURE_CODES.claudeCodeUnavailable ||
                  error.code === NODEX_FAILURE_CODES.messageAdmissionMissing ||
                  error.code === NODEX_FAILURE_CODES.messageHeld)
                  ? { code: error.code }
                  : {}),
                ...("retryable" in error && typeof error.retryable === "boolean"
                  ? { retryable: error.retryable }
                  : {}),
                ...("heldBy" in error && Array.isArray(error.heldBy)
                  ? { heldBy: error.heldBy }
                  : {}),
              },
            } satisfies AgentHostResult),
        }),
        Effect.catch((error) => close(error)),
      ),
      Deferred.await(cancelled),
    ).pipe(
      Effect.ensuring(
        Ref.update(hostRequests, (current) => {
          const next = new Map(current);
          next.delete(notification.id);
          return next;
        }),
      ),
      Effect.forkIn(scope),
    );
  });
  const stopProcess = yield* Effect.cached(Scope.close(processScope, Exit.void));
  let transportFailure: AgentRuntimeProcessError | undefined;
  const failTransport = (failure: AgentRuntimeProcessError) =>
    Effect.suspend(() => {
      if (transportFailure) return Effect.void;
      transportFailure = failure;
      return stopProcess.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not stop Agent Runtime after transport failure", cause).pipe(
            Effect.andThen(close(failure)),
          ),
        ),
      );
    });
  /**
   * A pipe that breaks before readiness usually means the process is ending: the bootstrap is
   * larger than a pipe buffer, so its write is still pending when a process that cannot start
   * exits. That exit says why, so the pipe fails the start only while the process keeps running.
   */
  const failPipe = (failure: AgentRuntimeProcessError) =>
    Effect.suspend(() =>
      receivedReady
        ? failTransport(failure)
        : Effect.exit(process.exitCode).pipe(
            Effect.timeoutOption(STARTUP_EXIT_GRACE),
            Effect.flatMap((exited) =>
              Option.isSome(exited) ? Effect.void : failTransport(failure),
            ),
          ),
    );
  yield* Stream.fromQueue(input).pipe(
    Stream.run(process.stdin),
    Effect.catch((cause) =>
      failPipe(
        new AgentRuntimeProcessError({
          reason: "closed",
          message: "Could not write to Agent Runtime",
          startFailure: "transport-failed",
          cause,
        }),
      ),
    ),
    Effect.forkIn(scope),
  );
  const bursts = yield* MainStreamBursts;
  const frames = createAgentRuntimeFrameDecoder(
    MAXIMUM_FRAME_BYTES,
    ledger && attribution
      ? (frame, bytes) => {
          bursts?.observe(bytes);
          const described = classifyRuntimeFrame(frame);
          if (described?.kind === "event") {
            const owner = attribution.observations.get(described.subscriptionId);
            if (owner !== undefined) ledger.record(owner, described.metric, bytes);
            return;
          }
          const request = described && attribution.requests.get(described.id);
          if (!described || !request) return;
          attribution.requests.delete(described.id);
          ledger.record(request.work, `runtime.reply:${request.method}`, bytes, described.rows);
          if (request.method === "events.observe" && !described.success)
            attribution.observations.delete(described.id);
        }
      : bursts
        ? (_frame, bytes) => bursts.observe(bytes)
        : undefined,
  );
  const output = yield* process.stdout.pipe(
    Stream.mapEffect((chunk) =>
      Effect.try({
        try: () => frames.push(chunk),
        catch: (cause) =>
          new AgentRuntimeProcessError({
            reason: "protocol",
            message: "Agent Runtime stream could not be decoded",
            startFailure: "protocol-failed",
            cause,
          }),
      }),
    ),
    Stream.flatMap(Stream.fromIterable),
    Stream.runForEach(accept),
    Effect.andThen(
      Effect.try({
        try: () => frames.finish(),
        catch: (cause) =>
          new AgentRuntimeProcessError({
            reason: "protocol",
            message: "Agent Runtime ended with an incomplete frame",
            cause,
          }),
      }),
    ),
    // Output the Host cannot read is the process's own; a stream that breaks or stops mid-frame
    // is the pipe's, unless the process is ending.
    Effect.catch((cause) => {
      const unreadable =
        cause instanceof AgentRuntimeProcessError && cause.startFailure === "protocol-failed";
      const failure = new AgentRuntimeProcessError({
        reason: "protocol",
        message: "Agent Runtime connection ended",
        startFailure: unreadable ? "protocol-failed" : "transport-failed",
        cause,
      });
      return unreadable ? failTransport(failure) : failPipe(failure);
    }),
    Effect.forkIn(scope),
  );
  // The exit observer and Scope finalizer join the same physical cleanup.
  const reapServers = yield* Effect.cached(
    reapAgentRuntimeServers(options.configuration.home, Number(process.pid)).pipe(
      Effect.uninterruptible,
    ),
  );
  yield* Effect.exit(process.exitCode).pipe(
    Effect.flatMap((exit) =>
      // A child may exit before the final startup failure frame reaches the pipe reader.
      (receivedReady
        ? Effect.void
        : Fiber.await(output).pipe(Effect.timeoutOption(STARTUP_EXIT_GRACE), Effect.asVoid)
      ).pipe(
        Effect.andThen(reapServers),
        Effect.andThen(
          close(
            transportFailure ??
              new AgentRuntimeProcessError({
                reason: "closed",
                message: "Agent Runtime process exited",
                startFailure: "exited-before-ready",
                ...(Exit.isSuccess(exit) ? { exitCode: exit.value } : { cause: exit.cause }),
              }),
          ),
        ),
      ),
    ),
    Effect.forkIn(scope),
  );

  /**
   * Settles on its reply or on the end of the process. A local pipe does not lose frames, so elapsed
   * time cannot tell slow from stuck here; a caller that needs a bound applies its own.
   */
  const request = Effect.fn("AgentRuntimeProcess.request")(function* <M extends AgentRuntimeMethod>(
    method: M,
    payload: AgentRuntimeOperations[M]["input"],
  ) {
    const startedAt = yield* Clock.currentTimeMillis;
    const id = yield* Effect.sync(randomUUID);
    // Requests take the class of the work that sends them, as Core requests do.
    const requestClass: AgentRuntimeRequestClass =
      (yield* CoreRequestClass) === "interactive" ? "interactive" : "background";
    const watched = isAgentRuntimeWatchedRead(method, requestClass);
    const requestWork = attribution ? yield* AgentRuntimeWorkId : null;
    const reply = yield* Deferred.make<unknown, AgentRuntimeProcessError>();
    const admitted = yield* Deferred.make<void, AgentRuntimeProcessError>();
    const entry: Pending = {
      reply,
      admitted,
      // Releasing an observer or revoking a window must still work at capacity.
      bypass: method === "shutdown" || method === "events.unobserve" || method === "readers.revoke",
      requestClass,
      readStartedTick: watched ? tick : null,
    };
    let sent = false;
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const admission = yield* Ref.modify(
          state,
          (current): readonly [boolean | AgentRuntimeProcessError, ProcessState] => {
            if (current.closed) return [current.closed, current] as const;
            const active = [...current.pending.values()].filter(
              (value) => !value.bypass && value.requestClass === requestClass,
            ).length;
            if (entry.bypass || active < MAXIMUM_PENDING_REQUESTS)
              return [
                true,
                { ...current, pending: new Map(current.pending).set(id, entry) },
              ] as const;
            if (current.waiting.size >= MAXIMUM_WAITING_REQUESTS)
              return [
                new AgentRuntimeProcessError({
                  reason: "pressure",
                  message: "Agent Runtime request capacity is exhausted",
                }),
                current,
              ] as const;
            return [
              false,
              { ...current, waiting: new Map(current.waiting).set(id, entry) },
            ] as const;
          },
        );
        if (admission instanceof AgentRuntimeProcessError) return yield* admission;
        const work = Effect.uninterruptibleMask((resume) =>
          Effect.gen(function* () {
            if (!admission) yield* resume(Deferred.await(admitted));
            // Queue admission and the sent flag are atomic with respect to caller interruption.
            yield* resume(send({ id, method, input: payload, class: requestClass })).pipe(
              Effect.flatMap((bytes) =>
                Effect.sync(() => {
                  sent = true;
                  if (attribution && method === "events.unobserve")
                    attribution.observations.delete(
                      (payload as AgentRuntimeOperations["events.unobserve"]["input"])
                        .subscriptionId,
                    );
                  if (!ledger || !attribution || requestWork === null) return;
                  ledger.record(requestWork, `runtime.request:${method}`, bytes);
                  attribution.requests.set(id, { method, work: requestWork });
                  if (method === "events.observe") attribution.observations.set(id, requestWork);
                }),
              ),
            );
            return yield* resume(Deferred.await(reply));
          }),
        );
        return yield* restore(
          Effect.raceFirst(work, Deferred.await(terminated).pipe(Effect.flatMap(Effect.fail))),
        ).pipe(
          Effect.map((output) => output as AgentRuntimeOperations[M]["output"]),
          Effect.onInterrupt(() => {
            if (!sent) return Effect.void;
            if (method === "events.observe") attribution?.observations.delete(id);
            const abandon = isAgentRuntimeCancellableRequest(method)
              ? send({ type: "request.cancel", id })
              : method === "events.observe"
                ? // An observer's subscription is its request ID, known even without the reply.
                  send({
                    id: randomUUID(),
                    method: "events.unobserve",
                    input: { subscriptionId: id },
                  })
                : null;
            return abandon
              ? abandon.pipe(
                  Effect.catchCause(() => Effect.void),
                  Effect.forkIn(scope, { startImmediately: true }),
                  Effect.asVoid,
                )
              : Effect.void;
          }),
          Effect.ensuring(
            Effect.gen(function* () {
              entry.readStartedTick = null;
              attribution?.requests.delete(id);
              if (!sent) yield* release(id);
              yield* recheckLiveness;
              const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
              if (elapsedMs >= SLOW_REQUEST_MS)
                yield* Effect.logWarning("Agent Runtime request settled slowly").pipe(
                  Effect.annotateLogs({ method, elapsedMs }),
                );
            }),
          ),
        );
      }),
    );
  });

  const healthFrames = createAgentRuntimeFrameDecoder(64 * 1024);
  yield* process.getOutputFd(HEALTH_FD).pipe(
    Stream.mapEffect((chunk) => Effect.try(() => healthFrames.push(chunk))),
    Stream.flatMap(Stream.fromIterable),
    Stream.runForEach((value) =>
      Effect.gen(function* () {
        const report = healthSchema.safeParse(value);
        if (!report.success) return;
        const { type: _type, ...next } = report.data;
        health = next;
        healthReported = true;
        healthThisTick = true;
        silentTicks = 0;
        yield* recheckLiveness;
      }),
    ),
    // Health is advisory: a broken report channel leaves the process to its other signals.
    Effect.catchCause((cause) => Effect.logWarning("Agent Runtime health reports ended", cause)),
    Effect.forkIn(scope),
  );

  yield* Effect.gen(function* () {
    while (true) {
      yield* Effect.sleep(tickMs);
      const current = yield* Ref.get(state);
      if (current.closed) return;
      tick += 1;
      silentTicks = nextAgentRuntimeSilentTicks(
        silentTicks,
        someoneWaits(current),
        healthThisTick || !healthReported,
      );
      healthThisTick = false;
      yield* reportLiveness;
    }
  }).pipe(Effect.forkIn(scope));

  yield* Effect.addFinalizer(() =>
    request("shutdown", {}).pipe(
      Effect.timeout(SHUTDOWN_TIMEOUT),
      Effect.catchCause(() => Effect.void),
      Effect.andThen(
        close(new AgentRuntimeProcessError({ reason: "closed", message: "Runtime Scope closed" })),
      ),
      Effect.andThen(Queue.end(input)),
      Effect.andThen(stopProcess),
      Effect.andThen(reapServers),
      Effect.andThen(PubSub.shutdown(notifications)),
      Effect.andThen(PubSub.shutdown(executionNotifications)),
    ),
  );
  const identity = yield* Deferred.await(ready);
  return {
    identity,
    terminated: Deferred.await(terminated),
    liveness: SubscriptionRef.changes(liveness),
    watchReads,
    request,
    notifications: Stream.fromPubSub(notifications),
    subscribeNotifications: PubSub.subscribe(notifications).pipe(
      Effect.map(Stream.fromSubscription),
    ),
    subscribeExecutionNotifications: PubSub.subscribe(executionNotifications).pipe(
      Effect.map(Stream.fromSubscription),
    ),
  } satisfies AgentRuntimeProcessConnection;
});
