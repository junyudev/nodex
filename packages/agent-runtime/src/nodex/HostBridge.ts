import type { DesktopToolAttachment } from "../../../../src/shared/desktop-tool-attachment.ts";
import { NODEX_FAILURE_CODES } from "@nodex/provider-core/failureCause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import * as Environment from "../environment/ServerEnvironment.ts";
import { orchestrationInstructions } from "./Instructions.ts";
import type {
  AgentHostToolIdentity,
  AgentHostRequest,
  AgentHostThreadPrewarm,
  AgentRuntimeConfiguration,
  AgentRuntimeNotification,
} from "./Interface.ts";

type WithoutRequestId<Request> = Request extends { readonly id: string }
  ? Omit<Request, "id">
  : never;

export type NativeSession = {
  readonly providerSessionId: string;
  readonly nativeGeneration: number;
};

const preparedTurnKey = (threadId: string, native: NativeSession) =>
  JSON.stringify([threadId, native.providerSessionId, native.nativeGeneration]);

const Result = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("host.result"),
    id: Schema.String,
    success: Schema.Literal(true),
    output: Schema.Unknown,
  }),
  Schema.Struct({
    type: Schema.Literal("host.result"),
    id: Schema.String,
    success: Schema.Literal(false),
    error: Schema.Struct({
      message: Schema.String,
      code: Schema.optionalKey(
        Schema.Literals([
          NODEX_FAILURE_CODES.claudeCodeUnavailable,
          NODEX_FAILURE_CODES.messageAdmissionMissing,
          NODEX_FAILURE_CODES.messageHeld,
        ]),
      ),
      retryable: Schema.optionalKey(Schema.Boolean),
      heldBy: ExecutionHost.ExecutionHostError.fields.heldBy,
    }),
  }),
]);
const pluginServer = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
  bearerToken: Schema.String,
});
const decodePlugins = Schema.decodeUnknownEffect(
  Schema.Struct({
    plugins: Schema.NullOr(
      Schema.Struct({
        revision: Schema.String,
        skillsRoot: Schema.NullOr(Schema.String),
        skills: Schema.Array(
          Schema.Struct({
            pluginId: Schema.String,
            alias: Schema.String,
            directory: Schema.String,
            description: Schema.String,
            userInvocable: Schema.optionalKey(Schema.Literal(false)),
          }),
        ),
        claudePlugins: Schema.Array(
          Schema.Struct({
            pluginId: Schema.String,
            name: Schema.String,
            root: Schema.String,
          }),
        ),
        mcpServers: Schema.Array(
          Schema.Struct({
            ...pluginServer.fields,
            pluginId: Schema.String,
            serverKey: Schema.String,
          }),
        ),
        pluginIds: Schema.Array(Schema.String),
        skillCatalog: Schema.optionalKey(pluginServer),
        codexDisabledPluginIds: Schema.Array(Schema.String),
      }),
    ),
  }),
);
const pluginError = (message = "Could not resolve this Session’s plugins.") =>
  new ExecutionHost.ExecutionHostError({
    operation: "plugins.open",
    message,
  });

const decodeResult = Schema.decodeUnknownEffect(Result);
const decodePrepared = Schema.decodeUnknownEffect(ExecutionHost.HostTurnPreparation);
const decodeCheckedMessage = Schema.decodeUnknownEffect(ExecutionHost.CheckedMessage);
const decodeRewrittenMessage = Schema.decodeUnknownEffect(ExecutionHost.RewrittenMessage);
/** Keeps a refusal as the Host gave it; an answer that does not decode becomes one. */
const hostAnswerError =
  (operation: string) => (error: ExecutionHost.ExecutionHostError | Schema.SchemaError) =>
    error instanceof ExecutionHost.ExecutionHostError
      ? error
      : new ExecutionHost.ExecutionHostError({ operation, message: error.message });
const decodeThreadConfig = Schema.decodeUnknownEffect(
  Schema.Struct({
    launch: Schema.optional(ExecutionHost.HostTurnPreparation),
    decisionRun: Schema.optionalKey(Schema.Literal(true)),
    config: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
    environment: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          set: Schema.Record(Schema.String, Schema.String),
          exclude: Schema.Array(Schema.String),
        }),
      ),
    ),
    desktopTools: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          server: Schema.Struct({
            key: Schema.String,
            command: Schema.String,
            args: Schema.Array(Schema.String),
            env: Schema.Record(Schema.String, Schema.String),
          }),
          pluginRoots: Schema.Array(Schema.String),
        }),
      ),
    ),
  }),
);

