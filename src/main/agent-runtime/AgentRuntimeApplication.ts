import { readQueuedMessageAttachmentAddress } from "../../shared/agent-runtime-attachments";
import {
  readDecisionRun,
  readDecisionRunState,
} from "../../host/nodex-decisions/decision-run-role";
import { agentDefinition } from "../../shared/agents/registry";
import { parseCodexHeartbeatAssistantMessage } from "../../shared/automation-heartbeat";
import { resolveCodexTurnNotificationReply } from "../../shared/codex-thread-notification";
import { CHAT_REPLY_PREVIEW_BATCH_LIMIT } from "../../shared/chat-reply-preview";
import { antigravityAgent } from "../../shared/agents/antigravity";
import { claudeAgent } from "../../shared/agents/claude";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { isChatNamed, NEW_CHAT_TITLE, type ChatNaming } from "../../shared/session-title";
import { CODEX_APP_LOCAL_HOST_ID } from "../codex/codex-app-meta-thread-tools";
import { INBOX_FORK_LAUNCH_PREFIX } from "../../shared/inbox";
import { probeWorkspaceFolder } from "../platform/node/GitRepositoryProbe";
import { AgentRuntimeWorkLedger, countingCoreReads } from "./AgentRuntimeWork";
import { CoreRequestClass } from "../core-runtime/CoreRequestClass";
import {
  AgentRuntimeSupervisorError,
  agentRuntimeUnavailableMessage,
} from "./AgentRuntimeSupervisor";
import { HostInvocation } from "../../host/HostInvocation";
import { make as makeChatMessageDelivery } from "./ChatMessageDelivery";
import { HostWorkspace } from "../../host/HostWorkspace";
import { effectiveHolds, spaceHeld } from "../../host/work-application/execution-holds";
import {
  makeExecutionHoldReconciler,
  type ExecutionHoldInvalidation,
} from "../../host/work-application/reconcile-execution-holds";
import type { UsageHistoryQuery, UsageSource } from "../../shared/usage-history";
import {
  automaticModelCatalog,
  DEFAULT_MODEL_POLICY,
  modelIsOn,
  projectModelPolicyCatalog,
  readModelPolicyFailure,
  resolveDefaultModel,
} from "../../shared/model-policy";
import { make as makeSessionOrdering } from "./AgentRuntimeSessionOrdering";
import { ApplicationSettings } from "../settings/ApplicationSettings";
import { readMessageTurn, readPromptTurns } from "./AgentRuntimePromptTurns";
import type { PromptTurnsInput } from "../../shared/prompt-turn";
import { AgentRuntimeProcessError } from "../platform/node/AgentRuntimeProcess";
import type { AcpConversationImportResult } from "../../shared/acp-api";
import { createHash } from "node:crypto";
import {
  DEFAULT_RUNTIME_MODE,
  RUNTIME_MODE_RANK,
  NATIVE_THREAD_IMPORT_OPERATION_PREFIX,
} from "@nodex/agent-runtime/contracts";
import type {
  NativeSessionWorkspace,
  NativeSessionWorkspaceLocation,
} from "../agent-backend/NativeSessionWorkspace";
import { makeLegacyRuntimeWorktree } from "./LegacyRuntimeWorktree";
import { ExecutionHostRuntime } from "../codex-application/ExecutionHostRuntime";
import { isExecutionWorkspacePathWithinRoot } from "../../shared/execution-workspace-path";
import type { CodexThreadExecutionLocation } from "../codex/codex-thread-handoff-journal";
import { nativeSelectionFromState } from "../agent-backend/NativeSessionState";
import type { components } from "@nodex/core-protocol";
import {
  questionRepliesText,
  selectAsyncQuestionReplyBatch,
} from "@nodex/agent-runtime/orchestration/AsyncQuestionReplyBatch";
import type {
  AgentCommand,
  AgentHistoryPage,
  AgentHostNotification,
  AgentRuntimeIdentity,
  AgentRuntimeMethod,
  AgentRuntimeOperations,
  AgentSnapshot,
  AgentTurnItem,
  AgentDispatchModeLimit,
  RuntimeMode,
} from "@nodex/agent-runtime/contracts";
import * as Context from "effect/Context";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as RcMap from "effect/RcMap";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import type { PlatformError } from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import { stableStringifyBlockPropertyJson } from "../../shared/block-property-mutations";
import { CoreApplicationAgent } from "../core-runtime/CoreApplicationAgent";
import { CoreModules } from "../core-runtime/CoreModules";
import {
  createDueWorkOperationId,
  createOperationId,
  createStableOperationId,
} from "../core-runtime/operation-identity";
import { ProjectRuntimeLifecycleRuntime } from "../host-runtime/ProjectRuntimeLifecycleRuntime";
import type { ProjectWorkspaceApplyInput } from "../core-client/types";
import { CoreModuleResponseError } from "../core-client/core-client";
import { CoreResponseError } from "../core-client/core-response-error";
import {
  CoreHttpError,
  CoreRateLimitError,
  CoreTransportError,
  isRetryableCoreTransportError,
} from "../core-client/local-http";
import { CoreRuntimeError, isTransientCoreFailure } from "../core-runtime/CoreRuntimeError";
import type { ModMessages } from "../../host/mods/ModMessages";
import { CODEX_PASTED_TEXT_EXCERPT_MAX_CHARS } from "../../shared/codex-thread-title";
import { heldMessageForAgent, type HeldMessage } from "../../shared/mods/messages";
import { storedPastedText } from "../../shared/pasted-text-attachments";
import { checkOutgoingWords } from "./OutgoingMessageCheck";
import { MESSAGE_WITHDRAWN, type MessageWithdrawals } from "./MessageWithdrawals";
import { readActionableErrorMessage } from "../actionable-error-message";
import { ProjectWorkspace } from "../project-application/ProjectWorkspace";
import type { CodexTurnPresentation } from "../../host/TurnPresentation";
import type {
  AgentChatWorktreeConsumer,
  AgentChatWorktreeSource,
} from "../codex-application/AgentChatWorktrees";
import { resolveAgentRuntimeAgentConfig } from "../../shared/agent-runtime-agent-config";
import { generateSessionTitle, readNativeSessionTitle } from "./AgentRuntimeSessionTitle";
import { SIDE_CHAT_DEFAULT_TITLE, sideChatRequestTitle } from "../../shared/side-chat-title";
import {
  isImageResource,
  make as makeMessageResources,
  type MessageResources,
  MessageResourceError,
} from "./AgentRuntimeMessageResources";
import type { FitPromptImage } from "../agent-backend/AgentImageFitting";
import { splitCodexPromptAgentConfigLines } from "../../shared/codex-prompt-preparation";
import {
  appendAgentAppContext,
  hasAgentAppContext,
  retainAgentAppContext,
} from "../../shared/agent-prompt";
import type {
  ProjectSessionArchiveCommandInput,
  ProjectSessionDeleteCommandInput,
  ProjectSessionRenameCommandInput,
  ProjectSessionSettledCommandInput,
  ProjectSessionPinnedCommandInput,
} from "../../shared/workspace-catalog-commands";

import type {
  AgentRuntimeMessage,
  AgentRuntimeLaunch,
  AgentRuntimeLaunchResult,
  AgentRuntimeForkResult,
  AgentRuntimeSessionTarget,
  AgentRuntimePrewarmInput,
  AgentRuntimeWorkspaceMissingRetryInput,
  AgentRuntimeConversation,
  AgentRuntimeGoalInput,
  AgentRuntimeControlInput,
  AgentRuntimeResponseInput,
  AgentRuntimeBackgroundStopInput,
  AgentRuntimeBackgroundOutputInput,
  AgentRuntimeTaskCancelInput,
  AgentRuntimeSendMessageResult,
  AgentRuntimeIpcApi,
  AgentRuntimeUsageInput,
} from "../../shared/agent-runtime-api";
export type {
  AgentRuntimeMessage,
  AgentRuntimeLaunch,
  AgentRuntimeSessionTarget,
  AgentRuntimeConversation,
} from "../../shared/agent-runtime-api";
import { agentExecutionThreadId, isNativeCodexThreadId } from "../../shared/agent-runtime-api";
import { type ConversationIdentity } from "../../shared/conversation-identity";
import {
  agentRuntimeWorkSelection,
  applyAgentRuntimeOptionIntent,
  readAgentRuntimeEffort,
} from "../../shared/agent-runtime-provider";
import { agentRuntimeAgentSwitchRefusal } from "../../shared/agent-runtime-agent-switch";
import { agentRuntimeContextClearRefusalMessage } from "../../shared/agent-runtime-context-clear";
import { agentRuntimeImageInputUnavailableMessage } from "../../shared/agent-runtime-image-input";
import type {
  NativeConversationImportInput,
  NativeConversationImportOutcome,
  NativeSessionBackendKind,
  NativeSessionSource,
} from "../../shared/native-session-catalog";
import { nativeImportProviderId } from "./AgentRuntimeNativeImportSources";
import {
  agentRuntimeForkSource,
  agentRuntimeMergeableRun,
} from "../../shared/agent-runtime-fork-merge";

const localExecutionLocation = (
  projectId: string | null,
  location: NativeSessionWorkspaceLocation,
): CodexThreadExecutionLocation => ({ ...location, hostId: "local", projectId });

/** The worktree preserves the cwd relative to the checkout, including on a replay without a lease. */
function forkRelocation(
  sourceCwd: string | null,
  location: CodexThreadExecutionLocation | undefined,
): AgentRuntimeForkResult["relocation"] {
  if (!sourceCwd || !location?.managedWorktreePath) return null;
  const to = location.managedWorktreePath;
  if (!isExecutionWorkspacePathWithinRoot(location.cwd, to)) return null;
  const suffix = relative(to, location.cwd);
  const from = suffix ? suffix.split(sep).reduce(dirname, sourceCwd) : sourceCwd;
  if (relative(from, sourceCwd) !== suffix || !relative(from, to)) return null;
  return { from, to };
}

const checkoutExecutionLocation = (
  projectId: string | null,
  cwd: string,
  sourceRoots: readonly string[],
) =>
  localExecutionLocation(projectId, {
    cwd,
    workspaceRoots: [...new Set([cwd, ...sourceRoots])],
    managedWorktreePath: null,
    projectlessOutputDirectory: null,
    projectlessWorkspaceBrowserRoot: null,
  });

type Binding = components["schemas"]["ProjectWorkspaceAgentRuntimeSessionBinding"];
type CleanupWindow = Extract<
  import("../core-client/types").ProjectWorkspaceReadSnapshot["value"],
  { readonly kind: "agent_runtime_execution_cleanup_window" }
>["cleanups"];
type Cleanup = CleanupWindow["items"][number];
type CreateThread = Extract<AgentCommand, { readonly type: "thread.create" }>;
type DispatchMessage = Extract<AgentCommand, { readonly type: "message.dispatch" }>;
type ProjectWorkspaceBindingInput = {
  readonly binding: Omit<Binding, "bound_at">;
  readonly operation: ProjectWorkspaceApplyInput;
};

/** Requests on this value remain bound to the physical connection that supplied identity. */
export interface AgentRuntimeApplicationConnection {
  readonly identity: AgentRuntimeIdentity;
  readonly subscribeNotifications?: import("../platform/node/AgentRuntimeProcess").AgentRuntimeProcessConnection["subscribeNotifications"];
  readonly request: <M extends AgentRuntimeMethod>(
    method: M,
    input: AgentRuntimeOperations[M]["input"],
  ) => Effect.Effect<AgentRuntimeOperations[M]["output"], unknown>;
}

export interface AgentRuntimeApplicationOptions {
  readonly connect: Effect.Effect<AgentRuntimeApplicationConnection, unknown>;
  /** Transient cleanup may use a live generation but must never start a cold Runtime. */
  readonly currentConnection: Effect.Effect<AgentRuntimeApplicationConnection | null, unknown>;
  readonly defaultRuntimeMode?: Effect.Effect<RuntimeMode, unknown>;
  readonly notifyExecutionHoldTarget?: (sessionId: string) => Effect.Effect<void>;
  readonly withdrawals?: Pick<MessageWithdrawals["Service"], "admit">;
  /** Checks words that are used before the Runtime has them, such as a new chat's title. */
  readonly messageMods?: Pick<ModMessages["Service"], "check">;
  /** Current history identity for the source on this physical Runtime lease. */
  readonly nativeImportSourceHome?: (
    connection: AgentRuntimeApplicationConnection,
    input: NativeSessionSource,
  ) => Effect.Effect<string, unknown>;
  /** Provider homes that contribute to usage history, from this lease's configuration. */
  readonly usageHistorySources?: (
    connection: AgentRuntimeApplicationConnection,
  ) => Effect.Effect<readonly UsageSource[], unknown>;
  /** Reads already-observed native settings without resuming or taking over the source. */
  readonly nativeCodexSettings?: (
    threadId: string,
  ) => import("../../shared/types").CodexConversationThreadSettings | null;
  /** Lets product-only draft deletion leave an unused Profile runtime cold. */
  readonly runtimeExists?: Effect.Effect<boolean, unknown>;
  readonly predictionChanges?: Stream.Stream<string>;
  /** Serves the last live provider catalog while execution is stopped. */
  readonly providerCatalog?: {
    readonly project?: (
      providers: AgentRuntimeOperations["providers.read"]["output"],
    ) => Effect.Effect<AgentRuntimeOperations["providers.read"]["output"]>;
    readonly lastKnown: Effect.Effect<AgentRuntimeOperations["providers.read"]["output"] | null>;
    readonly saved: Effect.Effect<AgentRuntimeOperations["providers.read"]["output"] | null>;
    readonly served?: Stream.Stream<AgentRuntimeOperations["providers.read"]["output"]>;
    readonly invalidations?: Stream.Stream<void>;
    readonly record: (
      providers: AgentRuntimeOperations["providers.read"]["output"],
    ) => Effect.Effect<void>;
  };
  /**
   * Runs `effect` only while execution already runs, holding it until the effect settles; null
   * when it is stopped. It neither starts execution nor keeps it from stopping once idle.
   */
  readonly whileRunning?: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A | null, E | unknown, R>;
  /** Acquired before mutation admission; lifecycle delivery spans physical runtime generations. */
  readonly subscribeExecutionChanges?: Effect.Effect<
    Stream.Stream<void, unknown>,
    unknown,
    Scope.Scope
  >;
  /** Tracks Runtime usage during product mutations; does not freeze or serialize them. */
  readonly writing?: <A, E, R>(operation: Effect.Effect<A, E, R>) => Effect.Effect<A, unknown, R>;
  /** Explicit Profile-owned execution workspace; Core keeps its Project scope null. */
  readonly projectless: {
    readonly engineProjectId: string;
    readonly workspaceRoot: string;
    readonly ensureWorkspaceRoot: Effect.Effect<void, unknown>;
  };
  readonly prepareWorkspace?: NativeSessionWorkspace["Service"]["prepare"];
  readonly pageWorkspaceThreads?: (
    worktreePath: string,
  ) => Effect.Effect<readonly string[], unknown>;
  readonly refreshPageWorkspace?: (pageId: string) => Effect.Effect<void, unknown>;
  /**
   * A chat joins its work Page's Workspace at launch. A checkout that is still to be created is
   * prepared behind the chat's first Run, like every managed worktree.
   */
  readonly pageWorkspaces?: Pick<
    import("../agent-backend/PageWorkspaceApplication").PageWorkspaceApplication,
    "claim" | "prepare"
  >;
  readonly presentation?: CodexTurnPresentation["Service"];
  /** Remove empty generated folders handed back by a committed Session deletion. */
  readonly cleanDeletedChatFolders?: (
    folders: readonly import("@nodex/core-protocol").components["schemas"]["ChatFolder"][],
  ) => Effect.Effect<void>;
  /** Desktop resources an archived or deleted Session's Agents held, such as Browser pages. */
  readonly retireDesktopTask?: (
    taskId: string,
    action: "archive" | "delete",
  ) => Effect.Effect<void>;
  readonly releaseDesktopSession?: (sessionId: string) => Effect.Effect<void>;
  /** Files and state a deleted chat's replies left in the Profile, such as the views it drew. */
  readonly forgetReplies?: (chat: {
    readonly sessionId: string;
    readonly threadId: string;
  }) => Effect.Effect<void>;
  readonly reconcileWorkspace?: NativeSessionWorkspace["Service"]["reconcile"];
  /**
   * State the user left in a Thread's interactive responses that the Agent has not seen. It
   * travels as app data with the next message that starts a Run, once per change.
   */
  readonly interactiveState?: {
    readonly unsent: (
      threadId: string,
    ) => Effect.Effect<{ readonly key: string; readonly parts: readonly unknown[] } | undefined>;
    readonly sent: (threadId: string, key: string) => Effect.Effect<void>;
  };
  readonly fitImage?: FitPromptImage;
  readonly resolveImageAsset?: (fileName: string) => string;
  readonly ownedImageRoots?: readonly string[];
}

export class AgentRuntimeApplicationError extends Schema.TaggedError<AgentRuntimeApplicationError>()(
  "AgentRuntimeApplicationError",
  {
    operation: Schema.String,
    message: Schema.String,
    /** Desktop can localize a refusal while other interfaces retain its source message. */
    displayMessageId: Schema.optionalKey(Schema.String),
    cause: Schema.optionalKey(Schema.Defect()),
    committedOperationId: Schema.optionalKey(Schema.String),
    /** This attempt failed admission validation before any product or execution mutation. */
    admissionRejected: Schema.optionalKey(Schema.Literal(true)),
    executionHeld: Schema.optionalKey(Schema.Literal(true)),
    code: Schema.optionalKey(Schema.Literals(["model_off", "credit_requires_person"])),
    /** True when only something busy or restarting failed this attempt, so it can be repeated. */
    retryable: Schema.optionalKey(Schema.Boolean),
    /** The Mods that held a message, with the reason the person reads. Nothing was stored. */
    held: Schema.optionalKey(
      Schema.Struct({
        message: Schema.String,
        heldBy: Schema.Array(Schema.Struct({ modId: Schema.String, name: Schema.String })),
      }),
    ),
    /** Actionable source-owned search continuation failure; transport outages omit this field. */
    cursorReason: Schema.optionalKey(Schema.Literals(["invalid_cursor", "cursor_stale"])),
    adoptionReason: Schema.optionalKey(Schema.Literal("active_source_busy")),
    questionReason: Schema.optionalKey(
      Schema.Literals(["not_found", "not_pending", "unsupported", "operation_conflict"]),
    ),
  },
) {}

/**
 * Where a host runs a Project's work. A hosted repository resolves only through that host's clone
 * mapping, so Core's local source path is never an execution location by itself.
 */
export type ExecutionWorkspace =
  | {
      readonly available: true;
      readonly workspaceRoot: string;
      readonly sourceRoots: readonly string[];
    }
  | { readonly available: false; readonly reason: string };

const isTransientProcessFailure = (error: AgentRuntimeProcessError): boolean =>
  error.reason === "closed" ||
  error.reason === "pressure" ||
  error.engineReason === "member_admission_unavailable";
/**
 * Whether an attempt failed only because something it needs was busy or restarting. The same
 * request, under the same identity, can succeed later; every other failure is an answer.
 */
export const isTransientAttemptFailure = (error: unknown): boolean => {
  if (Schema.is(AgentRuntimeApplicationError)(error)) return error.retryable === true;
  if (error instanceof AgentRuntimeSupervisorError)
    return error.profileBusyMessage === undefined && error.operation !== "recovery-exhausted";
  if (Schema.is(AgentRuntimeProcessError)(error)) return isTransientProcessFailure(error);
  return isTransientCoreFailure(error);
};
const failure = (operation: string, message: string, cause?: unknown) =>
  new AgentRuntimeApplicationError({
    operation,
    message,
    ...(isTransientAttemptFailure(cause) ? { retryable: true } : {}),
    ...(readModelPolicyFailure(cause) ?? {}),
    ...(cause === undefined ? {} : { cause }),
  });
const forkRefusal = (message: string) =>
  new AgentRuntimeApplicationError({ operation: "fork", message, admissionRejected: true });
const searchFailure = (cause: unknown) => {
  if (
    !Schema.is(AgentRuntimeProcessError)(cause) ||
    cause.reason !== "rejected" ||
    cause.engineTag !== "SessionSearchError" ||
    (cause.engineReason !== "invalid_cursor" && cause.engineReason !== "cursor_stale")
  )
    return cause;
  return new AgentRuntimeApplicationError({
    operation: "session-search",
    message: "Search continuation is no longer usable; start a new search.",
    cause,
    cursorReason: cause.engineReason,
  });
};
/** A message as Mods left it, before the Runtime has any of it. */
interface CheckedMessage {
  /** What the message names its chat, when it opens one. */
  readonly title: string;
  readonly message: AgentRuntimeMessage;
  readonly resources: MessageResources;
  readonly pastedTexts: readonly string[];
  /** Tells the Runtime that the words were checked. Absent when no guard was asked. */
  readonly guarded?: DispatchMessage["guarded"];
}
/** A Mod held the message, so nothing of it was stored and the sender can change it. */
const heldRefusal = (operation: string, held: HeldMessage, cause: unknown) =>
  new AgentRuntimeApplicationError({
    operation,
    message: held.message,
    held,
    admissionRejected: true,
    cause,
  });
const questionResponseFailure = (cause: unknown) => {
  if (
    !Schema.is(AgentRuntimeProcessError)(cause) ||
    cause.engineTag !== "OrchestratorDispatchError"
  )
    return cause;
  const reason = cause.engineReason;
  if (
    reason !== "not_found" &&
    reason !== "not_pending" &&
    reason !== "unsupported" &&
    reason !== "operation_conflict"
  )
    return cause;
  return new AgentRuntimeApplicationError({
    operation: "respond",
    message: cause.message,
    cause,
    questionReason: reason,
  });
};
const importRefusal = (message: string) =>
  new AgentRuntimeApplicationError({
    operation: "import",
    message,
    admissionRejected: true,
  });
const AGENT_OPERATION_FAILED = "Agent operation could not be completed";
// Brief Core overloads and Runtime replacement should keep an opening view connecting.
const OPEN_READ_MAX_ATTEMPTS = 5;
const OPEN_READ_RETRY_BASE_DELAY_MS = 750;

const isTransientOpenReadFailure = (error: unknown): boolean => {
  // The Supervisor repeats what it can before it fails, so a reader hears of it at once.
  if (error instanceof AgentRuntimeSupervisorError) return false;
  return Schema.is(AgentRuntimeProcessError)(error)
    ? isTransientProcessFailure(error)
    : isTransientCoreFailure(error);
};
/** A Core refusal can arrive wrapped by both the Workspace and Core application owners. */
const workspaceFailureEvidence = (error: unknown) => {
  let cause = error;
  let fallback: "unknown" | "transport_error" | "validation_error" = "unknown";
  for (let depth = 0; depth < 8; depth += 1) {
    if (cause instanceof CoreResponseError) {
      const code = cause.coreError?.code;
      if (code === "invalid_input") return { class: "validation_error", code: null } as const;
      if (
        code === "overloaded" ||
        code === "deadline_exceeded" ||
        code === "core_unavailable" ||
        code === "maintenance_in_progress" ||
        (cause instanceof CoreHttpError && !code && cause.status >= 500 && cause.status < 600)
      ) {
        return { class: "transport_error", code: code ?? null } as const;
      }
      if (
        cause instanceof CoreRateLimitError &&
        (!code || cause.coreError?.recovery.kind === "retry_after")
      ) {
        return {
          class: "transport_error",
          code: "rate_limit",
          httpStatusCode: cause.status,
        } as const;
      }
      if (code) return { class: "unknown", code } as const;
    }
    if (cause instanceof CoreTransportError) {
      return {
        class: isRetryableCoreTransportError(cause) ? "transport_error" : "unknown",
        code: cause.kind === "aborted" ? "cancelled" : null,
      } as const;
    }
    if (cause instanceof CoreRuntimeError) {
      if (cause.reason === "request") fallback = "validation_error";
      if (
        cause.retryable &&
        (cause.reason === "transport-loss" ||
          cause.reason === "health" ||
          cause.reason === "launch")
      ) {
        fallback = "transport_error";
      }
    }
    if (typeof cause !== "object" || cause === null || !("cause" in cause)) break;
    cause = cause.cause;
  }
  return { class: fallback, code: null } as const;
};

const preparationFailure = (message: string, cause: unknown) => ({
  ...workspaceFailureEvidence(cause),
  message,
  retryable: true,
});

const launchWorkspaceFailure = (cause: unknown) => {
  const evidence = workspaceFailureEvidence(cause);
  let message = "Page Workspace could not be prepared";
  if (evidence.class === "transport_error")
    message = "Core is temporarily unavailable for workspace preparation. Try again shortly.";
  if (evidence.code === "cancelled") message = "Page Workspace preparation was canceled.";
  if (evidence.code === "stale_store_epoch")
    message = "The Store changed during Page Workspace preparation. Try again.";
  return failure("workspace", message, cause);
};

const NATIVE_IMPORT_LAUNCH_PREFIX = NATIVE_THREAD_IMPORT_OPERATION_PREFIX;

/**
 * Why an Agent operation failed. A failure from beneath this Module carries a generic message
 * and the runtime's own reason, such as a timeout or unreadable output, as its cause.
 */
export const agentRuntimeFailureReason = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  return error.message === AGENT_OPERATION_FAILED &&
    error.cause instanceof Error &&
    error.cause.message
    ? error.cause.message
    : error.message;
};
const validId = (value: string) =>
  value.length > 0 && value.trim() === value && value.length <= 512;
const hash = (value: unknown) =>
  createHash("sha256")
    .update(stableStringifyBlockPropertyJson(JSON.parse(JSON.stringify(value))))
    .digest("hex");
const commandId = (kind: string, identity: unknown) => `nodex:${kind}:${hash(identity)}`;
const launchThreadId = (launchId: string, sessionId: string) =>
  agentExecutionThreadId(hash({ launchId, sessionId }));
interface NativeAdoptionInput {
  readonly sessionId: string;
  readonly requestId: string;
  readonly acceptedAt: number;
  readonly expectedNativeThreadId: string;
  readonly expectedNativeHostId: string;
  readonly interactionMode: "default" | "plan";
  readonly model?: string | null;
}
type NativeImportRequest = NativeConversationImportInput & {
  readonly projectId: string | null;
  readonly adoption?: NativeAdoptionInput;
  readonly pendingHistoricalRunId?: string;
};
const nativeImportIdentity = (input: NativeImportRequest) =>
  input.adoption
    ? {
        adoption: {
          sessionId: input.adoption.sessionId,
          requestId: input.requestId,
          expectedNativeThreadId: input.adoption.expectedNativeThreadId,
          expectedNativeHostId: input.adoption.expectedNativeHostId,
        },
      }
    : {
        backendKind: input.backendKind,
        instanceConfigId: input.instanceConfigId,
        requestId: input.requestId,
        nativeSessionId: input.nativeSessionId,
        expectedHome: input.expectedHome,
        cwd: input.cwd,
      };
const nativeImportBinding = (input: NativeImportRequest, runtimeId: string) => ({
  session_id: input.adoption?.sessionId ?? input.requestId,
  project_id: input.projectId,
  runtime_id: runtimeId,
  runtime_thread_id: agentExecutionThreadId(hash({ import: nativeImportIdentity(input) })),
  launch_request_id: `${NATIVE_IMPORT_LAUNCH_PREFIX}${input.requestId}`,
});
/**
 * The words of the message that will carry these answers, as the Runtime derives them from the
 * same question. Null when they add nothing, so the Runtime sends no message for them.
 */
const answerMessageText = (
  items: readonly AgentTurnItem[],
  input: Pick<AgentRuntimeResponseInput, "requestId" | "answers" | "attachmentsByQuestionId">,
) => {
  const question = items.find(
    (item) => item.type === "user_input_request" && item.requestId === input.requestId,
  );
  if (question?.type !== "user_input_request") return null;
  const batch = selectAsyncQuestionReplyBatch({
    questions: question.questions,
    answers: input.answers,
    attachmentsByQuestionId: input.attachmentsByQuestionId,
    previous: question.questionAnswer,
  });
  return batch.type === "answers" ? questionRepliesText(batch.replies) : null;
};
const messageAgentConfigs = (message: AgentRuntimeMessage) =>
  message.agentConfigs ?? splitCodexPromptAgentConfigLines(message.text).agentConfigs;
const hasImageInputs = (message: AgentRuntimeMessage) =>
  (message.images?.length ?? 0) > 0 ||
  message.attachments?.some((attachment) => attachment.type === "image") === true;
const hasResourceImages = (resources?: MessageResources) =>
  resources?.some(isImageResource) === true;
const resourceRefusal = (operation: "files" | "images", message: string) =>
  new AgentRuntimeApplicationError({ operation, message, admissionRejected: true });
/** A fork reads as its source conversation; an untitled source gets a neutral name. */
export const forkTitle = (sourceTitle: string | null) => {
  const trimmed = sourceTitle?.trim() ?? "";
  return trimmed ? `Fork of ${trimmed}`.slice(0, 120) : "Forked chat";
};

