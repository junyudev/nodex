import { NODEX_FAILURE_CODES } from "@nodex/agent-runtime/failure-cause";
import { makePluginSessions } from "../../host/agent-plugins/PluginSessions";
import { PluginSessionPreparationError } from "../../host/agent-plugins/PluginSessionPreparationError";
import { createHash } from "node:crypto";
import { parseDesktopIdentifier, parseDesktopToolActivity } from "@nodex/agent-runtime/contracts";
import { renderPersonalInstructions } from "@nodex/agent-runtime/instructions";
import {
  DEFAULT_AGENT_INSTRUCTIONS_SETTINGS,
  instructionTarget,
  type AgentInstructionsSettings,
} from "../../shared/agent-instructions-settings";
import {
  describeInstructionTarget,
  type InstructionTargetProvider,
} from "../../shared/agent-instruction-targets";
import type { RuntimeDesktopActivitySource } from "../host-runtime/RemoteHostedPipRuntime";
import { win32 } from "node:path";
import { isWslWorkspacePath } from "../../shared/codex-workspace-paths";
import { inboundTextHash } from "./ChatMessageDelivery";
import { DISABLED_DESKTOP_TOOL_REPL_CONFIG } from "../codex/codex-thread-config";
import { managedCodexHome } from "./managed-codex-provider";
import { CODEX_BINDING, codexAgent } from "../../shared/agents/codex";
import { HostWorkspace } from "../../host/HostWorkspace";
import { createOperationId } from "../core-runtime/operation-identity";
import { CoreModuleResponseError } from "../core-client/core-client";
import { CoreResponseError } from "../core-client/core-response-error";
import { CoreRuntimeError, isTransientCoreFailure } from "../core-runtime/CoreRuntimeError";
import { MESSAGE_WITHDRAWN, type MessageWithdrawals } from "./MessageWithdrawals";
import { CoreApplicationAgent } from "../core-runtime/CoreApplicationAgent";
import { effectiveHolds } from "../../host/work-application/execution-holds";
import {
  decisionRunAllowsTool,
  decisionRunInstructions,
} from "../../host/nodex-decisions/decision-run-instructions";
import { readDecisionRun } from "../../host/nodex-decisions/decision-run-role";
import { MANAGED_SESSION_INSTRUCTIONS } from "../../host/work-observation/managed-chat-instructions";
import { isDeepStrictEqual } from "node:util";
import type {
  AgentHostRequest,
  AgentHostThreadPrewarm,
  AgentHostTurnIdentity,
  AgentHostExecutionIdentity,
  AgentNativeSessionAuthority,
  AgentRuntimeConfiguration,
  AgentThreadAuthority,
  CheckedMessage,
  HostTurnPreparation,
  RewrittenMessage,
} from "@nodex/agent-runtime/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { toolFailure } from "../app-tools/app-tool-result";
import { ScopedAgentCore } from "../../host/ScopedAgentCore";
import { HostAgentPolicy } from "../../host/HostAgentPolicy";
import type { CodexTurnPresentation } from "../../host/TurnPresentation";
import { MainConfig } from "../app/MainConfig";
import { CoreAuthority } from "../core-runtime/CoreAuthority";
import { CoreModules } from "../core-runtime/CoreModules";
import { createHostedAppToolCaller, type AppToolCaller } from "../app-tools/AppToolCaller";
import { agentAttributionLabel, agentDefinition } from "../../shared/agents/registry";
import {
  buildNodexCliBootstrap,
  nodexCliShellBinding,
  previewNodexCliBootstrap,
} from "../platform/node/NodexCliBootstrap";
import type { ModMessages } from "../../host/mods/ModMessages";
import { heldMessageForAgent, writtenWords } from "../../shared/mods/messages";
import type { AgentRuntimeProcessConnection } from "../platform/node/AgentRuntimeProcess";
import { make as makeRuntimeAuthority } from "./AgentRuntimeAuthority";
import type { AgentRuntimeDesktopTools } from "./AgentRuntimeDesktopTools";
import type { AgentRuntimeHostToolExecutor } from "../../host/HostToolExecutor";
import { make as makePresentationRelease } from "./AgentRuntimePresentationRelease";
import { replyViewInstructions } from "./reply-view-instructions";

export class AgentRuntimeHostError extends Schema.TaggedError<AgentRuntimeHostError>()(
  "AgentRuntimeHostError",
  {
    operation: Schema.String,
    message: Schema.String,
    code: Schema.optionalKey(
      Schema.Literals([
        NODEX_FAILURE_CODES.claudeCodeUnavailable,
        NODEX_FAILURE_CODES.messageAdmissionMissing,
        NODEX_FAILURE_CODES.messageHeld,
      ]),
    ),
    /** The Mods that held a message, with `messageHeld`. */
    heldBy: Schema.optionalKey(
      Schema.Array(Schema.Struct({ modId: Schema.String, name: Schema.String })),
    ),
    /** False when the same request will be refused again, however often it is repeated. */
    retryable: Schema.optionalKey(Schema.Boolean),
  },
) {}
const withdrawn = (operation: string) =>
  new AgentRuntimeHostError({
    operation,
    message: MESSAGE_WITHDRAWN,
    retryable: false,
  });
const unavailable = (operation: string) =>
  new AgentRuntimeHostError({
    operation,
    message: "Nodex application authority is unavailable for this request",
  });
const coreFailure = (failure: unknown) => {
  const cause = failure instanceof CoreRuntimeError ? failure.cause : failure;
  return cause instanceof CoreResponseError ? cause.coreError : undefined;
};