export const make = Effect.fn("AgentRuntime.makeHostBridge")(function* (
  configuration: AgentRuntimeConfiguration,
  notify: (notification: AgentRuntimeNotification) => Effect.Effect<void>,
) {
  const environment = yield* Environment.ServerEnvironmentIdentity;
  const crypto = yield* Crypto.Crypto;
  const runtimeId = yield* environment.getEnvironmentId;
  const runtimeGeneration = yield* crypto.randomUUIDv4();
  const pending = yield* Ref.make<
    ReadonlyMap<string, Deferred.Deferred<unknown, ExecutionHost.ExecutionHostError>>
  >(new Map());
  const prepared = yield* Ref.make<
    ReadonlyMap<
      string,
      ExecutionHost.HostTurnIdentity & {
        readonly runtimeId: string;
        readonly runtimeGeneration: string;
      }
    >
  >(new Map());
  const nativeCalls = yield* Ref.make<
    ReadonlyMap<
      string,
      ExecutionHost.HostTurnIdentity & {
        readonly runtimeId: string;
        readonly runtimeGeneration: string;
        readonly nativeCallId: string;
        readonly nativeCallKey: string;
        readonly nativeSubagent?: true;
        readonly sourceNativeThreadId?: string;
        readonly sourceNativeTurnId?: string;
      }
    >
  >(new Map());
  const callRegistration = yield* Deferred.make<void>().pipe(Effect.flatMap(Ref.make));
  const registrationWaiters = yield* Ref.make(0);
  const notifyCallRegistration = Effect.fnUntraced(function* () {
    const next = yield* Deferred.make<void>();
    const previous = yield* Ref.getAndSet(callRegistration, next);
    yield* Deferred.succeed(previous, undefined);
  });
  const nativeSessions = yield* Ref.make<
    ReadonlyMap<
      string,
      ReadonlyMap<
        string,
        {
          readonly providerSessionId: string;
          readonly nativeGeneration: number;
          readonly scope: Scope.Scope;
          readonly closed: Deferred.Deferred<void>;
          readonly incarnationId: string;
          readonly openedAtMs: number;
        }
      >
    >
  >(new Map());
  const nativeSessionForCredential = (
    identity: NativeSession & { readonly credentialId: string },
  ) =>
    Ref.get(nativeSessions).pipe(
      Effect.map((current) =>
        current
          .get(identity.credentialId)
          ?.get(`${identity.providerSessionId}:${identity.nativeGeneration}`),
      ),
    );
  const registerNativeSession = Effect.fn("AgentRuntime.registerNativeSession")(
    function* (identity: {
      readonly credentialId: string;
      readonly providerSessionId: string;
      readonly nativeGeneration: number;
    }) {
      const scope = yield* Scope.Scope;
      const key = `${identity.providerSessionId}:${identity.nativeGeneration}`;
      const incarnationId = yield* crypto.randomUUIDv4().pipe(Effect.orDie);
      const openedAtMs = yield* Clock.currentTimeMillis;
      const closed = yield* Deferred.make<void>();
      yield* Ref.update(nativeSessions, (current) => {
        const members = new Map(current.get(identity.credentialId));
        members.set(key, { ...identity, scope, closed, incarnationId, openedAtMs });
        return new Map(current).set(identity.credentialId, members);
      });
      yield* Effect.addFinalizer(() =>
        Ref.update(nativeSessions, (current) => {
          const members = new Map(current.get(identity.credentialId));
          members.delete(key);
          const next = new Map(current);
          if (members.size === 0) next.delete(identity.credentialId);
          else next.set(identity.credentialId, members);
          return next;
        }).pipe(
          Effect.andThen(Deferred.succeed(closed, undefined)),
          Effect.andThen(
            Ref.update(
              prepared,
              (current) =>
                new Map(
                  [...current].filter(
                    ([, frame]) =>
                      frame.providerSessionId !== identity.providerSessionId ||
                      frame.nativeGeneration !== identity.nativeGeneration,
                  ),
                ),
            ),
          ),
          Effect.andThen(
            Ref.update(
              nativeCalls,
              (current) =>
                new Map(
                  [...current].filter(
                    ([, frame]) =>
                      frame.providerSessionId !== identity.providerSessionId ||
                      frame.nativeGeneration !== identity.nativeGeneration,
                  ),
                ),
            ),
          ),
          Effect.andThen(notifyCallRegistration()),
          Effect.andThen(
            notify({
              type: "execution.native-session.closed",
              runtimeId,
              runtimeGeneration,
              providerSessionId: identity.providerSessionId,
              nativeGeneration: identity.nativeGeneration,
              incarnationId,
            }),
          ),
        ),
      );
    },
  );

  const exchange = Effect.fn("AgentRuntime.hostExchange")(function* (
    message: WithoutRequestId<AgentHostRequest>,
  ) {
    const id = yield* crypto.randomUUIDv4().pipe(Effect.orDie);
    const result = yield* Deferred.make<unknown, ExecutionHost.ExecutionHostError>();
    const admitted = yield* Ref.modify(pending, (current) =>
      current.size >= 128
        ? ([false, current] as const)
        : ([true, new Map(current).set(id, result)] as const),
    );
    if (!admitted)
      return yield* Effect.fail(
        new ExecutionHost.ExecutionHostError({
          operation: message.operation,
          message: "Execution host callback queue is full.",
        }),
      );
    return yield* notify({ ...message, id } as AgentHostRequest).pipe(
      Effect.andThen(Deferred.await(result)),
      Effect.onInterrupt(() => notify({ type: "host.cancel", id, runtimeId, runtimeGeneration })),
      Effect.ensuring(
        Ref.update(pending, (current) => {
          const next = new Map(current);
          next.delete(id);
          return next;
        }),
      ),
    );
  });

  /**
   * Tells the Host what a session does or lets go of. A Runtime that is ending no longer reads
   * the Host's answers, and its lease ends with it, so nothing is told then and nothing waits.
   */
  const ending = yield* Deferred.make<void>();
  const report = (message: WithoutRequestId<AgentHostRequest>) =>
    Effect.raceFirst(Deferred.await(ending), exchange(message));

  const prepareTurn = Effect.fn("AgentRuntime.prepareHostTurn")(function* (
    turn: ExecutionHost.HostTurnIdentity,
  ) {
    if (configuration.host === undefined) return {};
    const identity = { ...turn, runtimeId, runtimeGeneration };
    const output = yield* exchange({ type: "host.request", operation: "turn.prepare", identity });
    const result = yield* decodePrepared(output).pipe(
      Effect.mapError(
        (error) =>
          new ExecutionHost.ExecutionHostError({
            operation: "turn.prepare",
            message: error.message,
          }),
      ),
    );
    yield* Ref.update(prepared, (current) =>
      new Map(current).set(preparedTurnKey(identity.threadId, identity), identity),
    );
    return { ...result, identity };
  });

  const preparedTurn = (threadId: string, native: NativeSession) =>
    Ref.get(prepared).pipe(Effect.map((current) => current.get(preparedTurnKey(threadId, native))));

  const confirmTurn = (turn: ExecutionHost.HostTurnIdentity) =>
    configuration.host === undefined
      ? Effect.void
      : exchange({
          type: "host.request",
          operation: "turn.confirm",
          identity: { ...turn, runtimeId, runtimeGeneration },
        }).pipe(Effect.asVoid);

  const desktopSkillRoots = (
    providerInstanceId: string,
    nativeDriver: string,
    cwd: string | null,
  ) => {
    if (configuration.host === undefined) return Effect.succeed([]);
    return exchange({
      type: "host.request",
      operation: "desktop.skill-roots",
      cwd,
      identity: { runtimeId, runtimeGeneration, providerInstanceId, nativeDriver },
    }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.String))),
      Effect.timeout("1 minute"),
      Effect.orElseSucceed(() => []),
    );
  };

  const openPlugins = Effect.fn("AgentRuntime.openPlugins")(function* (
    request: ExecutionHost.OpenSessionPluginsRequest,
  ) {
    const attachmentId = yield* crypto.randomUUIDv4().pipe(Effect.orDie);
    const identity = { runtimeId, runtimeGeneration };
    // The Host keeps a server process per Session until it is told. A Session usually ends by
    // interrupting the work that holds its plugins, and `Effect.interruptible` would end that
    // work here before it tells the Host; the timeout already bounds the wait.
    yield* Effect.addFinalizer(() =>
      report({ type: "host.request", operation: "plugins.close", identity, attachmentId }).pipe(
        Effect.timeout("5 seconds"),
        Effect.ignore,
      ),
    );
    const opened = exchange({
      type: "host.request",
      operation: "plugins.open",
      identity,
      attachmentId,
      request,
    }).pipe(
      Effect.mapError((error) => pluginError(error.message)),
      Effect.flatMap((output) =>
        decodePlugins(output).pipe(
          Effect.mapError(() => pluginError("Nodex returned an invalid Session plugin catalog.")),
        ),
      ),
      Effect.timeoutOrElse({
        duration: "30 seconds",
        orElse: () => Effect.fail(pluginError("Timed out preparing the Session’s plugins.")),
      }),
    );
    // A Codex thread needs its plugin scope to start. Every other Agent can reply without
    // plugins, so a Host that cannot prepare them never holds up the reply.
    const { plugins } = yield* request.backend === "codex"
      ? opened
      : opened.pipe(
          Effect.catch((error) =>
            Effect.logWarning("Session plugins are unavailable for this reply", {
              backend: request.backend,
              message: error.message,
            }).pipe(Effect.as({ plugins: null })),
          ),
        );
    const delivered = plugins?.revision ?? null;
    const revision = exchange({
      type: "host.request",
      operation: "plugins.revision",
      identity,
      attachmentId,
    }).pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(Schema.Struct({ revision: Schema.NullOr(Schema.String) })),
      ),
      Effect.map(({ revision }) => revision),
      Effect.timeout("10 seconds"),
      // The Host revokes withdrawn plugins itself, so an unanswered check keeps what the
      // Session already has rather than holding up the reply.
      Effect.catch(() =>
        Effect.logWarning("Session plugin revision is unavailable", {
          backend: request.backend,
        }).pipe(Effect.as(delivered)),
      ),
    );
    return { plugins, revision };
  });

  const prepareThread = Effect.fn("AgentRuntime.prepareHostThread")(function* (input: {
    readonly threadId: string;
    readonly providerInstanceId: string;
    readonly nativeDriver: string;
    readonly cwd: string | null;
    readonly forMcp?: true;
    readonly prewarm?: AgentHostThreadPrewarm;
    readonly nodexTools?: false;
    readonly audioModels?: readonly string[];
  }) {
    if (configuration.host === undefined) return {};
    const output = yield* exchange({
      type: "host.request",
      operation: "thread.prepare",
      identity: {
        runtimeId,
        runtimeGeneration,
        threadId: input.threadId,
        providerInstanceId: input.providerInstanceId,
        nativeDriver: input.nativeDriver,
      },
      cwd: input.cwd,
      ...(input.forMcp ? { forMcp: input.forMcp } : {}),
      ...(input.prewarm === undefined ? {} : { prewarm: input.prewarm }),
      ...(input.nodexTools === undefined ? {} : { nodexTools: input.nodexTools }),
      ...(input.audioModels === undefined ? {} : { audioModels: input.audioModels }),
    }).pipe(
      // Desktop tools may install on first use; a host that cannot answer leaves them out.
      Effect.timeoutOrElse({
        duration: "1 minute",
        orElse: () =>
          Effect.fail(
            new ExecutionHost.ExecutionHostError({
              operation: "thread.prepare",
              message: "The host did not prepare the thread in time.",
            }),
          ),
      }),
    );
    const result = yield* decodeThreadConfig(output).pipe(
      Effect.mapError(
        (error) =>
          new ExecutionHost.ExecutionHostError({
            operation: "thread.prepare",
            message: error.message,
          }),
      ),
    );
    return {
      ...(result.launch ? { launch: result.launch } : {}),
      ...(result.decisionRun ? { decisionRun: result.decisionRun } : {}),
      ...(result.config ? { config: result.config } : {}),
      ...(result.environment ? { environment: result.environment } : {}),
      ...(result.desktopTools ? { desktopTools: result.desktopTools } : {}),
    };
  });

  // Host tools that follow native Turns degrade when the host cannot be told; execution goes on.
  const observeNativeTurn = Effect.fn("AgentRuntime.observeNativeTurn")(function* (
    input: ExecutionHost.HostTurnIdentityReport,
  ) {
    if (configuration.host === undefined) return;
    // Leave room in the 16 MiB host frame for escaped identifiers and the authority envelope.
    // An oversized raster still reports open tabs and session closure.
    let observation = input;
    if (input.phase === "activity" && input.activity.kind === "browser-use") {
      const { screenshot, ...surface } = input.activity.surface;
      if (
        screenshot &&
        (screenshot.url.length > 12 * 1024 * 1024 ||
          !/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/u.test(screenshot.url))
      )
        observation = { ...input, activity: { ...input.activity, surface } };
    }
    yield* report({
      ...observation,
      type: "host.request",
      operation: "turn.native",
      identity: { ...input.identity, runtimeId, runtimeGeneration },
    }).pipe(
      Effect.timeoutOrElse({
        duration: "10 seconds",
        orElse: () =>
          Effect.fail(
            new ExecutionHost.ExecutionHostError({
              operation: "turn.native",
              message: "The host did not observe the Turn in time.",
            }),
          ),
      }),
      Effect.catch((cause) =>
        Effect.logWarning("Host could not observe a native Turn", {
          operation: cause.operation,
          phase: input.phase,
        }),
      ),
    );
  });

  const accept = Effect.fn("AgentRuntime.acceptHostResult")(function* (value: unknown) {
    const result = yield* decodeResult(value);
    const waiter = yield* Ref.get(pending).pipe(Effect.map((current) => current.get(result.id)));
    if (waiter === undefined) return false;
    if (result.success) return yield* Deferred.succeed(waiter, result.output);
    return yield* Deferred.fail(
      waiter,
      new ExecutionHost.ExecutionHostError({
        operation: "host.callback",
        ...result.error,
      }),
    );
  });

  yield* Effect.addFinalizer(() =>
    Ref.get(pending).pipe(
      Effect.flatMap((current) =>
        Effect.forEach(
          current.values(),
          (waiter) =>
            Deferred.fail(
              waiter,
              new ExecutionHost.ExecutionHostError({
                operation: "shutdown",
                message: "Execution host closed.",
              }),
            ),
          { discard: true },
        ),
      ),
    ),
  );

  type NativeCallIdentity = {
    readonly threadId?: string;
    readonly providerSessionId?: string;
    readonly nativeGeneration?: number;
    readonly providerInstanceId?: string;
    readonly nativeCallId: string;
    readonly nativeThreadId?: string;
    readonly nativeTurnId?: string;
  };
  const resolveNativeCallById = (input: NativeCallIdentity) =>
    Ref.get(nativeCalls).pipe(
      Effect.map((current) => {
        const matches = [...current.values()].filter(
          (frame) =>
            (input.threadId === undefined || frame.threadId === input.threadId) &&
            (input.providerSessionId === undefined ||
              frame.providerSessionId === input.providerSessionId) &&
            (input.nativeGeneration === undefined ||
              frame.nativeGeneration === input.nativeGeneration) &&
            (input.providerInstanceId === undefined ||
              frame.providerInstanceId === input.providerInstanceId) &&
            frame.nativeCallId === input.nativeCallId &&
            (input.nativeThreadId === undefined ||
              frame.sourceNativeThreadId === input.nativeThreadId) &&
            (input.nativeTurnId === undefined || frame.sourceNativeTurnId === input.nativeTurnId),
        );
        const frame = matches.length === 1 ? matches[0] : undefined;
        if (frame === undefined) return undefined;
        const { sourceNativeThreadId: _thread, sourceNativeTurnId: _turn, ...actor } = frame;
        return actor;
      }),
    );
  // Native notifications and HTTP requests are independent transports. Wait for the exact
  // call registration when HTTP wins the race; never substitute the latest foreground Run.
  const awaitNativeCallById = Effect.fn("AgentRuntime.awaitNativeCallById")(function* (
    input: NativeCallIdentity,
  ) {
    const immediate = yield* resolveNativeCallById(input);
    if (immediate !== undefined) return immediate;
    const admitted = yield* Ref.modify(registrationWaiters, (count) =>
      count >= 128 ? ([false, count] as const) : ([true, count + 1] as const),
    );
    if (!admitted) return undefined;
    const registered = yield* Effect.gen(function* () {
      while (true) {
        const changed = yield* Ref.get(callRegistration);
        const actor = yield* resolveNativeCallById(input);
        if (actor !== undefined) return actor;
        const live = yield* Ref.get(nativeSessions).pipe(
          Effect.map((current) =>
            [...current.values()].some((members) =>
              [...members.values()].some(
                (native) =>
                  (input.providerSessionId === undefined ||
                    native.providerSessionId === input.providerSessionId) &&
                  (input.nativeGeneration === undefined ||
                    native.nativeGeneration === input.nativeGeneration),
              ),
            ),
          ),
        );
        if (!live) return undefined;
        yield* Deferred.await(changed);
      }
    }).pipe(
      Effect.timeoutOption("3 seconds"),
      Effect.ensuring(Ref.update(registrationWaiters, (count) => count - 1)),
    );
    return Option.getOrUndefined(registered);
  });

  return {
    runtimeId,
    runtimeGeneration,
    accept,
    /** The Runtime starts to end. */
    leave: Deferred.succeed(ending, undefined).pipe(Effect.asVoid),
    captureNativeToolCall: Effect.fn("AgentRuntime.captureNativeToolCall")(function* (input: {
      readonly identity: ExecutionHost.HostTurnIdentity;
      readonly nativeCallId: string;
      readonly nativeSubagent?: true;
      readonly nativeThreadId?: string;
      readonly nativeTurnId?: string;
    }) {
      const token = yield* crypto.randomUUIDv4().pipe(Effect.orDie);
      const accepted = yield* Ref.modify(nativeCalls, (current) =>
        current.size >= 128
          ? ([false, current] as const)
          : ([
              true,
              new Map(current).set(token, {
                ...input.identity,
                runtimeId,
                runtimeGeneration,
                nativeCallId: input.nativeCallId,
                nativeCallKey: token,
                ...(input.nativeSubagent ? { nativeSubagent: true } : {}),
                ...(input.nativeThreadId === undefined
                  ? {}
                  : { sourceNativeThreadId: input.nativeThreadId }),
                ...(input.nativeTurnId === undefined
                  ? {}
                  : { sourceNativeTurnId: input.nativeTurnId }),
              }),
            ] as const),
      );
      if (!accepted)
        return yield* new ExecutionHost.ExecutionHostError({
          operation: "tool.capture",
          message: "Native call capacity is full.",
        });
      yield* notifyCallRegistration();
      return token;
    }),
    resolveNativeCallById,
    awaitNativeCallById,
    resolveNativeToolCall: (token: string) =>
      Ref.get(nativeCalls).pipe(Effect.map((current) => current.get(token))),
    releaseNativeToolCall: (token: string) =>
      Ref.update(nativeCalls, (current) => {
        const next = new Map(current);
        next.delete(token);
        return next;
      }),
    ...(configuration.host === undefined
      ? {}
      : {
          admitMessage: (message: ExecutionHost.RuntimeMessageAdmission) =>
            exchange({
              type: "host.request",
              operation: "message.admit",
              identity: { runtimeId, runtimeGeneration },
              message,
            }).pipe(Effect.asVoid),
          messageMods: {
            checkMessage: (message: ExecutionHost.MessageCheck) =>
              exchange({
                type: "host.request",
                operation: "message.check",
                identity: { runtimeId, runtimeGeneration },
                message,
              }).pipe(
                Effect.flatMap(decodeCheckedMessage),
                Effect.mapError(hostAnswerError("message.check")),
              ),
            rewriteMessage: (message: ExecutionHost.MessageRewrite) =>
              exchange({
                type: "host.request",
                operation: "message.rewrite",
                identity: { runtimeId, runtimeGeneration },
                message,
              }).pipe(
                Effect.flatMap(decodeRewrittenMessage),
                Effect.mapError(hostAnswerError("message.rewrite")),
              ),
          } satisfies ExecutionHost.MessageModHost,
        }),
    promoteSideChat: (
      threadId: string,
      promotion: import("./Interface.ts").AgentSideChatPromotion,
    ) =>
      exchange({
        type: "host.request",
        operation: "session.promote-side-chat",
        identity: { runtimeId, runtimeGeneration },
        threadId,
        promotion,
      }).pipe(
        Effect.asVoid,
        Effect.timeoutOrElse({
          duration: "30 seconds",
          orElse: () =>
            Effect.fail(
              new Error(
                "Nodex timed out opening this side chat as a chat. Retry to finish opening it.",
              ),
            ),
        }),
      ),
    prepareTurn,
    confirmTurn,
    registerNativeSession,
    prepareThread,
    ...(configuration.host?.sessionPlugins ? { openPlugins } : {}),
    desktopSkillRoots,
    observeNativeTurn,
    awaitNativeSessionClose: (identity: NativeSession & { readonly credentialId: string }) =>
      nativeSessionForCredential(identity).pipe(
        Effect.flatMap((native) =>
          native === undefined ? Effect.void : Deferred.await(native.closed),
        ),
      ),
    onNativeSessionClose: (
      identity: NativeSession & { readonly credentialId: string },
      cleanup: Effect.Effect<void>,
    ) =>
      nativeSessionForCredential(identity).pipe(
        Effect.flatMap((native) =>
          native === undefined ? cleanup : Scope.addFinalizer(native.scope, cleanup),
        ),
      ),
    nativeSessions: (credentialId: string) =>
      Ref.get(nativeSessions).pipe(
        Effect.map((current) =>
          [...(current.get(credentialId)?.values() ?? [])].map(
            ({ providerSessionId, nativeGeneration }) => ({ providerSessionId, nativeGeneration }),
          ),
        ),
      ),
    nativeSessionActor: (
      threadId: string,
      identity: NativeSession & { readonly incarnationId?: string },
    ) =>
      Effect.gen(function* () {
        const native = [...(yield* Ref.get(nativeSessions)).values()]
          .flatMap((members) => [...members.values()])
          .find(
            (candidate) =>
              candidate.providerSessionId === identity.providerSessionId &&
              candidate.nativeGeneration === identity.nativeGeneration &&
              (identity.incarnationId === undefined ||
                candidate.incarnationId === identity.incarnationId),
          );
        if (native === undefined) return undefined;
        const frame = yield* preparedTurn(threadId, native);
        if (frame === undefined) return undefined;
        return {
          ...frame,
          source: "native-session" as const,
          runId: null,
          attemptId: null,
          incarnationId: native.incarnationId,
          admittedAtMs: native.openedAtMs,
        };
      }),
    preparedTurn,
    nativeSessionLive: (identity: {
      readonly providerSessionId: string;
      readonly nativeGeneration: number;
    }) =>
      Ref.get(nativeSessions).pipe(
        Effect.map((current) =>
          [...current.values()].some((members) =>
            [...members.values()].some(
              (native) =>
                native.providerSessionId === identity.providerSessionId &&
                native.nativeGeneration === identity.nativeGeneration,
            ),
          ),
        ),
      ),
    preparedRun: (threadId: string, runId: string) =>
      Ref.get(prepared).pipe(
        Effect.map((current) =>
          [...current.values()].find(
            (frame) => frame.threadId === threadId && frame.runId === runId,
          ),
        ),
      ),
    callTool: (
      identity: AgentHostToolIdentity,
      tool: string,
      input: unknown,
      desktopToolAttachment?: DesktopToolAttachment,
    ) =>
      exchange({
        type: "host.request",
        operation: "tool.call",
        identity,
        tool,
        input,
        ...(desktopToolAttachment ? { desktopToolAttachment } : {}),
      }),
  };
});