/** Product Session semantics cross one execution owner; this Module stores no runtime state. */
export const make = Effect.fn("AgentRuntimeApplication.make")(function* (
  options: AgentRuntimeApplicationOptions,
) {
  const coreModules = yield* CoreModules;
  const workLedger = yield* AgentRuntimeWorkLedger;
  const core = workLedger ? countingCoreReads(coreModules, workLedger) : coreModules;
  // Session metadata includes Member attention, even when execution lookup stays host-only.
  const readSession = (sessionId: string, projectId: string | null) =>
    Effect.flatMap(HostInvocation, (invocation) =>
      core.workspace.read(
        { kind: "session", session_id: sessionId },
        { hostInvocation: invocation ?? undefined },
        projectId,
      ),
    );
  const hostWorkspace = yield* HostWorkspace;
  const legacyWorktree = yield* makeLegacyRuntimeWorktree;
  const executionHosts = Option.getOrUndefined(yield* Effect.serviceOption(ExecutionHostRuntime));
  const currentManagedRoot = executionHosts
    ? executionHosts.get("local").pipe(Effect.map((host) => host?.descriptor.managedRoot ?? null))
    : Effect.succeed(null);
  const sessionOrdering = yield* makeSessionOrdering();
  const settings = yield* Effect.serviceOption(ApplicationSettings);
  const defaultRuntimeMode =
    options.defaultRuntimeMode ??
    (Option.isSome(settings)
      ? settings.value
          .snapshot()
          .pipe(Effect.map((snapshot) => snapshot.agentRuntime.defaultRuntimeMode))
      : Effect.succeed(DEFAULT_RUNTIME_MODE));
  const writingPreferences = Option.isSome(settings)
    ? settings.value.snapshot().pipe(
        Effect.map((snapshot) => ({
          writingModel: snapshot.agentRuntime.writingModel,
          modelPolicy: snapshot.modelPolicy,
        })),
      )
    : Effect.succeed({ writingModel: null, modelPolicy: DEFAULT_MODEL_POLICY });
  const lifecycle = yield* ProjectRuntimeLifecycleRuntime;
  const workspace = yield* ProjectWorkspace;
  const messageResources = yield* makeMessageResources(options);
  const recordDelivery = yield* makeChatMessageDelivery;
  const sessionLanes = yield* RcMap.make({ lookup: (_sessionId: string) => Semaphore.make(1) });
  const ownerScope = yield* Effect.scope;
  if (!validId(options.projectless.engineProjectId) || !options.projectless.workspaceRoot.trim())
    return yield* failure("configuration", "A projectless execution workspace is required");
  const host = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
    operation.pipe(Effect.provideService(CoreApplicationAgent, null));
  /** Upkeep the execution owner does after a Member's action, with its own authority. */
  const asExecutionOwner = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
    host(operation).pipe(Effect.provideService(HostInvocation, null));
  const recordAcceptedAgentMessage = (sessionId: string, messageId: string) =>
    asExecutionOwner(
      core.workspace.apply({
        operationId: createOperationId("session.agent-message"),
        intent: {
          kind: "mutate_session",
          session_id: sessionId,
          intent: { kind: "record_agent_message", message_id: messageId },
        },
      }),
    ).pipe(Effect.asVoid);
  const requireAutomationExecution = Effect.fn(
    "AgentRuntimeApplication.requireAutomationExecution",
  )(function* (
    execution: import("../../shared/agent-runtime-api").AgentRuntimeAutomationExecution | undefined,
  ) {
    if (!execution) return;
    const snapshot = yield* core.automation.read({
      kind: "automation_execution_admission",
      run_id: execution.runId,
      lease_id: execution.leaseId,
      dispatch_id: execution.dispatchId,
    });
    if (snapshot.value.kind !== "automation_execution_admission" || !snapshot.value.valid)
      return yield* failure(
        "automation-execution",
        "This Automation execution was withdrawn before it started.",
      );
  });
  const owned = <A, E, R>(operation: string, effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError((cause) => {
        if (Schema.is(AgentRuntimeApplicationError)(cause)) return cause;
        const unavailable =
          cause instanceof AgentRuntimeSupervisorError
            ? agentRuntimeUnavailableMessage(cause)
            : undefined;
        if (unavailable) return failure(operation, unavailable, cause);
        if (
          Schema.is(AgentRuntimeProcessError)(cause) &&
          cause.engineTag === "OrchestratorThreadAboveModeLimitError" &&
          (cause.engineReason === "runtime_mode_escalation_denied" ||
            cause.engineReason === "interaction_mode_escalation_denied")
        ) {
          return failure(operation, cause.engineReason, cause);
        }
        if (Schema.is(AgentRuntimeProcessError)(cause) && cause.engineReason === "message_held")
          return heldRefusal(
            operation,
            { message: cause.message, heldBy: cause.heldBy ?? [] },
            cause,
          );
        if (
          Schema.is(AgentRuntimeProcessError)(cause) &&
          (cause.engineReason === "member_admission_unavailable" ||
            cause.engineReason === "member_admission_refused" ||
            cause.engineTag === "SessionGoalError" ||
            cause.engineTag === "ProviderUpdateError")
        )
          return failure(operation, cause.message, cause);
        if (
          Schema.is(AgentRuntimeProcessError)(cause) &&
          cause.engineTag === "RuntimeMessageIdentityConflictError"
        )
          return new AgentRuntimeApplicationError({
            operation,
            message: "This message was already submitted with different content.",
            admissionRejected: true,
            cause,
          });
        return failure(operation, AGENT_OPERATION_FAILED, cause);
      }),
    );
  const ownedOpenRead = <A, E, R>(operation: string, effect: Effect.Effect<A, E, R>) =>
    owned(
      operation,
      effect.pipe(
        Effect.retry({
          while: isTransientOpenReadFailure,
          times: OPEN_READ_MAX_ATTEMPTS - 1,
          schedule: Schedule.exponential(OPEN_READ_RETRY_BASE_DELAY_MS),
        }),
      ),
    );
  const ownedWrite = <A, E, R>(operation: string, effect: Effect.Effect<A, E, R>) =>
    owned(operation, options.writing ? options.writing(effect) : effect);
  const catalogPolicy = Option.isSome(settings)
    ? settings.value.snapshot().pipe(
        Effect.map(({ modelPolicy }) => modelPolicy),
        Effect.orDie,
      )
    : Effect.succeed(DEFAULT_MODEL_POLICY);
  const projectCatalog =
    options.providerCatalog?.project ??
    ((providers: AgentRuntimeOperations["providers.read"]["output"]) =>
      catalogPolicy.pipe(
        Effect.map((modelPolicy) => projectModelPolicyCatalog(providers, modelPolicy)),
      ));
  const catalogDefault = (provider: AgentRuntimeOperations["providers.read"]["output"][number]) =>
    resolveDefaultModel(
      provider.models,
      provider.models.find((model) => model.isDefault)?.slug,
      modelIsOn,
    );
  /** Reads providers from a running process, holding it meanwhile; a whole catalog is kept. */
  const liveCatalog = (input: AgentRuntimeOperations["providers.read"]["input"]) =>
    Effect.gen(function* () {
      if (!options.whileRunning) return null;
      const live = yield* options.whileRunning(
        Effect.gen(function* () {
          const connection = yield* options.connect;
          return yield* connection.request("providers.read", input);
        }),
      );
      if (live && !input.instanceIds && options.providerCatalog)
        yield* options.providerCatalog.record(live);
      return live === null ? null : yield* projectCatalog(live);
    });
  const withSessionLane = <A, E, R>(
    sessionId: string,
    use: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.scoped(
      Effect.gen(function* () {
        const lane = yield* RcMap.get(sessionLanes, sessionId);
        return yield* lane.withPermit(use);
      }),
    );
  /**
   * A Session's root Thread has one creator at a time: the launch that bound it, or the repair
   * of a bound Session whose launch stopped first. A read that arrives while a launch is still
   * admitting waits for the launch's Thread instead of failing or creating one of its own.
   */
  const creatingRootThread = <A, E, R>(sessionId: string, use: Effect.Effect<A, E, R>) =>
    withSessionLane(`root-thread:${sessionId}`, use);
  const assertSessionLifecycleAvailable = Effect.fn(
    "AgentRuntimeApplication.assertSessionLifecycleAvailable",
  )(function* (sessionId: string, operation: string) {
    if (!validId(sessionId)) return yield* failure("session", "Session identity is invalid");
    yield* authorizeSession(sessionId);
    const found = yield* host(
      core.workspace.read({ kind: "agent_runtime_session_binding", session_id: sessionId }),
    );
    if (found.value.kind !== "agent_runtime_session_binding")
      return yield* failure("session", "Session execution metadata is unavailable");
    if (!found.value.binding) return;
    const connection = yield* options.connect;
    if (found.value.binding.runtime_id !== connection.identity.runtimeId)
      return yield* failure("session", "Session belongs to another runtime");
    const thread = yield* connection.request("thread.read", {
      threadId: found.value.binding.runtime_thread_id,
    });
    if (!thread?.executionHandoff) return;
    // A failed history capture has no executing native conversation to protect. Its own
    // Runtime deletion serializes with capture and releases the import seal.
    if (
      operation === "delete-session" &&
      found.value.binding.launch_request_id.startsWith(NATIVE_IMPORT_LAUNCH_PREFIX) &&
      thread.historyOrigin === "native_import" &&
      thread.executionHandoff.operationId.startsWith(NATIVE_IMPORT_LAUNCH_PREFIX) &&
      thread.activeProviderThreadId === null
    )
      return;
    return yield* failure("session", "The Session workspace requires handoff recovery");
  });
  const withSessionLifecycle = <A, E, R>(
    operation: string,
    sessionId: string,
    use: Effect.Effect<A, E, R>,
  ) =>
    withSessionLane(
      sessionId,
      ownedWrite(
        operation,
        assertSessionLifecycleAvailable(sessionId, operation).pipe(Effect.andThen(use)),
      ),
    );
  const afterCommit = <A, E, R>(
    operationId: string,
    operation: string,
    effect: Effect.Effect<A, E, R>,
  ) =>
    effect.pipe(
      Effect.mapError(
        (cause) =>
          new AgentRuntimeApplicationError({
            operation,
            message: "Session change committed; execution settlement may be retried",
            committedOperationId: operationId,
            cause,
          }),
      ),
    );
  const engineProjectId = (projectId: string | null) =>
    projectId ?? options.projectless.engineProjectId;

  const matchesBinding = (
    binding: Binding | null | undefined,
    expected: Pick<
      Binding,
      "session_id" | "project_id" | "runtime_id" | "runtime_thread_id" | "launch_request_id"
    >,
  ) =>
    binding !== null &&
    binding !== undefined &&
    binding.session_id === expected.session_id &&
    binding.runtime_id === expected.runtime_id &&
    binding.runtime_thread_id === expected.runtime_thread_id &&
    binding.launch_request_id === expected.launch_request_id;

  /** An uncertain Core reply needs durable proof; metadata alone never admits execution. */
  const bindExecution = Effect.fn("AgentRuntimeApplication.bindExecution")(function* (
    input: ProjectWorkspaceBindingInput,
  ) {
    const applied = yield* core.workspace
      .apply(input.operation, undefined, input.binding.project_id ?? null)
      .pipe(Effect.result);
    if (applied._tag === "Success") return applied.success;
    const proof = yield* host(
      core.workspace.read({
        kind: "agent_runtime_session_binding_by_execution",
        runtime_id: input.binding.runtime_id,
        runtime_thread_id: input.binding.runtime_thread_id,
      }),
    );
    if (
      proof.value.kind === "agent_runtime_session_binding" &&
      matchesBinding(proof.value.binding, input.binding)
    )
      return;
    return yield* Effect.fail(applied.failure);
  });

  const authorizeSession = Effect.fn("AgentRuntimeApplication.authorizeSession")(function* (
    sessionId: string,
  ) {
    const provenance = yield* CoreApplicationAgent;
    if (!provenance) return;
    const projectId = provenance.authority.actor_project_id ?? null;
    // Core checks the live execution credential and actual Session before engine access.
    yield* core.workspace.read(
      { kind: "agent_session", provenance, session_id: sessionId },
      undefined,
      projectId,
    );
    yield* validateCaller();
  });

  const validateCaller = Effect.fn("AgentRuntimeApplication.validateCaller")(function* () {
    const provenance = yield* CoreApplicationAgent;
    if (!provenance) return;
    const result = yield* core.workspace.read(
      { kind: "agent_authority", provenance },
      undefined,
      provenance.authority.actor_project_id ?? null,
    );
    if (result.value.kind !== "agent_authority" || !result.value.resolution.authority)
      return yield* failure("caller", "The Agent connection is no longer available");
  });

  /** Claude Code homes the person uses outside Nodex, as opposed to homes Nodex made for itself. */
  const externalHistoryHomes = (connection: AgentRuntimeApplicationConnection) =>
    Effect.map(options.usageHistorySources?.(connection) ?? Effect.succeed([]), (sources) =>
      sources.flatMap(({ provider, origin, home }) =>
        provider === claudeAgent.capabilities.usageLedger && origin === "external" ? [home] : [],
      ),
    );

  const projectScope = Effect.fn("AgentRuntimeApplication.projectScope")(function* (
    projectId: string | null,
    requireActive: boolean,
    requireWorkspace = requireActive,
  ) {
    if (projectId === null)
      return {
        id: options.projectless.engineProjectId,
        title: "Tasks",
        workspaceRoot: options.projectless.workspaceRoot,
        sourceRoots: [options.projectless.workspaceRoot],
      };
    const result = yield* host(
      core.workspace.read({ kind: "project", project_id: projectId }, undefined, projectId),
    );
    if (
      result.value.kind !== "project" ||
      (requireActive && result.value.project.lifecycle !== "active")
    )
      return yield* failure("project", "Choose an active Project to run this task");
    const project = result.value.project;
    const roots = yield* hostWorkspace.resolve(project.sources).pipe(
      Effect.mapError(
        (cause) =>
          new AgentRuntimeApplicationError({
            operation: "project",
            message: cause.message,
            cause,
          }),
      ),
    );
    if (requireWorkspace && roots.length === 0)
      return yield* failure("project", "This Project has no execution workspace");
    return {
      id: project.id,
      title: project.name,
      workspaceRoot: roots[0] ?? "",
      sourceRoots: roots,
    };
  });

  /**
   * Where work in a Project runs on this host, or the product reason it cannot run here. It is the
   * same admission every launch applies, so callers can refuse visibly before submitting. A new
   * chat needs a workspace; an existing chat keeps its own directory and needs only its Project.
   */
  const executionWorkspace = Effect.fn("AgentRuntimeApplication.executionWorkspace")(function* (
    projectId: string | null,
    chat: "new" | "existing" = "new",
  ) {
    return yield* projectScope(projectId, true, chat === "new").pipe(
      Effect.map((scope): ExecutionWorkspace => ({
        available: true,
        workspaceRoot: scope.workspaceRoot,
        sourceRoots: scope.sourceRoots,
      })),
      Effect.catch((cause) => {
        if (Schema.is(AgentRuntimeApplicationError)(cause) && cause.operation === "project")
          return Effect.succeed<ExecutionWorkspace>({ available: false, reason: cause.message });
        if (
          cause.cause instanceof CoreModuleResponseError &&
          cause.cause.coreError.code === "not_found"
        )
          return Effect.succeed<ExecutionWorkspace>({
            available: false,
            reason: "Choose an active Project to run this task",
          });
        return Effect.fail(cause);
      }),
    );
  });

  const upsertProject = Effect.fn("AgentRuntimeApplication.upsertProject")(function* (
    connection: AgentRuntimeApplicationConnection,
    scope: { readonly id: string; readonly title: string; readonly workspaceRoot: string },
  ) {
    if (scope.id === options.projectless.engineProjectId)
      yield* options.projectless.ensureWorkspaceRoot;
    yield* connection.request("project.upsert", {
      id: scope.id,
      title: scope.title,
      workspaceRoot: scope.workspaceRoot,
    });
  });

  const lookupDestinationBinding = Effect.fn("AgentRuntimeApplication.lookupDestinationBinding")(
    function* (sessionId: string) {
      const result = yield* host(
        core.workspace.read({ kind: "agent_runtime_session_binding", session_id: sessionId }),
      ).pipe(
        Effect.catch((error) =>
          // Creation precedes the product Session record. Only an exact missing-record
          // response admits creation; uncertain reads must not start engine mutations.
          error.cause instanceof CoreModuleResponseError &&
          error.cause.coreError.code === "not_found"
            ? Effect.succeed(null)
            : Effect.fail(error),
        ),
      );
      if (result === null) return null;
      if (result.value.kind !== "agent_runtime_session_binding")
        return yield* failure("session", "Session execution binding is unavailable");
      return result.value.binding ?? null;
    },
  );

  const readAuthorizedBinding = Effect.fn("AgentRuntimeApplication.readBinding")(function* (
    connection: AgentRuntimeApplicationConnection,
    sessionId: string,
  ) {
    if (!validId(sessionId)) return yield* failure("session", "Session identity is invalid");
    yield* authorizeSession(sessionId);
    const result = yield* host(
      core.workspace.read({ kind: "agent_runtime_session_binding", session_id: sessionId }),
    );
    if (
      result.value.kind !== "agent_runtime_session_binding" ||
      !result.value.binding ||
      result.value.binding.runtime_id !== connection.identity.runtimeId
    )
      return yield* failure("session", "Session execution is unavailable in this runtime");
    return result.value.binding;
  });
  const validateBinding = Effect.fn("AgentRuntimeApplication.validateBinding")(function* (
    binding: Binding,
    requireActive: boolean,
  ) {
    const projectId = binding.project_id ?? null;
    if (!requireActive) {
      yield* projectScope(projectId, false);
      return undefined;
    }
    return yield* lifecycle.runExclusive(
      projectId,
      Effect.gen(function* () {
        // Existing Threads own their execution directory independently of Project placement.
        const [, session] = yield* Effect.all(
          [projectScope(projectId, true, false), host(readSession(binding.session_id, projectId))],
          { concurrency: 2 },
        );
        if (session.value.kind !== "session" || session.value.session.archived)
          return yield* failure("session", "Archived tasks cannot start execution");
        return session.value.session.managed;
      }),
    );
  });
  const readBinding = Effect.fnUntraced(function* (
    connection: AgentRuntimeApplicationConnection,
    sessionId: string,
    requireActive: boolean,
  ) {
    const binding = yield* readAuthorizedBinding(connection, sessionId);
    yield* validateBinding(binding, requireActive);
    return binding;
  });

  const settleSideChatPromotion = Effect.fn("AgentRuntimeApplication.settleSideChatPromotion")(
    function* (
      connection: AgentRuntimeApplicationConnection,
      binding: Binding,
      thread: { readonly id: string; readonly sideChat?: unknown },
    ) {
      if (binding.side_chat_source_session_id || !thread.sideChat) return;
      // Core already detached the chat. Repair a Runtime write interrupted by shutdown.
      yield* connection.request("command.dispatch", {
        command: {
          type: "thread.promote_side_chat",
          threadId: thread.id,
          commandId: createOperationId("agent-runtime.settle-side-chat-promotion"),
        },
      });
    },
  );

  /**
   * Core owns Session placement and archive. The engine keeps them only as execution gates
   * (working Project, and no wakes for archived chats); this repairs both from Core without
   * opening a transcript, wherever a Session is touched and after every Core change.
   */
  const reconcileExecution = Effect.fn("AgentRuntimeApplication.reconcileExecution")(function* (
    connection: AgentRuntimeApplicationConnection,
    initial: Binding,
  ) {
    let binding = initial;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const thread = yield* connection.request("thread.read", {
        threadId: binding.runtime_thread_id,
      });
      if (
        !thread ||
        thread.id !== binding.runtime_thread_id ||
        thread.lineage.rootThreadId !== thread.id ||
        thread.deletedAt !== null
      )
        return yield* failure("placement", "Session execution is unavailable");
      yield* settleSideChatPromotion(connection, binding, thread);
      const projectId = binding.project_id ?? null;
      const session = yield* host(readSession(binding.session_id, projectId));
      if (session.value.kind !== "session")
        return yield* failure("placement", "Session metadata is unavailable");
      const archived = session.value.session.archived;
      const moved = thread.projectId !== engineProjectId(projectId);
      if (moved || (thread.archivedAt !== null) !== archived) {
        const repair = Effect.gen(function* () {
          yield* validateCaller();
          if (moved) {
            const scope = yield* projectScope(projectId, false);
            yield* upsertProject(connection, scope);
            yield* dispatch(connection, {
              type: "thread.metadata.update",
              threadId: thread.id,
              projectId: scope.id,
              commandId: createOperationId("agent-runtime.placement"),
            });
          }
          if ((thread.archivedAt !== null) === archived) return;
          yield* dispatch(connection, {
            type: archived ? "thread.archive" : "thread.unarchive",
            threadId: thread.id,
            commandId: createOperationId("agent-runtime.archive"),
          });
          // Core's scope event can arrive before the Runtime dispatch has finished.
          if (!archived)
            yield* options.notifyExecutionHoldTarget?.(binding.session_id) ?? Effect.void;
        });
        yield* options.writing ? options.writing(repair) : repair;
      }
      const current = yield* readBinding(connection, binding.session_id, false);
      if ((current.project_id ?? null) === projectId) return current;
      binding = current;
    }
    return yield* failure(
      "placement",
      "Session placement changed while execution was being reconciled",
    );
  });

  const reconcileProject = Effect.fn("AgentRuntimeApplication.reconcileProject")(function* (
    connection: AgentRuntimeApplicationConnection,
    projectId: string,
  ) {
    // Engine roots discover moved-out Sessions; Core's current placement discovers moved-in Sessions.
    let cursor: string | undefined;
    do {
      const page = yield* connection.request("project.roots", {
        projectId,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const threadId of page.threadIds) {
        const found = yield* host(
          core.workspace.read({
            kind: "agent_runtime_session_binding_by_execution",
            runtime_id: connection.identity.runtimeId,
            runtime_thread_id: threadId,
          }),
        );
        if (found.value.kind === "agent_runtime_session_binding" && found.value.binding)
          yield* reconcileExecution(connection, found.value.binding);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    let after: string | undefined;
    do {
      const page = yield* host(
        core.workspace.read({
          kind: "agent_runtime_session_binding_window",
          runtime_id: connection.identity.runtimeId,
          scope: { kind: "project", project_id: projectId },
          window: { first: 200, ...(after === undefined ? {} : { after }) },
        }),
      );
      if (page.value.kind !== "agent_runtime_session_binding_window")
        return yield* failure("placement", "Session placement metadata is unavailable");
      for (const binding of page.value.bindings.items)
        yield* reconcileExecution(connection, binding);
      after = page.value.bindings.next_cursor ?? undefined;
    } while (after !== undefined);
  });

  const rootRecoveryModel = Effect.fnUntraced(function* (
    connection: AgentRuntimeApplicationConnection,
  ) {
    const providers = automaticModelCatalog(
      yield* projectCatalog(yield* connection.request("providers.read", {})),
    );
    const selectable = providers.filter(
      (entry) => entry.enabled && !entry.checkPending && entry.models.length > 0,
    );
    const provider = selectable.find((entry) => entry.instanceId === "codex") ?? selectable[0];
    const model = provider && catalogDefault(provider)?.slug;
    if (!provider || !model)
      return yield* failure("thread", "No Agent model is available to open this conversation");
    return { instanceId: provider.instanceId, model };
  });

  /**
   * A bound Session whose launch stopped before its root Thread existed. The binding is the
   * durable intent, so the Thread is created from product metadata the first time it is used.
   * A launch delivered again finds this Thread and gives it the launch's own workspace.
   */
  const recoverRootThread = Effect.fn("AgentRuntimeApplication.recoverRootThread")(function* (
    connection: AgentRuntimeApplicationConnection,
    binding: Binding,
    decisionSelection?: AgentRuntimeLaunch["modelSelection"],
  ) {
    return yield* creatingRootThread(
      binding.session_id,
      Effect.gen(function* () {
        // A launch or fork that was admitting this Session has created its Thread by now.
        const created = yield* connection.request("thread.read", {
          threadId: binding.runtime_thread_id,
        });
        if (created) return created;
        if (binding.side_chat_source_session_id)
          return yield* failure("thread", "The captured side conversation is unavailable");
        if (binding.launch_request_id.startsWith(INBOX_FORK_LAUNCH_PREFIX))
          return yield* failure("fork", "The Inbox fork is waiting to be delivered");
        if (binding.launch_request_id.startsWith(NATIVE_IMPORT_LAUNCH_PREFIX))
          return yield* failure(
            "import",
            "This import was interrupted. Retry it from Conversations.",
          );
        const projectId = binding.project_id ?? null;
        const scope = yield* projectScope(projectId, false);
        const session = yield* host(readSession(binding.session_id, projectId));
        const title =
          session.value.kind === "session" ? session.value.session.display_title.trim() : "";
        const decision = decisionSelection
          ? true
          : projectId === null && (yield* host(readDecisionRun(core, binding.session_id))) !== null;
        const modelSelection = decisionSelection ?? (yield* rootRecoveryModel(connection));
        yield* upsertProject(connection, scope);
        yield* dispatch(connection, {
          type: "thread.create",
          commandId: commandId("launch-thread", {
            launchId: binding.launch_request_id,
            sessionId: binding.session_id,
          }),
          threadId: binding.runtime_thread_id,
          projectId: scope.id,
          title: title || NEW_CHAT_TITLE,
          modelSelection,
          runtimeMode: yield* defaultRuntimeMode,
          interactionMode: "default",
          branch: null,
          worktreePath: scope.workspaceRoot,
          executionLocation: checkoutExecutionLocation(
            projectId,
            scope.workspaceRoot,
            scope.sourceRoots,
          ),
          createdBy: decision ? "system" : "user",
          creationSource: decision ? "server" : "web",
        });
        return yield* connection.request("thread.read", { threadId: binding.runtime_thread_id });
      }),
    );
  });

  const ensureRootThread = Effect.fn("AgentRuntimeApplication.ensureRootThread")(function* (
    connection: AgentRuntimeApplicationConnection,
    binding: Binding,
    decisionSelection?: AgentRuntimeLaunch["modelSelection"],
  ) {
    const existing = yield* connection.request("thread.read", {
      threadId: binding.runtime_thread_id,
    });
    return existing ?? (yield* recoverRootThread(connection, binding, decisionSelection));
  });

  /**
   * Opening a conversation proves its binding and lineage with its snapshot. The window's next
   * reads for it, its observation, queue and prompt index, follow within moments and reuse that
   * proof instead of reading the binding, Project and Thread again. Agent callers always prove
   * access.
   */
  const OPENED_TARGET_MS = 5_000;
  const openedTargets = new Map<
    string,
    { readonly at: number; readonly binding: Binding; readonly threadId: string }
  >();
  const openedTargetKey = (target: AgentRuntimeSessionTarget) =>
    JSON.stringify([target.sessionId, target.threadId ?? null]);
  const recentlyOpened = Effect.fn("AgentRuntimeApplication.recentlyOpened")(function* (
    target: AgentRuntimeSessionTarget,
  ) {
    if (yield* CoreApplicationAgent) return undefined;
    const opened = openedTargets.get(openedTargetKey(target));
    return opened && Date.now() - opened.at < OPENED_TARGET_MS ? opened : undefined;
  });

  /**
   * An open reads the Session's binding, then its snapshot while Core confirms the Project, so
   * the first content waits on two reads after the binding rather than four. The snapshot carries
   * the Thread it proves; only a root Thread that is missing or still a side chat is read and
   * repaired, and then the snapshot is read again.
   */
  const load = Effect.fn("AgentRuntimeApplication.load")(function* (
    connection: AgentRuntimeApplicationConnection,
    target: AgentRuntimeSessionTarget,
  ) {
    const binding = yield* readAuthorizedBinding(connection, target.sessionId);
    const threadId = target.threadId ?? binding.runtime_thread_id;
    if (!validId(threadId)) return yield* failure("thread", "Thread identity is invalid");
    const readSnapshot = connection.request("thread.snapshot", { threadId });
    const [, first] = yield* Effect.all(
      [validateBinding(binding, false), Effect.result(readSnapshot)],
      { concurrency: 2 },
    );
    let snapshot = Result.isSuccess(first) ? first.success : null;
    if (threadId === binding.runtime_thread_id) {
      const root = snapshot
        ? snapshot.projection.thread
        : yield* ensureRootThread(connection, binding);
      if (root && !binding.side_chat_source_session_id && root.sideChat) {
        yield* settleSideChatPromotion(connection, binding, root);
        snapshot = null;
      }
    }
    if (snapshot === null) {
      if (Result.isFailure(first) && threadId !== binding.runtime_thread_id)
        return yield* Effect.fail(first.failure);
      snapshot = yield* readSnapshot;
    }
    const thread = snapshot.projection.thread;
    if (
      thread.id !== threadId ||
      thread.lineage.rootThreadId !== binding.runtime_thread_id ||
      thread.deletedAt !== null
    )
      return yield* failure("thread", "Thread does not belong to this Session");
    if (!(yield* CoreApplicationAgent)) {
      const at = Date.now();
      for (const [key, opened] of openedTargets)
        if (at - opened.at >= OPENED_TARGET_MS) openedTargets.delete(key);
      openedTargets.set(openedTargetKey(target), { at, binding, threadId });
    }
    return { binding, threadId, snapshot };
  });
  const targetInfo = Effect.fn("AgentRuntimeApplication.targetInfo")(function* (
    connection: AgentRuntimeApplicationConnection,
    target: AgentRuntimeSessionTarget,
    requireActive = false,
  ) {
    let binding = yield* readAuthorizedBinding(connection, target.sessionId);
    const threadId = target.threadId ?? binding.runtime_thread_id;
    const isRoot = threadId === binding.runtime_thread_id;
    // Runtime requests can call back into Main. Release the Project permit before crossing.
    let sessionManaged = yield* validateBinding(binding, requireActive);
    const read = connection.request("thread.read", { threadId });
    let thread = yield* read;
    if (isRoot && !thread) thread = yield* recoverRootThread(connection, binding);
    if (
      !thread ||
      thread.id !== threadId ||
      thread.lineage.rootThreadId !== binding.runtime_thread_id ||
      thread.deletedAt !== null ||
      (requireActive && !isRoot && thread.archivedAt !== null)
    )
      return yield* failure("thread", "Thread does not belong to this Session");
    // Core has just confirmed the Session active; a stale engine gate is repaired, not obeyed.
    const stale = (current: NonNullable<typeof thread>) =>
      current.projectId !== engineProjectId(binding.project_id ?? null) ||
      (isRoot && current.archivedAt !== null);
    if (isRoot && !binding.side_chat_source_session_id && thread.sideChat) {
      yield* settleSideChatPromotion(connection, binding, thread);
      thread = yield* read;
      if (!thread || thread.sideChat)
        return yield* failure("promote-side-chat", "The side chat is still opening as a chat");
    }
    if (requireActive && stale(thread)) {
      yield* reconcileExecution(connection, binding);
      binding = yield* readAuthorizedBinding(connection, target.sessionId);
      sessionManaged = yield* validateBinding(binding, true);
      thread = yield* read;
      if (!thread || stale(thread))
        return yield* failure(
          "placement",
          "Session placement changed while execution was being reconciled",
        );
    }
    return { binding, threadId, thread, sessionManaged };
  });
  /** The target of a read that follows an open, proven by that open while it is recent. */
  const followingTarget = Effect.fn("AgentRuntimeApplication.followingTarget")(function* (
    connection: AgentRuntimeApplicationConnection,
    target: AgentRuntimeSessionTarget,
  ) {
    const opened = yield* recentlyOpened(target);
    if (opened) return { binding: opened.binding, threadId: opened.threadId };
    const { binding, threadId } = yield* targetInfo(connection, target);
    return { binding, threadId };
  });
  const messageInvocation = Effect.gen(function* () {
    const memberProof = yield* HostInvocation;
    const source = (yield* CoreApplicationAgent)?.authority;
    return {
      ...(memberProof ? { memberProof } : {}),
      ...(source
        ? {
            senderThreadId: source.root_thread_id,
            senderRunId: source.runtime?.turn_kind === "native_connection" ? null : source.turn_id,
          }
        : {}),
    };
  });
  const dispatch = (
    connection: AgentRuntimeApplicationConnection,
    command: AgentCommand,
    modeLimit?: AgentDispatchModeLimit,
  ) =>
    Effect.gen(function* () {
      const invocation =
        command.type === "message.dispatch" ||
        command.type === "queued-run.edit" ||
        command.type === "runtime-request.respond"
          ? yield* messageInvocation
          : {};
      return yield* connection.request("command.dispatch", {
        command,
        ...(modeLimit ? { modeLimit } : {}),
        ...(Object.keys(invocation).length ? { messageInvocation: invocation } : {}),
      });
    });
  const prepareMessageInput = Effect.fn("AgentRuntimeApplication.prepareMessageInput")(function* (
    connection: AgentRuntimeApplicationConnection,
    message: AgentRuntimeMessage,
    modelSelection: CreateThread["modelSelection"],
    interactionMode: CreateThread["interactionMode"],
    additionalImages = false,
  ) {
    const configs = messageAgentConfigs(message);
    const requiresImageSupport = additionalImages || hasImageInputs(message);
    if (configs.length === 0 && !requiresImageSupport) return { message, hasConfig: false };
    const providers = yield* connection.request(
      "providers.read",
      configs.length > 0
        ? {}
        : {
            instanceIds: [(message.modelSelection ?? modelSelection).instanceId],
          },
    );
    const prepared =
      configs.length === 0
        ? { message, hasConfig: false }
        : yield* Effect.try(() =>
            resolveAgentRuntimeAgentConfig({
              message,
              modelSelection: message.modelSelection ?? modelSelection,
              interactionMode: message.interactionMode ?? interactionMode,
              providers,
            }),
          );
    if (requiresImageSupport) {
      const selected = prepared.message.modelSelection ?? modelSelection;
      const provider = providers.find((provider) => provider.instanceId === selected.instanceId);
      const model = provider?.models.find((model) => model.slug === selected.model);
      const reason = agentRuntimeImageInputUnavailableMessage(model);
      if (reason)
        return yield* new AgentRuntimeApplicationError({
          operation: "images",
          message: reason.defaultMessage,
          displayMessageId: reason.id,
          admissionRejected: true,
        });
    }
    return prepared;
  });
  const prepareMessageResources = Effect.fn("AgentRuntimeApplication.prepareMessageResources")(
    function* (message: AgentRuntimeMessage, resources: MessageResources) {
      const prepared = yield* messageResources
        .prepareImages(resources, message.images ?? [])
        .pipe(Effect.mapError((error) => resourceRefusal("images", error.message)));
      const supplied = yield* messageResources.materializeFiles(prepared.resources);
      const uploads = message.uploads?.length
        ? yield* messageResources
            .localFiles(message.uploads)
            .pipe(
              Effect.mapError((error) =>
                error instanceof MessageResourceError
                  ? resourceRefusal("files", error.message)
                  : error,
              ),
            )
        : [];
      // Supplied resources keep their order. Locally picked files precede Composer images.
      return [...supplied, ...uploads, ...prepared.images];
    },
  );
  const importMessageAttachments = Effect.fn("AgentRuntimeApplication.importMessageAttachments")(
    function* (
      connection: AgentRuntimeApplicationConnection,
      threadId: string,
      message: AgentRuntimeMessage,
      resources: MessageResources,
      resourceMessageId = message.messageId,
    ): Effect.fn.Return<AgentRuntimeMessage, unknown> {
      const { uploads: _uploads, images: _images, ...prepared } = message;
      if (!resources.length) return prepared;
      const { attachments } = yield* connection.request("attachments.import", {
        threadId,
        messageId: resourceMessageId,
        attachments: resources,
      });
      return {
        ...prepared,
        attachments: [...(message.attachments ?? []), ...attachments],
      };
    },
  );
  /**
   * Shows a message to Mods ahead of the Runtime and returns what they left of it. Its replaced
   * pasted texts live as long as the caller's scope.
   */
  const checkMessage = Effect.fn("AgentRuntimeApplication.checkMessage")(function* (
    operation: string,
    input: {
      readonly projectId: string | null;
      /** Null for what Nodex itself sends, which no Mod takes part in. */
      readonly from: "person" | "automation" | "agent" | null;
      /** Nodex put these words together, so no Mod rewrites them. */
      readonly composed?: boolean;
      /** Absent when the chat already has its name. */
      readonly title?: ChatNaming;
      readonly message: AgentRuntimeMessage;
      readonly resources: MessageResources;
    },
  ): Effect.fn.Return<CheckedMessage, AgentRuntimeApplicationError | PlatformError, Scope.Scope> {
    const { projectId, from, message, resources } = input;
    const mods = from === null ? undefined : options.messageMods;
    const pastedTexts = yield* messageResources
      .pastedTexts(resources)
      .pipe(Effect.mapError((error) => resourceRefusal("files", error.message)));
    const checked = yield* checkOutgoingWords(mods, {
      projectId,
      from: from ?? "person",
      without: from === "person" ? (message.withoutMods ?? []) : [],
      rewritable: !input.composed,
      ...(input.title === undefined ? {} : { title: input.title }),
      message,
      pastedTexts,
    }).pipe(
      Effect.mapError((cause) =>
        heldRefusal(
          operation,
          {
            message: from === "agent" ? heldMessageForAgent(cause.heldBy) : cause.message,
            heldBy: cause.heldBy,
          },
          cause,
        ),
      ),
    );
    return {
      title: checked.title,
      message: {
        ...message,
        text: checked.text,
        ...(checked.context ? { context: checked.context } : {}),
      },
      resources: mods
        ? yield* messageResources.replacePastedTexts(resources, checked.pastedTexts)
        : resources,
      pastedTexts: checked.pastedTexts,
      // The Runtime checks a message itself when it holds a pasted text that only it can read.
      ...(mods && !message.attachments?.some((attachment) => storedPastedText(attachment))
        ? { guarded: { mods: checked.mods } }
        : {}),
    };
  });
  /**
   * Hands a message's files to the Runtime once Mods have checked everything in it, so that words
   * a Mod hides or holds are kept nowhere.
   */
  const admitMessage = Effect.fn("AgentRuntimeApplication.admitMessage")(function* (
    connection: AgentRuntimeApplicationConnection,
    loaded: { readonly binding: Binding; readonly threadId: string },
    from: Parameters<typeof checkMessage>[1]["from"],
    message: AgentRuntimeMessage,
    resources: MessageResources = [],
    resourceMessageId = message.messageId,
  ) {
    const checked = yield* checkMessage("message", {
      projectId: loaded.binding.project_id ?? null,
      from,
      message,
      resources: yield* prepareMessageResources(message, resources),
    });
    yield* assertMessage(checked.message, checked.resources);
    const { guarded } = checked;
    return {
      message: yield* importMessageAttachments(
        connection,
        loaded.threadId,
        checked.message,
        checked.resources,
        resourceMessageId,
      ),
      ...(guarded ? { guarded } : {}),
    };
  }, Effect.scoped);
  /** Whose words Mods take a message to be, or null for a notice of Nodex's own. */
  const messageSender = (input: {
    readonly automationExecution?: unknown;
    readonly agent: boolean;
    readonly host?: boolean;
    readonly requestedBy?: AgentRuntimeLaunch["requestedBy"];
  }) =>
    input.automationExecution
      ? "automation"
      : input.agent
        ? "agent"
        : input.host
          ? (input.requestedBy ?? null)
          : "person";
  const messageCommand = (
    threadId: string,
    message: AgentRuntimeMessage,
    deliveryIntent: DispatchMessage["deliveryIntent"] = "auto",
    agent = false,
    queueAfterActive = false,
    sender?: AgentRuntimeLaunch["sender"],
  ): DispatchMessage => ({
    type: "message.dispatch",
    commandId: commandId("message", { threadId, messageId: message.messageId }),
    threadId,
    messageId: message.messageId,
    text: message.text,
    ...(message.skillInvocations === undefined
      ? {}
      : { skillInvocations: message.skillInvocations }),
    attachments: message.attachments ?? [],
    ...(message.context === undefined ? {} : { context: message.context }),
    ...(message.modelSelection === undefined ? {} : { modelSelection: message.modelSelection }),
    ...(message.interactionMode === undefined ? {} : { interactionMode: message.interactionMode }),
    ...(message.withoutMods?.length ? { withoutMods: message.withoutMods } : {}),
    createdBy: agent ? "agent" : "user",
    creationSource: agent ? "mcp" : "web",
    ...(sender ? { senderThreadId: sender.threadId } : {}),
    ...(sender?.runId ? { senderRunId: sender.runId } : {}),
    ...(queueAfterActive ? {} : { deliveryIntent }),
    dispatchMode: { type: queueAfterActive ? "queue_after_active" : "start_immediately" },
  });
  const assertMessage = (message: AgentRuntimeMessage, resources?: MessageResources) =>
    validId(message.messageId) &&
    (message.text.trim().length > 0 ||
      (message.attachments?.length ?? 0) > 0 ||
      (resources?.length ?? 0) > 0 ||
      (message.uploads?.length ?? 0) > 0 ||
      (message.images?.length ?? 0) > 0 ||
      (message.context?.records.length ?? 0) > 0)
      ? Effect.void
      : Effect.fail(failure("message", "A message or attachment is required"));
  const conversation = ({
    binding,
    threadId,
    snapshot,
  }: {
    binding: Binding;
    threadId: string;
    snapshot: AgentSnapshot;
  }): AgentRuntimeConversation => ({
    sessionId: binding.session_id,
    projectId: binding.project_id ?? null,
    threadId,
    snapshot,
  });

  /** Workspace inputs a deferred preparation needs again when the user retries it. */
  type DeferredPreparation = {
    readonly sessionId: string;
    readonly projectId: string | null;
    readonly title: string;
    readonly prompt: string;
    readonly sourceCwd: string;
    readonly sourceRoots: readonly string[];
    /** The Page whose Workspace the chat joins, when its launch could not join it yet. */
    readonly workPage?: AgentRuntimeLaunch["workPage"];
    readonly worktreeStartingState?: AgentRuntimeLaunch["worktreeStartingState"];
    readonly localEnvironmentConfigPath?: string | null;
  };
  const preparations = new Map<string, DeferredPreparation>();
  /** Preparations with a live owner in this Main process. */
  const preparing = new Set<string>();
  const preparationKey = (threadId: string, runId: string) => JSON.stringify([threadId, runId]);
  /** The one Page a Session works, where Core can tell it. */
  const sessionWorkPage = Effect.fn("AgentRuntimeApplication.sessionWorkPage")(function* (
    sessionId: string,
    projectId: string | null,
  ) {
    if (!options.pageWorkspaces) return null;
    const read = yield* host(
      core.workspace.read(
        { kind: "session_work_page", session_id: sessionId },
        undefined,
        projectId,
      ),
    );
    return read.value.kind === "session_work_page" ? (read.value.page_id ?? null) : null;
  });
  /**
   * What a preparation can still know after a restart forgot its launch: the Session, the Page it
   * works, its Project's source checkout and the Thread's title.
   */
  const recoveredPreparation = Effect.fn("AgentRuntimeApplication.recoveredPreparation")(function* (
    binding: Binding,
    title: string,
  ) {
    const scope = yield* projectScope(binding.project_id ?? null, true);
    const workPage = yield* sessionWorkPage(binding.session_id, binding.project_id ?? null);
    return {
      sessionId: binding.session_id,
      projectId: binding.project_id ?? null,
      title,
      prompt: title,
      sourceCwd: scope.workspaceRoot,
      sourceRoots: scope.sourceRoots,
      // The launch's own choice is gone: only Agent work opens a Page's Workspace by itself.
      ...(workPage ? { workPage: { pageId: workPage, onlyIfAgentWork: true } } : {}),
    } satisfies DeferredPreparation;
  });
  /**
   * Prepares a launch's managed checkout while its Run waits as `preparing`: the Page's Workspace
   * for a chat that joined one, otherwise a worktree of its own. The Run starts only after the
   * Thread records the new location; a failure leaves a retryable failed Run.
   */
  const prepareDeferredWorkspace = (
    connection: AgentRuntimeApplicationConnection,
    threadId: string,
    runId: string,
    attempt: string,
  ) =>
    Effect.gen(function* () {
      const input = preparations.get(preparationKey(threadId, runId));
      if (!input) return yield* failure("workspace", "Worktree preparation is unavailable");
      yield* dispatch(connection, {
        type: "prepared-run.progress",
        commandId: commandId("preparation-progress", { threadId, runId, attempt }),
        threadId,
        runId,
        phase: "worktree",
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          // Core records which chats joined a Page Workspace, so this choice survives a restart.
          const shared = options.pageWorkspaces
            ? yield* options.pageWorkspaces.prepare(input)
            : null;
          const own = options.prepareWorkspace;
          const lease =
            shared ??
            (own
              ? yield* own({
                  projectId: input.projectId,
                  targetId: input.sessionId,
                  title: input.title,
                  prompt: input.prompt,
                  sourceCwd: input.sourceCwd,
                  sourceRoots: input.sourceRoots,
                  runInTarget: "newWorktree",
                  ...(input.worktreeStartingState
                    ? { worktreeStartingState: input.worktreeStartingState }
                    : {}),
                  localEnvironmentConfigPath: input.localEnvironmentConfigPath ?? null,
                  operationId: createStableOperationId("agent-runtime.workspace", 0, {
                    threadId,
                    runId,
                    attempt,
                  }),
                })
              : yield* failure("workspace", "Worktree preparation is unavailable"));
          yield* dispatch(connection, {
            type: "thread.metadata.update",
            commandId: commandId("preparation-location", { threadId, runId, attempt }),
            threadId,
            worktreePath: lease.location.cwd,
            executionLocation: localExecutionLocation(input.projectId, lease.location),
            ...(shared?.branchName ? { branch: shared.branchName } : {}),
          });
          // The Thread owns the directory from here; a later failure must never remove it.
          yield* lease.attach(threadId);
        }),
      );
      yield* dispatch(connection, {
        type: "prepared-run.release",
        commandId: commandId("preparation-release", { threadId, runId, attempt }),
        threadId,
        runId,
      });
    }).pipe(
      Effect.catchCause((cause) => {
        const error = Cause.squash(cause);
        // Ownership ends before the failure is visible, so a retry can take it at once.
        return Effect.sync(() => preparing.delete(preparationKey(threadId, runId))).pipe(
          Effect.andThen(
            dispatch(connection, {
              type: "prepared-run.fail",
              commandId: commandId("preparation-failure", { threadId, runId, attempt }),
              threadId,
              runId,
              failure: preparationFailure(
                readActionableErrorMessage(error, {
                  fallback: "The worktree could not be prepared",
                  maximumLength: 4_096,
                }).trimEnd(),
                error,
              ),
            }),
          ),
          Effect.catchCause((recordCause) =>
            Effect.logWarning("Worktree preparation failure could not be recorded").pipe(
              Effect.annotateLogs({ threadId, runId, cause: recordCause }),
            ),
          ),
        );
      }),
      Effect.ensuring(Effect.sync(() => preparing.delete(preparationKey(threadId, runId)))),
    );
  /**
   * Gives a `preparing` Run its one live owner. The owner is registered before its fiber runs, so
   * a repeated launch or a reconciliation pass never mistakes the Run for an abandoned one.
   */
  const startPreparation = (
    connection: AgentRuntimeApplicationConnection,
    threadId: string,
    runId: string,
    attempt: string,
  ) =>
    Effect.suspend(() => {
      const key = preparationKey(threadId, runId);
      if (preparing.has(key)) return Effect.void;
      preparing.add(key);
      return prepareDeferredWorkspace(connection, threadId, runId, attempt).pipe(
        Effect.provideService(HostInvocation, null),
        // The preparing Run is still waiting on this checkout. Its fork inherits the launch or retry class.
        Effect.forkIn(ownerScope),
        Effect.asVoid,
      );
    });

  const assertWritableChat = Effect.fn("AgentRuntimeApplication.assertWritableChat")(function* (
    sessionId: string,
    operation: string,
  ) {
    if (yield* asExecutionOwner(readDecisionRun(core, sessionId)))
      return yield* failure(operation, "Decision runs are read-only");
  });

  // Retirement waits for an already admitted Host message, then prevents all later sends.
  const withDecisionInput = <A, E, R>(sessionId: string, use: Effect.Effect<A, E, R>) =>
    withSessionLane(`decision-input:${sessionId}`, use);

  /**
   * A decision whose request ended keeps its transcript. A run that already finished is only
   * acknowledged; one still working is stopped once `stopWorking` says its grace has passed, so
   * an ordinary decision finishes its last words instead of ending as "Stopped".
   */
  const retireDecisionRun = Effect.fn("AgentRuntimeApplication.retireDecisionRun")(function* (
    sessionId: string,
    retire: { readonly stopWorking: boolean } = { stopWorking: true },
  ) {
    if (yield* CoreApplicationAgent)
      return yield* failure("decision-run", "Decision runs require Host authority");
    const state = yield* host(readDecisionRunState(core, sessionId));
    if (!state.decision_run || state.pending) return "retired" as const;
    if (options.runtimeExists && !(yield* options.runtimeExists)) return "waiting" as const;
    const connection = yield* options.connect;
    const binding = yield* readBinding(connection, sessionId, false);
    const threadId = binding.runtime_thread_id;
    const thread = yield* connection.request("thread.read", { threadId });
    const working =
      thread !== null &&
      thread.deletedAt === null &&
      (yield* connection.request("execution.activity", { rootThreadIds: [threadId] })).items.some(
        (item) => item.rootThreadId === threadId,
      );
    if (working && !retire.stopWorking) return "waiting" as const;
    if (working) {
      yield* connection.request("thread.stop", {
        threadId,
        commandId: commandId("decision-stop", { sessionId, threadId }),
        reason: "The Nodex decision request ended.",
        retire: true,
      });
    }
    yield* host(
      core.workspace.apply({
        operationId: createOperationId("agent-runtime.decision-stop"),
        intent: { kind: "acknowledge_decision_run_stopped", session_id: sessionId },
      }),
    );
    return "retired" as const;
  });

  /** Bind and prepare a decision's empty root. The delivery must commit before it gets input. */
  const prepareDecisionRun = Effect.fn("AgentRuntimeApplication.prepareDecisionRun")(
    function* (input: {
      readonly decision: components["schemas"]["NodexDecisionRunInput"];
      readonly title: string;
      readonly modelSelection: AgentRuntimeLaunch["modelSelection"];
    }) {
      yield* validateCaller();
      if (yield* CoreApplicationAgent)
        return yield* failure("decision-run", "Decision runs require Host authority");
      if (yield* spaceHeld(core)) return null;
      const launchId = commandId("decision", input.decision);
      const sessionId = launchId;
      const connection = yield* options.connect;
      const threadId = launchThreadId(launchId, sessionId);
      const binding = {
        session_id: sessionId,
        project_id: null,
        runtime_id: connection.identity.runtimeId,
        runtime_thread_id: threadId,
        launch_request_id: launchId,
      };
      const admitted = yield* creatingRootThread(
        sessionId,
        Effect.gen(function* () {
          const previous = yield* lookupDestinationBinding(sessionId);
          if (previous) {
            if (!matchesBinding(previous, binding))
              return yield* failure(
                "decision-run",
                "The decision's execution store is unavailable",
              );
            return previous;
          }
          yield* connection.request("models.assert", {
            modelSelection: input.modelSelection,
            origin: "person",
          });
          if (yield* spaceHeld(core)) return null;
          const applied = yield* bindExecution({
            binding,
            operation: {
              operationId: createOperationId("agent-runtime.decision-run"),
              intent: {
                kind: "create_agent_runtime_session",
                ...binding,
                title: input.title,
                initial_page_ids: [],
                agent_selection: agentRuntimeWorkSelection(input.modelSelection),
                decision_run: input.decision,
              },
            },
          });
          return yield* readBinding(
            connection,
            applied?.outcome.affected_session_ids[0] ?? sessionId,
            true,
          );
        }),
      );
      if (!admitted || (yield* spaceHeld(core))) return null;
      yield* ensureRootThread(connection, admitted, input.modelSelection);
      return admitted.session_id;
    },
  );

  const launch = Effect.fn("AgentRuntimeApplication.launch")(function* (input: AgentRuntimeLaunch) {
    const provenance = yield* CoreApplicationAgent;

    if (
      !validId(input.launchId) ||
      !validId(input.sessionId) ||
      !Number.isSafeInteger(input.acceptedAt) ||
      input.acceptedAt < 0 ||
      !isChatNamed(input.title)
    )
      return yield* failure("launch", "Launch identity and title are required");
    yield* assertWritableChat(input.sessionId, "launch");
    if (!input.resources?.length) yield* assertMessage(input.message);
    else if (!validId(input.message.messageId))
      return yield* failure("message", "Message identity is required");
    const connection = yield* options.connect;
    const threadId = launchThreadId(input.launchId, input.sessionId);
    const binding = {
      session_id: input.sessionId,
      project_id: input.projectId,
      runtime_id: connection.identity.runtimeId,
      runtime_thread_id: threadId,
      launch_request_id: input.launchId,
    };
    yield* validateCaller();
    if (input.messageOrigin === "host" && (yield* CoreApplicationAgent) !== null)
      return yield* failure("launch", "Host launches require Desktop authority");
    const previousBinding = yield* lookupDestinationBinding(input.sessionId);
    if (previousBinding && !matchesBinding(previousBinding, binding))
      return yield* new AgentRuntimeApplicationError({
        operation: "launch",
        message: "Session is already bound to another launch request",
        admissionRejected: true,
      });
    if (input.messageFingerprint && previousBinding) {
      const replay = yield* replayMessage({
        ...(input.messageOrigin === "host" ? { origin: "host" as const } : {}),
        sessionId: input.sessionId,
        launchId: input.launchId,
        threadId,
        messageId: input.message.messageId,
        fingerprint: input.messageFingerprint,
      });
      if (replay)
        return {
          sessionId: input.sessionId,
          threadId,
          projectId: previousBinding.project_id ?? null,
        };
    }
    const sender = input.sender
      ? {
          ...input.sender,
          runId: input.sender.runId ?? provenance?.authority.turn_id ?? null,
        }
      : undefined;
    yield* connection.request("models.assert", {
      modelSelection: input.modelSelection,
      origin: provenance || sender ? "agent" : "person",
      ...(input.systemPrompt ? { replacesSystemPrompt: true as const } : {}),
      ...(sender ? { caller: sender } : {}),
    });
    const projectId = previousBinding ? (previousBinding.project_id ?? null) : input.projectId;
    if (input.runInTarget === "newWorktree" && !options.prepareWorkspace)
      return yield* failure("workspace", "Worktree preparation is unavailable");
    // Invalid input is refused before any product or execution state exists.
    const retained = input.messageFingerprint
      ? yield* connection.request("thread.message-launch", {
          threadId,
          messageId: input.message.messageId,
          commandId: commandId("message", { threadId, messageId: input.message.messageId }),
          fingerprint: input.messageFingerprint,
        })
      : null;
    const runtimeMode = retained?.runtimeMode ?? input.runtimeMode ?? (yield* defaultRuntimeMode);
    if (
      input.modeLimit &&
      RUNTIME_MODE_RANK[runtimeMode] > RUNTIME_MODE_RANK[input.modeLimit.runtimeMode]
    )
      return yield* failure("launch", "runtime_mode_escalation_denied");
    const preparation: { readonly message: AgentRuntimeMessage; readonly hasConfig: boolean } =
      retained
        ? { message: retained.message, hasConfig: false }
        : yield* prepareMessageInput(
            connection,
            input.message,
            input.modelSelection,
            input.interactionMode,
            hasResourceImages(input.resources),
          );
    if (
      input.modeLimit?.interactionMode === "plan" &&
      (preparation.message.interactionMode ?? input.interactionMode) !== "plan"
    )
      return yield* failure("launch", "interaction_mode_escalation_denied");
    // The chat, its branch and its folder are named before the Runtime has the message, so Mods
    // check it here, and everything from here on has only the words they left.
    const opening: CheckedMessage = retained
      ? {
          title: retained.title,
          message: retained.message,
          resources: [],
          pastedTexts: retained.message.attachments.flatMap(
            (attachment) => storedPastedText(attachment)?.preview ?? [],
          ),
          ...(retained.message.guarded ? { guarded: retained.message.guarded } : {}),
        }
      : yield* checkMessage("launch", {
          projectId,
          from: messageSender({
            automationExecution: input.automationExecution,
            agent: Boolean(provenance || sender),
            host: input.messageOrigin !== undefined,
            requestedBy: input.requestedBy,
          }),
          composed: input.messageOrigin === "host",
          title: input.title,
          message: preparation.message,
          // The launch scope keeps the sources alive through their import.
          resources: yield* prepareMessageResources(preparation.message, input.resources ?? []),
        });
    const { title } = opening;
    const fingerprint = input.messageFingerprint;
    const staged =
      retained ??
      (fingerprint
        ? yield* connection.request("thread.message-stage", {
            threadId,
            messageId: input.message.messageId,
            commandId: commandId("message", { threadId, messageId: input.message.messageId }),
            fingerprint,
            sessionId: input.sessionId,
            launchId: input.launchId,
            acceptedAt: input.acceptedAt,
            title,
            runtimeMode,
            modelSelection: opening.message.modelSelection ?? input.modelSelection,
            interactionMode: opening.message.interactionMode ?? input.interactionMode,
            message: {
              messageId: opening.message.messageId,
              text: opening.message.text,
              ...(opening.message.skillInvocations
                ? { skillInvocations: opening.message.skillInvocations }
                : {}),
              attachments: opening.message.attachments ?? [],
              ...(opening.message.context ? { context: opening.message.context } : {}),
              ...(opening.guarded ? { guarded: opening.guarded } : {}),
              modelSelection: opening.message.modelSelection ?? input.modelSelection,
              interactionMode: opening.message.interactionMode ?? input.interactionMode,
            },
            resources: opening.resources,
          })
        : null);
    const prepared: { readonly message: AgentRuntimeMessage; readonly hasConfig: boolean } = {
      message: staged?.message ?? opening.message,
      hasConfig: preparation.hasConfig,
    };
    const guarded = staged ? staged.message.guarded : opening.guarded;
    yield* assertMessage(prepared.message, staged ? undefined : opening.resources);
    // The launch owns its Session's root Thread from Core admission until the Thread exists.
    const admitted = yield* creatingRootThread(
      input.sessionId,
      Effect.gen(function* () {
        // Core admits the product Session first. It rejects an unbindable Session before any
        // execution or workspace effect exists, and the binding names the deterministic Thread
        // that every later step creates idempotently.
        const scope = yield* lifecycle.runExclusive(
          projectId,
          Effect.gen(function* () {
            const scope = yield* projectScope(projectId, true);
            if (previousBinding) {
              yield* authorizeSession(input.sessionId);
              return scope;
            }
            if (input.sourceRoot !== undefined && !scope.sourceRoots.includes(input.sourceRoot))
              return yield* failure("workspace", "Choose a configured Project source workspace");
            // From here the Session is this chat, and its first message belongs to it. Taking the
            // message back any later would leave a chat that can no longer be started.
            if (options.withdrawals && !options.withdrawals.admit(input.message.messageId))
              return yield* failure("launch", MESSAGE_WITHDRAWN);
            yield* bindExecution({
              binding,
              operation: {
                operationId: createStableOperationId("agent-runtime.launch", input.acceptedAt, {
                  launchId: input.launchId,
                }),
                intent: {
                  kind: "create_agent_runtime_session",
                  ...binding,
                  title,
                  initial_page_ids: [...new Set(input.initialPageIds ?? [])],
                  agent_selection: agentRuntimeWorkSelection(
                    prepared.message.modelSelection ?? input.modelSelection,
                  ),
                },
              },
            });
            return scope;
          }),
        );
        // No Project lifecycle permit crosses an engine request that can await host admission.
        const existing = yield* connection.request("thread.read", { threadId });
        // An earlier attempt can leave the Thread without its first message. The launch still has
        // everything to do for it, including the worktree the person asked for and the title.
        const unopened = !existing || existing.latestRunId === null;
        if (existing)
          yield* reconcileExecution(
            connection,
            yield* readBinding(connection, input.sessionId, true),
          );
        if (existing && input.messageFingerprint) {
          const accepted = yield* replayMessage({
            ...(input.messageOrigin === "host" ? { origin: "host" as const } : {}),
            sessionId: input.sessionId,
            launchId: input.launchId,
            threadId,
            messageId: input.message.messageId,
            fingerprint: input.messageFingerprint,
          });
          if (accepted) return null;
        }
        if (
          existing &&
          (existing.lineage.rootThreadId !== threadId ||
            existing.deletedAt !== null ||
            (!previousBinding && existing.activeRunId !== null))
        )
          return yield* failure("launch", "Launch metadata does not match this Session");
        if ((yield* effectiveHolds(core, { kind: "session", session_id: input.sessionId })).length)
          return yield* new AgentRuntimeApplicationError({
            operation: "launch",
            message: "Resume work before starting this chat",
            executionHeld: true,
          });
        const sourceCwd = input.sourceRoot ?? scope.workspaceRoot;
        const workLaunch =
          options.pageWorkspaces || (input.workPage && input.messageOrigin === "host")
            ? yield* host(
                core.workspace.read(
                  { kind: "page_work_launch", launch_id: input.launchId },
                  undefined,
                  projectId,
                ),
              )
            : null;
        const linkedPageId =
          (yield* sessionWorkPage(input.sessionId, projectId)) ??
          (workLaunch?.value.kind === "page_work_launch" &&
          workLaunch.value.launch?.session_id === input.sessionId
            ? workLaunch.value.launch.page_id
            : null);
        // A retried launch keeps the workspace choice it was first admitted with.
        const workPage = linkedPageId
          ? {
              pageId: linkedPageId,
              ...(input.workPage?.joinsWorkspace === false ? { joinsWorkspace: false } : {}),
            }
          : input.workPage;
        if (
          workPage &&
          (yield* effectiveHolds(core, { kind: "page", page_id: workPage.pageId })).length
        )
          return yield* failure("launch", "Resume work before starting this Page");
        // Joining the Page's Workspace is admission: it reads Git and writes Core, and creates
        // nothing, so the Thread exists moments after the Session is bound. A Page that cannot
        // have a checkout fails the chat's preparation instead, which keeps the prompt, says why
        // and can be retried.
        const pageWorkspace =
          workPage && options.pageWorkspaces && workPage.joinsWorkspace !== false
            ? yield* options.pageWorkspaces
                .claim({
                  sessionId: input.sessionId,
                  projectId,
                  workPage,
                  launch: input,
                  sourceCwd,
                  sourceRoots: scope.sourceRoots,
                })
                .pipe(Effect.mapError(launchWorkspaceFailure))
            : null;
        // A Page chat's first Run starts in the Page's checkout. A new Thread is created there
        // when the checkout exists; a Thread anywhere else is moved there before the Run starts.
        const pageLease =
          pageWorkspace?.lease &&
          (!existing || existing.worktreePath === pageWorkspace.lease.location.cwd)
            ? pageWorkspace.lease
            : null;
        // A checkout or projectless workspace is ready immediately. A managed worktree, the
        // Page's or the chat's own, is prepared after the Run is durable, so the launch never
        // waits on Git, the prompt survives and the user sees progress.
        const deferred = pageWorkspace
          ? pageLease
            ? null
            : pageWorkspace.workspace
              ? {
                  baseRef: pageWorkspace.workspace.base_commit_oid,
                  branch: pageWorkspace.workspace.branch_name,
                }
              : { baseRef: "HEAD" }
          : unopened && input.runInTarget === "newWorktree"
            ? {
                baseRef:
                  input.worktreeStartingState?.type === "branch"
                    ? input.worktreeStartingState.branchName
                    : "HEAD",
              }
            : null;
        const lease =
          pageLease ??
          (!existing && !deferred && options.prepareWorkspace
            ? yield* asExecutionOwner(
                options
                  .prepareWorkspace({
                    projectId,
                    targetId: input.sessionId,
                    title,
                    prompt: prepared.message.text,
                    sourceCwd,
                    sourceRoots: scope.sourceRoots,
                    runInTarget: "localProject",
                    operationId: createStableOperationId(
                      "agent-runtime.workspace",
                      input.acceptedAt,
                      {
                        launchId: input.launchId,
                      },
                    ),
                  })
                  .pipe(
                    Effect.mapError((cause) =>
                      workspaceFailureEvidence(cause).class === "transport_error"
                        ? launchWorkspaceFailure(cause)
                        : cause,
                    ),
                  ),
              )
            : null);
        const cwd =
          lease?.location.cwd ?? existing?.worktreePath ?? input.worktreePath ?? sourceCwd;
        yield* upsertProject(connection, scope);
        if (lease) yield* lease.retain;
        if (!existing)
          yield* dispatch(
            connection,
            {
              type: "thread.create",
              commandId: commandId("launch-thread", {
                launchId: input.launchId,
                sessionId: input.sessionId,
              }),
              threadId,
              projectId: scope.id,
              title,
              modelSelection: prepared.message.modelSelection ?? input.modelSelection,
              runtimeMode,
              interactionMode: prepared.message.interactionMode ?? input.interactionMode,
              ...(input.systemPrompt ? { systemPrompt: input.systemPrompt } : {}),
              branch: pageLease?.branchName ?? input.branch ?? null,
              worktreePath: cwd,
              executionLocation: lease
                ? localExecutionLocation(projectId, lease.location)
                : checkoutExecutionLocation(projectId, cwd, scope.sourceRoots),
              createdBy:
                input.messageOrigin === "host" || input.messageOrigin === "automation"
                  ? "system"
                  : provenance
                    ? "agent"
                    : "user",
              creationSource:
                input.messageOrigin === "host" || input.messageOrigin === "automation"
                  ? "server"
                  : provenance
                    ? "mcp"
                    : "web",
            },
            input.modeLimit,
          );
        return {
          scope,
          existing,
          unopened,
          sourceCwd,
          workLaunch,
          lease,
          cwd,
          deferred,
          workPage: pageWorkspace ? workPage : undefined,
        };
      }),
    );
    // A repeated launch whose message the Thread already accepted has nothing left to do.
    if (!admitted) return { sessionId: input.sessionId, threadId, projectId };
    const { scope, existing, unopened, sourceCwd, workLaunch, lease, cwd, deferred, workPage } =
      admitted;
    const current = yield* targetInfo(connection, { sessionId: input.sessionId, threadId }, true);
    if (input.messageFingerprint)
      yield* connection.request("thread.message-admit", {
        threadId,
        messageId: input.message.messageId,
        commandId: commandId("message", { threadId, messageId: input.message.messageId }),
        fingerprint: input.messageFingerprint,
        mode: "auto",
      });
    if (lease) yield* lease.attach(threadId);
    else if (existing && options.reconcileWorkspace)
      yield* options.reconcileWorkspace({ cwd, threadId });
    yield* (
      options.presentation?.admitRuntimeMessage(
        input.presentationTicket,
        { kind: "session", sessionId: input.sessionId, launchId: input.launchId },
        threadId,
        input.message.messageId,
      ) ?? Effect.void
    );
    const message = !staged
      ? yield* importMessageAttachments(connection, threadId, prepared.message, opening.resources)
      : prepared.message;
    yield* recordDelivery(input.sessionId, message, {
      host: input.messageOrigin === "host" || input.messageOrigin === "automation",
      senderThreadId: sender?.threadId,
      senderRunId: sender?.runId,
    });
    const command = {
      ...messageCommand(threadId, message, undefined, provenance !== null, false, sender),
      ...(guarded ? { guarded } : {}),
      ...(input.messageOrigin === "host" || input.messageOrigin === "automation"
        ? { createdBy: "system" as const, creationSource: "server" as const }
        : {}),
      ...(input.automationExecution === undefined
        ? {}
        : {
            scheduledTaskId: input.automationExecution.automationId,
          }),
    };
    yield* requireAutomationExecution(input.automationExecution);
    const eventDecision =
      workLaunch?.value.kind === "page_work_launch"
        ? workLaunch.value.launch?.automation_decision_id
        : null;
    if (eventDecision) {
      const grant = yield* host(
        core.workspace.read(
          {
            kind: "automation_assessments",
            read: { kind: "launch_authority", decision_id: eventDecision },
          },
          undefined,
          null,
        ),
      );
      if (
        grant.value.kind !== "automation_assessments" ||
        grant.value.value.kind !== "launch_authority" ||
        !grant.value.value.valid
      )
        return yield* failure(
          "automation-execution",
          "The Automation's standing grant changed before work could start.",
        );
    }

    yield* dispatch(
      connection,
      deferred
        ? {
            ...command,
            dispatchMode: {
              type: "defer_start",
              workspaceStrategy: { type: "worktree", ...deferred },
            },
          }
        : command,
      input.modeLimit,
    );
    if (deferred) {
      const outcome = yield* connection.request("run.outcome", {
        threadId,
        messageId: message.messageId,
      });
      if (outcome?.status === "preparing") {
        preparations.set(preparationKey(threadId, outcome.runId), {
          sessionId: input.sessionId,
          projectId,
          title,
          prompt: prepared.message.text.trim() || title,
          sourceCwd,
          sourceRoots: scope.sourceRoots,
          ...(workPage ? { workPage } : {}),
          ...(input.worktreeStartingState
            ? { worktreeStartingState: input.worktreeStartingState }
            : {}),
          localEnvironmentConfigPath: input.runInEnvironmentPath ?? null,
        });
        yield* startPreparation(connection, threadId, outcome.runId, "1");
      }
    }
    // An Agent names the chats it starts; a person's opening prompt is titled once.
    if (unopened && !provenance) {
      const excerpts = opening.pastedTexts.map((text) =>
        text.trim().slice(0, CODEX_PASTED_TEXT_EXCERPT_MAX_CHARS),
      );
      yield* titleSession(connection, {
        sessionId: input.sessionId,
        projectId: current.binding.project_id ?? null,
        threadId,
        messageId: message.messageId,
        provisionalTitle: title,
        prompt: [prepared.message.text, ...excerpts.filter(Boolean)].join("\n\n"),
        cwd: sourceCwd,
        modelSelection: prepared.message.modelSelection ?? input.modelSelection,
      });
    }
    return { sessionId: input.sessionId, projectId: current.binding.project_id ?? null, threadId };
  });

  /** Core owns the title; an automatic title replaces only the opening provisional title. */
  const titleSession = (
    connection: AgentRuntimeApplicationConnection,
    input: {
      readonly sessionId: string;
      readonly projectId: string | null;
      readonly threadId: string;
      readonly messageId: string;
      readonly provisionalTitle: string;
      readonly prompt: string;
      readonly cwd: string;
      readonly modelSelection: AgentRuntimeLaunch["modelSelection"];
    },
  ) =>
    writingPreferences.pipe(
      Effect.flatMap((preferences) =>
        generateSessionTitle(connection, {
          ...input,
          ...preferences,
          nativeTitle: readNativeSessionTitle(connection, input.threadId, input.messageId),
        }),
      ),
      Effect.flatMap((title) =>
        title === null || title === input.provisionalTitle
          ? Effect.void
          : host(
              core.workspace.apply(
                {
                  operationId: createOperationId("agent-runtime.session-title"),
                  intent: {
                    kind: "mutate_session",
                    session_id: input.sessionId,
                    intent: {
                      kind: "set_fallback_title",
                      title,
                      replaces: input.provisionalTitle,
                    },
                  },
                },
                undefined,
                input.projectId,
              ),
            ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Automatic chat title generation failed").pipe(
          Effect.annotateLogs({ sessionId: input.sessionId, cause }),
        ),
      ),
      // This producer continues an already-admitted Session, beyond the person request lifetime.
      Effect.provideService(HostInvocation, null),
      Effect.provideService(CoreRequestClass, "background"),
      Effect.forkIn(ownerScope),
      Effect.asVoid,
    );

  /** Retries a failed workspace preparation, or starts the Run in the source checkout. */
  const retryPreparation = Effect.fn("AgentRuntimeApplication.retryPreparation")(function* (
    input: import("../../shared/agent-runtime-api").AgentRuntimePreparationRetryInput,
  ) {
    if (!validId(input.runId) || !validId(input.requestId))
      return yield* failure("workspace", "Run and request identities are required");
    const connection = yield* options.connect;
    const loaded = yield* targetInfo(connection, input, true);
    const key = preparationKey(loaded.threadId, input.runId);
    if (!input.workLocally && !preparations.has(key))
      // The original choices did not survive an application restart: a chat that joined a Page
      // Workspace prepares that again, any other starts a fresh worktree from the source
      // checkout's current branch.
      preparations.set(key, yield* recoveredPreparation(loaded.binding, loaded.thread.title));
    yield* dispatch(connection, {
      type: "prepared-run.retry",
      commandId: commandId("preparation-retry", { requestId: input.requestId }),
      threadId: loaded.threadId,
      runId: input.runId,
    });
    if (input.workLocally) {
      preparations.delete(key);
      yield* dispatch(connection, {
        type: "prepared-run.release",
        commandId: commandId("preparation-local", { requestId: input.requestId }),
        threadId: loaded.threadId,
        runId: input.runId,
      });
      return { retried: true as const };
    }
    yield* startPreparation(connection, loaded.threadId, input.runId, input.requestId);
    return { retried: true as const };
  });

  /** Reconciles a waiting Run after the chat's working directory becomes available. */
  const retryWorkspaceMissingRun = (input: AgentRuntimeWorkspaceMissingRetryInput) =>
    ownedWrite(
      "retry-workspace-missing-run",
      Effect.gen(function* () {
        if (!validId(input.threadId)) return yield* failure("thread", "Thread identity is invalid");
        const connection = yield* options.connect;
        yield* dispatch(connection, {
          type: "run.workspace-missing.retry",
          commandId: createOperationId("agent-runtime.retry-workspace-missing"),
          threadId: input.threadId,
        });
      }),
    );

  /** Whether Core records this chat as working in a Page Workspace. */
  const joinedPageWorkspace = (sessionId: string) =>
    options.pageWorkspaces
      ? host(
          core.workspace.read(
            { kind: "session_workspace", session_id: sessionId },
            undefined,
            null,
          ),
        ).pipe(
          Effect.map((read) => read.value.kind === "session_workspace" && !!read.value.workspace),
        )
      : Effect.succeed(false);

  /**
   * After the engine starts, brings every live root in line with Core: placement and archive
   * changes made while it was unavailable, and worktree preparations a restart interrupted.
   * A preparation without a live owner never ends by itself. A Page Workspace's resumes, since
   * Core kept the chat's claim; a worktree of the chat's own was chosen in memory, so its Run
   * fails with a readable reason for the user to retry. Cost follows live work, never retained
   * history.
   */
  const reconcileLiveExecutions = Effect.fn("AgentRuntimeApplication.reconcileLiveExecutions")(
    function* () {
      const connection = yield* options.connect;
      let cursor: string | undefined;
      do {
        const page = yield* connection.request("execution.activity", {
          ...(cursor === undefined ? {} : { cursor }),
        });
        for (const root of page.items) {
          const found = yield* host(
            core.workspace.read({
              kind: "agent_runtime_session_binding_by_execution",
              runtime_id: connection.identity.runtimeId,
              runtime_thread_id: root.rootThreadId,
            }),
          );
          const binding =
            found.value.kind === "agent_runtime_session_binding" ? found.value.binding : null;
          if (binding)
            yield* host(reconcileExecution(connection, binding)).pipe(Effect.ignoreCause);
          const { rootThreadId, activeRunId } = root;
          if (!activeRunId) continue;
          const key = preparationKey(rootThreadId, activeRunId);
          if (preparing.has(key)) continue;
          const authority = yield* connection.request("thread.authority", {
            threadId: rootThreadId,
            runId: activeRunId,
          });
          if (authority?.status !== "preparing") continue;
          const resumed = yield* Effect.gen(function* () {
            if (!binding || !(yield* joinedPageWorkspace(binding.session_id))) return false;
            const thread = yield* connection.request("thread.read", { threadId: rootThreadId });
            preparations.set(key, yield* recoveredPreparation(binding, thread?.title ?? ""));
            yield* startPreparation(
              connection,
              rootThreadId,
              activeRunId,
              `resume:${connection.identity.runtimeGeneration}`,
            );
            return true;
          }).pipe(Effect.catchCause(() => Effect.succeed(false)));
          if (resumed) continue;
          yield* dispatch(connection, {
            type: "prepared-run.fail",
            commandId: commandId("preparation-interrupted", {
              threadId: rootThreadId,
              runId: activeRunId,
              generation: connection.identity.runtimeGeneration,
            }),
            threadId: rootThreadId,
            runId: activeRunId,
            failure: {
              class: "transport_error",
              code: null,
              message:
                "Worktree preparation was interrupted when Nodex restarted. Retry to create it again.",
              retryable: true,
            },
          }).pipe(Effect.ignoreCause);
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
    },
  );

  /** Imported copies are indexed by source identity, independently of a retry request. */
  const findNativeImports = Effect.fn("AgentRuntimeApplication.findNativeImports")(
    function* (input: {
      readonly backendKind: NativeSessionBackendKind;
      readonly sourceHome: string;
      readonly nativeThreadIds: readonly string[];
    }) {
      if (input.nativeThreadIds.length === 0) return [];
      yield* validateCaller();
      const running = yield* options.currentConnection;
      if (!running && options.runtimeExists && !(yield* options.runtimeExists)) return [];
      const connection = running ?? (yield* options.connect);
      const result = yield* connection.request("native-imports.find", {
        ...input,
        nativeThreadIds: [...input.nativeThreadIds],
      });
      const copies: Array<{
        nativeSessionId: string;
        importedSessionId: string;
        importedThreadId: string;
      }> = [];
      for (const entry of result.imports) {
        const owner = yield* host(
          core.workspace.read({
            kind: "agent_runtime_session_binding_by_execution",
            runtime_id: connection.identity.runtimeId,
            runtime_thread_id: entry.threadId,
          }),
        );
        if (owner.value.kind !== "agent_runtime_session_binding" || !owner.value.binding) continue;
        copies.push({
          nativeSessionId: entry.sourceNativeThreadId,
          importedSessionId: owner.value.binding.session_id,
          importedThreadId: entry.threadId,
        });
      }
      return copies;
    },
  );

  const antigravityHistoryMessage = (cause: unknown, fallback: string) =>
    Schema.is(AgentRuntimeProcessError)(cause) && cause.engineTag === "AntigravityHistoryError"
      ? cause.message
      : fallback;

  const listAntigravityHistory = Effect.fn("AgentRuntimeApplication.listAntigravityHistory")(
    function* (instanceConfigId: string) {
      yield* validateCaller();
      if (!options.nativeImportSourceHome)
        return yield* importRefusal("Antigravity history configuration is unavailable.");
      const connection = yield* options.connect;
      const home = yield* options.nativeImportSourceHome(connection, {
        backendKind: antigravityAgent.capabilities.nativeHistory,
        instanceConfigId,
      });
      // A profile's Runtime instance is named by the profile.
      const { entries } = yield* connection
        .request("antigravity.history.list", { instanceId: instanceConfigId, home })
        .pipe(
          Effect.mapError((cause) =>
            importRefusal(
              antigravityHistoryMessage(cause, "Could not list Antigravity's conversations."),
            ),
          ),
        );
      return { nativeHome: home, entries, nextCursor: null };
    },
  );

  const verifyAntigravityHistory = Effect.fn("AgentRuntimeApplication.verifyAntigravityHistory")(
    function* (input: {
      readonly instanceConfigId: string;
      readonly home: string;
      readonly sessionId: string;
      readonly sourceCwd: string;
    }) {
      yield* validateCaller();
      const { instanceConfigId, ...history } = input;
      const connection = yield* options.connect;
      yield* connection
        .request("antigravity.history.verify", { instanceId: instanceConfigId, ...history })
        .pipe(
          Effect.mapError((cause) =>
            importRefusal(
              antigravityHistoryMessage(cause, "Could not replay this Antigravity conversation."),
            ),
          ),
        );
    },
  );

  /** ACP attaches its native execution identity; Core admits the same Session binding contract. */
  const importAcp = Effect.fn("AgentRuntimeApplication.importAcp")(function* (input: {
    readonly instanceId: string;
    readonly projectId: string | null;
    readonly sessionId: string;
    readonly requestId: string;
    readonly acceptedAt: number;
    readonly cwd: string;
  }): Effect.fn.Return<AcpConversationImportResult, unknown> {
    yield* validateCaller();
    if (
      !validId(input.requestId) ||
      input.sessionId.length === 0 ||
      input.sessionId.length > 1024 ||
      !Number.isSafeInteger(input.acceptedAt) ||
      input.acceptedAt < 0
    )
      return yield* failure("import", "Conversation import identity is invalid");
    const connection = yield* options.connect;
    const prepared = yield* connection.request("acp.sessions.prepareImport", {
      instanceId: input.instanceId,
      cwd: input.cwd,
      sessionId: input.sessionId,
    });
    const existing = yield* host(
      core.workspace.read({
        kind: "agent_runtime_session_binding_by_execution",
        runtime_id: connection.identity.runtimeId,
        runtime_thread_id: prepared.threadId,
      }),
    );
    if (existing.value.kind !== "agent_runtime_session_binding")
      return yield* failure("import", "Session execution metadata is unavailable");
    if (existing.value.binding && prepared.imported) {
      yield* authorizeSession(existing.value.binding.session_id);
      return {
        sessionId: existing.value.binding.session_id,
        threadId: prepared.threadId,
        projectId: existing.value.binding.project_id ?? null,
      };
    }
    const sessionId = existing.value.binding?.session_id ?? input.requestId;
    const identity = {
      instanceId: input.instanceId,
      sourceFingerprint: prepared.sourceFingerprint,
      nativeSessionId: input.sessionId,
      cwd: prepared.cwd,
    };
    const binding = existing.value.binding ?? {
      session_id: sessionId,
      project_id: input.projectId,
      runtime_id: connection.identity.runtimeId,
      runtime_thread_id: prepared.threadId,
      launch_request_id: `nodex:acp-import:${input.requestId}`,
    };
    const previous = yield* lookupDestinationBinding(sessionId);
    if (previous && !matchesBinding(previous, binding))
      return yield* failure(
        "import",
        "This import request already belongs to another conversation",
      );
    const providers = automaticModelCatalog(
      yield* projectCatalog(yield* connection.request("providers.read", {})),
    );
    const provider = providers.find(
      (entry) => entry.instanceId === input.instanceId && entry.enabled,
    );
    const model = provider && catalogDefault(provider)?.slug;
    if (!provider || !model)
      return yield* importRefusal(
        "This Agent has no available model. Check Agent settings, then try again.",
      );
    const scope = yield* lifecycle.runExclusive(
      binding.project_id ?? null,
      Effect.gen(function* () {
        const project = yield* projectScope(binding.project_id ?? null, true, false);
        if (previous) {
          yield* authorizeSession(sessionId);
          return { ...project, workspaceRoot: project.workspaceRoot || prepared.cwd };
        }
        yield* bindExecution({
          binding,
          operation: {
            operationId: createStableOperationId("agent-runtime.import-acp", input.acceptedAt, {
              ...identity,
              sessionId,
            }),
            intent: {
              kind: "create_agent_runtime_session",
              ...binding,
              title: prepared.title.trim() || "Imported conversation",
              agent_selection: agentRuntimeWorkSelection({ instanceId: input.instanceId, model }),
              initial_page_ids: [],
            },
          },
        });
        return { ...project, workspaceRoot: project.workspaceRoot || prepared.cwd };
      }),
    );
    yield* upsertProject(connection, scope);
    yield* connection.request("acp.sessions.import", {
      instanceId: input.instanceId,
      sourceFingerprint: prepared.sourceFingerprint,
      cwd: prepared.cwd,
      commandId: commandId("import-acp", { ...identity, threadId: prepared.threadId }),
      threadId: prepared.threadId,
      projectId: scope.id,
      title: prepared.title,
      sessionId: input.sessionId,
      model,
      runtimeMode: yield* defaultRuntimeMode,
    });
    return { sessionId, threadId: prepared.threadId, projectId: binding.project_id ?? null };
  });

  /** A lost success reply can be recovered after the source or its account is removed. */
  const completedNativeImport = Effect.fn("AgentRuntimeApplication.completedNativeImport")(
    function* (input: NativeImportRequest) {
      yield* validateCaller();
      const sessionId = input.adoption?.sessionId ?? input.requestId;
      const previous = yield* lookupDestinationBinding(sessionId);
      if (!previous) return null;
      yield* authorizeSession(sessionId);
      const connection = yield* options.connect;
      const expected = nativeImportBinding(input, connection.identity.runtimeId);
      if (!matchesBinding(previous, expected))
        return yield* failure(
          "import",
          "This import request already belongs to another conversation",
        );
      const thread = yield* connection.request("thread.read", {
        threadId: expected.runtime_thread_id,
      });
      if (!thread || thread.historyOrigin !== "native_import" || thread.executionHandoff)
        return null;
      const receipt = yield* connection.request("command.receipt", {
        commandId: commandId("import-native", nativeImportIdentity(input)),
        threadId: expected.runtime_thread_id,
      });
      if (receipt?.status !== "accepted") return null;
      const target = yield* targetInfo(
        connection,
        {
          sessionId,
          threadId: expected.runtime_thread_id,
        },
        true,
      );
      return {
        sessionId,
        threadId: target.threadId,
        projectId: target.binding.project_id ?? null,
      };
    },
  );

  /** Copies visible history into an independent Session without starting a model Run. */
  const importNative = Effect.fn("AgentRuntimeApplication.importNative")(function* (
    input: NativeImportRequest & {
      readonly title: string;
      readonly model: string | null;
      readonly sourceCwd?: string;
      readonly sourceUpdatedAt?: number;
    },
    onBindingAttempt: () => void = () => {},
  ) {
    if (
      !validId(input.requestId) ||
      !isNativeCodexThreadId(input.nativeSessionId) ||
      !Number.isSafeInteger(input.acceptedAt) ||
      input.acceptedAt < 0 ||
      !input.title.trim() ||
      !input.cwd.trim()
    )
      return yield* failure("import", "Import identity, title and working directory are required");
    const connection = yield* options.connect;
    const sessionId = input.adoption?.sessionId ?? input.requestId;
    // The request fingerprints the source and folder. Core records its destination in the binding.
    const importIdentity = nativeImportIdentity(input);
    const binding = nativeImportBinding(input, connection.identity.runtimeId);
    const threadId = binding.runtime_thread_id;
    yield* validateCaller();
    const previous = yield* lookupDestinationBinding(sessionId);
    if (previous && !matchesBinding(previous, binding))
      return yield* failure(
        "import",
        "This import request already belongs to another conversation",
      );
    if (!options.nativeImportSourceHome)
      return yield* importRefusal("Conversation import is unavailable in this Profile.");
    const sourceHome = yield* options.nativeImportSourceHome(connection, input);
    if (sourceHome !== input.expectedHome)
      return yield* importRefusal(
        "This conversation comes from a different history folder than Nodex now uses. Refresh and try again.",
      );
    const providerId = nativeImportProviderId(input);
    const providers = yield* projectCatalog(
      yield* connection.request("providers.read", { instanceIds: [providerId] }),
    );
    // The copy continues in the source's own profile, so it must read this kind of history.
    const provider = providers.find(
      (entry) =>
        entry.instanceId === providerId &&
        entry.enabled &&
        agentDefinition(entry.driver).capabilities.nativeHistory === input.backendKind,
    );
    // A replayed Antigravity history carries no folder or times, so the copy takes the listed ones.
    const source =
      input.backendKind !== antigravityAgent.capabilities.nativeHistory
        ? { backendKind: input.backendKind }
        : input.sourceCwd && isAbsolute(input.sourceCwd)
          ? {
              backendKind: input.backendKind,
              sourceCwd: input.sourceCwd,
              ...(input.sourceUpdatedAt && input.sourceUpdatedAt > 0
                ? { sourceUpdatedAt: input.sourceUpdatedAt }
                : {}),
            }
          : null;
    if (!source)
      return yield* importRefusal(
        "This Antigravity conversation is no longer available to copy. Refresh and try again.",
      );
    // Adoption keeps the existing chat's choice so Run admission can enforce its policy.
    const sourceModel = provider?.models.find(
      (entry) => entry.slug === input.model && (input.adoption || modelIsOn(entry)),
    );
    const model = sourceModel?.slug ?? (provider && catalogDefault(provider)?.slug);
    // A profile not yet signed in offers no models; say what unblocks the copy.
    if (provider && !model && provider.auth.status !== "authenticated")
      return yield* importRefusal(
        `Sign in to ${provider.displayName ?? "this Agent"} in Settings > Agents, then try again.`,
      );
    if (!provider || !model)
      return yield* importRefusal(
        provider?.models.length
          ? "Turn on a model for this Agent in Settings > Agents, then try again."
          : "This Agent has no available model. Check Agent settings, then try again.",
      );
    const scope = yield* lifecycle.runExclusive(
      input.projectId,
      Effect.gen(function* () {
        const project = yield* projectScope(input.projectId, true, false).pipe(
          Effect.catch((cause) => {
            if (
              Schema.is(AgentRuntimeApplicationError)(cause) &&
              cause.operation === "project" &&
              cause.cause === undefined
            )
              return Effect.fail(importRefusal(cause.message));
            if (
              cause.cause instanceof CoreModuleResponseError &&
              cause.cause.coreError.code === "not_found"
            )
              return Effect.fail(importRefusal(cause.cause.coreError.message));
            return Effect.fail(cause);
          }),
        );
        const scope = { ...project, workspaceRoot: project.workspaceRoot || input.cwd };
        if (previous) {
          yield* authorizeSession(sessionId);
          return scope;
        }
        if (input.adoption) return scope;
        onBindingAttempt();
        yield* bindExecution({
          binding,
          operation: {
            operationId: createStableOperationId(
              "agent-runtime.import-native",
              input.acceptedAt,
              importIdentity,
            ),
            intent: {
              kind: "create_agent_runtime_session",
              ...binding,
              title: input.title.trim(),
              agent_selection: agentRuntimeWorkSelection({
                instanceId: provider.instanceId,
                model,
              }),
              initial_page_ids: [],
              ...(input.pendingHistoricalRunId && {
                pending_historical_run_id: input.pendingHistoricalRunId,
              }),
            },
          },
        });
        return scope;
      }),
    );
    yield* upsertProject(connection, scope);
    yield* connection
      .request("thread.import-native", {
        commandId: commandId("import-native", importIdentity),
        threadId,
        projectId: scope.id,
        title: input.title.trim(),
        ...source,
        sourceHome: sourceHome,
        sourceNativeThreadId: input.nativeSessionId,
        modelSelection: { instanceId: provider.instanceId, model },
        cwd: input.cwd,
        runtimeMode: yield* defaultRuntimeMode,
        ...(input.adoption ? { interactionMode: input.adoption.interactionMode } : {}),
      })
      .pipe(
        Effect.mapError((cause) => {
          if (!Schema.is(AgentRuntimeProcessError)(cause)) return cause;
          if (cause.engineTag === "AntigravityHistoryError")
            return failure("import", cause.message, cause);
          if (
            cause.engineTag === "NativeImportSourceBusyError" &&
            cause.engineReason === "active_source_busy"
          )
            return new AgentRuntimeApplicationError({
              operation: "adopt-native",
              message: "Native source is still running; continue after it finishes",
              adoptionReason: "active_source_busy",
              cause,
            });
          return cause;
        }),
      );
    if (input.adoption && !previous) {
      const adoption = input.adoption;
      onBindingAttempt();
      yield* bindExecution({
        binding,
        operation: {
          operationId: createStableOperationId(
            "agent-runtime.adopt-native",
            input.acceptedAt,
            importIdentity,
          ),
          intent: {
            kind: "adopt_native_session_execution",
            ...binding,
            expected_native_thread_id: adoption.expectedNativeThreadId,
            expected_native_host_id: adoption.expectedNativeHostId,
          },
        },
      });
    }
    yield* targetInfo(connection, { sessionId, threadId }, true);
    return { sessionId, threadId, projectId: input.projectId };
  });

  // Whoever misses one still sees the import when it next reads from the Runtime.
  const importedConversations = yield* PubSub.sliding<string>(256);
  /** One request lane covers the no-binding proof, source validation and admission. */
  const submitNativeImport = Effect.fn("AgentRuntimeApplication.submitNativeImport")(function* (
    input: NativeConversationImportInput,
    prepare: Effect.Effect<
      {
        readonly title: string;
        readonly model: string | null;
        readonly cwd?: string;
        readonly updatedAt?: number;
      },
      unknown
    >,
    resolveProject: Effect.Effect<string | null, unknown>,
    pendingHistoricalRunId?: string,
  ): Effect.fn.Return<NativeConversationImportOutcome, unknown> {
    yield* validateCaller();
    const previous = yield* lookupDestinationBinding(input.requestId);
    const completed = previous
      ? yield* completedNativeImport({ ...input, projectId: previous.project_id ?? null })
      : null;
    if (completed) return { kind: "imported", ...completed };
    let bindingAttempted = false;
    return yield* Effect.gen(function* () {
      const source = yield* prepare;
      const projectId = previous ? (previous.project_id ?? null) : yield* resolveProject;
      const result = yield* importNative(
        {
          ...input,
          projectId,
          pendingHistoricalRunId,
          title: source.title,
          model: source.model,
          ...(source.cwd === undefined ? {} : { sourceCwd: source.cwd }),
          ...(source.updatedAt === undefined ? {} : { sourceUpdatedAt: source.updatedAt }),
        },
        () => {
          bindingAttempted = true;
        },
      );
      return { kind: "imported" as const, ...result };
    }).pipe(
      Effect.catch((cause) =>
        Effect.gen(function* () {
          if (
            previous ||
            bindingAttempted ||
            !Schema.is(AgentRuntimeApplicationError)(cause) ||
            !cause.admissionRejected
          )
            return yield* Effect.fail(cause);
          // Recheck inside the same lane; a binding from any competing product operation wins.
          if (yield* lookupDestinationBinding(input.requestId)) return yield* Effect.fail(cause);
          return { kind: "not_admitted" as const, message: cause.message };
        }),
      ),
    );
  });

  /** Retains product identity while a settled local Native source becomes Runtime-owned. */
  const adoptNativeSession = Effect.fn("AgentRuntimeApplication.adoptNativeSession")(function* (
    input: NativeAdoptionInput,
  ) {
    if (
      !validId(input.sessionId) ||
      !validId(input.requestId) ||
      !validId(input.expectedNativeThreadId) ||
      input.expectedNativeHostId !== "local"
    )
      return yield* failure("adopt-native", "Choose an existing local Native Session");
    const probe: NativeImportRequest = {
      backendKind: "codex",
      requestId: input.requestId,
      acceptedAt: input.acceptedAt,
      nativeSessionId: input.expectedNativeThreadId,
      expectedHome: "",
      projectId: null,
      cwd: "",
      adoption: input,
    };
    const completed = yield* completedNativeImport(probe);
    if (completed) return completed;
    yield* authorizeSession(input.sessionId);
    const session = yield* workspace.getProjectSession(input.sessionId);
    const source = session?.thread;
    if (
      !session ||
      session.archived ||
      session.executionRef ||
      !source ||
      source.backendBinding.driver !== "codex" ||
      source.threadId !== input.expectedNativeThreadId ||
      source.executionHostId !== input.expectedNativeHostId ||
      source.parentThreadId
    )
      return yield* failure("adopt-native", "Native Session binding changed before adoption");
    if (source.statusType === "active")
      return yield* new AgentRuntimeApplicationError({
        operation: "adopt-native",
        message: "Native source is still running; continue after it finishes",
        adoptionReason: "active_source_busy",
      });
    if (!source.cwd || !options.nativeImportSourceHome)
      return yield* failure("adopt-native", "Native source history is unavailable");
    const connection = yield* options.connect;
    const requested = { ...probe, projectId: session.projectId, cwd: source.cwd };
    const home = yield* options.nativeImportSourceHome(connection, requested);
    return yield* importNative({
      ...requested,
      expectedHome: home,
      title: session.displayTitle,
      model: input.model ?? null,
    });
  });

  const sideChatSource = Effect.fn("AgentRuntimeApplication.sideChatSource")(function* (
    connection: AgentRuntimeApplicationConnection,
    input: import("../../shared/agent-runtime-api").AgentRuntimeSideChatCreateInput,
  ) {
    if (yield* lookupDestinationBinding(input.source.sessionId))
      return yield* targetInfo(connection, input.source, true);
    yield* authorizeSession(input.source.sessionId);
    const session = yield* workspace.getProjectSession(input.source.sessionId);
    const native = session?.thread;
    if (
      !session ||
      session.archived ||
      !native ||
      native.parentThreadId ||
      native.executionHostId !== "local" ||
      (input.source.threadId !== undefined && input.source.threadId !== native.threadId) ||
      (native.backendBinding.driver !== "codex" &&
        native.backendBinding.driver !== "claudeAgent") ||
      !native.cwd ||
      !options.nativeImportSourceHome
    )
      return yield* failure(
        "create-side-chat",
        "Choose an active local conversation with readable history",
      );
    const kind = agentDefinition(native.backendBinding.driver).capabilities.nativeHistory;
    // Antigravity history is copied by replaying a listed conversation, never from a live one.
    if (!kind || kind === antigravityAgent.capabilities.nativeHistory)
      return yield* failure("create-side-chat", "The source Agent history is unavailable");
    const codexSettings = kind === "codex" ? options.nativeCodexSettings?.(native.threadId) : null;
    const providerId = native.backendBinding.instanceId;
    const backend =
      kind === "claude" ? yield* workspace.readThreadBackendSession(native.threadId) : null;
    if (
      kind === "claude" &&
      (!backend ||
        backend.threadId !== native.threadId ||
        backend.backendBinding.instanceId !== providerId ||
        !validId(backend.backendSessionId))
    )
      return yield* failure("create-side-chat", "The source Agent history is unavailable");
    const selection = backend ? nativeSelectionFromState(backend.nativeState) : null;
    const providers = yield* projectCatalog(yield* connection.request("providers.read", {}));
    const provider = providers.find(
      (provider) =>
        provider.instanceId === providerId && provider.enabled && !provider.checkPending,
    );
    const model =
      provider?.models.find(
        (model) =>
          model.slug ===
          (selection?.model ?? codexSettings?.model ?? native.executionProfile?.modelId),
      ) ??
      (provider && catalogDefault(provider));
    if (!provider || !model)
      return yield* failure("create-side-chat", "The source Agent has no available model");
    const sourceHome = yield* options.nativeImportSourceHome(
      connection,
      kind === "claude"
        ? { backendKind: kind, instanceConfigId: providerId }
        : { backendKind: kind },
    );
    if (backend?.nativeHome && backend.nativeHome !== sourceHome)
      return yield* failure("create-side-chat", "The source Agent profile changed");
    const modelOptions = applyAgentRuntimeOptionIntent(
      model.capabilities?.optionDescriptors ?? [],
      selection
        ? [
            ...(selection.fast === undefined ? [] : [{ id: "fastMode", value: selection.fast }]),
            ...(selection.thinking === undefined
              ? []
              : [{ id: "thinking", value: selection.thinking }]),
            ...(selection.context === undefined
              ? []
              : [{ id: "contextWindow", value: selection.context }]),
          ]
        : undefined,
      {
        reasoningEffort:
          selection?.effort ??
          (codexSettings
            ? codexSettings.reasoningEffort
            : native.executionProfile?.reasoningEffort) ??
          undefined,
        ...(selection
          ? {}
          : {
              serviceTier: codexSettings
                ? codexSettings.serviceTier
                : native.executionProfile?.serviceTier,
            }),
      },
    );
    const interactionMode =
      codexSettings?.collaborationMode?.mode ?? backend?.nativeState?.preferences?.interaction_mode;
    const scope = yield* projectScope(session.projectId, true, false);
    yield* upsertProject(connection, scope);
    const threadId = agentExecutionThreadId(
      hash({
        nativeSideChatCapture: input.requestId,
        sessionId: input.sessionId,
        sourceThreadId: native.threadId,
        providerId,
      }),
    );
    yield* connection.request("thread.import-native", {
      commandId: commandId("side-chat-native-capture", { requestId: input.requestId, threadId }),
      threadId,
      projectId: scope.id,
      title: "Side chat context",
      backendKind: kind,
      sourceHome,
      sourceNativeThreadId: backend?.backendSessionId ?? native.threadId,
      modelSelection: {
        instanceId: provider.instanceId,
        model: model.slug,
        ...(modelOptions.length ? { options: modelOptions } : {}),
      },
      cwd: native.cwd,
      runtimeMode: yield* defaultRuntimeMode,
      ...(interactionMode ? { interactionMode } : {}),
      sideChatCapture: true,
    });
    const thread = yield* connection.request("thread.read", { threadId });
    if (!thread || thread.executionHandoff)
      return yield* failure("create-side-chat", "The source context is unavailable");
    return {
      binding: { project_id: session.projectId },
      threadId,
      thread,
      nativeCapture: true as const,
    };
  });

  const fork = Effect.fn("AgentRuntimeApplication.fork")(function* (
    input: import("../../shared/agent-runtime-api").AgentRuntimeForkInput & {
      readonly sideChat?: true;
      /** Core already admitted the destination and its Inbox decision. */
      readonly inbox?: { readonly newWorktree: boolean | null };
    },
  ) {
    if (
      !validId(input.sessionId) ||
      !validId(input.requestId) ||
      !Number.isSafeInteger(input.acceptedAt) ||
      input.acceptedAt < 0 ||
      (input.sourceRunId !== undefined && !validId(input.sourceRunId)) ||
      !validId(input.source.sessionId) ||
      (input.source.threadId !== undefined && !validId(input.source.threadId)) ||
      input.sessionId === input.source.sessionId
    )
      return yield* failure(
        "fork",
        "A distinct destination Session and stable fork identity are required",
      );
    const connection = yield* options.connect;
    const threadId = agentExecutionThreadId(
      hash({
        forkRequestId: input.requestId,
        sessionId: input.sessionId,
      }),
    );
    const result = (
      projectId: string | null,
      relocation: AgentRuntimeForkResult["relocation"],
    ): AgentRuntimeForkResult => ({
      sourceSessionId: input.source.sessionId,
      sessionId: input.sessionId,
      threadId,
      projectId,
      relocation,
    });
    const worktreeCommandId = commandId("fork-workspace", { requestId: input.requestId });
    const sameDirectoryCommandId = commandId("fork-same-directory", { requestId: input.requestId });
    const previous = yield* lookupDestinationBinding(input.sessionId);
    const replayBinding = input.sideChat ? previous : null;
    if (replayBinding) {
      if (
        replayBinding.launch_request_id !== input.requestId ||
        replayBinding.runtime_id !== connection.identity.runtimeId ||
        replayBinding.runtime_thread_id !== threadId ||
        replayBinding.side_chat_source_session_id !== input.source.sessionId
      )
        return yield* failure(
          "create-side-chat",
          "This Session belongs to another creation request",
        );
      const replay = yield* connection.request("thread.read", {
        threadId: replayBinding.runtime_thread_id,
      });
      if (replay && !replay.deletedAt) return result(replayBinding.project_id ?? null, null);
    }
    const destination = input.inbox ? yield* workspace.getProjectSession(input.sessionId) : null;
    const existing = yield* connection.request("thread.read", { threadId });
    if (input.inbox) {
      if (!destination || destination.archived)
        return yield* forkRefusal("The destination chat is no longer available");
      if (
        (previous &&
          (previous.launch_request_id !== input.requestId ||
            previous.runtime_id !== connection.identity.runtimeId ||
            previous.runtime_thread_id !== threadId)) ||
        (existing && (!previous || existing.forkedFrom?.type !== "run" || existing.deletedAt))
      )
        return yield* forkRefusal("The destination chat belongs to another execution");
      if (existing) {
        // The fork already committed. Reuse its recorded workspace decision even if the
        // source has moved, been deleted, or gained a Git repository since then.
        const worktree =
          input.inbox.newWorktree !== false
            ? yield* connection.request("command.receipt", {
                threadId,
                commandId: worktreeCommandId,
              })
            : null;
        const sameDirectory =
          input.inbox.newWorktree === null && !worktree
            ? yield* connection.request("command.receipt", {
                threadId,
                commandId: sameDirectoryCommandId,
              })
            : null;
        if (worktree?.status === "accepted" && existing.worktreePath && options.reconcileWorkspace)
          yield* options.reconcileWorkspace({ cwd: existing.worktreePath, threadId });
        if (
          input.inbox.newWorktree === false ||
          worktree?.status === "accepted" ||
          sameDirectory?.status === "accepted"
        ) {
          // Presentation metadata must not make a committed Inbox fork depend on a live source.
          const sourceThreadId = agentRuntimeForkSource(existing);
          const source =
            worktree?.status === "accepted" && sourceThreadId
              ? yield* connection
                  .request("thread.read", { threadId: sourceThreadId })
                  .pipe(Effect.orElseSucceed(() => null))
              : null;
          return result(
            destination.projectId,
            forkRelocation(
              source?.executionLocation?.cwd ?? source?.worktreePath ?? null,
              existing.executionLocation,
            ),
          );
        }
      }
      const sourceSession = yield* workspace.getProjectSession(input.source.sessionId);
      if (!sourceSession) return yield* forkRefusal("The source chat no longer exists");
      if (sourceSession.archived) return yield* forkRefusal("The source chat is archived");
      if (sourceSession.decisionRun || !sourceSession.executionRef)
        return yield* forkRefusal(
          // A chat on another execution host keeps its own owner; this Runtime cannot fork it.
          sourceSession.thread && sourceSession.thread.executionHostId !== CODEX_APP_LOCAL_HOST_ID
            ? "Chats on another host cannot be forked"
            : "The source chat does not run on Agent Runtime",
        );
      if (sourceSession.executionRef.runtimeId !== connection.identity.runtimeId)
        return yield* forkRefusal("The source chat belongs to another Agent Runtime");
      if (sourceSession.projectId !== destination.projectId)
        return yield* forkRefusal("The source chat moved to another Project");
      const sourceThread = yield* connection.request("thread.read", {
        threadId: sourceSession.executionRef.threadId,
      });
      if (!sourceThread || sourceThread.deletedAt)
        return yield* forkRefusal("The source chat's execution is no longer available");
    }
    yield* assertWritableChat(input.source.sessionId, "fork");
    const source = input.sideChat
      ? yield* sideChatSource(connection, input)
      : yield* targetInfo(connection, input.source, true);
    const provenance = yield* CoreApplicationAgent;
    if (
      input.modeLimit &&
      RUNTIME_MODE_RANK[source.thread.runtimeMode] > RUNTIME_MODE_RANK[input.modeLimit.runtimeMode]
    )
      return yield* failure("fork", "runtime_mode_escalation_denied");
    if (input.modeLimit?.interactionMode === "plan" && source.thread.interactionMode !== "plan")
      return yield* failure("fork", "interaction_mode_escalation_denied");

    const projectId = source.binding.project_id ?? null;
    const sourceTitle = destination
      ? null
      : yield* host(readSession(input.source.sessionId, projectId)).pipe(
          Effect.map((read) =>
            read.value.kind === "session" ? read.value.session.display_title : null,
          ),
          Effect.orElseSucceed(() => null),
        );
    const title =
      destination?.displayTitle ??
      (input.sideChat ? SIDE_CHAT_DEFAULT_TITLE : forkTitle(sourceTitle));
    const binding = {
      session_id: input.sessionId,
      project_id: projectId,
      runtime_id: connection.identity.runtimeId,
      runtime_thread_id: threadId,
      launch_request_id: input.requestId,
      ...(input.sideChat ? { side_chat_source_session_id: input.source.sessionId } : {}),
    };
    yield* validateCaller();
    if (
      previous &&
      (!matchesBinding(previous, binding) ||
        (previous.side_chat_source_session_id ?? null) !==
          (binding.side_chat_source_session_id ?? null))
    )
      return yield* failure("fork", "Session is already bound to another fork request");
    const sourceRunId = existing
      ? null
      : input.sideChat
        ? undefined
        : yield* connection.request("thread.fork-source", {
            threadId: source.threadId,
            ...(input.sourceRunId === undefined ? {} : { runId: input.sourceRunId }),
          });
    if (!existing && !input.sideChat && sourceRunId === null)
      return yield* forkRefusal("The source chat has no finished Run to fork from");
    const inheritedDirectory = input.inbox
      ? (existing?.executionLocation?.cwd ?? existing?.worktreePath)
      : null;
    const sourceDirectory =
      inheritedDirectory ??
      source.thread.executionLocation?.cwd ??
      source.thread.worktreePath ??
      (input.inbox ? (yield* projectScope(projectId, true, false)).workspaceRoot : null);
    let createWorktree = input.environment === "worktree";
    if (input.inbox && input.inbox.newWorktree !== false) {
      const folder = sourceDirectory
        ? yield* Effect.promise(() => probeWorkspaceFolder(sourceDirectory))
        : null;
      if (input.inbox.newWorktree === true && !folder?.repository)
        return yield* forkRefusal("The source chat's execution directory is not a Git repository");
      createWorktree = Boolean(folder?.repository);
    }
    if (createWorktree && !options.prepareWorkspace)
      return yield* forkRefusal("Worktree preparation is unavailable");
    // The product Session is admitted before any Thread or worktree exists, and the fork owns
    // its root Thread until the Thread does.
    const scope = yield* creatingRootThread(
      input.sessionId,
      Effect.gen(function* () {
        const scope = yield* lifecycle.runExclusive(
          projectId,
          Effect.gen(function* () {
            const scope = yield* projectScope(projectId, true, false);
            if (previous) return scope;
            yield* bindExecution({
              binding,
              operation: {
                operationId: createStableOperationId("agent-runtime.fork", input.acceptedAt, {
                  requestId: input.requestId,
                }),
                intent: {
                  kind: "create_agent_runtime_session",
                  ...binding,
                  title,
                  initial_page_ids: [],
                  agent_selection: agentRuntimeWorkSelection(source.thread.modelSelection),
                },
              },
            });
            return scope;
          }),
        );
        if (!existing && (input.sideChat || sourceRunId !== null))
          yield* dispatch(
            connection,
            {
              type: "thread.fork",
              commandId: commandId("fork-thread", {
                requestId: input.requestId,
                sessionId: input.sessionId,
              }),
              sourceThreadId: source.threadId,
              targetThreadId: threadId,
              sourcePoint:
                sourceRunId == null
                  ? { type: "latest_stable" }
                  : { type: "run", runId: sourceRunId },
              ...(input.sideChat ? { sideChat: true } : {}),
              rootPolicy: "independent_root",
              title,
              createdBy: provenance ? "agent" : "user",
              creationSource: provenance ? "mcp" : "web",
            },
            input.modeLimit,
          );
        return scope;
      }),
    );
    // A worktree fork still sharing its source directory never finished relocating, including
    // a retry after the process stopped between the fork and the location update.
    const forked = existing ?? (yield* connection.request("thread.read", { threadId }));
    const cwd = sourceDirectory ?? scope.workspaceRoot;
    if (
      createWorktree &&
      options.prepareWorkspace &&
      (input.inbox || (forked?.worktreePath ?? cwd) === cwd)
    ) {
      const prepare = options.prepareWorkspace;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const lease = yield* prepare({
            projectId,
            targetId: input.sessionId,
            title,
            prompt: title,
            sourceCwd: cwd,
            ...(input.inbox ? { projectlessWorktreeScope: scope.id } : {}),
            sourceRoots: scope.sourceRoots,
            runInTarget: "newWorktree",
            localEnvironmentConfigPath: input.runInEnvironmentPath ?? null,
            operationId: createStableOperationId("agent-runtime.fork-workspace", input.acceptedAt, {
              requestId: input.requestId,
            }),
          });
          // A lost metadata reply may already have transferred ownership to the Thread.
          if (input.inbox) yield* lease.retain;
          yield* dispatch(connection, {
            type: "thread.metadata.update",
            commandId: worktreeCommandId,
            threadId,
            worktreePath: lease.location.cwd,
            executionLocation: localExecutionLocation(projectId, lease.location),
            branch: null,
          });
          yield* lease.attach(threadId);
        }),
      );
    }
    if (input.inbox?.newWorktree === null && !createWorktree)
      yield* dispatch(connection, {
        type: "thread.metadata.update",
        commandId: sameDirectoryCommandId,
        threadId,
      });
    if ("nativeCapture" in source)
      yield* dispatch(connection, {
        type: "thread.delete",
        threadId: source.threadId,
        commandId: commandId("side-chat-capture-release", {
          requestId: input.requestId,
          threadId: source.threadId,
        }),
      });
    const { thread } = yield* targetInfo(
      connection,
      { sessionId: input.sessionId, threadId },
      true,
    );
    return result(projectId, createWorktree ? forkRelocation(cwd, thread.executionLocation) : null);
  });

  /**
   * Brings a fork's newest finished Run back into the chat it was forked from. That chat's next
   * message carries the fork's work since it branched; nothing runs until a person sends it.
   */
  const mergeBack = Effect.fn("AgentRuntimeApplication.mergeBack")(function* (
    input: import("../../shared/agent-runtime-api").AgentRuntimeMergeBackInput,
  ) {
    if (!validId(input.requestId)) return yield* failure("merge", "Request identity is required");
    yield* assertWritableChat(input.sessionId, "merge");
    const connection = yield* options.connect;
    const fork = yield* targetInfo(connection, input, true);
    const sourceThreadId = agentRuntimeForkSource(fork.thread);
    if (sourceThreadId === null) return yield* failure("merge", "This chat is not a fork");
    const source = yield* connection.request("thread.read", { threadId: sourceThreadId });
    const owner = source
      ? yield* host(
          core.workspace.read({
            kind: "agent_runtime_session_binding_by_execution",
            runtime_id: connection.identity.runtimeId,
            runtime_thread_id: source.lineage.rootThreadId,
          }),
        )
      : null;
    const binding =
      owner?.value.kind === "agent_runtime_session_binding" ? owner.value.binding : null;
    if (!source || source.deletedAt !== null || !binding)
      return yield* failure("merge", "The chat this fork came from is no longer available");
    yield* assertWritableChat(binding.session_id, "merge");
    const target = yield* targetInfo(
      connection,
      { sessionId: binding.session_id, threadId: source.id },
      true,
    );
    // The merged work joins the next message, which must start its own Run.
    if (target.thread.activeRunId !== null)
      return yield* failure(
        "merge",
        "Wait for the reply in the chat this fork came from to finish, then merge.",
      );
    const control = yield* connection.request("thread.control", { threadId: fork.threadId });
    const run = agentRuntimeMergeableRun(control.projection.runs);
    if (!run) return yield* failure("merge", "Finish a reply in this fork before merging it back.");
    const agent = (yield* CoreApplicationAgent) !== null;
    yield* dispatch(connection, {
      type: "thread.merge_back",
      commandId: commandId("merge-back", { threadId: fork.threadId, requestId: input.requestId }),
      sourceThreadId: fork.threadId,
      targetThreadId: source.id,
      sourcePoint: { type: "run", runId: run.id },
      createdBy: agent ? "agent" : "user",
      creationSource: agent ? "mcp" : "web",
    });
    return {
      sessionId: binding.session_id,
      projectId: binding.project_id ?? null,
      threadId: source.id,
    } satisfies AgentRuntimeLaunchResult;
  });

  /**
   * Ends a chat's context after its latest finished Run. Its next message starts every Agent's
   * conversation fresh, while the transcript, workspace and Session stay as they are.
   */
  const clearContext = Effect.fn("AgentRuntimeApplication.clearContext")(function* (
    input: import("../../shared/agent-runtime-api").AgentRuntimeClearContextInput,
  ) {
    if (!validId(input.requestId))
      return yield* failure("clear-context", "Request identity is required");
    yield* assertWritableChat(input.sessionId, "clear-context");
    const connection = yield* options.connect;
    const loaded = yield* targetInfo(connection, input, true);
    const control = yield* connection.request("thread.control", { threadId: loaded.threadId });
    const refusal = agentRuntimeContextClearRefusalMessage(control.projection);
    if (refusal)
      return yield* new AgentRuntimeApplicationError({
        operation: "clear-context",
        message: refusal.defaultMessage,
        displayMessageId: refusal.id,
      });
    yield* dispatch(connection, {
      type: "thread.clear_context",
      commandId: commandId("clear-context", {
        threadId: loaded.threadId,
        requestId: input.requestId,
      }),
      threadId: loaded.threadId,
    });
    return { cleared: true } as const;
  });

  const promoteSideChat = Effect.fn("AgentRuntimeApplication.promoteSideChat")(function* (
    input: import("../../shared/agent-runtime-api").AgentRuntimeSideChatPromoteInput,
  ) {
    const operation = "promote-side-chat";
    if (!validId(input.sessionId) || !validId(input.requestId))
      return yield* failure(operation, "Session and request identities are required");
    yield* validateCaller();
    const result = yield* host(
      core.workspace.read({
        kind: "agent_runtime_session_binding",
        session_id: input.sessionId,
      }),
    ).pipe(Effect.mapError((cause) => failure(operation, "This chat is unavailable", cause)));
    if (result.value.kind !== "agent_runtime_session_binding")
      return yield* failure(operation, "This chat is unavailable");
    yield* assertWritableChat(input.sessionId, operation);
    const binding = result.value.binding;
    if (!binding) return { promoted: false };
    if (!binding.side_chat_source_session_id) {
      const settle = Effect.gen(function* () {
        const connection = yield* options.connect;
        if (binding.runtime_id !== connection.identity.runtimeId) return;
        const thread = yield* connection.request("thread.read", {
          threadId: binding.runtime_thread_id,
        });
        if (thread) yield* settleSideChatPromotion(connection, binding, thread);
      });
      if (options.whileRunning) yield* options.whileRunning(settle);
      else if (!options.runtimeExists || (yield* options.runtimeExists)) yield* settle;
      return { promoted: false };
    }
    const connection = yield* options.connect;
    if (binding.runtime_id !== connection.identity.runtimeId)
      return yield* failure(operation, "This side chat belongs to another Agent Runtime");
    const thread = yield* connection.request("thread.read", {
      threadId: binding.runtime_thread_id,
    });
    if (!thread?.sideChat || thread.deletedAt !== null)
      return yield* failure(operation, "The captured side conversation is unavailable");
    const memberProof = yield* HostInvocation;
    const operationId = createOperationId("agent-runtime.promote-side-chat");
    yield* connection
      .request("command.dispatch", {
        command: {
          type: "thread.promote_side_chat",
          threadId: thread.id,
          commandId: operationId,
        },
        sideChatPromotion: {
          ...input,
          operationId,
          ...(memberProof ? { memberProof } : {}),
        },
      })
      .pipe(
        Effect.mapError((cause) =>
          Schema.is(AgentRuntimeProcessError)(cause) &&
          cause.engineTag === "OrchestratorDispatchError"
            ? failure(operation, cause.message, cause)
            : cause,
        ),
      );
    return { promoted: true };
  });

  /** Core keeps the first admitted request's label independently of provider replies or history. */
  const titleSideChatRequest = Effect.fn("AgentRuntimeApplication.titleSideChatRequest")(
    function* (
      connection: AgentRuntimeApplicationConnection,
      loaded: Pick<Effect.Success<ReturnType<typeof targetInfo>>, "binding" | "threadId">,
      expected: { readonly messageId: string } | { readonly runId: string } | undefined,
      agent: boolean,
    ) {
      if (
        agent ||
        !loaded.binding.side_chat_source_session_id ||
        loaded.threadId !== loaded.binding.runtime_thread_id
      )
        return;
      const accepted = yield* connection.request("thread.opening-request", {
        threadId: loaded.threadId,
      });
      if (!accepted || accepted.role !== "user") return;
      if (expected && "messageId" in expected && accepted.id !== expected.messageId) return;
      if (expected && "runId" in expected && accepted.runId !== expected.runId) return;
      if (accepted.createdBy !== "user") return;
      const title = sideChatRequestTitle(accepted.text);
      if (!title) return;
      // Ordinary Session metadata is bounded; the side-tab receipt keeps the full label.
      const sessionTitle = title
        .slice(0, 2_000)
        .replace(/[\uD800-\uDBFF]$/u, "")
        .trimEnd();
      const projectId = loaded.binding.project_id ?? null;
      yield* asExecutionOwner(
        core.workspace.apply(
          {
            operationId: createOperationId("agent-runtime.side-chat-title"),
            intent: {
              kind: "mutate_session",
              session_id: loaded.binding.session_id,
              intent: {
                kind: "set_fallback_title",
                title: sessionTitle,
                replaces: SIDE_CHAT_DEFAULT_TITLE,
              },
            },
          },
          undefined,
          projectId,
        ),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not persist the accepted side-chat title").pipe(
            Effect.annotateLogs({
              sessionId: loaded.binding.session_id,
              cause,
            }),
          ),
        ),
      );
      // A side chat the person already renamed keeps their title, in Core and in its tab.
      const current = yield* host(readSession(loaded.binding.session_id, projectId)).pipe(
        Effect.map((read) =>
          read.value.kind === "session" ? read.value.session.display_title.trim() : null,
        ),
        Effect.orElseSucceed(() => null),
      );
      if (current !== null && current !== sessionTitle && current !== SIDE_CHAT_DEFAULT_TITLE)
        return;
      return title;
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not name the accepted side-chat request").pipe(
        Effect.annotateLogs({ cause }),
      ),
    ),
  );

  const prepareMessageDispatch = Effect.fn("AgentRuntimeApplication.prepareMessageDispatch")(
    function* (
      input: AgentRuntimeSessionTarget & {
        readonly message: AgentRuntimeMessage;
        readonly intent?: DispatchMessage["deliveryIntent"];
        readonly steerTarget?: DispatchMessage["steerTarget"];
        readonly steerSubmittedAtMs?: number;
        readonly senderThreadId?: string;
        readonly senderRunId?: string | null;
        readonly resources?: MessageResources;
        readonly modeLimit?: AgentDispatchModeLimit;
        readonly messageFingerprint?: string;
        readonly automationExecution?: import("../../shared/agent-runtime-api").AgentRuntimeAutomationExecution;
        readonly presentationTicket?: import("../../shared/schemas/agent-runtime-api").CodexTurnPresentationTicket;
      },
      queueAfterActive = false,
      checkedDecisionInput = false,
    ) {
      if (!checkedDecisionInput) yield* assertWritableChat(input.sessionId, "message");
      const connection = yield* options.connect;
      const loaded = yield* targetInfo(connection, input, true);
      if (
        input.modeLimit &&
        RUNTIME_MODE_RANK[loaded.thread.runtimeMode] >
          RUNTIME_MODE_RANK[input.modeLimit.runtimeMode]
      )
        return yield* failure("message", "runtime_mode_escalation_denied");
      const sourceMessage = input.message;
      yield* assertMessage(sourceMessage, input.resources);
      // A message that continues the chat on another Agent needs a conversation it can hand over.
      const requested = sourceMessage.modelSelection;
      if (requested && requested.instanceId !== loaded.thread.modelSelection.instanceId) {
        const control = yield* connection.request("thread.control", { threadId: loaded.threadId });
        const refusal = agentRuntimeAgentSwitchRefusal(control.projection);
        if (refusal)
          return yield* new AgentRuntimeApplicationError({
            operation: "message",
            message: refusal.defaultMessage,
            displayMessageId: refusal.id,
          });
      }
      const prepared = yield* prepareMessageInput(
        connection,
        sourceMessage,
        loaded.thread.modelSelection,
        loaded.thread.interactionMode,
        hasResourceImages(input.resources),
      );
      if (
        input.modeLimit?.interactionMode === "plan" &&
        (prepared.message.interactionMode ?? loaded.thread.interactionMode) !== "plan"
      )
        return yield* failure("message", "interaction_mode_escalation_denied");
      if (input.intent === "steer" && prepared.hasConfig)
        return yield* failure("message", "Agent configuration requires a new turn.");
      yield* assertMessage(prepared.message, input.resources);
      yield* (
        options.presentation?.admitRuntimeMessage(
          input.presentationTicket,
          { kind: "thread", threadId: loaded.threadId },
          loaded.threadId,
          input.message.messageId,
        ) ?? Effect.void
      );
      const agent = (yield* CoreApplicationAgent) !== null;
      // Only a person's message that starts a Run carries the state they left; a message with app
      // data of its own already speaks for the response it came from.
      const interactive =
        options.interactiveState &&
        !agent &&
        !queueAfterActive &&
        !prepared.hasConfig &&
        (input.intent ?? "auto") === "auto" &&
        loaded.thread.activeRunId === null &&
        !hasAgentAppContext(prepared.message)
          ? yield* options.interactiveState.unsent(loaded.threadId)
          : undefined;
      const outgoing = interactive
        ? appendAgentAppContext(prepared.message, interactive.parts, "Interactive response state")
        : prepared.message;
      return { connection, loaded, prepared, interactive, outgoing, agent };
    },
  );

  const dispatchPreparedMessage = Effect.fn("AgentRuntimeApplication.dispatchPreparedMessage")(
    function* (
      input: Parameters<typeof prepareMessageDispatch>[0],
      preparedDispatch: Effect.Success<ReturnType<typeof prepareMessageDispatch>>,
      { message: outgoing, guarded }: Effect.Success<ReturnType<typeof admitMessage>>,
      queueAfterActive = false,
    ) {
      const { connection, loaded, prepared, interactive, agent } = preparedDispatch;
      yield* recordDelivery(
        input.sessionId,
        outgoing,
        loaded.sessionManaged === undefined ? {} : { sessionManaged: loaded.sessionManaged },
      );
      yield* requireAutomationExecution(input.automationExecution);
      const result = yield* dispatch(
        connection,
        {
          ...messageCommand(
            loaded.threadId,
            outgoing,
            input.intent,
            agent,
            queueAfterActive || prepared.hasConfig,
            input.senderThreadId === undefined
              ? undefined
              : { threadId: input.senderThreadId, runId: input.senderRunId ?? null },
          ),
          ...(guarded ? { guarded } : {}),
          ...(input.steerTarget && input.intent === "steer"
            ? { steerTarget: input.steerTarget, steerSubmittedAtMs: input.steerSubmittedAtMs }
            : {}),
          ...(input.automationExecution === undefined
            ? {}
            : {
                scheduledTaskId: input.automationExecution.automationId,
              }),
        },
        input.modeLimit,
      );
      const sideChatTitle = yield* titleSideChatRequest(
        connection,
        loaded,
        prepared.message,
        agent,
      );
      if (interactive) yield* options.interactiveState!.sent(loaded.threadId, interactive.key);
      return { ...result, ...(sideChatTitle ? { sideChatTitle } : {}) };
    },
  );
  const prewarm = Effect.fn("AgentRuntimeApplication.prewarm")(
    function* (input: AgentRuntimePrewarmInput) {
      if ((yield* effectiveHolds(core, { kind: "session", session_id: input.sessionId })).length)
        return;
      const connection = yield* options.connect;
      // Use the existing binding and require an active Project and Session. A
      // speculative open must never materialize or repair the Runtime Thread.
      const binding = yield* readBinding(connection, input.sessionId, true);
      yield* connection.request("thread.prewarm", {
        threadId: input.threadId ?? binding.runtime_thread_id,
        rootThreadId: binding.runtime_thread_id,
        ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
        ...(input.interactionMode === undefined ? {} : { interactionMode: input.interactionMode }),
      });
    },
    Effect.catchCause((cause) => Effect.logDebug("Session Agent prewarm skipped", { cause })),
  );

  const message = Effect.fn("AgentRuntimeApplication.message")(function* (
    input: Parameters<typeof prepareMessageDispatch>[0],
    queueAfterActive = false,
  ) {
    const prepared = yield* prepareMessageDispatch(input, queueAfterActive);
    const admitted = yield* admitMessage(
      prepared.connection,
      prepared.loaded,
      messageSender({ ...input, agent: prepared.agent || input.senderThreadId !== undefined }),
      prepared.outgoing,
      input.resources,
    );
    return yield* dispatchPreparedMessage(input, prepared, admitted, queueAfterActive);
  });

  /** The same intake preparation as interactive messages, with canonical delivery receipts. */
  const replayMessage = Effect.fn("AgentRuntimeApplication.replayMessage")(function* (
    input: AgentRuntimeSessionTarget & {
      readonly messageId: string;
      readonly fingerprint: string;
      readonly origin?: "host";
      readonly launchId?: string;
    },
  ) {
    yield* authorizeSession(input.sessionId);
    const binding = yield* lookupDestinationBinding(input.sessionId);
    if (!binding) return null;
    if (input.launchId !== undefined && binding.launch_request_id !== input.launchId)
      return yield* new AgentRuntimeApplicationError({
        operation: "launch",
        message: "Session is already bound to another launch request",
        admissionRejected: true,
      });
    const connection = yield* options.connect;
    if (binding.runtime_id !== connection.identity.runtimeId)
      return yield* failure("message-replay", "Session execution is unavailable in this runtime");
    const threadId = input.threadId ?? binding.runtime_thread_id;
    if (threadId !== binding.runtime_thread_id) {
      const thread = yield* connection.request("thread.read", { threadId });
      if (
        !thread ||
        thread.lineage.rootThreadId !== binding.runtime_thread_id ||
        thread.deletedAt !== null
      )
        return yield* failure("message-replay", "Thread does not belong to this Session");
    }
    const result = yield* connection.request("thread.message-replay", {
      threadId,
      messageId: input.messageId,
      commandId: commandId("message", { threadId, messageId: input.messageId }),
      fingerprint: input.fingerprint,
      ...(input.launchId === undefined ? {} : { launch: true as const }),
    });
    if (!result) return null;
    const agent = (yield* CoreApplicationAgent) !== null;
    const sideChatTitle = yield* titleSideChatRequest(
      connection,
      { binding, threadId },
      { messageId: input.messageId },
      agent,
    );
    const receipt: AgentRuntimeSendMessageResult = {
      sessionId: input.sessionId,
      threadId,
      ...result,
      ...(sideChatTitle ? { sideChatTitle } : {}),
    };
    return receipt;
  });

  const resumeMessageLaunch = Effect.fn("AgentRuntimeApplication.resumeMessageLaunch")(
    function* (input: {
      readonly sessionId: string;
      readonly launchId: string;
      readonly messageId: string;
      readonly fingerprint: string;
      readonly modeLimit: import("@nodex/agent-runtime/contracts").AgentDispatchModeLimit;
    }) {
      yield* validateCaller();
      const binding = yield* lookupDestinationBinding(input.sessionId);
      if (!binding || binding.launch_request_id !== input.launchId) return null;
      const replay = yield* replayMessage(input);
      if (replay) return replay;
      const connection = yield* options.connect;
      const intent = yield* connection.request("thread.message-launch", {
        threadId: binding.runtime_thread_id,
        messageId: input.messageId,
        commandId: commandId("message", {
          threadId: binding.runtime_thread_id,
          messageId: input.messageId,
        }),
        fingerprint: input.fingerprint,
      });
      if (!intent) {
        const completed = yield* replayMessage(input);
        if (completed) return completed;
        return yield* failure("launch", "The original message launch intent is unavailable");
      }
      if (intent.sessionId !== input.sessionId || intent.launchId !== input.launchId)
        return yield* failure("launch", "The original message launch intent is unavailable");
      yield* launch({
        sessionId: input.sessionId,
        launchId: input.launchId,
        acceptedAt: intent.acceptedAt,
        projectId: binding.project_id ?? null,
        title: intent.title,
        messageFingerprint: input.fingerprint,
        message: intent.message,
        modelSelection: intent.modelSelection,
        interactionMode: intent.interactionMode,
        runtimeMode: intent.runtimeMode ?? input.modeLimit.runtimeMode,
        modeLimit: input.modeLimit,
      });
      const delivered = yield* replayMessage(input);
      if (!delivered)
        return yield* failure("launch", "Message launch has no accepted delivery receipt");
      return delivered;
    },
  );

  const sendMessage = Effect.fn("AgentRuntimeApplication.sendMessage")(function* (
    input: Parameters<typeof prepareMessageDispatch>[0] & {
      readonly mode: "auto" | "queue" | "steer" | "restart";
      readonly senderThreadId?: string;
      readonly senderRunId?: string | null;
      readonly origin?: "host";
      /** Reports a Chat Wait ending or a followed thread's updates; only Host input is a notice. */
      readonly notification?: AgentHostNotification;
    },
  ) {
    if (input.origin === "host" && (yield* CoreApplicationAgent) !== null)
      return yield* failure("message", "Host input requires Desktop authority");
    if (input.notification !== undefined && input.origin !== "host")
      return yield* failure("message", "Only Nodex reports notices");
    const decision = yield* asExecutionOwner(readDecisionRunState(core, input.sessionId));
    if (decision.decision_run) {
      if (input.origin !== "host" || input.mode !== "queue")
        return yield* failure("message", "Decision runs are read-only");
      if (!decision.pending) return yield* failure("message", "The Nodex decision request ended");
    }
    if (input.messageFingerprint) {
      const replay = yield* replayMessage({
        ...input,
        messageId: input.message.messageId,
        fingerprint: input.messageFingerprint,
      });
      if (replay) return replay;
    }
    if ((yield* effectiveHolds(core, { kind: "session", session_id: input.sessionId })).length)
      return yield* new AgentRuntimeApplicationError({
        operation: "message",
        message: "Resume work to send",
        executionHeld: true,
      });
    const {
      connection,
      loaded,
      outgoing,
      prepared: preparation,
      agent,
    } = yield* prepareMessageDispatch(
      {
        ...input,
        ...(input.mode === "queue" ? {} : { intent: input.mode }),
      },
      input.mode === "queue",
      true,
    );
    const { message: prepared, guarded } = yield* admitMessage(
      connection,
      loaded,
      messageSender({
        ...input,
        agent: agent || input.senderThreadId !== undefined,
        host: input.origin === "host",
      }),
      outgoing,
      input.resources,
    );
    yield* recordDelivery(input.sessionId, prepared, {
      host: input.origin === "host",
      senderThreadId: input.senderThreadId,
      senderRunId: input.senderRunId,
    });
    if (input.messageFingerprint)
      yield* connection.request("thread.message-admit", {
        threadId: loaded.threadId,
        messageId: prepared.messageId,
        commandId: commandId("message", {
          threadId: loaded.threadId,
          messageId: prepared.messageId,
        }),
        fingerprint: input.messageFingerprint,
        mode: input.mode,
      });
    yield* requireAutomationExecution(input.automationExecution);
    const invocation = yield* messageInvocation;
    const result = yield* connection.request("thread.send", {
      ...(Object.keys(invocation).length ? { messageInvocation: invocation } : {}),
      ...(input.automationExecution
        ? { scheduledTaskId: input.automationExecution.automationId }
        : {}),
      threadId: loaded.threadId,
      commandId: commandId("message", { threadId: loaded.threadId, messageId: prepared.messageId }),
      messageId: prepared.messageId,
      text: prepared.text,
      ...(guarded ? { guarded } : {}),
      attachments: prepared.attachments ?? [],
      ...(prepared.skillInvocations === undefined
        ? {}
        : { skillInvocations: prepared.skillInvocations }),
      mode: preparation.hasConfig ? "queue" : input.mode,
      createdBy:
        input.origin === "host" || input.automationExecution ? "system" : agent ? "agent" : "user",
      ...(input.notification === undefined ? {} : { notification: input.notification }),
      ...(input.modeLimit ? { modeLimit: input.modeLimit } : {}),
      ...(prepared.context === undefined ? {} : { context: prepared.context }),
      ...(prepared.interactionMode === undefined
        ? {}
        : { interactionMode: prepared.interactionMode }),
      ...(prepared.modelSelection === undefined ? {} : { modelSelection: prepared.modelSelection }),
      ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
      ...(input.senderRunId === undefined ? {} : { senderRunId: input.senderRunId }),
    });
    const sideChatTitle = yield* titleSideChatRequest(
      connection,
      loaded,
      preparation.message,
      agent,
    );
    return {
      sessionId: input.sessionId,
      threadId: loaded.threadId,
      ...result,
      ...(sideChatTitle ? { sideChatTitle } : {}),
    };
  });

  const stopHostInput = Effect.fn("AgentRuntimeApplication.stopHostInput")(function* (
    input: AgentRuntimeSessionTarget & { readonly messageId: string },
  ) {
    if ((yield* CoreApplicationAgent) !== null || !validId(input.messageId))
      return yield* failure(
        "stop-host-input",
        "Host input cancellation requires Desktop authority",
      );
    const connection = yield* options.connect;
    const { threadId } = yield* targetInfo(connection, input);
    yield* connection.request("thread.stop-host-input", { threadId, messageId: input.messageId });
  });

  const interruptReply = (
    connection: AgentRuntimeApplicationConnection,
    threadId: string,
    runId: string,
    foregroundOnly = false,
  ) =>
    dispatch(connection, {
      type: "run.interrupt",
      commandId: commandId("stop", { threadId, runId }),
      threadId,
      runId,
      ...(foregroundOnly ? { foregroundOnly: true as const } : {}),
      holdQueue: true,
    });

  const goal = Effect.fn("AgentRuntimeApplication.goal")(function* (input: AgentRuntimeGoalInput) {
    yield* assertWritableChat(input.sessionId, "goal");
    const connection = yield* options.connect;
    yield* authorizeSession(input.sessionId);
    const { threadId } = yield* targetInfo(connection, input);
    return yield* connection.request("thread.goal", {
      threadId,
      commandId: createOperationId("agent-runtime.goal"),
      action: input.action,
    });
  });

  const stop = Effect.fn("AgentRuntimeApplication.stop")(function* (
    input: import("../../shared/agent-runtime-api").AgentRuntimeStopInput,
  ) {
    yield* assertWritableChat(input.sessionId, "stop");
    const connection = yield* options.connect;
    yield* authorizeSession(input.sessionId);
    const loaded = yield* targetInfo(connection, input);
    const { threadId } = loaded;
    if (input.openingMessageId !== undefined) {
      const run = yield* connection.request("run.outcome", {
        threadId,
        messageId: input.openingMessageId,
      });
      if (!run || run.completedAt !== null) return { stopped: false };
      if (run.status === "queued")
        yield* dispatch(connection, {
          type: "queued-run.cancel",
          commandId: commandId("retract", { threadId, runId: run.runId }),
          threadId,
          runId: run.runId,
        });
      else yield* interruptReply(connection, threadId, run.runId, true);
      return { stopped: true };
    }
    if (!validId(input.runId)) return yield* failure("stop", "Run identity is required");
    const activeRunId = loaded.thread.activeRunId;
    if (activeRunId == null || activeRunId !== input.runId) return { stopped: false };
    yield* interruptReply(connection, threadId, activeRunId, true);
    return { stopped: true };
  });

  /**
   * Tries a reply waiting out a usage limit now instead of at the reset. A reply that is no longer
   * the chat's active one, or no longer waiting, is left as it is.
   */
  const continueNow = Effect.fn("AgentRuntimeApplication.continueNow")(function* (
    input: import("../../shared/agent-runtime-api").AgentRuntimeContinueNowInput,
  ) {
    yield* assertWritableChat(input.sessionId, "continue-now");
    if (!validId(input.runId)) return yield* failure("continue-now", "Run identity is required");
    const connection = yield* options.connect;
    yield* authorizeSession(input.sessionId);
    const loaded = yield* targetInfo(connection, input);
    if (loaded.thread.activeRunId !== input.runId) return { continued: false };
    yield* dispatch(connection, {
      type: "run.recover-now",
      // Each press asks again: a reply can wait more than once.
      commandId: createOperationId("agent-runtime.continue-now"),
      threadId: loaded.threadId,
      runId: input.runId,
    });
    return { continued: true };
  });

  const respond = Effect.fn("AgentRuntimeApplication.respond")(function* (
    input: AgentRuntimeResponseInput & { readonly queueAnswer?: boolean },
  ) {
    yield* assertWritableChat(input.sessionId, "response");
    const connection = yield* options.connect;
    if (
      !validId(input.requestId) ||
      (input.runId !== null && !validId(input.runId)) ||
      (input.submissionId !== undefined && !validId(input.submissionId))
    )
      return yield* failure("respond", "Request identity is required");
    const loaded = yield* targetInfo(connection, input, true);
    const snapshot = yield* connection.request("thread.control", {
      threadId: loaded.threadId,
      requestId: input.requestId,
      ...(input.runId === null ? {} : { runId: input.runId }),
    });
    const request = snapshot.projection.runtimeRequests.find(
      (request) => request.id === input.requestId,
    );
    const node = snapshot.projection.nodes.find((node) => node.id === request?.nodeId);
    if (
      !request ||
      snapshot.projection.thread.id !== loaded.threadId ||
      node?.threadId !== loaded.threadId ||
      ![
        "user_input",
        "mcp-elicitation",
        "command",
        "file-read",
        "file-change",
        "permission",
      ].includes(request.kind) ||
      node?.runId !== input.runId ||
      (input.runId === null && request.responseCapability.type !== "live")
    )
      return yield* failure(
        "respond",
        "This request is no longer pending for its original execution source",
      );
    if (request.responseCapability.type === "not_resumable" && input.submissionId === undefined)
      return yield* failure("respond", request.responseCapability.reason);
    const responseAgent = yield* CoreApplicationAgent;
    const responder = responseAgent
      ? {
          kind: "agent" as const,
          senderThreadId: responseAgent.authority.thread_id,
          senderRunId: responseAgent.authority.turn_id,
        }
      : input.respondedBy;
    const responseModel =
      snapshot.projection.runs.find((run) => run.id === input.runId)?.modelSelection ??
      snapshot.projection.thread.modelSelection;
    yield* connection.request("models.assert", {
      modelSelection: responseModel,
      origin: responder ? "agent" : "person",
      ...(responder
        ? { caller: { threadId: responder.senderThreadId, runId: responder.senderRunId } }
        : {}),
    });
    const approvalItem = snapshot.projection.turnItems.find(
      (item) => item.type === "approval_request" && item.requestId === request.id,
    );
    // One rule with Core's attention kinds: every request but user input is a decision. An MCP
    // server's form arrives as user input; its consent request is an approval.
    const approval = request.kind !== "user_input";
    const capability = request.responseCapability;
    if (approval) {
      if ((yield* CoreApplicationAgent) !== null || input.respondedBy !== undefined)
        return yield* failure("respond", "Agents cannot answer execution approvals");
      if (
        (capability.type !== "live" && capability.type !== "runtime") ||
        (capability.type === "live" &&
          request.status === "pending" &&
          !snapshot.projection.providerSessions.some(
            (session) =>
              session.id === capability.providerSessionId &&
              session.status !== "stopped" &&
              session.status !== "error",
          ))
      )
        return yield* failure("respond", "The original approval connection is unavailable");
      if (
        input.decision === undefined ||
        input.answers !== undefined ||
        input.attachmentsByQuestionId !== undefined
      )
        return yield* failure("respond", "An approval decision is required");
      if (
        approvalItem?.type === "approval_request" &&
        approvalItem.options?.length &&
        !approvalItem.options.some((option) => option.decision === input.decision)
      )
        return yield* failure("respond", "This approval decision is unavailable");
      if (
        input.feedback !== undefined &&
        (input.decision !== "decline" ||
          capability.type !== "live" ||
          !capability.supportsFeedback ||
          !input.feedback.trim() ||
          input.feedback.length > 10_000)
      )
        return yield* failure("respond", "Feedback is only supported for a declined approval");
    } else if (input.feedback !== undefined || input.decision === "acceptForSession") {
      return yield* failure("respond", "This response is only supported for execution approvals");
    }
    const respondedBy = responder;
    const { decision, feedback, answers, attachmentsByQuestionId } = input;
    const answerId =
      !approval && answers
        ? (input.submissionId ??
          commandId("response", { threadId: loaded.threadId, requestId: input.requestId }))
        : undefined;
    if (answerId !== undefined && answers && input.runId) {
      const text =
        capability.type === "message"
          ? answerMessageText(snapshot.projection.turnItems, input)
          : stableStringifyBlockPropertyJson(answers);
      if (text !== null)
        yield* recordDelivery(
          input.sessionId,
          { messageId: answerId, text },
          { question: { runId: input.runId, requestId: input.requestId } },
        );
    }
    return yield* dispatch(
      connection,
      {
        type: "runtime-request.respond",
        ...(answerId === undefined ? {} : { messageId: answerId }),
        ...(input.queueAnswer ? { queueAnswer: true } : {}),
        commandId: commandId("response", {
          threadId: loaded.threadId,
          requestId: input.requestId,
          ...(input.submissionId === undefined ? {} : { submissionId: input.submissionId }),
        }),
        threadId: loaded.threadId,
        requestId: input.requestId,
        ...(decision === undefined ? {} : { decision }),
        ...(feedback === undefined ? {} : { feedback }),
        ...(input.optionId === undefined ? {} : { optionId: input.optionId }),
        ...(respondedBy === undefined ? {} : { respondedBy }),
        ...(input.requirePending === undefined ? {} : { requirePending: input.requirePending }),
        ...(input.responseFingerprint === undefined
          ? {}
          : { responseFingerprint: input.responseFingerprint }),
        ...(answers === undefined ? {} : { answers }),
        ...(attachmentsByQuestionId === undefined ? {} : { attachmentsByQuestionId }),
        ...(input.withoutMods?.length ? { withoutMods: input.withoutMods } : {}),
      },
      input.modeLimit,
    );
  });

  const setModes = Effect.fn("AgentRuntimeApplication.setModes")(function* (
    input: import("../../shared/agent-runtime-api").AgentRuntimeModeInput,
  ) {
    if (
      !validId(input.requestId) ||
      (input.interactionMode === undefined && input.runtimeMode === undefined)
    )
      return yield* failure("mode", "An execution mode and request identity are required");
    const connection = yield* options.connect;
    const loaded = yield* targetInfo(connection, input, true);
    if (input.runtimeMode !== undefined)
      yield* dispatch(connection, {
        type: "thread.runtime-mode.set",
        commandId: commandId("runtime-mode", {
          threadId: loaded.threadId,
          requestId: input.requestId,
        }),
        threadId: loaded.threadId,
        runtimeMode: input.runtimeMode,
      });
    if (input.interactionMode !== undefined)
      yield* dispatch(connection, {
        type: "thread.interaction-mode.set",
        commandId: commandId("interaction-mode", {
          threadId: loaded.threadId,
          requestId: input.requestId,
        }),
        threadId: loaded.threadId,
        interactionMode: input.interactionMode,
      });
    return { changed: true };
  });

  /** The lead carries its conversation's choice, so the Session's own Thread is the target. */
  const setSubagentDelegation = Effect.fn("AgentRuntimeApplication.setSubagentDelegation")(
    function* (
      input: import("../../shared/agent-runtime-api").AgentRuntimeSubagentDelegationInput,
    ) {
      if (!validId(input.requestId))
        return yield* failure("delegation", "A request identity is required");
      const connection = yield* options.connect;
      const loaded = yield* targetInfo(connection, { sessionId: input.sessionId }, true);
      yield* dispatch(connection, {
        type: "thread.metadata.update",
        commandId: commandId("subagent-delegation", {
          threadId: loaded.threadId,
          requestId: input.requestId,
        }),
        threadId: loaded.threadId,
        subagentsMayDelegate: input.subagentsMayDelegate,
      });
      return { changed: true };
    },
  );

  const readCleanups = Effect.fn("AgentRuntimeApplication.readCleanups")(function* (
    connection: AgentRuntimeApplicationConnection,
    after: string | null,
  ) {
    const response = yield* host(
      core.workspace.read({
        kind: "agent_runtime_execution_cleanup_window",
        runtime_id: connection.identity.runtimeId,
        window: { after, first: 200 },
      }),
    );
    if (response.value.kind !== "agent_runtime_execution_cleanup_window")
      return yield* failure("cleanup", "Session execution cleanup is unavailable");
    return response.value.cleanups;
  });
  const queue = Effect.fn("AgentRuntimeApplication.queue")(function* (
    input: import("../../shared/agent-runtime-api").AgentRuntimeQueueInput & {
      /** Host-authorized files an edited queued message carries instead of its earlier ones. */
      readonly resources?: MessageResources;
    },
  ): Effect.fn.Return<
    AgentRuntimeIpcApi["agent-runtime:session:queue"]["result"],
    unknown,
    Scope.Scope
  > {
    yield* assertWritableChat(input.sessionId, "queue");
    if (!validId(input.requestId)) return yield* failure("queue", "Request identity is invalid");
    if (
      input.action === "reorder" &&
      (input.orderedRunIds.length === 0 ||
        input.orderedRunIds.length > 128 ||
        new Set(input.orderedRunIds).size !== input.orderedRunIds.length ||
        input.orderedRunIds.some((id) => !validId(id)))
    )
      return yield* failure("queue", "Queue order is invalid");
    if ("runId" in input && input.runId !== undefined && !validId(input.runId))
      return yield* failure("queue", "Run identity is invalid");
    if (input.action === "steer" && !validId(input.targetRunId))
      return yield* failure("queue", "Target Run identity is invalid");
    const connection = yield* options.connect;
    const loaded = yield* targetInfo(connection, input, true);
    const identity = {
      requestId: input.requestId,
      threadId: loaded.threadId,
      action: input.action,
    };
    const base = { threadId: loaded.threadId, commandId: commandId("queue", identity) };
    switch (input.action) {
      case "resume": {
        const result = yield* dispatch(connection, {
          ...base,
          type: "queue.resume",
          ...(input.runId === undefined ? {} : { runId: input.runId }),
        });
        const sideChatTitle = yield* titleSideChatRequest(
          connection,
          loaded,
          input.runId === undefined ? undefined : { runId: input.runId },
          (yield* CoreApplicationAgent) !== null,
        );
        return { ...result, ...(sideChatTitle ? { sideChatTitle } : {}) };
      }
      case "cancel":
        return yield* dispatch(connection, {
          ...base,
          type: "queued-run.cancel",
          runId: input.runId,
        });
      case "steer":
        return yield* dispatch(connection, {
          ...base,
          type: "queued-message.promote-to-steer",
          queuedRunId: input.runId,
          targetRunId: input.targetRunId,
        });
      case "edit": {
        const edited = input.message;
        yield* assertMessage(edited, input.resources);
        // An omitted attachment replacement retains the queued message's images.
        // Only a model/config change needs this bounded preview for admission.
        const retained =
          edited.attachments === undefined &&
          !input.resources?.length &&
          !edited.images?.length &&
          (edited.modelSelection !== undefined || messageAgentConfigs(edited).length > 0)
            ? yield* connection.request("thread.queued-preview", {
                threadId: loaded.threadId,
                runId: input.runId,
              })
            : null;
        const retainsImages = (retained?.images.length ?? 0) > 0;
        const additionalImages = retainsImages || hasResourceImages(input.resources);
        const imageEdit = additionalImages || hasImageInputs(edited);
        const queued = imageEdit
          ? (yield* connection.request("thread.control", {
              threadId: loaded.threadId,
              runId: input.runId,
            })).projection.runs.find((run) => run.id === input.runId && run.status === "queued")
          : undefined;
        if (imageEdit && !queued)
          return yield* failure("queue", "The queued Run is no longer available for editing");
        const prepared = yield* prepareMessageInput(
          connection,
          edited,
          queued?.modelSelection ?? loaded.thread.modelSelection,
          queued?.interactionMode ?? loaded.thread.interactionMode,
          additionalImages,
        );
        yield* assertMessage(prepared.message, input.resources);
        const { message, guarded } = yield* admitMessage(
          connection,
          loaded,
          messageSender({ agent: (yield* CoreApplicationAgent) !== null }),
          prepared.message,
          input.resources,
          input.requestId,
        );
        const result = yield* dispatch(connection, {
          ...base,
          type: "queued-run.edit",
          runId: input.runId,
          text: message.text,
          ...(message.skillInvocations ? { skillInvocations: message.skillInvocations } : {}),
          ...(message.attachments ? { attachments: message.attachments } : {}),
          ...(message.context ? { context: message.context } : {}),
          ...(message.modelSelection ? { modelSelection: message.modelSelection } : {}),
          ...(message.interactionMode ? { interactionMode: message.interactionMode } : {}),
          ...(message.withoutMods ? { withoutMods: message.withoutMods } : {}),
          ...(guarded ? { guarded } : {}),
        });
        if (input.presentationTicket && options.presentation) {
          const outcome = yield* connection.request("run.outcome", {
            threadId: loaded.threadId,
            messageId: input.message.messageId,
          });
          if (outcome?.runId === input.runId && outcome.status === "queued")
            yield* options.presentation.replaceQueuedRuntimeMessage(
              input.presentationTicket,
              loaded.threadId,
              input.message.messageId,
              input.requestId,
            );
        }
        return result;
      }
      case "reorder": {
        let sequence = 0;
        for (let index = input.orderedRunIds.length - 1; index >= 0; index -= 1) {
          const result = yield* dispatch(connection, {
            threadId: loaded.threadId,
            type: "queued-run.reorder",
            commandId: commandId("queue-order", { ...identity, index }),
            runId: input.orderedRunIds[index]!,
            beforeRunId: input.orderedRunIds[index + 1] ?? input.beforeRunId ?? null,
          });
          sequence = result.sequence;
        }
        return { sequence };
      }
    }
  });
  const rollback = Effect.fn("AgentRuntimeApplication.rollback")(function* (
    input: import("../../shared/agent-runtime-api").AgentRuntimeRewriteMessageInput,
  ) {
    if (!validId(input.requestId) || !validId(input.runId))
      return yield* failure("rollback", "Rollback identity is invalid");
    if (!options.subscribeExecutionChanges)
      return yield* failure("rollback", "Execution observation is unavailable");
    yield* assertWritableChat(input.sessionId, "rollback");
    const connection = yield* options.connect;
    const loaded = yield* targetInfo(connection, input, true);
    const changes = yield* options.subscribeExecutionChanges;
    const accepted = yield* connection.request("thread.rollback", {
      threadId: loaded.threadId,
      requestId: input.requestId,
      runId: input.runId,
    });
    const result = yield* Stream.succeed(undefined).pipe(
      Stream.concat(changes),
      Stream.mapEffect(() =>
        Effect.gen(function* () {
          const current = yield* options.connect;
          const target = yield* targetInfo(current, input, true);
          const control = yield* current.request("thread.control", { threadId: target.threadId });
          if (control.projection.thread.rollbackFailure?.requestId === accepted.commandId)
            return yield* failure("rollback", control.projection.thread.rollbackFailure.message);
          const outcome = yield* current.request("run.outcome", {
            threadId: target.threadId,
            messageId: accepted.userMessageId,
          });
          if (outcome && outcome.runId !== input.runId)
            return yield* failure("rollback", "Rollback execution identity changed");
          return outcome?.status === "rolled_back";
        }),
      ),
      Stream.filter((settled) => settled),
      Stream.runHead,
      Effect.timeout("1 minute"),
    );
    if (Option.isNone(result))
      return yield* failure("rollback", "Rollback observation ended before settlement");
    return { rolledBack: true as const };
  });
  const rewriteMessage = Effect.fn("AgentRuntimeApplication.rewriteMessage")(function* (
    input: import("../../shared/agent-runtime-api").AgentRuntimeRewriteMessageInput & {
      readonly resources?: MessageResources;
    },
  ) {
    // Admission, model support, byte loading and persistence all precede the destructive rewind.
    const prepared = yield* prepareMessageDispatch(input);
    const admitted = yield* admitMessage(
      prepared.connection,
      prepared.loaded,
      messageSender(prepared),
      prepared.outgoing,
      input.resources,
    );
    yield* rollback(input);
    return yield* dispatchPreparedMessage(input, prepared, admitted);
  });
  const settleCleanup = Effect.fn("AgentRuntimeApplication.settleCleanup")(function* (
    connection: AgentRuntimeApplicationConnection,
    cleanup: Cleanup,
  ) {
    if (cleanup.runtime_id !== connection.identity.runtimeId)
      return yield* failure("cleanup", "Execution cleanup belongs to another runtime");
    yield* options.retireDesktopTask?.(cleanup.runtime_thread_id, "delete") ?? Effect.void;
    const thread = yield* connection.request("thread.read", {
      threadId: cleanup.runtime_thread_id,
    });
    if (thread && thread.deletedAt === null)
      yield* dispatch(connection, {
        type: "thread.delete",
        threadId: cleanup.runtime_thread_id,
        commandId: commandId("delete-session", {
          cleanupId: cleanup.cleanup_id,
          threadId: cleanup.runtime_thread_id,
        }),
      });
    const settled = yield* connection.request("thread.read", {
      threadId: cleanup.runtime_thread_id,
    });
    if (settled?.deletedAt === null)
      return yield* failure("cleanup", "Execution deletion has not committed");
    yield* (
      options.forgetReplies?.({
        sessionId: cleanup.session_id,
        threadId: cleanup.runtime_thread_id,
      }) ?? Effect.void
    );
    yield* host(
      core.workspace.apply({
        operationId: createOperationId("agent-runtime.cleanup-ack"),
        intent: {
          kind: "acknowledge_agent_runtime_execution_cleanup",
          cleanup_id: cleanup.cleanup_id,
          runtime_id: cleanup.runtime_id,
          runtime_thread_id: cleanup.runtime_thread_id,
        },
      }),
    );
  });
  /** A live Thread and the Session bound to its root, read without touching execution. */
  const readBoundThread = Effect.fn("AgentRuntimeApplication.readBoundThread")(function* (
    threadId: string,
    running?: AgentRuntimeApplicationConnection,
  ) {
    if (options.runtimeExists && !(yield* options.runtimeExists)) return null;
    const connection = running ?? (yield* options.connect);
    const thread = yield* connection.request("thread.read", { threadId });
    if (!thread || thread.deletedAt) return null;
    const binding = yield* host(
      core.workspace.read({
        kind: "agent_runtime_session_binding_by_execution",
        runtime_id: connection.identity.runtimeId,
        runtime_thread_id: thread.lineage.rootThreadId,
      }),
    );
    if (binding.value.kind !== "agent_runtime_session_binding" || !binding.value.binding)
      return null;
    return {
      connection,
      thread,
      sessionId: binding.value.binding.session_id,
      projectId: binding.value.binding.project_id ?? null,
    };
  });
  /** A Thread of a bound Session; an archived one is still readable but never executes. */
  const boundThread = Effect.fn("AgentRuntimeApplication.boundThread")(function* (
    threadId: string,
    allowArchived: boolean,
  ) {
    const bound = yield* readBoundThread(threadId);
    if (!bound || (!allowArchived && bound.thread.archivedAt)) return null;
    yield* targetInfo(bound.connection, { sessionId: bound.sessionId, threadId });
    return bound;
  });
  const executionLocation = Effect.fn("AgentRuntimeApplication.executionLocation")(function* (
    captured: Pick<
      NonNullable<Effect.Success<ReturnType<typeof readBoundThread>>>,
      "thread" | "sessionId" | "projectId"
    >,
  ) {
    const { thread, sessionId, projectId } = captured;
    // Core owns Project placement even when a Chat keeps an earlier execution folder.
    if (thread.executionLocation) return { ...thread.executionLocation, projectId };
    const cwd = thread.worktreePath;
    if (!cwd || !isAbsolute(cwd)) return null;

    const session = yield* workspace.getProjectSession(sessionId);
    if (!session) return null;
    if (projectId === null && session.folder?.path === cwd) {
      return localExecutionLocation(null, {
        cwd,
        workspaceRoots: [cwd],
        managedWorktreePath: null,
        projectlessOutputDirectory: session.folder.outputDirectory,
        projectlessWorkspaceBrowserRoot: cwd,
      });
    }

    const project = projectId === null ? null : yield* workspace.getProject(projectId);
    const sourceRoots = project ? yield* hostWorkspace.resolve(project.sources) : [];
    const managedWorktreePath = yield* legacyWorktree(cwd, sourceRoots, currentManagedRoot);
    const primary =
      managedWorktreePath ??
      sourceRoots.find((root) => isExecutionWorkspacePathWithinRoot(cwd, root)) ??
      cwd;
    return localExecutionLocation(projectId, {
      cwd,
      workspaceRoots: [...new Set([primary, ...sourceRoots])],
      managedWorktreePath,
      projectlessOutputDirectory: null,
      projectlessWorkspaceBrowserRoot: null,
    });
  });
  const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
  /** Agent chats as owners of managed worktrees, described like native Threads. */
  const worktreeChats: AgentChatWorktreeSource = {
    consumers: (owners) =>
      owned(
        "worktree-consumers",
        Effect.forEach(owners, (owner) =>
          options.pageWorkspaceThreads
            ? options.pageWorkspaceThreads(owner.worktreeGitRoot).pipe(
                Effect.map((ids) =>
                  [...new Set([owner.ownerThreadId, ...ids])].map((ownerThreadId) => ({
                    ...owner,
                    ownerThreadId,
                  })),
                ),
              )
            : Effect.succeed([owner]),
        ).pipe(
          Effect.map((groups) => groups.flat()),
          Effect.flatMap((expanded) =>
            Effect.forEach(
              expanded,
              (owner) =>
                Effect.gen(function* () {
                  const bound = yield* readBoundThread(owner.ownerThreadId);
                  if (!bound) return [];
                  const session = yield* workspace.getProjectSession(bound.sessionId);
                  if (!session) return [];
                  const { thread } = bound;
                  const working =
                    thread.activeRunId !== null || (thread.pendingBackgroundTasks?.length ?? 0) > 0;
                  return [
                    {
                      threadId: thread.id,
                      projectId: session.projectId,
                      sessionId: session.id,
                      executionHostId: owner.hostId,
                      cwd: thread.worktreePath,
                      managedWorktreePath: owner.worktreeGitRoot,
                      runtimeWorkspaceRoots: [],
                      archived: session.archived,
                      pinnedOrder: session.pinnedOrder,
                      statusType: working ? "active" : "idle",
                      statusActiveFlags: [],
                      // Native Threads count in seconds.
                      createdAt: seconds(thread.createdAt),
                      updatedAt: Math.max(seconds(thread.updatedAt), seconds(session.updatedAt)),
                      linkedAt: session.createdAt,
                      title: session.displayTitle,
                    } satisfies AgentChatWorktreeConsumer,
                  ];
                }),
              { concurrency: 4 },
            ).pipe(Effect.map((consumers) => consumers.flat())),
          ),
        ),
      ),
    location: (threadId) =>
      owned(
        "worktree-location",
        Effect.gen(function* () {
          const bound = yield* readBoundThread(threadId);
          return bound ? yield* executionLocation(bound) : null;
        }),
      ),
    archive: (threadId) =>
      Effect.gen(function* () {
        const bound = yield* owned("worktree-archive", readBoundThread(threadId));
        if (!bound) return;
        yield* withSessionLifecycle(
          "archive-session",
          bound.sessionId,
          archiveSession(
            {
              operationId: createOperationId("agent-runtime.worktree-archive"),
              payload: { sessionId: bound.sessionId },
            },
            true,
          ),
        );
      }),
    resumeAfterRestore: (threadId) => retryWorkspaceMissingRun({ threadId }),
  };
  const cleanupDeletedSessions = Effect.fn("AgentRuntimeApplication.cleanupDeletedSessions")(
    function* () {
      if (yield* CoreApplicationAgent)
        return yield* failure("cleanup", "Execution cleanup requires the Desktop Host");
      const connection = yield* options.connect;
      let after: string | null = null;
      let completed = 0;
      do {
        const window: CleanupWindow = yield* readCleanups(connection, after);
        for (const cleanup of window.items) {
          yield* settleCleanup(connection, cleanup);
          completed += 1;
        }
        after = window.next_cursor ?? null;
      } while (after !== null);
      return { completed };
    },
  );
  const archiveSession = Effect.fn("AgentRuntimeApplication.archiveSession")(function* (
    command: ProjectSessionArchiveCommandInput,
    archived: boolean,
  ) {
    const result = yield* archived
      ? workspace.archiveProjectSession(command)
      : workspace.unarchiveProjectSession(command);
    if (archived && result.value.archived) {
      if (result.value.executionRef)
        yield* (
          options.retireDesktopTask?.(result.value.executionRef.threadId, "archive") ?? Effect.void
        );
      yield* options.releaseDesktopSession?.(result.value.id) ?? Effect.void;
    }
    if (!result.value.executionRef || result.value.archived !== archived) return result;
    yield* afterCommit(
      command.operationId,
      "archive-session",
      Effect.gen(function* () {
        const connection = yield* options.connect;
        yield* host(
          reconcileExecution(connection, yield* readBinding(connection, result.value.id, false)),
        );
      }),
    );
    return result;
  });
  const deleteSessionContent = Effect.fn("AgentRuntimeApplication.deleteSessionContent")(function* (
    command: ProjectSessionDeleteCommandInput,
  ) {
    const result = yield* workspace.deleteProjectSession(command);
    yield* options.releaseDesktopSession?.(command.payload.sessionId) ?? Effect.void;
    return result;
  });
  const cleanDeletedChatFolders = Effect.fn("AgentRuntimeApplication.cleanDeletedChatFolders")(
    function* (
      result: Effect.Success<ReturnType<typeof deleteSessionContent>>,
      runtime: Effect.Effect<AgentRuntimeApplicationConnection, unknown> | null,
    ) {
      const clean = options.cleanDeletedChatFolders;
      if (!clean || result.apply.receipt.duplicate) return;
      const candidates = result.apply.outcome.deleted_chat_folders ?? [];
      if (candidates.length === 0) return;
      if (!runtime) {
        yield* clean(candidates);
        return;
      }
      const unused = yield* Effect.gen(function* () {
        const connection = yield* runtime;
        return yield* Effect.filter(candidates, (folder) =>
          connection
            .request("execution.workspace-in-use", { path: folder.path })
            .pipe(Effect.map((usage) => !usage.inUse)),
        );
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "Could not check whether a deleted Chat folder is still in use",
            cause,
          ).pipe(Effect.as([])),
        ),
      );
      yield* clean(unused);
    },
  );
  const deleteSession = Effect.fn("AgentRuntimeApplication.deleteSession")(function* (
    command: ProjectSessionDeleteCommandInput,
  ) {
    const result = yield* deleteSessionContent(command);
    const runtimeExists = !options.runtimeExists || (yield* options.runtimeExists);
    if (runtimeExists)
      yield* afterCommit(
        command.operationId,
        "delete-session",
        asExecutionOwner(cleanupDeletedSessions()),
      );
    yield* cleanDeletedChatFolders(result, runtimeExists ? options.connect : null);
    return result;
  });

  /** Rebuilds the Session set once per Store coordinate, retaining Runtime conversation truth. */
  const reconcileStore = Effect.fn("AgentRuntimeApplication.reconcileStore")(function* (
    connection: AgentRuntimeApplicationConnection,
    coordinate: string,
  ) {
    const recorded = yield* connection.request("store.coordinate.read", {});
    if (recorded.coordinate === coordinate) return;
    const startedAt = yield* Clock.currentTimeMillis;
    yield* Effect.logInfo("Reconciling Sessions with the conversation store").pipe(
      Effect.annotateLogs({
        coordinate,
        previousCoordinate: recorded.coordinate,
        runtimeId: connection.identity.runtimeId,
      }),
    );
    const pending = new Set<string>();
    let after: string | null = null;
    do {
      const page: CleanupWindow = yield* readCleanups(connection, after);
      for (const cleanup of page.items) pending.add(cleanup.runtime_thread_id);
      after = page.next_cursor ?? null;
    } while (after !== null);
    let cursor: string | undefined;
    let scanned = 0;
    do {
      const page = yield* connection.request("execution.roots", { cursor, limit: 200 });
      yield* Effect.forEach(
        page.items,
        (root) =>
          Effect.gen(function* () {
            const found = yield* core.workspace.read({
              kind: "agent_runtime_session_binding_by_execution",
              runtime_id: connection.identity.runtimeId,
              runtime_thread_id: root.rootThreadId,
            });
            if (found.value.kind !== "agent_runtime_session_binding")
              return yield* failure("reconcile-store", "Session execution metadata is unavailable");
            const binding = found.value.binding;
            if (root.deleted) {
              if (!binding) return;
              const deleted = yield* deleteSessionContent({
                operationId: createDueWorkOperationId(
                  "agent-runtime.retire",
                  `${coordinate}:${root.rootThreadId}`,
                  { sessionId: binding.session_id },
                ),
                payload: { sessionId: binding.session_id },
              });
              yield* cleanDeletedChatFolders(deleted, Effect.succeed(connection));
              return;
            }
            if (pending.has(root.rootThreadId)) return;
            if (binding) {
              yield* reconcileExecution(connection, binding);
              return;
            }
            const project =
              root.projectId && root.projectId !== options.projectless.engineProjectId
                ? yield* workspace.getProject(root.projectId)
                : null;
            const identity = hash({
              runtimeId: connection.identity.runtimeId,
              rootThreadId: root.rootThreadId,
            });
            const adopted = {
              session_id: `runtime:${identity}`,
              project_id: project?.lifecycle === "active" ? project.id : null,
              runtime_id: connection.identity.runtimeId,
              runtime_thread_id: root.rootThreadId,
              launch_request_id: `adopt:${identity}`,
            };
            const restored = yield* connection.request("thread.read", {
              threadId: root.rootThreadId,
            });
            if (!restored)
              return yield* failure("reconcile-store", "Conversation metadata is unavailable");
            yield* bindExecution({
              binding: adopted,
              operation: {
                operationId: createDueWorkOperationId(
                  "agent-runtime.adopt",
                  `${coordinate}:${root.rootThreadId}`,
                  adopted,
                ),
                intent: {
                  kind: "create_agent_runtime_session",
                  ...adopted,
                  title: root.title,
                  initial_page_ids: [],
                  agent_selection: agentRuntimeWorkSelection(restored.modelSelection),
                },
              },
            });
            yield* reconcileExecution(connection, { ...adopted, bound_at: root.createdAt });
          }),
        { concurrency: 4, discard: true },
      );
      scanned += page.items.length;
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    // Settle deletions once, so even a large tombstone set stays linear in the number of roots.
    after = null;
    do {
      const page: CleanupWindow = yield* readCleanups(connection, after);
      yield* Effect.forEach(page.items, (cleanup) => settleCleanup(connection, cleanup), {
        concurrency: 4,
        discard: true,
      });
      after = page.next_cursor ?? null;
    } while (after !== null);
    yield* connection.request("store.coordinate.record", { coordinate });
    yield* Effect.logInfo("Sessions reconciled with the conversation store").pipe(
      Effect.annotateLogs({
        coordinate,
        roots: scanned,
        elapsedMs: (yield* Clock.currentTimeMillis) - startedAt,
      }),
    );
  });

  /** Stops all admitted replies using the same control as Stop, then waits for settlement. */
  const stopRunningReplies = Effect.fn("AgentRuntimeApplication.stopRunningReplies")(
    function* () {
      const connection = yield* options.currentConnection;
      if (!connection) return;
      const interrupting = new Set<string>();
      while (true) {
        let cursor: string | undefined;
        let running = 0;
        do {
          const page = yield* connection.request("execution.activity", { cursor });
          yield* Effect.forEach(
            page.items,
            (root) =>
              Effect.gen(function* () {
                if (!root.activeRunId) return;
                running += 1;
                const key = `${root.rootThreadId}:${root.activeRunId}`;
                if (interrupting.has(key)) return;
                yield* interruptReply(connection, root.rootThreadId, root.activeRunId);
                interrupting.add(key);
              }),
            { concurrency: 4, discard: true },
          );
          cursor = page.nextCursor ?? undefined;
        } while (cursor !== undefined);
        if (running === 0) return;
        yield* Effect.sleep(100);
      }
    },
    // Restore was confirmed: a reply that has not settled in time is ended by retiring the Runtime.
    Effect.timeoutOption("30 seconds"),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.logWarning("Replies were still stopping when restore retired the Agent Runtime"),
        onSome: () => Effect.void,
      }),
    ),
  );

  const reconcileExecutionHolds = makeExecutionHoldReconciler();

  return {
    reconcileSessionActivity: sessionOrdering.reconcile,
    readPrediction: (threadId: string, runId: string) =>
      owned(
        "prediction-read",
        Effect.gen(function* () {
          const connection = yield* options.currentConnection;
          if (!connection || !(yield* readBoundThread(threadId, connection))) return null;
          return yield* connection.request("native.prediction.read", { threadId, runId });
        }),
      ),
    clearPredictions: (threadId?: string) =>
      owned(
        "prediction-clear",
        Effect.gen(function* () {
          const connection = yield* options.currentConnection;
          if (!connection) return;
          yield* connection.request(
            "native.prediction.clear",
            threadId === undefined ? {} : { threadId },
          );
        }),
      ),
    nativeThread: (threadId: string) => owned("native-thread", boundThread(threadId, false)),
    executionWorkspace: (projectId: string | null, chat?: "new" | "existing") =>
      owned("execution-workspace", executionWorkspace(projectId, chat)),
    executionLocation,
    worktreeChats,
    refreshPageWorkspace: (pageId: string) =>
      owned("page-workspace-refresh", options.refreshPageWorkspace?.(pageId) ?? Effect.void),
    /** Where an Agent chat's replies keep the HTML views they show, for any Agent. */
    visualizationSource: (threadId: string) =>
      owned(
        "visualization-source",
        Effect.gen(function* () {
          const bound = yield* boundThread(threadId, true);
          if (!bound) return null;
          const { activeProviderThreadId, lineage, worktreePath: cwd } = bound.thread;
          const snapshot = activeProviderThreadId
            ? yield* bound.connection.request("thread.control", { threadId })
            : null;
          const native = snapshot?.projection.providerThreads.find(
            (provider) => provider.id === activeProviderThreadId,
          )?.nativeThreadRef;
          // Codex also keeps views in a folder of its own, named by its Thread.
          const nativeThreadId = native?.driver === "codex" ? (native.nativeId ?? null) : null;
          return {
            sessionId: bound.sessionId,
            chatThreadId: lineage.rootThreadId,
            nativeThreadId,
            cwd,
          };
        }),
      ),
    withExecutionLocation: <A, E, R>(sessionId: string, use: Effect.Effect<A, E, R>) =>
      withSessionLane(sessionId, ownedWrite("execution-handoff", use)),
    generateStructured: (
      input: import("../../shared/agent-runtime-api").AgentRuntimeStructuredGenerationInput,
    ) =>
      ownedWrite(
        "structured-generation",
        options.connect.pipe(
          Effect.flatMap((connection) => connection.request("text.generate-structured", input)),
        ),
      ),
    sessionsForThreads: (threadIds: readonly string[]) =>
      owned(
        "resolve-thread-sessions",
        Effect.gen(function* () {
          const connection = yield* options.currentConnection;
          if (!connection) return [];
          const bindings = yield* Effect.forEach(
            [...new Set(threadIds)].slice(0, 128),
            (threadId) =>
              Effect.gen(function* () {
                const reply = yield* host(
                  core.workspace.read({
                    kind: "agent_runtime_session_binding_by_execution",
                    runtime_id: connection.identity.runtimeId,
                    runtime_thread_id: threadId,
                  }),
                );
                if (reply.value.kind !== "agent_runtime_session_binding" || !reply.value.binding)
                  return null;
                return { sessionId: reply.value.binding.session_id, threadId };
              }),
          );
          return bindings.filter((binding) => binding !== null);
        }),
      ),
    resolveSession: (sessionId: string) =>
      owned(
        "resolve",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const binding = yield* readBinding(connection, sessionId, false);
          return {
            sessionId: binding.session_id,
            projectId: binding.project_id ?? null,
            runtimeId: binding.runtime_id,
            rootThreadId: binding.runtime_thread_id,
            engineProjectId: engineProjectId(binding.project_id ?? null),
          };
        }),
      ),
    resolveTarget: (target: AgentRuntimeSessionTarget) =>
      ownedOpenRead(
        "resolve-target",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* followingTarget(connection, target);
          return {
            sessionId: loaded.binding.session_id,
            projectId: loaded.binding.project_id ?? null,
            runtimeId: loaded.binding.runtime_id,
            rootThreadId: loaded.binding.runtime_thread_id,
            threadId: loaded.threadId,
          };
        }),
      ),
    retireDecisionRun: (sessionId: string, retire?: { readonly stopWorking: boolean }) =>
      withDecisionInput(
        sessionId,
        ownedWrite("decision-stop", retireDecisionRun(sessionId, retire)),
      ),
    prepareDecisionRun: (input: Parameters<typeof prepareDecisionRun>[0]) =>
      ownedWrite("decision-run", prepareDecisionRun(input)),
    launch: (input: AgentRuntimeLaunch) => ownedWrite("launch", launch(input).pipe(Effect.scoped)),
    sessionControlReceipt: (input: AgentRuntimeOperations["session-control.receipt"]["input"]) =>
      ownedWrite(
        "session-control-receipt",
        Effect.gen(function* () {
          yield* authorizeSession(input.sessionId);
          const connection = yield* options.connect;
          return yield* connection.request("session-control.receipt", input);
        }),
      ),
    controlSessionQueue: (
      input: AgentRuntimeSessionTarget &
        Omit<AgentRuntimeOperations["thread.queue-control"]["input"], "threadId" | "commandId"> & {
          readonly requestId: string;
        },
    ) =>
      ownedWrite(
        "session-queue",
        Effect.gen(function* () {
          const mutating = input.action !== "list" && input.action !== "read";
          if (mutating) yield* assertWritableChat(input.sessionId, "session-queue");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input, mutating);
          const original =
            input.action === "edit" && input.queuedId
              ? yield* connection.request("thread.run-message", {
                  threadId: loaded.threadId,
                  runId: input.queuedId,
                })
              : null;
          const words = input.text === undefined ? undefined : { text: input.text };
          const revised = words && original ? retainAgentAppContext(words, original, false) : words;
          const agent = yield* CoreApplicationAgent;
          return yield* connection.request("thread.queue-control", {
            ...input,
            ...revised,
            threadId: loaded.threadId,
            ...(agent
              ? {
                  requestedBy: {
                    kind: "agent" as const,
                    senderThreadId: agent.authority.thread_id,
                    senderRunId: agent.authority.turn_id,
                  },
                }
              : {}),
            commandId: commandId("session-queue", {
              requestId: input.requestId,
              threadId: loaded.threadId,
            }),
          });
        }),
      ),
    reconcileExecutionHolds: (target: ExecutionHoldInvalidation) =>
      ownedWrite(
        "execution-holds",
        Effect.gen(function* () {
          const connection = yield* options.currentConnection;
          if (!connection) return [];
          const runtimeId = connection.identity.runtimeId;
          return yield* reconcileExecutionHolds(target, {
            generation: connection.identity.runtimeGeneration,
            listBindings: (after) =>
              Effect.gen(function* () {
                const read = yield* host(
                  core.workspace.read({
                    kind: "agent_runtime_session_binding_window",
                    runtime_id: runtimeId,
                    scope: { kind: "all" },
                    window: { first: 100, after },
                  }),
                );
                if (read.value.kind !== "agent_runtime_session_binding_window")
                  return yield* failure("execution-holds", "Session metadata is unavailable");
                return {
                  bindings: read.value.bindings.items,
                  next: read.value.bindings.next_cursor ?? null,
                };
              }),
            readBinding: (sessionId) =>
              lookupDestinationBinding(sessionId).pipe(
                Effect.map((binding) => (binding?.runtime_id === runtimeId ? binding : null)),
              ),
            holdRevision: (sessionId) =>
              effectiveHolds(core, { kind: "session", session_id: sessionId }).pipe(
                Effect.map((holds) =>
                  holds.length ? holds.map(({ revision }) => revision).join(":") : null,
                ),
                Effect.catch((error) =>
                  error.cause instanceof CoreModuleResponseError &&
                  error.cause.coreError.code === "not_found"
                    ? Effect.succeed(undefined)
                    : Effect.fail(error),
                ),
              ),
            readFence: (threadId) => connection.request("thread.execution-hold", { threadId }),
            applyFence: (threadId, revision) =>
              Effect.gen(function* () {
                const result =
                  revision === null
                    ? yield* connection.request("thread.resume", { threadId })
                    : yield* connection.request("thread.pause", { threadId, revision });
                return result.status !== "requested";
              }),
          });
        }),
      ),
    stopSession: (
      input: AgentRuntimeSessionTarget & {
        readonly requestId: string;
        readonly reason: string;
        readonly modeLimit?: AgentDispatchModeLimit;
      },
    ) =>
      ownedWrite(
        "stop-session",
        Effect.gen(function* () {
          yield* assertWritableChat(input.sessionId, "stop-session");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input, true);
          const result = yield* connection.request("thread.stop", {
            threadId: loaded.threadId,
            commandId: commandId("session-stop", {
              requestId: input.requestId,
              threadId: loaded.threadId,
            }),
            reason: input.reason,
            ...(input.modeLimit ? { modeLimit: input.modeLimit } : {}),
          });
          return { ...result, threadId: loaded.threadId };
        }),
      ),
    nativeMessageReceipt: (input: AgentRuntimeOperations["native-message.receipt"]["input"]) =>
      owned(
        "native-message-receipt",
        Effect.gen(function* () {
          yield* authorizeSession(input.sessionId);
          const connection = yield* options.connect;
          const receipt = yield* connection.request("native-message.receipt", input);
          if (receipt?.result && receipt.result.delivery !== "unconfirmed")
            yield* recordAcceptedAgentMessage(input.sessionId, input.messageId);
          return receipt;
        }),
      ),
    nativeMessageReserve: (input: AgentRuntimeOperations["native-message.reserve"]["input"]) =>
      ownedWrite(
        "native-message-reserve",
        Effect.gen(function* () {
          yield* authorizeSession(input.sessionId);
          const session = yield* workspace.getProjectSession(input.sessionId);
          if (
            !session ||
            session.archived ||
            session.executionRef ||
            session.thread?.threadId !== input.threadId ||
            session.thread.executionHostId !== input.hostId ||
            session.thread.backendBinding.driver !== "codex"
          )
            return yield* failure(
              "native-message-reserve",
              "Native message binding changed before admission",
            );
          const connection = yield* options.connect;
          return yield* connection.request("native-message.reserve", input);
        }),
      ),
    nativeMessageSettle: (input: AgentRuntimeOperations["native-message.settle"]["input"]) =>
      ownedWrite(
        "native-message-settle",
        Effect.gen(function* () {
          yield* authorizeSession(input.sessionId);
          const connection = yield* options.connect;
          const settled = yield* connection.request("native-message.settle", input);
          if (settled.result && settled.result.delivery !== "unconfirmed")
            yield* recordAcceptedAgentMessage(input.sessionId, input.messageId);
          return settled;
        }),
      ),
    importAcp: (input: Parameters<typeof importAcp>[0]) =>
      withSessionLane(
        `acp:${input.instanceId}:${input.sessionId}:${input.cwd}`,
        ownedWrite("import-acp", importAcp(input).pipe(Effect.scoped)),
      ),
    listAntigravityHistory: (instanceConfigId: string) =>
      owned("import.antigravity.list", listAntigravityHistory(instanceConfigId)),
    verifyAntigravityHistory: (input: Parameters<typeof verifyAntigravityHistory>[0]) =>
      owned("import.antigravity.verify", verifyAntigravityHistory(input)),
    findNativeImports: (input: Parameters<typeof findNativeImports>[0]) =>
      owned("import.find", findNativeImports(input)),
    submitNativeImport: (
      input: NativeConversationImportInput,
      prepare: Parameters<typeof submitNativeImport>[1],
      resolveProject: Parameters<typeof submitNativeImport>[2],
      pendingHistoricalRunId?: string,
    ) =>
      withSessionLane(
        input.requestId,
        ownedWrite(
          "import",
          submitNativeImport(input, prepare, resolveProject, pendingHistoricalRunId).pipe(
            Effect.tap(({ kind }) =>
              kind === "imported"
                ? PubSub.publish(importedConversations, input.nativeSessionId)
                : Effect.void,
            ),
            Effect.scoped,
          ),
        ),
      ),
    adoptNativeSession: (input: NativeAdoptionInput) =>
      withSessionLane(
        input.sessionId,
        ownedWrite("adopt-native", adoptNativeSession(input).pipe(Effect.scoped)),
      ),
    renameSession: (command: ProjectSessionRenameCommandInput) =>
      ownedWrite("rename-session", workspace.renameProjectSession(command)),
    archiveSession: (command: ProjectSessionArchiveCommandInput) =>
      withSessionLifecycle(
        "archive-session",
        command.payload.sessionId,
        archiveSession(command, true),
      ),
    unarchiveSession: (command: ProjectSessionArchiveCommandInput) =>
      withSessionLifecycle(
        "unarchive-session",
        command.payload.sessionId,
        archiveSession(command, false),
      ),
    deleteSession: (command: ProjectSessionDeleteCommandInput) =>
      withSessionLifecycle("delete-session", command.payload.sessionId, deleteSession(command)),
    setSessionsSettled: (command: ProjectSessionSettledCommandInput) =>
      ownedWrite("settle-sessions", workspace.setProjectSessionSettled(command)),
    setPinnedSession: (command: ProjectSessionPinnedCommandInput) =>
      ownedWrite("pin-session", workspace.setProjectSessionPinned(command)),
    moveSession: (input: {
      readonly operationId: string;
      readonly sessionId: string;
      readonly projectId: string | null;
      readonly onlyProjectless?: true;
      readonly placement?: import("../../shared/types").ProjectSessionPlacement;
    }) =>
      withSessionLifecycle(
        "move-session",
        input.sessionId,
        Effect.gen(function* () {
          if (
            !validId(input.operationId) ||
            !validId(input.sessionId) ||
            (input.projectId !== null && !validId(input.projectId))
          )
            return yield* failure("move-session", "Session and Project identities are required");
          yield* authorizeSession(input.sessionId);
          if (input.onlyProjectless) {
            const session = yield* workspace.getProjectSession(input.sessionId);
            if (!session || session.archived || session.projectId !== null)
              return yield* failure("move-session", "Chat is no longer available in Chats");
          }
          yield* projectScope(input.projectId, input.onlyProjectless === true, false);
          yield* core.workspace.apply({
            operationId: input.operationId,
            intent: {
              kind: "move_session",
              session_id: input.sessionId,
              project_id: input.projectId,
              ...(input.placement
                ? {
                    placement: {
                      kind: input.placement.kind,
                      session_id: input.placement.sessionId,
                    },
                  }
                : {}),
            },
          });
          if (options.runtimeExists && !(yield* options.runtimeExists))
            return { sessionId: input.sessionId, projectId: input.projectId };
          yield* afterCommit(
            input.operationId,
            "move-session",
            Effect.gen(function* () {
              const proof = yield* host(
                core.workspace.read({
                  kind: "agent_runtime_session_binding",
                  session_id: input.sessionId,
                }),
              );
              if (proof.value.kind !== "agent_runtime_session_binding" || !proof.value.binding)
                return;
              const connection = yield* options.connect;
              if (proof.value.binding.runtime_id !== connection.identity.runtimeId)
                return yield* failure("placement", "Session belongs to another runtime");
              yield* reconcileExecution(connection, proof.value.binding);
            }),
          );
          return { sessionId: input.sessionId, projectId: input.projectId };
        }),
      ),
    cleanupDeletedSessions: ownedWrite("cleanup", cleanupDeletedSessions()),
    closeProjectExecution: (projectId: string) =>
      ownedWrite(
        "close-project",
        Effect.gen(function* () {
          if (!validId(projectId))
            return yield* failure("close-project", "A Project identity is required");
          yield* validateCaller();
          yield* projectScope(projectId, false);
          if (options.runtimeExists && !(yield* options.runtimeExists))
            return { closedBindings: 0 };
          const connection = yield* options.connect;
          yield* validateCaller();
          yield* reconcileProject(connection, projectId);
          return yield* connection.request("project.close", { projectId });
        }),
      ),
    createSideChat: (
      input: import("../../shared/agent-runtime-api").AgentRuntimeSideChatCreateInput,
    ) =>
      withSessionLane(
        input.sessionId,
        ownedWrite(
          "create-side-chat",
          fork({ ...input, environment: "same-directory", sideChat: true }).pipe(Effect.scoped),
        ),
      ),
    deleteSideChat: (
      input: import("../../shared/agent-runtime-api").AgentRuntimeSideChatDeleteInput,
    ) =>
      withSessionLane(
        input.sessionId,
        ownedWrite(
          "delete-side-chat",
          Effect.gen(function* () {
            if (!validId(input.sessionId) || !validId(input.requestId))
              return yield* failure(
                "delete-side-chat",
                "Session and request identities are required",
              );
            yield* validateCaller();
            const binding = yield* lookupDestinationBinding(input.sessionId);
            if (!binding) {
              if (!options.runtimeExists || (yield* options.runtimeExists))
                yield* asExecutionOwner(cleanupDeletedSessions());
              return { deleted: false };
            }
            if (!binding.side_chat_source_session_id)
              return yield* failure("delete-side-chat", "Only a side chat can be deleted this way");
            yield* deleteSession({
              operationId: createOperationId("agent-runtime.delete-side-chat"),
              payload: { sessionId: input.sessionId },
            });
            return { deleted: true };
          }),
        ),
      ),
    promoteSideChat: (input: Parameters<typeof promoteSideChat>[0]) =>
      withSessionLane(input.sessionId, ownedWrite("promote-side-chat", promoteSideChat(input))),
    fork: (input: Parameters<typeof fork>[0]) =>
      ownedWrite("fork", fork(input).pipe(Effect.scoped)),
    read: (target: AgentRuntimeSessionTarget) =>
      ownedOpenRead(
        "read",
        options.connect.pipe(
          Effect.flatMap((connection) => load(connection, target)),
          Effect.map(conversation),
        ),
      ),
    listQuestionIds: (target: AgentRuntimeSessionTarget) =>
      owned(
        "questions",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, target, true);
          return yield* connection.request("thread.questions.list", { threadId: loaded.threadId });
        }),
      ),
    control: (target: AgentRuntimeControlInput) =>
      ownedOpenRead(
        "control",
        Effect.gen(function* () {
          if (target.runId !== undefined && !validId(target.runId))
            return yield* failure("control", "Run identity is invalid");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, target, target.requireActive);
          const snapshot = yield* connection.request("thread.control", {
            threadId: loaded.threadId,
            ...(target.runId === undefined ? {} : { runId: target.runId }),
            ...(target.requestId === undefined ? {} : { requestId: target.requestId }),
          });
          return {
            sessionId: loaded.binding.session_id,
            projectId: loaded.binding.project_id ?? null,
            threadId: loaded.threadId,
            snapshot,
            waitingAdmissions: (yield* connection.request("thread.read-details", {
              threadId: loaded.threadId,
              runLimit: 1,
            })).waitingAdmissions,
          };
        }),
      ),
    /**
     * Keeps native history in the search index only while execution already runs; indexing never
     * starts it. Null means execution is stopped and nothing was read or written.
     */
    syncNativeSearchHistory: (input: AgentRuntimeOperations["sessions.search-native"]["input"]) =>
      owned(
        "session-search",
        Effect.gen(function* () {
          yield* validateCaller();
          if (!options.whileRunning) return null;
          return yield* options.whileRunning(
            Effect.gen(function* () {
              const connection = yield* options.connect;
              return yield* connection.request("sessions.search-native", input);
            }),
          );
        }),
      ),
    sessionSearch: (input: AgentRuntimeOperations["sessions.search"]["input"]) =>
      owned(
        "session-search",
        Effect.gen(function* () {
          yield* validateCaller();
          if (options.runtimeExists && !(yield* options.runtimeExists))
            return {
              runtimeId: null,
              items: [],
              nextCursor: null,
              coverage: "indexed" as const,
              startCursor: null,
              strongWords: [],
              truncated: false,
            };
          const connection = yield* options.connect;
          const page = yield* connection
            .request("sessions.search", input)
            .pipe(Effect.mapError(searchFailure));
          return { runtimeId: connection.identity.runtimeId, ...page };
        }),
      ),
    sessionSearchResolve: (input: AgentRuntimeOperations["sessions.search-resolve"]["input"]) =>
      owned(
        "session-search",
        Effect.gen(function* () {
          yield* validateCaller();
          if (options.runtimeExists && !(yield* options.runtimeExists))
            return yield* new AgentRuntimeApplicationError({
              operation: "session-search",
              message: "Search execution store is no longer available; start a new search.",
              cursorReason: "cursor_stale",
            });
          const connection = yield* options.connect;
          const page = yield* connection
            .request("sessions.search-resolve", input)
            .pipe(Effect.mapError(searchFailure));
          return { runtimeId: connection.identity.runtimeId, ...page };
        }),
      ),
    /** Observation never repairs roots, reconciles execution, or loads conversation history. */
    observeSessionMetadata: (input: {
      readonly sessionId: string;
      readonly includeLastReply?: boolean;
      readonly scopeRunId?: string;
      readonly scopes?: readonly components["schemas"]["SessionScopedObserver"][];
    }) =>
      owned(
        "observe-session-metadata",
        Effect.gen(function* () {
          yield* validateCaller();
          if (options.runtimeExists && !(yield* options.runtimeExists)) return null;
          const connection = yield* options.connect;
          const binding = yield* readBinding(connection, input.sessionId, false);
          const threadId = binding.runtime_thread_id;
          const metadata = (yield* connection.request("sessions.metadata", {
            threadIds: [threadId],
          }))[0];
          if (!metadata) return null;
          const execution = yield* connection.request("thread.execution", {
            threadId,
            ...((input.scopeRunId ?? metadata.activeRunId)
              ? { runId: input.scopeRunId ?? metadata.activeRunId }
              : {}),
          });
          const details = yield* connection.request("thread.read-details", {
            threadId,
            runLimit: 1,
            ...(execution.runId ? { runId: execution.runId } : {}),
            ...(input.scopeRunId ? { scoped: true } : {}),
          });
          const activity = yield* connection.request("execution.activity", {
            rootThreadIds: [threadId],
          });
          const reply =
            input.includeLastReply &&
            execution.status === "completed" &&
            execution.runId &&
            !activity.items[0]?.hasWork &&
            !execution.continuationPending
              ? (yield* connection
                  .request("threads.latest-replies", { threadIds: [threadId] })
                  .pipe(Effect.orElseSucceed(() => [])))[0]
              : null;
          const scoped = yield* Effect.forEach(
            input.scopes ?? [],
            ({ scope, question_request_id: requestId, question_run_id: answerRunId }) =>
              Effect.gen(function* () {
                // An admitted live answer resumes its existing Run. Async answers
                // project a user message in the same transaction as the receipt.
                let addressed: { messageId: string } | { runId: string } =
                  scope.kind === "delivery" ? { messageId: scope.id } : { runId: scope.id };
                if (scope.kind === "delivery" && requestId && answerRunId) {
                  const receipt = yield* connection.request("command.receipt", {
                    threadId,
                    commandId: commandId("response", {
                      threadId,
                      requestId,
                      submissionId: scope.id,
                    }),
                  });
                  if (receipt?.status !== "accepted") return null;
                  const carrying = yield* readMessageTurn(connection, threadId, scope.id);
                  addressed = { runId: carrying?.runId ?? answerRunId };
                }
                const execution = yield* connection.request("thread.execution", {
                  threadId,
                  ...addressed,
                });
                if (!execution.runId) return null;
                const details = yield* connection.request("thread.read-details", {
                  threadId,
                  runId: execution.runId,
                  runLimit: 1,
                  scoped: true,
                });
                if (
                  execution.status === "queued" &&
                  !details.waitingAdmissions.some((queued) => queued.runId === execution.runId)
                )
                  return null;
                const progress =
                  execution.status === "completed" && !execution.continuationPending
                    ? yield* connection
                        .request("thread.progress", {
                          threadId,
                          runId: execution.runId,
                        })
                        .pipe(Effect.orElseSucceed(() => null))
                    : null;
                return {
                  scope,
                  execution,
                  details,
                  lastReply: progress?.latestReply?.text ?? null,
                };
              }).pipe(Effect.orElseSucceed(() => null)),
            { concurrency: 4 },
          );
          return {
            metadata,
            scoped: scoped.filter((observation) => observation !== null),
            execution,
            details,
            activity: activity.items[0] ?? null,
            lastReply: reply?.runId === execution.runId ? (reply?.text ?? null) : null,
          };
        }),
      ),
    sessionMetadata: (
      input: AgentRuntimeOperations["sessions.metadata"]["input"] & { readonly runtimeId: string },
    ) =>
      owned(
        "session-metadata",
        Effect.gen(function* () {
          yield* validateCaller();
          const connection = yield* options.connect;
          if (connection.identity.runtimeId !== input.runtimeId)
            return yield* failure("session-metadata", "The bound execution store is unavailable");
          return yield* connection.request("sessions.metadata", { threadIds: input.threadIds });
        }),
      ),
    readUsageHistory: (input: UsageHistoryQuery) =>
      owned(
        "usage-history",
        Effect.gen(function* () {
          yield* validateCaller();
          const connection = yield* options.connect;
          const sources = options.usageHistorySources
            ? yield* options.usageHistorySources(connection)
            : [];
          return yield* connection.request("usage.history.read", { ...input, sources });
        }),
      ),
    readAgentHistoryAccess: owned(
      "usage-history",
      Effect.gen(function* () {
        yield* validateCaller();
        const connection = yield* options.connect;
        return yield* connection.request("usage.history.access.read", {});
      }),
    ),
    setAgentHistoryAccess: (granted: boolean) =>
      owned(
        "usage-history",
        Effect.gen(function* () {
          yield* validateCaller();
          const connection = yield* options.connect;
          return yield* connection.request("usage.history.access.set", { granted });
        }),
      ),
    externalHistoryState: owned(
      "external-history",
      Effect.gen(function* () {
        yield* validateCaller();
        const connection = yield* options.connect;
        return yield* connection.request("external-history.state", {
          homes: yield* externalHistoryHomes(connection),
        });
      }),
    ),
    /** Each conversation Nodex holds a copy of from now on, by the id its own Agent gave it. */
    importedConversations: Stream.fromPubSub(importedConversations),
    setExternalHistoryAccess: (granted: boolean) =>
      owned(
        "external-history",
        Effect.gen(function* () {
          yield* validateCaller();
          const connection = yield* options.connect;
          yield* connection.request("external-history.access.set", { granted });
        }),
      ),
    /**
     * Starts reading what changed in the person's Claude Code homes and lists what a search may
     * cover. Only while execution already runs; null means it is stopped and nothing was read.
     */
    followExternalHistory: owned(
      "external-history",
      Effect.gen(function* () {
        yield* validateCaller();
        if (!options.whileRunning) return null;
        return yield* options.whileRunning(
          Effect.gen(function* () {
            const connection = yield* options.connect;
            const homes = yield* externalHistoryHomes(connection);
            yield* connection.request("external-history.refresh", { homes });
            // The state comes first: conversations read since are in the list, never the reverse.
            const state = yield* connection.request("external-history.state", { homes });
            return {
              state,
              conversations: yield* connection.request("external-history.catalog", {}),
            };
          }),
        );
      }),
    ),
    searchExternalHistory: (input: AgentRuntimeOperations["external-history.search"]["input"]) =>
      owned(
        "external-history",
        Effect.gen(function* () {
          yield* validateCaller();
          const connection = yield* options.connect;
          const page = yield* connection
            .request("external-history.search", input)
            .pipe(Effect.mapError(searchFailure));
          return { runtimeId: connection.identity.runtimeId, ...page };
        }),
      ),
    readExternalConversation: (input: AgentRuntimeOperations["external-history.read"]["input"]) =>
      owned(
        "external-history",
        Effect.gen(function* () {
          yield* validateCaller();
          const connection = yield* options.connect;
          return yield* connection.request("external-history.read", input);
        }),
      ),
    /** Runtime-owned discovery metadata; Core joins exact current Session placement separately. */
    sessionCatalog: (input: AgentRuntimeOperations["sessions.catalog"]["input"]) =>
      owned(
        "session-catalog",
        Effect.gen(function* () {
          yield* validateCaller();
          if (options.runtimeExists && !(yield* options.runtimeExists))
            return { runtimeId: null, items: [], nextCursor: null };
          const connection = yield* options.connect;
          const page = yield* connection.request("sessions.catalog", input);
          return { runtimeId: connection.identity.runtimeId, ...page };
        }),
      ),
    /**
     * How another conversation is named where work is attributed to it: a chat by its Session
     * title and a subagent or workflow run by its own name, each with its Agent.
     */
    identify: (threadId: string) =>
      owned(
        "identify",
        Effect.gen(function* () {
          if (!validId(threadId)) return null;
          yield* validateCaller();
          const bound = yield* readBoundThread(threadId);
          if (!bound) return null;
          const { thread } = bound;
          const read = yield* host(readSession(bound.sessionId, bound.projectId));
          if (read.value.kind !== "session") return null;
          const session = read.value.session;
          const chat = thread.id === thread.lineage.rootThreadId;
          const identity: ConversationIdentity = {
            threadId: thread.id,
            sessionId: bound.sessionId,
            title: (chat ? session.display_title : thread.title).trim() || session.display_title,
            role: chat ? "chat" : "subagent",
            ...(thread.workflowRun === true ? { workflowRun: true } : {}),
            agent: {
              kind: thread.providerDriver ?? null,
              providerInstanceId: thread.modelSelection.instanceId,
              model: thread.modelSelection.model,
              effort: readAgentRuntimeEffort(thread.modelSelection.options),
            },
            archived: session.archived || thread.archivedAt !== null,
            host: null,
          };
          return identity;
        }),
      ),
    threadNow: (threadId: string) =>
      owned(
        "thread-now",
        Effect.gen(function* () {
          if (!validId(threadId)) return null;
          yield* validateCaller();
          const bound = yield* boundThread(threadId, true);
          if (!bound) return null;
          return yield* bound.connection.request("thread.now", { threadId });
        }),
      ),
    inspect: (target: AgentRuntimeSessionTarget) =>
      owned(
        "inspect",
        options.connect.pipe(
          Effect.flatMap((connection) => targetInfo(connection, target)),
          Effect.map(({ binding, threadId, thread }) => ({
            sessionId: binding.session_id,
            projectId: binding.project_id ?? null,
            runtimeId: binding.runtime_id,
            rootThreadId: binding.runtime_thread_id,
            threadId,
            thread,
          })),
        ),
      ),
    projectActivity: (projectId: string) =>
      owned(
        "project-activity",
        Effect.gen(function* () {
          if (!validId(projectId)) return yield* failure("project", "Project identity is invalid");
          yield* validateCaller();
          yield* projectScope(projectId, false);
          if (options.runtimeExists && !(yield* options.runtimeExists))
            return { snapshotSequence: 0, run: null, runtimeRequest: null, nativeBackground: null };
          const connection = yield* options.connect;
          yield* reconcileProject(connection, projectId);
          return yield* connection.request("project.activity", { projectId });
        }),
      ),
    readQueuePage: (input: AgentRuntimeSessionTarget & { readonly cursor?: string }) =>
      owned(
        "queue-read",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* followingTarget(connection, input);
          return yield* connection.request("thread.queue", {
            threadId: loaded.threadId,
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          });
        }),
      ),
    readQueuedPreview: (input: AgentRuntimeSessionTarget & { readonly runId: string }) =>
      owned(
        "queued-preview",
        Effect.gen(function* () {
          if (!validId(input.runId))
            return yield* failure("queued-preview", "Run identity is invalid");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          return yield* connection.request("thread.queued-preview", {
            threadId: loaded.threadId,
            runId: input.runId,
          });
        }),
      ),
    readRunMessage: (input: AgentRuntimeSessionTarget & { readonly runId: string }) =>
      owned(
        "run-message",
        Effect.gen(function* () {
          if (!validId(input.runId))
            return yield* failure("run-message", "Run identity is invalid");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          return yield* connection.request("thread.run-message", {
            threadId: loaded.threadId,
            runId: input.runId,
          });
        }),
      ),
    runOutcome: (
      input: AgentRuntimeSessionTarget & {
        readonly messageId: string;
        readonly carryingRun?: true;
      },
    ) =>
      owned(
        "run-outcome",
        Effect.gen(function* () {
          if (!validId(input.messageId))
            return yield* failure("run-outcome", "Message identity is invalid");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          return yield* input.carryingRun
            ? readMessageTurn(connection, loaded.threadId, input.messageId)
            : connection.request("run.outcome", {
                threadId: loaded.threadId,
                messageId: input.messageId,
              });
        }),
      ),
    prewarm,
    message: (input: Parameters<typeof message>[0]) =>
      ownedWrite("message", message(input).pipe(Effect.scoped)),
    sendMessage: (input: Parameters<typeof sendMessage>[0]) => {
      const send = ownedWrite("send-message", sendMessage(input).pipe(Effect.scoped));
      return input.origin === "host" ? withDecisionInput(input.sessionId, send) : send;
    },
    replayMessage: (input: Parameters<typeof replayMessage>[0]) =>
      owned("message-replay", replayMessage(input)),
    resumeMessageLaunch: (input: Parameters<typeof resumeMessageLaunch>[0]) =>
      ownedWrite("message-launch-resume", resumeMessageLaunch(input).pipe(Effect.scoped)),
    mergeBack: (input: Parameters<typeof mergeBack>[0]) =>
      ownedWrite("merge-back", mergeBack(input)),
    clearContext: (input: Parameters<typeof clearContext>[0]) =>
      ownedWrite("clear-context", clearContext(input)),
    /** Reconcile a frozen question answer before inspecting the request's current state. */
    responseAdmission: (
      input: AgentRuntimeSessionTarget & {
        readonly requestId: string;
        readonly submissionId: string;
      },
    ) =>
      owned(
        "response-admission",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          return yield* connection.request("command.receipt", {
            threadId: loaded.threadId,
            commandId: commandId("response", {
              threadId: loaded.threadId,
              requestId: input.requestId,
              submissionId: input.submissionId,
            }),
          });
        }),
      ),
    /** Read before retrying a durable handoff: archive and execution failure do not erase admission. */
    messageAdmission: (input: {
      readonly sessionId: string;
      readonly messageId: string;
      /** The Session's own Thread unless the message went to one of its side chats or subagents. */
      readonly threadId?: string;
      readonly expectedExecutionRef?: { readonly runtimeId: string; readonly threadId: string };
      readonly launchId?: string;
    }) =>
      owned(
        "message-admission",
        Effect.gen(function* () {
          if (
            !validId(input.sessionId) ||
            !validId(input.messageId) ||
            (input.launchId !== undefined && !validId(input.launchId))
          )
            return yield* failure(
              "message-admission",
              "Session and message identities are required",
            );
          yield* authorizeSession(input.sessionId);
          const binding = yield* lookupDestinationBinding(input.sessionId);
          const runtimeId = input.expectedExecutionRef?.runtimeId ?? binding?.runtime_id;
          const threadId =
            input.expectedExecutionRef?.threadId ??
            input.threadId ??
            (input.launchId
              ? launchThreadId(input.launchId, input.sessionId)
              : binding?.runtime_thread_id);
          if (!runtimeId || !threadId) return null;
          const connection = yield* options.connect;
          if (runtimeId !== connection.identity.runtimeId)
            return yield* failure(
              "message-admission",
              "Session belongs to another execution owner",
            );
          let identity = commandId("message", { threadId, messageId: input.messageId });
          let receipt = yield* connection.request("command.receipt", {
            commandId: identity,
            threadId,
          });
          if (!receipt && input.launchId) {
            const launchIdentity = commandId("launch-thread", {
              launchId: input.launchId,
              sessionId: input.sessionId,
            });
            const launchReceipt = yield* connection.request("command.receipt", {
              commandId: launchIdentity,
              threadId,
            });
            // A refused Thread prevents submission. An accepted Thread proves nothing about its message.
            if (launchReceipt?.status === "rejected") {
              receipt = launchReceipt;
              identity = launchIdentity;
            }
          }
          return receipt
            ? {
                ...receipt,
                runtimeId,
                threadId,
                messageId: input.messageId,
                commandId: identity,
              }
            : null;
        }),
      ),
    /** Whether a launch already made its Session this chat; from then on only the launch finishes it. */
    launchBegan: (input: { readonly sessionId: string; readonly launchId: string }) =>
      owned(
        "launch-began",
        lookupDestinationBinding(input.sessionId).pipe(
          Effect.map((binding) => binding?.launch_request_id === input.launchId),
        ),
      ),
    queueMessage: (input: Parameters<typeof message>[0]) =>
      ownedWrite("queue-message", message(input, true).pipe(Effect.scoped)),
    queue: (input: Parameters<typeof queue>[0]) =>
      ownedWrite("queue", queue(input).pipe(Effect.scoped)),
    rewriteMessage: (input: Parameters<typeof rewriteMessage>[0]) =>
      ownedWrite("rewrite-message", rewriteMessage(input).pipe(Effect.scoped)),
    stopTask: (input: import("../../shared/agent-runtime-api").AgentRuntimeTaskStopInput) =>
      ownedWrite(
        "stop-task",
        Effect.gen(function* () {
          if (![input.requestId, input.runId, input.taskId].every(validId))
            return yield* failure("stop-task", "Task identity is invalid");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input, true);
          return yield* dispatch(connection, {
            type: "subagent.stop",
            commandId: commandId("stop-task", {
              requestId: input.requestId,
              threadId: loaded.threadId,
            }),
            threadId: loaded.threadId,
            runId: input.runId,
            subagentId: input.taskId,
          });
        }),
      ),
    stopBackground: (input: AgentRuntimeBackgroundStopInput) =>
      ownedWrite(
        "stop-background",
        Effect.gen(function* () {
          if (!validId(input.requestId))
            return yield* failure("stop-background", "Request identity is invalid");
          if (
            !Array.isArray(input.taskIds) ||
            input.taskIds.length < 1 ||
            input.taskIds.length > 25 ||
            new Set(input.taskIds).size !== input.taskIds.length ||
            input.taskIds.some((taskId) => !validId(taskId))
          )
            return yield* failure("stop-background", "Task identity is invalid");
          if (input.threadId !== undefined && !validId(input.threadId))
            return yield* failure("thread", "Thread identity is invalid");
          if (input.runId != null && !validId(input.runId))
            return yield* failure("stop-background", "Run identity is invalid");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input, true);
          return yield* connection
            .request("background.stop", {
              threadId: loaded.threadId,
              commandId: commandId("stop-background", {
                requestId: input.requestId,
                threadId: loaded.threadId,
              }),
              taskIds: input.taskIds,
              // The Runtime stops only that Run's work, as Core admitted the stop for it.
              ...(input.runId == null ? {} : { runId: input.runId }),
            })
            .pipe(
              Effect.mapError((cause) =>
                failure(
                  "stop-background",
                  `Could not stop background tasks: ${agentRuntimeFailureReason(cause)}`,
                  cause,
                ),
              ),
            );
        }),
      ),
    backgroundOutput: (input: AgentRuntimeBackgroundOutputInput) =>
      owned(
        "background-output",
        Effect.gen(function* () {
          if (!validId(input.taskId))
            return yield* failure("background-output", "Task identity is invalid");
          if (input.threadId !== undefined && !validId(input.threadId))
            return yield* failure("thread", "Thread identity is invalid");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          return yield* connection
            .request("background.output", { threadId: loaded.threadId, taskId: input.taskId })
            .pipe(
              Effect.mapError((cause) =>
                failure(
                  "background-output",
                  `Could not read background task output: ${agentRuntimeFailureReason(cause)}`,
                  cause,
                ),
              ),
            );
        }),
      ),
    cancelTask: (input: AgentRuntimeTaskCancelInput) =>
      ownedWrite(
        "cancel-task",
        Effect.gen(function* () {
          if (!validId(input.requestId))
            return yield* failure("cancel-task", "Request identity is invalid");
          if (!validId(input.taskId))
            return yield* failure("cancel-task", "Task identity is invalid");
          if (input.threadId !== undefined && !validId(input.threadId))
            return yield* failure("thread", "Thread identity is invalid");
          if (input.runId != null && !validId(input.runId))
            return yield* failure("cancel-task", "Run identity is invalid");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input, true);
          return yield* connection
            .request("tasks.cancel", {
              threadId: loaded.threadId,
              taskId: input.taskId,
              // The Runtime cancels only a task that Run started, as Core admitted the stop for it.
              ...(input.runId == null ? {} : { runId: input.runId }),
              commandId: commandId("cancel-task", {
                requestId: input.requestId,
                threadId: loaded.threadId,
              }),
            })
            .pipe(
              Effect.mapError((cause) =>
                failure(
                  "cancel-task",
                  `Could not stop delegated task: ${agentRuntimeFailureReason(cause)}`,
                  cause,
                ),
              ),
            );
        }),
      ),
    goal: (input: Parameters<typeof goal>[0]) => ownedWrite("goal", goal(input)),
    stop: (input: Parameters<typeof stop>[0]) => ownedWrite("stop", stop(input)),
    continueNow: (input: Parameters<typeof continueNow>[0]) =>
      ownedWrite("continue-now", continueNow(input)),
    stopHostInput: (input: Parameters<typeof stopHostInput>[0]) =>
      ownedWrite("stop-host-input", stopHostInput(input)),
    retryPreparation: (input: Parameters<typeof retryPreparation>[0]) =>
      ownedWrite("retry-preparation", retryPreparation(input)),
    retryWorkspaceMissingRun,
    reconcileLiveExecutions: () => owned("reconcile-live", reconcileLiveExecutions()),
    reconcileStore: (connection: AgentRuntimeApplicationConnection, coordinate: string) =>
      ownedWrite("reconcile-store", host(reconcileStore(connection, coordinate))),
    stopRunningReplies: () => owned("stop-replies", host(stopRunningReplies())),
    respond: (input: Parameters<typeof respond>[0]) =>
      ownedWrite("respond", respond(input).pipe(Effect.mapError(questionResponseFailure))),
    setModes: (input: Parameters<typeof setModes>[0]) => ownedWrite("mode", setModes(input)),
    setSubagentDelegation: (input: Parameters<typeof setSubagentDelegation>[0]) =>
      ownedWrite("delegation", setSubagentDelegation(input)),
    delegation: (input: AgentRuntimeSessionTarget) =>
      ownedOpenRead(
        "delegation",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, { sessionId: input.sessionId });
          const { subagentsMayDelegate } = yield* connection.request("thread.delegation", {
            threadId: loaded.threadId,
          });
          return { subagentsMayDelegate };
        }),
      ),
    /** What a Thread's Agent reads when it may not start other Agents; null when it may. */
    delegationRefusal: (threadId: string) =>
      owned(
        "delegation",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          return (yield* connection.request("thread.delegation", { threadId })).refusal;
        }),
      ),
    compact: (input: import("../../shared/agent-runtime-api").AgentRuntimeCompactInput) =>
      ownedWrite(
        "compact",
        Effect.gen(function* () {
          if (!validId(input.requestId))
            return yield* failure("compact", "Request identity is invalid");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input, true);
          const invocation = yield* messageInvocation;
          return yield* connection.request("thread.compact", {
            ...(Object.keys(invocation).length ? { messageInvocation: invocation } : {}),
            threadId: loaded.threadId,
            requestId: input.requestId,
            ...(input.failedRunId === undefined ? {} : { failedRunId: input.failedRunId }),
          });
        }),
      ),
    readWindowsSandbox: (
      input: AgentRuntimeOperations["providers.windows-sandbox.read"]["input"],
    ) =>
      owned(
        "windows-sandbox",
        Effect.flatMap(options.connect, (connection) =>
          connection.request("providers.windows-sandbox.read", input),
        ),
      ),
    setupWindowsSandbox: (
      input: AgentRuntimeOperations["providers.windows-sandbox.setup"]["input"],
    ) =>
      owned(
        "windows-sandbox",
        Effect.flatMap(options.connect, (connection) =>
          connection.request("providers.windows-sandbox.setup", input),
        ),
      ),
    cancelWindowsSandbox: (
      input: AgentRuntimeOperations["providers.windows-sandbox.cancel"]["input"],
    ) =>
      owned(
        "windows-sandbox",
        Effect.flatMap(options.connect, (connection) =>
          connection.request("providers.windows-sandbox.cancel", input),
        ),
      ),
    assertModelPolicy: (
      selection: AgentRuntimeLaunch["modelSelection"],
      origin: "person" | "nodex-agent" | "agent" | "automatic",
      caller?: { readonly threadId: string; readonly runId?: string | null },
    ) =>
      owned(
        "model-policy",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          yield* connection.request("models.assert", {
            modelSelection: selection,
            origin,
            ...(caller ? { caller } : {}),
          });
        }),
      ),
    runningCreditModels: () =>
      owned(
        "models.running-credit",
        options.whileRunning
          ? options
              .whileRunning(
                Effect.gen(function* () {
                  const connection = yield* options.connect;
                  return yield* connection.request("models.running-credit", {});
                }),
              )
              .pipe(Effect.map((rows) => rows ?? []))
          : Effect.succeed([]),
      ),
    predictionChanges: options.predictionChanges ?? Stream.never,
    catalogInvalidations: options.providerCatalog?.invalidations ?? Stream.never,
    catalogChanges: (options.providerCatalog?.served ?? Stream.never).pipe(
      Stream.map((providers) =>
        JSON.stringify(
          providers.map((provider) => [
            provider.instanceId,
            provider.displayName,
            provider.enabled,
            provider.installed,
            provider.auth.status,
            provider.status,
            provider.availability,
            provider.models.map(({ slug, name, isDefault }) => [slug, name, isDefault]),
          ]),
        ),
      ),
      Stream.changes,
      Stream.map(() => undefined),
      Stream.merge(options.providerCatalog?.invalidations ?? Stream.never),
    ),
    inboxOriginChat: (sessionId: string) =>
      owned(
        "inbox-origin",
        Effect.gen(function* () {
          const session = yield* workspace.getProjectSession(sessionId);
          if (!session) return null;
          const reference = session.executionRef;
          const bound = reference
            ? yield* readBoundThread(reference.threadId).pipe(Effect.orElseSucceed(() => null))
            : null;
          const owned =
            bound?.sessionId === sessionId &&
            bound.connection.identity.runtimeId === reference?.runtimeId
              ? bound
              : null;
          const cwd = owned
            ? (owned.thread.executionLocation?.cwd ??
              owned.thread.worktreePath ??
              (yield* projectScope(session.projectId, false)).workspaceRoot)
            : null;
          const [live, folder] = yield* Effect.all(
            [
              owned && !session.archived && !owned.thread.archivedAt
                ? owned.connection
                    .request("thread.fork-source", { threadId: owned.thread.id })
                    .pipe(Effect.orElseSucceed(() => null))
                : Effect.succeed(null),
              cwd ? Effect.promise(() => probeWorkspaceFolder(cwd)) : Effect.succeed(null),
            ],
            { concurrency: 2 },
          );
          return {
            title: session.displayTitle,
            project_id: session.projectId,
            archived: session.archived || session.thread?.archived === true,
            state: owned
              ? owned.thread.activeRunId
                ? ("working" as const)
                : ("idle" as const)
              : session.thread?.statusType === "active"
                ? ("working" as const)
                : session.thread?.statusType === "idle"
                  ? ("idle" as const)
                  : null,
            instance_id: owned?.thread.modelSelection.instanceId ?? null,
            can_fork: live !== null && !session.decisionRun,
            workspace_exists: cwd ? folder !== null : null,
            has_git: cwd ? Boolean(folder?.repository) : null,
          };
        }),
      ),
    skillsForWorkspace: (input: AgentRuntimeOperations["providers.skills.read"]["input"]) =>
      owned(
        "workspace-skills",
        options.connect.pipe(
          Effect.flatMap((connection) => connection.request("providers.skills.read", input)),
        ),
      ),
    skillDestinationForSession: (sessionId: string) =>
      owned(
        "session-skills",
        Effect.gen(function* () {
          const session = yield* workspace.getProjectSession(sessionId);
          if (!session?.executionRef || session.archived) return null;
          const connection = yield* options.connect;
          const { thread } = yield* targetInfo(connection, { sessionId });
          if (!thread.executionLocation?.cwd) return null;
          return {
            instanceId: thread.modelSelection.instanceId,
            cwd: thread.executionLocation.cwd,
          };
        }),
      ),
    catalog: (input: AgentRuntimeOperations["providers.read"]["input"] = {}) =>
      owned(
        "catalog",
        Effect.gen(function* () {
          const named = input.instanceIds;
          if (!input.refresh) {
            const live = yield* liveCatalog(input);
            if (live) return live;
          }
          const known =
            input.refresh || !options.providerCatalog
              ? null
              : yield* options.providerCatalog.lastKnown;
          const selected = named
            ? known?.filter((provider) => named.includes(provider.instanceId))
            : known;
          if (selected && selected.every((provider) => !provider.checkPending))
            return yield* projectCatalog(selected);
          const connection = yield* options.connect;
          const providers = yield* connection.request("providers.read", input);
          // Only a whole catalog stands in for the process while it is stopped.
          if (options.providerCatalog && !named) yield* options.providerCatalog.record(providers);
          return yield* projectCatalog(providers);
        }),
      ),
    /** Signs the named Agents out of the sign-in their own CLI keeps; answers their new state. */
    logoutProviders: (instanceIds: readonly string[]) =>
      owned(
        "logout",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          return yield* connection.request("providers.logout", { instanceIds });
        }),
      ),
    /** Updates the installation this Agent runs on; answers the version it reports afterwards. */
    updateProvider: (input: AgentRuntimeOperations["providers.update"]["input"]) =>
      owned(
        "update",
        options.connect.pipe(
          Effect.flatMap((connection) => connection.request("providers.update", input)),
        ),
      ),
    /**
     * The catalog Nodex already knows, without starting execution: a running process answers
     * live (and the answer is kept), a stopped one is represented by the kept catalog, and null
     * means nothing current is known yet.
     */
    knownCatalog: () =>
      owned(
        "catalog",
        Effect.gen(function* () {
          const live = yield* liveCatalog({});
          if (live) return live;
          const saved = options.providerCatalog ? yield* options.providerCatalog.saved : null;
          return saved === null ? null : yield* projectCatalog(saved);
        }),
      ),
    /** A provider read only while execution already runs; null when it is stopped. */
    catalogWhileRunning: (input: AgentRuntimeOperations["providers.read"]["input"]) =>
      owned("catalog", liveCatalog(input)),
    nativeChildWork: (
      input: import("../../shared/agent-runtime-api").AgentRuntimeNativeChildWorkTarget,
    ) =>
      owned(
        "native-child-work",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const { threadId } = yield* targetInfo(connection, input);
          return yield* connection.request("native-child-work.read", { threadId });
        }),
      ),
    workflowRun: (input: import("../../shared/agent-runtime-api").AgentRuntimeWorkflowRunTarget) =>
      owned(
        "workflow-run",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const { threadId } = yield* targetInfo(connection, input);
          return yield* connection.request("workflow-run.read", { threadId });
        }),
      ),
    history: (
      input: AgentRuntimeSessionTarget &
        Omit<AgentRuntimeOperations["thread.history"]["input"], "threadId">,
    ): Effect.Effect<AgentHistoryPage, AgentRuntimeApplicationError> =>
      owned(
        "history",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          return yield* connection.request("thread.history", {
            threadId: loaded.threadId,
            cursor: input.cursor,
            ...(input.throughEntryId === undefined ? {} : { throughEntryId: input.throughEntryId }),
            ...(input.conversationOnly === undefined
              ? {}
              : { conversationOnly: input.conversationOnly }),
          });
        }),
      ),
    /** Reads only the selected visible items; Session reads never hydrate a UI snapshot. */
    timeline: (
      input: AgentRuntimeSessionTarget &
        Omit<AgentRuntimeOperations["thread.timeline"]["input"], "threadId">,
    ) =>
      owned(
        "timeline",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          const { sessionId: _sessionId, threadId: _threadId, ...window } = input;
          return yield* connection.request("thread.timeline", {
            ...window,
            threadId: loaded.threadId,
          });
        }),
      ),
    /**
     * Prompt status for a glance at a Page: it reads only while execution runs unless the caller
     * asks to start it, and reads each chat's root Thread without opening or repairing it.
     */
    promptTurns: (input: PromptTurnsInput) =>
      owned(
        "prompt-turns",
        Effect.gen(function* () {
          const connection = input.start
            ? yield* options.connect
            : yield* options.currentConnection;
          if (!connection) return null;
          return yield* readPromptTurns(connection, input.targets, (sessionId) =>
            readAuthorizedBinding(connection, sessionId).pipe(
              Effect.map((binding): string | null => binding.runtime_thread_id),
              // A chat this caller cannot read, or that runs elsewhere, has no Turn to show.
              Effect.catchTag("AgentRuntimeApplicationError", () => Effect.succeed(null)),
            ),
          );
        }),
      ),
    promptIndex: (input: AgentRuntimeSessionTarget) =>
      owned(
        "prompt-index",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* followingTarget(connection, input);
          return yield* connection.request("thread.prompt-index", { threadId: loaded.threadId });
        }),
      ),
    readDetails: (
      input: AgentRuntimeSessionTarget &
        Omit<AgentRuntimeOperations["thread.read-details"]["input"], "threadId">,
    ) =>
      owned(
        "read-details",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          return yield* connection.request("thread.read-details", {
            threadId: loaded.threadId,
            runLimit: input.runLimit,
            ...(input.runId === undefined ? {} : { runId: input.runId }),
            ...(input.beforeOrdinal === undefined ? {} : { beforeOrdinal: input.beforeOrdinal }),
          });
        }),
      ),
    execution: (
      input: AgentRuntimeSessionTarget & {
        readonly runId?: string | null;
        readonly messageId?: string;
      },
    ) =>
      owned(
        "execution",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          return yield* connection.request("thread.execution", {
            threadId: loaded.threadId,
            ...(input.runId === undefined ? {} : { runId: input.runId }),
            ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
          });
        }),
      ),
    waitExecution: (
      input: AgentRuntimeSessionTarget & {
        readonly runId: string | null;
        readonly afterRevision: string;
        readonly timeoutMs: number;
      },
    ) =>
      owned(
        "wait-execution",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          return yield* connection.request("thread.execution.wait", {
            threadId: loaded.threadId,
            runId: input.runId,
            afterRevision: input.afterRevision,
            timeoutMs: input.timeoutMs,
          });
        }),
      ),
    progress: (input: AgentRuntimeSessionTarget & { readonly runId?: string }) =>
      owned(
        "progress",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          return yield* connection.request("thread.progress", {
            threadId: loaded.threadId,
            ...(input.runId === undefined ? {} : { runId: input.runId }),
          });
        }),
      ),
    overview: (
      input: AgentRuntimeSessionTarget &
        Omit<AgentRuntimeOperations["tasks.overview"]["input"], "threadId">,
    ) =>
      ownedOpenRead(
        "overview",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          return yield* connection.request("tasks.overview", {
            threadId: loaded.threadId,
            ...(input.activeCursor === undefined ? {} : { activeCursor: input.activeCursor }),
            ...(input.terminalCursor === undefined ? {} : { terminalCursor: input.terminalCursor }),
          });
        }),
      ),
    usage: (input: AgentRuntimeUsageInput) =>
      ownedOpenRead(
        "usage",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          return yield* connection.request("thread.usage", {
            threadId: loaded.threadId,
            ...(input.runId === undefined ? {} : { runId: input.runId }),
          });
        }),
      ),
    /**
     * Each named chat's latest reply as row text. Core names the chats this reader may see and
     * their executions in one read; the execution owner answers every reply in one more.
     */
    replyPreviews: (input: {
      readonly sessionIds: readonly string[];
      readonly archived?: boolean;
      readonly presentation?: "notification";
    }) =>
      ownedOpenRead(
        "reply-previews",
        Effect.gen(function* () {
          const sessionIds = [...new Set(input.sessionIds)];
          if (
            sessionIds.length > CHAT_REPLY_PREVIEW_BATCH_LIMIT ||
            !sessionIds.every((sessionId) => validId(sessionId))
          )
            return yield* failure("reply-previews", "Session identities are invalid");
          if (sessionIds.length === 0) return [];
          const connection = yield* options.connect;
          const listed = yield* host(
            core.workspace.read({
              kind: "session_window",
              archived: input.archived ?? false,
              order: "identity",
              session_ids: sessionIds,
              window: { first: sessionIds.length },
            }),
          );
          if (listed.value.kind !== "session_window")
            return yield* failure("reply-previews", "Core returned the wrong chat list");
          const sessionByThread = new Map(
            listed.value.sessions.items.flatMap(({ task }) => {
              const execution = task.session.execution_ref;
              return execution?.runtime_id === connection.identity.runtimeId
                ? [[execution.thread_id, task.session.id] as const]
                : [];
            }),
          );
          if (sessionByThread.size === 0) return [];
          const replies = yield* connection.request("threads.latest-replies", {
            threadIds: [...sessionByThread.keys()],
          });
          // The Markdown parser stays out of the code Main runs before its first window.
          const { presentChatReplyPreview } = yield* Effect.promise(
            () => import("../../shared/chat-reply-preview-text"),
          );
          return replies.flatMap((reply) => {
            const sessionId = sessionByThread.get(reply.threadId);
            const copy =
              input.presentation === "notification"
                ? resolveCodexTurnNotificationReply({
                    lastAgentMessage: reply.text,
                    heartbeatAssistantMessage: parseCodexHeartbeatAssistantMessage(reply.text),
                  })
                : reply.text;
            const text = copy && presentChatReplyPreview(copy);
            return sessionId && text ? [{ sessionId, text }] : [];
          });
        }),
      ),
    messageAttachment: (
      input: AgentRuntimeSessionTarget & {
        readonly messageId: string;
        readonly attachmentId: string;
      },
    ) =>
      owned(
        "message-attachment",
        Effect.gen(function* () {
          if (!validId(input.messageId) || !validId(input.attachmentId))
            return yield* failure("message-attachment", "Attachment identity is invalid");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          return yield* connection.request("thread.message-attachment", {
            threadId: loaded.threadId,
            messageId: input.messageId,
            attachmentId: input.attachmentId,
          });
        }),
      ),
    attachment: (
      input: AgentRuntimeSessionTarget & {
        readonly itemId: string;
        readonly attachmentId: string;
        readonly sourceThreadId?: string;
      },
    ) =>
      owned(
        "attachment",
        Effect.gen(function* () {
          if (
            !validId(input.itemId) ||
            !validId(input.attachmentId) ||
            (input.sourceThreadId !== undefined && !validId(input.sourceThreadId))
          )
            return yield* failure("attachment", "Attachment identity is invalid");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          const queuedMessageId = readQueuedMessageAttachmentAddress(input.itemId);
          if (queuedMessageId !== null) {
            if (input.sourceThreadId !== loaded.threadId) return null;
            return yield* connection.request("thread.message-attachment", {
              threadId: loaded.threadId,
              messageId: queuedMessageId,
              attachmentId: input.attachmentId,
            });
          }
          return yield* connection.request("thread.attachment", {
            threadId: loaded.threadId,
            itemId: input.itemId,
            attachmentId: input.attachmentId,
            ...(input.sourceThreadId === undefined ? {} : { sourceThreadId: input.sourceThreadId }),
          });
        }),
      ),
    item: (
      input: AgentRuntimeSessionTarget & {
        readonly itemId: string;
        readonly sourceThreadId?: string;
        readonly full?: true;
      },
    ): Effect.Effect<AgentTurnItem | null, AgentRuntimeApplicationError> =>
      owned(
        "item",
        Effect.gen(function* () {
          const connection = yield* options.connect;
          if (
            !validId(input.itemId) ||
            (input.sourceThreadId !== undefined && !validId(input.sourceThreadId))
          )
            return yield* failure("item", "Item identity is invalid");
          const loaded = yield* targetInfo(connection, input);
          return yield* connection.request(input.full ? "thread.item.full" : "thread.item", {
            threadId: loaded.threadId,
            itemId: input.itemId,
            ...(input.sourceThreadId === undefined ? {} : { sourceThreadId: input.sourceThreadId }),
          });
        }),
      ),
    acknowledgeRead: (
      input: AgentRuntimeSessionTarget & {
        readonly items: AgentRuntimeOperations["thread.acknowledge-read"]["input"]["items"];
      },
    ) =>
      owned(
        "acknowledge-read",
        Effect.gen(function* () {
          const provenance = yield* CoreApplicationAgent;
          if (provenance?.authority.runtime?.turn_kind !== "run" || input.items.length === 0)
            return { acknowledged: 0 };
          yield* validateCaller();
          const connection = yield* options.connect;
          if (connection.identity.runtimeId !== provenance.authority.runtime.runtime_id)
            return yield* failure("acknowledge-read", "Calling execution store changed");
          const target = yield* targetInfo(connection, input);
          return yield* connection.request("thread.acknowledge-read", {
            callerThreadId: provenance.authority.thread_id,
            callerRunId: provenance.authority.turn_id,
            threadId: target.threadId,
            items: input.items,
          });
        }),
      ),
    /** Complete typed item JSON in resumable slices, including outputs withheld from timelines. */
    itemContent: (
      input: AgentRuntimeSessionTarget &
        Omit<AgentRuntimeOperations["thread.item.content"]["input"], "threadId">,
    ) =>
      owned(
        "item-content",
        Effect.gen(function* () {
          if (
            !validId(input.itemId) ||
            (input.sourceThreadId !== undefined && !validId(input.sourceThreadId))
          )
            return yield* failure("item-content", "Item identity is invalid");
          const connection = yield* options.connect;
          const loaded = yield* targetInfo(connection, input);
          const { sessionId: _sessionId, threadId: _threadId, ...slice } = input;
          return yield* connection.request("thread.item.content", {
            ...slice,
            threadId: loaded.threadId,
          });
        }),
      ),
  };
});

export class AgentRuntimeApplication extends Context.Service<
  AgentRuntimeApplication,
  Effect.Success<ReturnType<typeof make>>
>()("nodex/main/agent-runtime/AgentRuntimeApplication") {}
export const layer = (options: AgentRuntimeApplicationOptions) =>
  Layer.effect(AgentRuntimeApplication, make(options));