const failed = (operation: string) =>
  new AgentRuntimeHostError({ operation, message: "Nodex could not complete this request" });

type ExecutionProof = AgentThreadAuthority | AgentNativeSessionAuthority;
type ExecutionRefusal =
  | "runtime_closed"
  | "runtime_lease_mismatch"
  | "proof_missing"
  | "native_frame_mismatch"
  | "run_revoked"
  | "execution_held";

const refuseExecution = (reason: ExecutionRefusal) =>
  Effect.logWarning("Agent Runtime execution authority refused").pipe(
    Effect.annotateLogs({ reason }),
    Effect.andThen(Effect.fail(unavailable("identity"))),
  );

const isRevokedRun = (status: AgentThreadAuthority["status"] | null) =>
  status === "cancelled" || status === "interrupted" || status === "rolled_back";
const sameNativeFrame = (left: AgentHostExecutionIdentity, right: ExecutionProof) =>
  left.runtimeId === right.runtimeId &&
  left.runtimeGeneration === right.runtimeGeneration &&
  left.threadId === right.threadId &&
  left.runId === right.runId &&
  left.attemptId === right.attemptId &&
  left.providerInstanceId === right.providerInstanceId &&
  left.providerSessionId === right.providerSessionId &&
  left.providerThreadId === right.providerThreadId &&
  left.nativeGeneration === right.nativeGeneration &&
  (left.runId !== null || (right.runId === null && left.incarnationId === right.incarnationId)) &&
  isDeepStrictEqual(left.nativeThreadRef, right.nativeThreadRef);

function hasExternalProviderServer(config: unknown): boolean {
  if (typeof config !== "object" || config === null || !("serverUrl" in config)) return false;
  return typeof config.serverUrl === "string" && config.serverUrl.trim().length > 0;
}

function launchesWsl(config: unknown): boolean {
  if (typeof config !== "object" || config === null) return false;
  const command =
    "commandPath" in config
      ? config.commandPath
      : "binaryPath" in config
        ? config.binaryPath
        : null;
  return (
    typeof command === "string" &&
    (isWslWorkspacePath(command) || /^wsl(?:\.exe)?$/iu.test(win32.basename(command)))
  );
}