export class HostBridge extends Context.Service<
  HostBridge,
  Effect.Success<ReturnType<typeof make>>
>()("@nodex/agent-runtime/HostBridge") {}

export const layer = (
  configuration: AgentRuntimeConfiguration,
  notify: (notification: AgentRuntimeNotification) => Effect.Effect<void>,
) => Layer.effect(HostBridge, make(configuration, notify));

export const layerExecutionHost = Layer.effect(
  ExecutionHost.ExecutionHost,
  Effect.gen(function* () {
    const bridge = yield* HostBridge;
    return {
      runtimeGeneration: bridge.runtimeGeneration,
      ...(bridge.admitMessage
        ? { threadCreationOwner: "host" as const, admitMessage: bridge.admitMessage }
        : {}),
      ...(bridge.messageMods ? { messageMods: bridge.messageMods } : {}),
      prepareTurn: bridge.prepareTurn,
      confirmTurn: bridge.confirmTurn,
      captureNativeToolCall: bridge.captureNativeToolCall,
      releaseNativeToolCall: bridge.releaseNativeToolCall,
      registerNativeSession: bridge.registerNativeSession,
      prepareThread: bridge.prepareThread,
      ...(bridge.openPlugins ? { openPlugins: bridge.openPlugins } : {}),
      observeNativeTurn: bridge.observeNativeTurn,
      toolAvailability: { browser: false, device: false },
      orchestrationInstructions,
    };
  }),
);