export const make = Effect.fn("AgentRuntimeHost.make")(function* (
  connection: AgentRuntimeProcessConnection,
  options: {
    readonly plugins?: Omit<Parameters<typeof makePluginSessions>[0], "home" | "spaceId">;
    readonly projectlessId: string;
    readonly providers: AgentRuntimeConfiguration["providers"];
    readonly notifyExecutionHoldTarget?: (sessionId: string) => Effect.Effect<void>;
    readonly providerDriver?: (instanceId: string) => string | undefined;
    /** Check the current Component before a managed Claude Turn may start. */
    /** Recheck Codex when starting work against a configuration kept for existing runs. */
    readonly checkCodex?: (instanceId: string) => Effect.Effect<string | null>;
    readonly checkClaudeCode?: (instanceId: string) => Effect.Effect<string | null>;
    readonly execute: AgentRuntimeHostToolExecutor;
    /** The Profile's own instructions, read at each turn so edits apply to the next turn. */
    readonly agentInstructions?: Effect.Effect<AgentInstructionsSettings>;
    readonly instructionProviders?: (
      instanceIds: readonly string[],
    ) => Effect.Effect<readonly InstructionTargetProvider[]>;
    readonly desktop?: Pick<
      AgentRuntimeDesktopTools,
      "threadConfig" | "desktopTools" | "observeNativeTurn" | "pip" | "codexCompatible"
    >;
    /** What a workspace's Environment setup changed, for providers that start their own processes. */
    readonly workspaceEnvironment?: (cwd: string) => Effect.Effect<
      {
        readonly set: Readonly<Record<string, string>>;
        readonly exclude: readonly string[];
      } | null,
      unknown
    >;
    readonly presentation?: Pick<
      CodexTurnPresentation["Service"],
      "observeRuntimeMessage" | "finishRuntimeSource" | "finishRuntimeLease" | "finish"
    >;
    readonly withdrawals?: Pick<MessageWithdrawals["Service"], "withdrawn" | "admit">;
    /** The Mods that take part in messages. Without them, messages pass unchanged. */
    readonly messageMods?: Pick<ModMessages["Service"], "check" | "rewrite">;
  },
) {
  const coreAuthority = yield* CoreAuthority;
  const core = yield* CoreModules;
  const hostWorkspace = yield* HostWorkspace;
  const config = yield* MainConfig;
  const scopedCore = Option.getOrUndefined(yield* Effect.serviceOption(ScopedAgentCore));
  const hostPolicy = yield* Effect.serviceOption(HostAgentPolicy);
  if (Option.isSome(hostPolicy) && !scopedCore) return yield* unavailable("scoped-agent-core");
  const authorizeExecution = yield* makeRuntimeAuthority;
  const { runtimeId, runtimeGeneration: leaseId } = connection.identity;
  const plugins = options.plugins
    ? yield* makePluginSessions({
        home: config.nodexHome,
        spaceId: coreAuthority.identity.libraryId,
        ...options.plugins,
      })
    : null;
  let open = true;
  /** The native Turns this lease started and has not ended. Whatever they hold goes with it. */
  const liveTurns = new Map<string, { nativeThreadId: string; nativeTurnId: string }>();
  const loseTurn = (turn: { nativeThreadId: string; nativeTurnId: string }) =>
    options.desktop?.observeNativeTurn({ ...turn, phase: "lost" }) ?? Effect.void;
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      open = false;
      options.presentation?.finishRuntimeLease(runtimeId, leaseId);
      yield* options.desktop?.pip?.retireRuntimeLease(runtimeId, leaseId) ?? Effect.void;
      yield* Effect.forEach(liveTurns.values(), loseTurn, {
        concurrency: "unbounded",
        discard: true,
      });
    }),
  );
  const shellTaskId = (threadId: string) =>
    createHash("sha256")
      .update(JSON.stringify([runtimeId, leaseId, threadId]))
      .digest("hex");
  const projectIdOf = (value: string) => (value === options.projectlessId ? null : value);
  const isCurrentLease = (identity: {
    readonly runtimeId: string;
    readonly runtimeGeneration: string;
  }) => open && identity.runtimeId === runtimeId && identity.runtimeGeneration === leaseId;
  const driverOf = (providerInstanceId: string) =>
    options.providerDriver?.(providerInstanceId) ?? options.providers[providerInstanceId]?.driver;
  const readProof = Effect.fn("AgentRuntimeHost.readProof")(function* (
    identity: AgentHostExecutionIdentity,
    includeRunAdmission = false,
  ) {
    if (!open) return yield* refuseExecution("runtime_closed");
    if (!isCurrentLease(identity)) return yield* refuseExecution("runtime_lease_mismatch");
    const proof =
      identity.runId === null
        ? yield* connection.request("native-session.authority", {
            threadId: identity.threadId,
            providerSessionId: identity.providerSessionId,
            nativeGeneration: identity.nativeGeneration,
            incarnationId: identity.incarnationId,
          })
        : yield* connection.request("thread.authority", {
            threadId: identity.threadId,
            runId: identity.runId,
            ...(includeRunAdmission ? { includeRunAdmission: true } : {}),
          });
    if (!open) return yield* refuseExecution("runtime_closed");
    if (!proof) return yield* refuseExecution("proof_missing");
    if (!sameNativeFrame(identity, proof)) return yield* refuseExecution("native_frame_mismatch");
    if (isRevokedRun(proof.status)) return yield* refuseExecution("run_revoked");
    return proof;
  });
  /** The Runtime attests the native call. The Host re-proves its Run or incarnation and Core scope. */
  const authorize = Effect.fn("AgentRuntimeHost.authorize")(function* (
    identity: AgentHostExecutionIdentity,
    pauseIfHeld = false,
    includeRunAdmission = false,
  ) {
    const proof = yield* readProof(identity, includeRunAdmission);
    const authorized = yield* authorizeExecution(proof, projectIdOf(proof.projectId));
    if (!open) return yield* refuseExecution("runtime_closed");
    const holds = yield* effectiveHolds(core, {
      kind: "session",
      session_id: authorized.sessionId,
    });
    if (holds.length) {
      // A hold can commit after Runtime claims a start but before Host preparation.
      // Fence and queue that attempt before refusing its native authority.
      if (pauseIfHeld)
        yield* connection
          .request("thread.pause", {
            threadId: proof.rootThreadId,
            revision: holds.map((hold) => hold.revision).join(":"),
          })
          .pipe(
            // This admission fence can land after a concurrent policy release was reconciled.
            Effect.ensuring(
              options.notifyExecutionHoldTarget?.(authorized.sessionId) ?? Effect.void,
            ),
          );
      return yield* refuseExecution("execution_held");
    }
    return { ...authorized, proof };
  });
  const presentation = options.presentation
    ? yield* makePresentationRelease(connection, options.presentation)
    : null;

  const bindInbound = Effect.fn("AgentRuntimeHost.bindInbound")(function* (
    proof: ExecutionProof,
    sessionId: string,
    managedKnown = false,
  ) {
    if (proof.runId === null || proof.threadId !== proof.rootThreadId) return;
    if (!managedKnown) {
      const managed = yield* core.workspace.read(
        { kind: "managed_chat", session_id: sessionId },
        undefined,
        null,
      );
      if (managed.value.kind !== "managed_chat" || !managed.value.managed) return;
    }
    const message = yield* connection.request("thread.run-message", {
      threadId: proof.threadId,
      runId: proof.runId,
    });
    if (!message || message.id !== proof.userMessageId) return;
    yield* core.workspace
      .apply(
        {
          operationId: createOperationId("chat.inbound"),
          intent: {
            kind: "bind_chat_inbound",
            session_id: sessionId,
            run_id: proof.runId,
            delivery_id: proof.userMessageId,
            // The delivery was recorded before any Mod rewrote the message.
            body_hash: inboundTextHash(writtenWords(message)),
            attachment_count: message.attachments.filter(
              (attachment) => attachment.type === "image" || attachment.type === "file",
            ).length,
            author:
              message.createdBy === "user"
                ? { kind: "user" }
                : {
                    kind: "agent",
                    session_id: null,
                    thread_id: message.senderThreadId ?? null,
                    run_id: null,
                    project_id: null,
                    label: message.createdBy === "system" ? "Nodex" : "Agent",
                  },
          },
        },
        undefined,
        null,
      )
      .pipe(
        Effect.provideService(CoreApplicationAgent, null),
        Effect.catchIf(
          (error) =>
            error.cause instanceof CoreModuleResponseError &&
            error.cause.coreError.code === "not_found",
          () => Effect.void,
        ),
      );
  });

  const runtimeBinding = (rootThreadId: string) =>
    core.workspace
      .read(
        {
          kind: "agent_runtime_session_binding_by_execution",
          runtime_id: runtimeId,
          runtime_thread_id: rootThreadId,
        },
        undefined,
        null,
      )
      .pipe(
        Effect.map((result) =>
          result.value.kind === "agent_runtime_session_binding" ? result.value.binding : null,
        ),
      );

  const promoteSideChat = Effect.fn("AgentRuntimeHost.promoteSideChat")(function* (
    request: Extract<AgentHostRequest, { operation: "session.promote-side-chat" }>,
  ) {
    if (!isCurrentLease(request.identity)) return yield* unavailable(request.operation);
    const { sessionId, requestId, operationId, memberProof } = request.promotion;
    yield* core.workspace.apply(
      {
        operationId,
        intent: {
          kind: "promote_side_chat",
          session_id: sessionId,
          request_id: requestId,
          runtime_id: runtimeId,
          runtime_thread_id: request.threadId,
        },
      },
      memberProof === undefined ? undefined : { hostInvocation: memberProof },
    );
    return {};
  });

  /** The Project whose Mods take part in a chat's messages. */
  const messageProject = Effect.fn("AgentRuntimeHost.messageProject")(function* (
    request: Extract<AgentHostRequest, { operation: "message.check" | "message.rewrite" }>,
  ) {
    const binding = yield* runtimeBinding(request.message.rootThreadId);
    return binding ? (binding.project_id ?? null) : yield* unavailable(request.operation);
  });
  const checkMessage = Effect.fn("AgentRuntimeHost.checkMessage")(function* (
    request: Extract<AgentHostRequest, { operation: "message.check" }>,
  ): Effect.fn.Return<CheckedMessage, AgentRuntimeHostError | CoreRuntimeError> {
    if (!isCurrentLease(request.identity)) return yield* unavailable(request.operation);
    const { rootThreadId: _thread, ...words } = request.message;
    if (!options.messageMods) return { text: words.text, parts: words.parts };
    return yield* options.messageMods
      .check({ ...words, projectId: yield* messageProject(request) })
      .pipe(
        Effect.mapError(
          ({ heldBy, message }) =>
            new AgentRuntimeHostError({
              operation: request.operation,
              message: words.from === "agent" ? heldMessageForAgent(heldBy) : message,
              code: NODEX_FAILURE_CODES.messageHeld,
              retryable: false,
              heldBy,
            }),
        ),
      );
  });
  const rewriteMessage = Effect.fn("AgentRuntimeHost.rewriteMessage")(function* (
    request: Extract<AgentHostRequest, { operation: "message.rewrite" }>,
  ): Effect.fn.Return<RewrittenMessage, AgentRuntimeHostError | CoreRuntimeError> {
    if (!isCurrentLease(request.identity)) return yield* unavailable(request.operation);
    const { rootThreadId: _thread, ...message } = request.message;
    if (!options.messageMods) return { text: message.text, notes: [], changes: [] };
    return yield* options.messageMods.rewrite({
      ...message,
      projectId: yield* messageProject(request),
    });
  });

  const admitMessage = Effect.fn("AgentRuntimeHost.admitMessage")(function* (
    request: Extract<AgentHostRequest, { operation: "message.admit" }>,
  ) {
    if (!isCurrentLease(request.identity)) return yield* unavailable(request.operation);
    const { rootThreadId, messageId, requester } = request.message;
    if (options.withdrawals?.withdrawn(messageId)) return yield* withdrawn(request.operation);
    const binding = yield* runtimeBinding(rootThreadId);
    if (!binding) return yield* unavailable(request.operation);
    let source: import("@nodex/core-protocol").components["schemas"]["RuntimeMessageRequester"];
    switch (requester.kind) {
      case "member":
      case "automation":
        source = { kind: requester.kind };
        break;
      case "continuation":
        source = { kind: "continuation", run_id: requester.runId };
        break;
      case "agent": {
        const sender = requester.rootThreadId
          ? (yield* runtimeBinding(requester.rootThreadId))?.session_id
          : yield* core.workspace
              .read({ kind: "thread", thread_id: requester.threadId }, undefined, null)
              .pipe(
                Effect.map((result) =>
                  result.value.kind === "thread" ? result.value.thread.session_id : null,
                ),
              );
        if (!sender) return yield* unavailable(request.operation);
        source = { kind: "agent", session_id: sender, run_id: requester.runId };
        break;
      }
    }
    yield* core.workspace.apply(
      {
        operationId: createOperationId("session.runtime-message"),
        intent: {
          kind: "mutate_session",
          session_id: binding.session_id,
          intent: { kind: "admit_runtime_message", message_id: messageId, requester: source },
        },
      },
      requester.kind === "member" && requester.proof !== undefined
        ? { hostInvocation: requester.proof }
        : undefined,
    );
    // The last moment the person can take the message back; after this answer it is the chat's.
    if (options.withdrawals && !options.withdrawals.admit(messageId))
      return yield* withdrawn(request.operation);
    return {};
  });

  const sourceRootsFor = Effect.fnUntraced(function* (projectId: string | null) {
    if (projectId === null) return [];
    const project = yield* core.workspace.read(
      { kind: "project", project_id: projectId },
      undefined,
      projectId,
    );
    if (project.value.kind !== "project") return yield* unavailable("turn.prepare");
    return yield* hostWorkspace
      .resolve(project.value.project.sources)
      .pipe(Effect.catch(() => unavailable("workspace")));
  });

  const managedRole = Effect.fnUntraced(function* (sessionId: string, isRoot: boolean) {
    if (!isRoot) return null;
    const managed = yield* core.workspace.read({ kind: "managed_chat", session_id: sessionId });
    return managed.value.kind === "managed_chat" && managed.value.managed
      ? MANAGED_SESSION_INSTRUCTIONS
      : null;
  });

  const isWslExecution = (instanceId: string, cwd: string | null) =>
    isWslWorkspacePath(cwd) ||
    (config.platform === "win32" && launchesWsl(options.providers[instanceId]?.config));

  /**
   * What a chat's Agent is told, for a turn or for the native session prewarmed for its next
   * turn: both read the person's instructions meant for that Agent, so the two always agree.
   */
  const conversationInstructions = Effect.fnUntraced(function* (
    sessionId: string,
    cli: string | null | undefined,
    role: string | null,
    recipient: Pick<AgentThreadAuthority, "providerInstanceId" | "guidance"> & {
      /** Its replies are the person's to read, and their files are on this computer. */
      readonly draws: boolean;
    },
  ) {
    const { guidance } = recipient;
    const settings = yield* (
      options.agentInstructions ?? Effect.succeed(DEFAULT_AGENT_INSTRUCTIONS_SETTINGS)
    );
    // Delivery decides what the Agent receives; this only bounds which Agents it may name.
    const targetIds = guidance.directsWork
      ? settings.instructions.flatMap((instruction) => {
          const target = instruction.enabled ? instructionTarget(instruction) : null;
          return target ? [target.providerInstanceId] : [];
        })
      : [];
    const providers =
      targetIds.length > 0 && options.instructionProviders
        ? yield* options.instructionProviders([...new Set(targetIds)])
        : [];
    const personal = renderPersonalInstructions(settings, {
      ...recipient,
      describeTarget: describeInstructionTarget(providers),
    });
    const nodex = guidance.nodex
      ? [
          `You are working in Nodex Session ${sessionId}. Use the Nodex application tools for content operations.`,
          cli,
          recipient.draws ? replyViewInstructions(config, sessionId) : null,
        ]
      : [];
    return [...nodex, role, personal].filter(Boolean).join("\n\n");
  });

  const prepare = Effect.fn("AgentRuntimeHost.prepare")(function* (
    identity: AgentHostTurnIdentity,
  ) {
    const { proof, sessionId, context } = yield* authorize(identity, true, true);
    if (proof.runId === null) return yield* unavailable("turn.prepare");
    const componentError = yield* (
      options.checkClaudeCode?.(proof.providerInstanceId) ?? Effect.succeed(null)
    );
    if (componentError) {
      return yield* new AgentRuntimeHostError({
        operation: "turn.prepare",
        message: componentError,
        code: NODEX_FAILURE_CODES.claudeCodeUnavailable,
      });
    }
    const codexError = yield* (
      options.checkCodex?.(proof.providerInstanceId) ?? Effect.succeed(null)
    );
    if (codexError)
      return yield* new AgentRuntimeHostError({ operation: "turn.prepare", message: codexError });
    const sourceRoots = yield* sourceRootsFor(context.actorProjectId);
    const decision =
      context.actorProjectId === null ? yield* readDecisionRun(core, sessionId) : null;
    // Record the verified opening input before the provider can act or request approval.
    const driver = driverOf(proof.providerInstanceId);
    if (!driver) return yield* unavailable("turn.actor");
    const requiresAdmission = proof.runMessageRequiresAdmission;
    yield* core.workspace
      .recordAgentRun({
        session_id: sessionId,
        run_id: proof.runId,
        ...(typeof requiresAdmission === "boolean"
          ? {
              message_id: proof.userMessageId,
              ...(requiresAdmission ? {} : { require_message_admission: false }),
            }
          : {}),
        driver,
        label: agentAttributionLabel(driver),
      })
      .pipe(
        Effect.mapError((error) => {
          const evidence = coreFailure(error);
          if (evidence?.code === "conflict" && evidence.retryable)
            return new AgentRuntimeHostError({
              operation: "turn.prepare",
              code: NODEX_FAILURE_CODES.messageAdmissionMissing,
              message: "Couldn’t confirm who sent this message. Send it again.",
            });
          return error;
        }),
      );
    if (!decision && presentation) yield* presentation.observe(proof);
    if (decision) return { instructions: decisionRunInstructions[decision.kind], sourceRoots: [] };
    const nativeId =
      identity.nativeThreadRef?.driver === "codex" ? identity.nativeThreadRef.nativeId : null;
    const taskId = nativeId ?? shellTaskId(proof.threadId);
    const providerConfig = options.providers[proof.providerInstanceId]?.config;
    const externalOpenCode = hasExternalProviderServer(providerConfig);
    const supportsCli =
      proof.guidance.nodex &&
      (nativeId !== null ||
        (agentDefinition(driver).capabilities.cliBootstrap === true && !externalOpenCode));
    const scopedConnection =
      scopedCore && supportsCli
        ? yield* scopedCore.issue({
            owner: taskId,
            identity: coreAuthority.identity,
            projectId: context.actorProjectId,
            attribution: {
              session_id: sessionId,
              run_id: proof.runId,
              driver,
              label: agentAttributionLabel(driver),
            },
            authorize: Effect.gen(function* () {
              const current = yield* readProof(identity).pipe(Effect.orElseSucceed(() => null));
              if (current === null) return "turn_ended" as const;
              if (current.archived) return "session_unavailable" as const;
              if (
                current.status !== "starting" &&
                current.status !== "running" &&
                current.status !== "waiting"
              )
                return "turn_ended" as const;
              const binding = yield* authorizeExecution(
                current,
                projectIdOf(current.projectId),
              ).pipe(Effect.orElseSucceed(() => null));
              if (binding?.sessionId !== sessionId) return "session_unavailable" as const;
              const holds = yield* effectiveHolds(core, { kind: "session", session_id: sessionId });
              return open && holds.length === 0 ? ("allowed" as const) : ("turn_ended" as const);
            }).pipe(Effect.orElseSucceed(() => "turn_ended" as const)),
            decideInbox: (args, call) =>
              Effect.gen(function* () {
                const capture = authorize(identity).pipe(
                  Effect.map((current) => current.context),
                  Effect.orElseSucceed(() => null),
                );
                const authority = yield* capture;
                if (!authority || !call.isActive()) return toolFailure("agent_turn_ended");
                const caller = createHostedAppToolCaller({
                  backend: driver,
                  authority,
                  callId: call.id,
                  generation: proof.nativeGeneration,
                  isActive: () => open && call.isActive(),
                  capture,
                });
                return yield* options.execute(caller, "inbox_decide", args);
              }).pipe(Effect.catch(() => Effect.succeed(toolFailure("inbox_unavailable")))),
          })
        : undefined;
    const cli = scopedConnection
      ? yield* buildNodexCliBootstrap(config, {
          threadId: taskId,
          hostId: "local",
          scopedConnection,
        }).pipe(Effect.orElseSucceed(() => null))
      : null;
    const cliShell = cli?.routed ? nodexCliShellBinding(config, taskId) : undefined;
    const role = yield* managedRole(sessionId, proof.threadId === proof.rootThreadId);
    if (role !== null) yield* bindInbound(proof, sessionId, true);
    return {
      instructions: yield* conversationInstructions(
        sessionId,
        driver === "opencode" ? null : cli?.value,
        role,
        {
          ...proof,
          draws:
            proof.threadId === proof.rootThreadId &&
            !isWslExecution(proof.providerInstanceId, proof.cwd),
        },
      ),
      sourceRoots,
      ...(cliShell ? { cliShell } : {}),
    } satisfies HostTurnPreparation;
  });

  /**
   * What a prewarmed native session launches with: the instructions, source roots and shell its
   * next turn would get, read without recording anything.
   */
  const previewLaunch = Effect.fn("AgentRuntimeHost.previewLaunch")(function* (
    request: Extract<AgentHostRequest, { readonly operation: "thread.prepare" }>,
    { rootThreadId, guidance }: AgentHostThreadPrewarm,
  ) {
    const { threadId, providerInstanceId } = request.identity;
    if (!driverOf(providerInstanceId)) return yield* unavailable(request.operation);
    const result = yield* core.workspace.read({
      kind: "agent_runtime_session_binding_by_execution",
      runtime_id: runtimeId,
      runtime_thread_id: rootThreadId,
    });
    if (result.value.kind !== "agent_runtime_session_binding" || !result.value.binding)
      return yield* unavailable(request.operation);
    const binding = result.value.binding;
    const sessionId = binding.session_id;
    if ((yield* effectiveHolds(core, { kind: "session", session_id: sessionId })).length)
      return yield* refuseExecution("execution_held");
    const projectId = binding.project_id ?? null;
    const componentError = yield* (
      options.checkClaudeCode?.(providerInstanceId) ?? Effect.succeed(null)
    );
    if (componentError) return yield* unavailable(request.operation);
    const decision = projectId === null ? yield* readDecisionRun(core, sessionId) : null;
    if (decision) return { instructions: decisionRunInstructions[decision.kind], sourceRoots: [] };
    const sourceRoots = yield* sourceRootsFor(projectId);
    const role = yield* managedRole(sessionId, threadId === rootThreadId);
    const cli =
      scopedCore && guidance.nodex
        ? yield* previewNodexCliBootstrap(config, shellTaskId(threadId))
        : null;
    return {
      instructions: yield* conversationInstructions(sessionId, cli?.instructions, role, {
        providerInstanceId,
        guidance,
        draws: threadId === rootThreadId && !isWslExecution(providerInstanceId, request.cwd),
      }),
      sourceRoots,
      ...(cli?.cliShell ? { cliShell: cli.cliShell } : {}),
    } satisfies HostTurnPreparation;
  });

  const desktopToolBlock = (providerInstanceId: string, cwd: string | null) => {
    if (!options.desktop) return "headless";
    if (isWslExecution(providerInstanceId, cwd)) return "wsl";
    const driver = driverOf(providerInstanceId);
    if (
      driver === "opencode" &&
      hasExternalProviderServer(options.providers[providerInstanceId]?.config)
    )
      return "external_provider";
    if (driver === codexAgent.driver && !options.desktop.codexCompatible())
      return "unverified_runtime";
    return null;
  };

  const prepareDesktop = (
    identity: { providerInstanceId: string; nativeDriver: string },
    cwd: string | null,
  ) => {
    if (
      !options.desktop ||
      identity.nativeDriver === "codex" ||
      driverOf(identity.providerInstanceId) !== identity.nativeDriver ||
      desktopToolBlock(identity.providerInstanceId, cwd)
    )
      return Effect.succeed(null);
    return options.desktop.desktopTools.pipe(
      Effect.catch(() =>
        Effect.logWarning("Desktop tools are unavailable for the Thread").pipe(Effect.as(null)),
      ),
    );
  };

  const execute = Effect.fn("AgentRuntimeHost.execute")(
    function* (request: AgentHostRequest) {
      if (
        request.operation === "plugins.close" ||
        request.operation === "plugins.revision" ||
        request.operation === "plugins.open"
      ) {
        if (!isCurrentLease(request.identity)) return yield* unavailable(request.operation);
        if (request.operation === "plugins.close") {
          yield* plugins?.close(request.attachmentId) ?? Effect.void;
          return {};
        }
        if (request.operation === "plugins.revision")
          return {
            revision: yield* plugins?.revision(request.attachmentId) ?? Effect.succeed(null),
          };
        if (!plugins) return { plugins: null };
        const readThread = (threadId: string) => connection.request("thread.read", { threadId });
        const thread = yield* Effect.gen(function* () {
          const target = yield* readThread(request.request.threadId);
          return (
            target ??
            (request.request.sourceThreadId
              ? yield* readThread(request.request.sourceThreadId)
              : null)
          );
        }).pipe(
          Effect.timeoutOrElse({
            duration: "10 seconds",
            orElse: () => Effect.fail(failed("plugins.open")),
          }),
        );
        if (
          !thread ||
          (request.request.projectId !== null &&
            projectIdOf(thread.projectId) !== projectIdOf(request.request.projectId))
        )
          return yield* unavailable(request.operation);
        // The Runtime adapter asks in the shape it consumes; the Host decides only the scope.
        if (request.request.backend === "codex") {
          const provider = options.providers[thread.providerInstanceId]?.config;
          if (
            hasExternalProviderServer(provider) ||
            launchesWsl(provider) ||
            thread.providerInstanceId !== "codex"
          )
            return { plugins: null };
        }
        return {
          plugins: yield* plugins
            .open(request.attachmentId, {
              ...request.request,
              projectId: projectIdOf(thread.projectId),
            })
            .pipe(
              Effect.mapError(
                (error) =>
                  new AgentRuntimeHostError({
                    operation: request.operation,
                    message:
                      error instanceof PluginSessionPreparationError
                        ? error.message
                        : "Could not read the installed plugins for this Session.",
                  }),
              ),
            ),
        };
      }
      if (request.operation === "session.promote-side-chat") return yield* promoteSideChat(request);
      if (request.operation === "message.admit") return yield* admitMessage(request);
      if (request.operation === "message.check") return yield* checkMessage(request);
      if (request.operation === "message.rewrite") return yield* rewriteMessage(request);
      if (request.operation === "turn.prepare") return yield* prepare(request.identity);
      if (request.operation === "turn.confirm")
        return yield* authorize(request.identity, true).pipe(Effect.as({}));
      if (request.operation === "desktop.skill-roots") {
        if (!isCurrentLease(request.identity)) return yield* unavailable(request.operation);
        return (yield* prepareDesktop(request.identity, request.cwd))?.pluginRoots ?? [];
      }
      if (request.operation === "thread.prepare") {
        const { identity } = request;
        if (!isCurrentLease(identity)) return yield* unavailable("thread.prepare");
        if (request.forMcp) {
          const binding = yield* runtimeBinding(identity.threadId);
          if (!binding || binding.project_id != null) return {};
          const decision = yield* readDecisionRun(core, binding.session_id);
          return decision ? { decisionRun: true } : {};
        }
        if (request.prewarm !== undefined)
          return { launch: yield* previewLaunch(request, request.prewarm) };
        if (
          identity.nativeDriver === "codex" &&
          driverOf(identity.providerInstanceId) === "codex"
        ) {
          if (
            request.nodexTools === false ||
            isWslExecution(identity.providerInstanceId, request.cwd)
          )
            return { config: DISABLED_DESKTOP_TOOL_REPL_CONFIG };
          // Codex applies its worktree's Environment to its shells itself.
          if (!options.desktop) return {};
          if (identity.providerInstanceId === CODEX_BINDING.instanceId)
            return {
              config: yield* options.desktop.threadConfig(
                request.cwd,
                undefined,
                request.audioModels,
              ),
            };
          const home = managedCodexHome(options.providers[identity.providerInstanceId]);
          return {
            config: yield* options.desktop.threadConfig(request.cwd, home, request.audioModels),
          };
        }
        const environment =
          request.cwd && options.workspaceEnvironment
            ? yield* options.workspaceEnvironment(request.cwd)
            : null;
        const prepared = environment ? { environment } : {};
        const desktopTools =
          request.nodexTools === false ? null : yield* prepareDesktop(identity, request.cwd);
        return desktopTools ? { ...prepared, desktopTools } : prepared;
      }
      if (request.operation === "turn.native") {
        const { identity } = request;
        const nativeThreadId = parseDesktopIdentifier(request.nativeThreadId);
        const nativeTurnId = parseDesktopIdentifier(request.nativeTurnId);
        if (!options.desktop || !nativeThreadId || !nativeTurnId) return {};
        const turn = { nativeThreadId, nativeTurnId };
        const source: RuntimeDesktopActivitySource = {
          kind: "runtime",
          runtimeId,
          generation: leaseId,
          threadId: identity.threadId,
          runId: identity.runId,
          attemptId: identity.attemptId,
        };
        const target = {
          source,
          desktopSessionId: nativeThreadId,
          turnId: nativeTurnId,
          turnKey: parseDesktopIdentifier(request.turnKey) ?? nativeTurnId,
        };
        const isCurrent = () => isCurrentLease(identity);
        const pip = options.desktop.pip;
        const liveKey = JSON.stringify([nativeThreadId, target.turnKey]);
        // Ending only lets go of what the Turn held, so it needs the lease, not a live Run.
        if (request.phase === "ended") {
          if (!isCurrentLease(identity)) return yield* unavailable("turn.native");
          yield* (
            pip?.observeRuntimeActivity(
              {
                ...target,
                kind: "turn-ended",
                completed: request.completed === true,
              },
              isCurrent,
            ) ?? Effect.void
          );
          yield* options.desktop.observeNativeTurn({ ...turn, phase: "ended" });
          liveTurns.delete(liveKey);
          return {};
        }
        const { proof, sessionId, context } = yield* authorize(identity);
        if (
          proof.runId === null ||
          proof.archived ||
          (proof.status !== "starting" && proof.status !== "running" && proof.status !== "waiting")
        )
          return yield* unavailable("turn.native");
        if (context.actorProjectId === null && (yield* readDecisionRun(core, sessionId))) return {};
        const taskId = proof.rootThreadId;
        if (request.phase === "activity") {
          const activity = parseDesktopToolActivity(request.activity);
          if (activity)
            yield* (
              pip?.observeRuntimeActivity({ ...target, taskId, ...activity }, isCurrent) ??
              Effect.void
            );
          return {};
        }
        yield* (
          pip?.observeRuntimeActivity(
            {
              ...target,
              taskId,
              kind: "turn-started",
              sessionId,
            },
            isCurrent,
          ) ?? Effect.void
        );
        liveTurns.set(liveKey, turn);
        yield* options.desktop.observeNativeTurn({
          ...turn,
          threadId: proof.threadId,
          runId: proof.runId,
          sessionId,
          projectId: context.actorProjectId,
          phase: "started",
        });
        // The lease can end while its Turn is still starting, and the Turn goes with it.
        if (!open) yield* loseTurn(turn);
        return {};
      }
      const callId =
        (request.identity.nativeCallKey === undefined
          ? undefined
          : JSON.stringify([
              "native",
              request.identity.nativeCallKey,
              request.identity.mcpRequestId ?? null,
            ])) ??
        (request.identity.mcpRequestId === undefined
          ? request.id
          : JSON.stringify([
              "mcp",
              request.identity.mcpClientId ?? null,
              request.identity.mcpRequestId,
            ]));
      const capture = authorize(request.identity);
      const { proof, sessionId, context } = yield* capture;
      const decision =
        context.actorProjectId === null ? yield* readDecisionRun(core, sessionId) : null;
      if (
        decision &&
        (proof.threadId !== proof.rootThreadId ||
          !decisionRunAllowsTool(decision.kind, request.tool))
      )
        return {
          isError: true,
          content: [{ type: "text", text: "This tool is unavailable for this decision run." }],
        };
      if (request.tool === "hand_back_message") yield* bindInbound(proof, sessionId);
      const backend = driverOf(proof.providerInstanceId);
      if (
        !backend ||
        request.input === null ||
        Array.isArray(request.input) ||
        typeof request.input !== "object"
      )
        return yield* unavailable("tool.call");
      const desktopTools = (): NonNullable<AppToolCaller["desktopTools"]> => {
        const blocked = desktopToolBlock(proof.providerInstanceId, proof.cwd);
        if (blocked) return { kind: blocked };
        return { kind: "local", attachment: request.desktopToolAttachment ?? null };
      };
      const caller = createHostedAppToolCaller({
        backend,
        authority: context,
        callId,
        generation: proof.nativeGeneration,
        ...(request.tool === "get_app_capabilities" ? { desktopTools: desktopTools() } : {}),
        sessionContext: {
          sessionId,
          projectId: context.actorProjectId,
          runtimeId,
          rootThreadId: proof.rootThreadId,
          threadId: proof.threadId,
          runId: proof.runId,
          ...(proof.runId !== null ? { inboundMessageId: proof.userMessageId } : {}),
          cwd: proof.cwd,
        },
        isActive: () => open,
        capture: capture.pipe(
          Effect.map((value) => value.context),
          Effect.catch(() => Effect.succeed(null)),
        ),
      });
      return yield* options.execute(caller, request.tool, request.input as Record<string, unknown>);
    },
    (effect, request) =>
      effect.pipe(
        Effect.annotateLogs({ hostOperation: request.operation }),
        Effect.catch((error) => {
          if (error instanceof AgentRuntimeHostError) return Effect.fail(error);
          const evidence = coreFailure(error);
          const presentation =
            request.operation === "message.admit"
              ? new AgentRuntimeHostError({
                  operation: request.operation,
                  message: "Nodex could not record who sent this message. Retry the send.",
                  retryable: isTransientCoreFailure(error),
                })
              : request.operation === "message.check"
                ? new AgentRuntimeHostError({
                    operation: request.operation,
                    message: "Nodex could not check this message with your Mods. Retry the send.",
                    retryable: isTransientCoreFailure(error),
                  })
                : request.operation === "session.promote-side-chat"
                  ? new AgentRuntimeHostError({
                      operation: request.operation,
                      message:
                        evidence?.message ??
                        "Nodex could not open this side chat as a chat. Retry to finish opening it.",
                    })
                  : failed(request.operation);
          return Effect.logWarning("Agent Runtime host request failed", Cause.fail(error)).pipe(
            Effect.annotateLogs({
              ...(evidence === undefined
                ? {}
                : {
                    coreCode: evidence.code,
                    coreMessage: evidence.message,
                    coreRetryable: evidence.retryable,
                  }),
            }),
            Effect.andThen(Effect.fail(presentation)),
          );
        }),
      ),
  );
  return execute;
});
