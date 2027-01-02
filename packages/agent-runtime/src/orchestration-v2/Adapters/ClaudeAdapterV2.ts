import {
  SESSION_SKILLS_PLUGIN_NAME,
  systemPromptPluginIds,
  type SessionPlugins,
} from "../../../../../src/shared/agent-plugins/session-plugins.ts";
import { decideClaudeNativePluginOverrides } from "./ClaudePluginConfig.ts";
import {
  restrictions as claudeModelRestrictions,
  verifyClaudeModelPolicy,
} from "../../nodex/ClaudeModelPolicy.ts";
// @effect-diagnostics nodeBuiltinImport:off -- native permission reasons contain terminal control sequences
import { stripVTControlCharacters } from "node:util";
import { fromLenientJson } from "@nodex/runtime-shared/schemaJson";
import * as BoundedQueue from "@nodex/runtime-shared/BoundedQueue";
import { providerPromptForInteraction } from "@nodex/provider-core/server/orchestrationInstructions";
import { makeProviderTextDeltaCoalescer } from "./ProviderTextDeltaCoalescer.ts";
import { claudeMcpToolCall } from "./ClaudeMcpToolCall.ts";
import {
  dynamicToolTitle,
  formatReadToolLabel,
  formatSearchToolLabel,
} from "@nodex/runtime-shared/toolActivity";
import { field, text } from "../unknownField.ts";
import { summarizeWorkflowRun } from "../workflowRunPresentation.ts";
import { parseClaudeWorkflowMeta } from "./claudeWorkflowMeta.ts";
import {
  admitWorkflowTranscriptLine,
  initialWorkflowAgentTranscriptCursor,
  makeWorkflowTranscriptBudget,
  unwrapWorkflowMemberPrompt,
  followWorkflowAgentTranscript,
  type WorkflowTranscriptLine,
} from "../workflowAgentTranscript.ts";
import {
  CLAUDE_WORKFLOW_TASK_TYPE,
  hasClaudeWorkflowSnapshot,
  mergeClaudeWorkflowProgress,
  parseClaudeWorkflowRunHandles,
} from "./claudeWorkflowProgress.ts";

import { toolReadImagePath } from "@nodex/runtime-shared/filePreview";
import {
  fileChangeDetail,
  fileChangeItemFields,
  fileChangesFromPatch,
  unifiedHunksText,
  type StructuredHunk,
} from "@nodex/runtime-shared/fileChanges";
import {
  ClaudeModelRequests,
  type ClaudeModelRequest,
} from "../../provider/ClaudeModelRequests.ts";
import { normalizeClaudeTurnTokenUsage } from "../../provider/ClaudeTurnTokenUsage.ts";
import { loadClaudeAgentSdk } from "../../provider/ClaudeAgentSdk.ts";
import { formatModelSlugName } from "@nodex/runtime-shared/model";
import {
  claudeModelMatches,
  claudeResponseModel,
  queryClaudeAppliedSettings,
  type ClaudeAppliedSettings,
} from "../../provider/ClaudeAppliedSettings.ts";
import { readClaudeWebSearchResults } from "../../provider/ClaudeWebSearch.ts";
import * as ClaudeSessionHistory from "../../provider/ClaudeSessionHistory.ts";
import { createClaudeSessionStores } from "../../provider/ClaudeSessionStore.ts";
import { SIDE_CHAT_BOUNDARY_TEXT } from "../../nodex/SideChat.ts";
import type {
  CanUseTool,
  HookCallback,
  ForkSessionOptions,
  ForkSessionResult,
  SessionMutationOptions,
  Options as ClaudeQueryOptions,
  PermissionMode,
  PermissionResult,
  PermissionUpdate,
  ElicitationRequest,
  ElicitationResult,
  Query as ClaudeQuery,
  Settings as ClaudeSdkSettings,
  SDKAssistantMessage,
  SDKAPIRetryMessage,
  SDKControlGetContextUsageResponse,
  SDKInformationalMessage,
  SDKMessage,
  SDKRateLimitInfo,
  SDKResultError,
  SDKResultMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  AskUserQuestionInput,
  WebSearchOutput,
} from "@anthropic-ai/claude-agent-sdk/sdk-tools";
import { parseCliArgs } from "@nodex/runtime-shared/cliArgs";
import { AgentScope } from "@nodex/runtime-shared/AgentScope";
import * as HostProcess from "@nodex/runtime-shared/HostProcess";
import {
  CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
  formatClaudeResumeCompactionQuestion,
} from "@nodex/runtime-shared/claudeCompaction";
import {
  type ChatAttachment,
  ClaudeSettings,
  defaultInstanceIdForDriver,
  type ModelSelection,
  type OrchestrationV2ContextOverhead,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderFailure,
  OrchestrationV2ProviderGoal,
  type OrchestrationV2ProviderChatGrants,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2PlanStep,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2ProviderRetry,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2UserInputQuestion,
  type OrchestrationV2Subagent,
  type OrchestrationV2SystemPrompt,
  type OrchestrationV2AppThread,
  type OrchestrationV2SubagentWorkflow,
  type OrchestrationV2WorkflowRunHandles,
  type OrchestrationV2TurnItem,
  ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderRequestKind,
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
  type ProviderApprovalFullAccessOverride,
  type ProviderUserInputAnswers,
  type ProviderThreadId,
  type RunId,
  type ThreadId,
} from "@nodex/runtime-contracts";

import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Layer from "effect/Layer";
import { ClaudePredictions } from "../ClaudePredictions.ts";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { resolveAttachmentPath, resolveSeparateOriginalPath } from "../../attachmentStore.ts";
import {
  keepViewedImage,
  type ViewedPictureSource,
  viewedToolOutputImage,
} from "../viewedImageCopy.ts";
import {
  checkClaudeCodeExecutable,
  readClaudeExecutableRevision,
  resolveClaudeSdkExecutablePath,
} from "../../provider/Drivers/ClaudeExecutable.ts";
import { planClaudeSkillDispatch } from "../../provider/Drivers/ClaudeSkillDispatch.ts";
import { selectedDesktopSkill } from "@nodex/provider-core/server/desktopToolInstructions";
import { discoverClaudeSkills } from "../../provider/Drivers/ClaudeSkills.ts";
import { compileClaudeModelSelection, type ClaudeLiveSelection } from "../../claudeModelOptions.ts";
import * as ServerConfig from "../../config.ts";
import { expandHomePath } from "@nodex/provider-core/server/pathExpansion";
import {
  claudeSignedOutMessage,
  makeClaudeEnvironment,
  resolveClaudeHomePath,
} from "../../provider/Drivers/ClaudeHome.ts";
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  resolveClaudeCatalogContextWindowTokens,
  type ClaudeModelCatalog,
  getClaudeCatalogModelCapabilities,
  resolveClaudeModelSlug,
  scopeClaudeModelCatalog,
} from "../../provider/ClaudeModelCatalog.ts";
import {
  boundProviderEventForLogging,
  shouldPersistProviderEvent,
} from "../../provider/EventNdjsonLogger.ts";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import * as ProviderEventLoggers from "@nodex/provider-core/server/ProviderEventLoggers";
import {
  claudeRateLimitEventToUpdate,
  type ClaudeScopedLimitNames,
} from "../../provider/claudeUsageLimits.ts";
import type { ManagedServerProvider } from "@nodex/provider-core/server/snapshot";
import { mergeProviderInstanceEnvironment } from "@nodex/provider-core/server/instanceEnvironment";
import { buildRuntimeInstructions } from "@nodex/provider-core/server/runtimeInstructions";
import { NODEX_APP_MCP_SERVER } from "../../mcp/NodexAppMcpServer.ts";
import {
  mcpToolPresentation,
  normalizeMcpText,
  publicMcpToolInput,
} from "@nodex/provider-core/server/mcpToolPresentation";
import * as McpProviderSession from "@nodex/provider-core/server/mcpSession";
import * as McpProviderSessions from "@nodex/provider-core/server/McpProviderSessions";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import {
  makeProviderFailure,
  makeProviderRetryTurnItem,
} from "@nodex/provider-core/server/failure";
import { turnScopedSelectionTransition } from "@nodex/provider-core/server/selectionTransition";
import { providerMessageTextWithAttachmentPaths } from "@nodex/provider-core/server/attachmentPrompt";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@nodex/provider-core/server/adapterDriver";
import {
  type BackgroundWorkReport,
  backgroundWorkNotification,
} from "@nodex/provider-core/server/notification";
import * as ProviderContinuationRequests from "@nodex/provider-core/server/ProviderContinuationRequests";
import {
  makeSubagentChildThread,
  makeSubagentConversationArtifacts,
  subagentThreadTitle,
} from "@nodex/provider-core/server/subagentProjection";

export const CLAUDE_PROVIDER = ProviderDriverKind.make("claudeAgent");
export const CLAUDE_AGENT_SDK_QUERY_PROTOCOL = "claude-agent-sdk.query" as const;

function claudeContextWindow(
  catalog: ClaudeModelCatalog,
  modelSelection: ModelSelection,
): number | null {
  return resolveClaudeCatalogContextWindowTokens(catalog, modelSelection) ?? null;
}

interface ClaudeCacheCreation {
  readonly ephemeral_1h_input_tokens: number;
  readonly ephemeral_5m_input_tokens: number;
}

// Claude Code writes 1h cache entries on a subscription within its limits and
// 5m entries otherwise (API key, Bedrock, Vertex, extra usage). A response
// that wrote nothing leaves the TTL unknown.
function claudePromptCacheTtlMs(
  cacheCreation: ClaudeCacheCreation | null | undefined,
): number | undefined {
  if (!cacheCreation) return undefined;
  if (cacheCreation.ephemeral_1h_input_tokens > 0) return 60 * 60_000;
  if (cacheCreation.ephemeral_5m_input_tokens > 0) return 5 * 60_000;
  return undefined;
}

export function claudeProviderTurnTokenUsage(
  usage: {
    readonly input_tokens: number;
    readonly cache_creation_input_tokens?: number | null;
    readonly cache_read_input_tokens?: number | null;
    readonly cache_creation?: ClaudeCacheCreation | null;
    readonly output_tokens: number;
  },
  maxTokens: number | null,
  updatedAt: string,
) {
  const inputTokens =
    usage.input_tokens +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0);
  const outputTokens = usage.output_tokens;
  const promptCacheTtlMs = claudePromptCacheTtlMs(usage.cache_creation);
  return {
    usedTokens: inputTokens + outputTokens,
    maxTokens,
    inputTokens,
    cachedInputTokens: usage.cache_read_input_tokens ?? 0,
    outputTokens,
    reasoningOutputTokens: 0,
    ...(promptCacheTtlMs === undefined ? {} : { promptCacheTtlMs }),
    updatedAt,
  };
}

const CONTEXT_OVERHEAD_KIND: Readonly<
  Record<string, keyof OrchestrationV2ContextOverhead | undefined>
> = {
  system_prompt: "systemPrompt",
  system_tools: "tools",
  mcp_tools: "tools",
  mcp_instructions: "tools",
  memory_files: "instructions",
  skills: "skills",
  custom_agents: "skills",
};

/** The rest of the context is the conversation, which each reply measures exactly. */
export function claudeContextOverhead(
  categories: SDKControlGetContextUsageResponse["categories"],
): OrchestrationV2ContextOverhead | undefined {
  const overhead = { systemPrompt: 0, tools: 0, instructions: 0, skills: 0 };
  for (const { id, kind, tokens } of categories) {
    const part = id === undefined ? undefined : CONTEXT_OVERHEAD_KIND[id];
    if (kind === "used" && part !== undefined && Number.isFinite(tokens) && tokens > 0)
      overhead[part] += Math.round(tokens);
  }
  // Every session has a system prompt, so without one the categories were not recognized.
  return overhead.systemPrompt === 0 ? undefined : overhead;
}
export const CLAUDE_DEFAULT_INSTANCE_ID = defaultInstanceIdForDriver(CLAUDE_PROVIDER);
const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
// Entry extensions the Claude SDK runs through node instead of executing.
const CLAUDE_SCRIPT_EXTENSIONS = [".js", ".mjs", ".tsx", ".ts", ".jsx"];
const CLAUDE_INITIALIZE_TIMEOUT = "90 seconds";
// How long a continuation run waits for Claude to open the wake turn it was
// offered for before it settles on its own.
const CLAUDE_WAKE_TURN_START_DEADLINE = "2 minutes";

export const ClaudeProviderCapabilitiesV2 = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: true,
    supportsRuntimeModeSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,

    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: false,
    canRollbackThread: true,
    canForkThread: true,
    canForkFromTurn: true,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: false,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsActiveSteering: true,
    supportsBoundarySteering: true,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: true,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: true,
    streamsToolOutput: false,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: true,
    supportsDynamicToolCallbacks: true,
  },
  approvals: {
    supportsCommandApproval: true,
    supportsFileReadApproval: true,
    supportsFileChangeApproval: true,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: true,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: true,
    // Current Claude Code has no list of its own, so Nodex gives the Agent `update_steps`. Lists
    // from versions that still ship one are projected all the same.
    emitsTodoList: false,
    emitsProposedPlan: true,
    supportsStructuredQuestions: true,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: true,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: true,
    canWaitForSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: true,
    acceptsDeveloperContext: true,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: true,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: null,
    replacesSystemPrompt: true,
  },
  checkpointing: {
    appCanCheckpointFilesystem: true,
    supportsNestedCheckpointScopes: true,
    providerCanRollbackConversation: true,
    providerRollbackReturnsSnapshot: true,
    providerCanReadConversationSnapshot: false,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "weak",
    nativeItemIds: "strong",
    nativeRequestIds: "strong",
  },
  runtimePolicy: {
    enforcement: "native",
  },
} satisfies OrchestrationV2ProviderCapabilities;

const CLAUDE_CODE_PRESET_TOOLS = {
  type: "preset",
  preset: "claude_code",
} satisfies NonNullable<ClaudeQueryOptions["tools"]>;

export type ClaudeAgentSdkQueryToolList = ReadonlyArray<string>;
export interface ClaudeAgentSdkQueryPresetTools {
  readonly type: "preset";
  readonly preset: "claude_code";
}
export type ClaudeAgentSdkQueryTools = ClaudeAgentSdkQueryToolList | ClaudeAgentSdkQueryPresetTools;

function claudeAgentSdkQueryToolsForSdk(
  tools: ClaudeAgentSdkQueryTools,
): NonNullable<ClaudeQueryOptions["tools"]> {
  if (isClaudeAgentSdkQueryToolList(tools)) {
    return [...tools];
  }
  return { type: tools.type, preset: tools.preset };
}

function isClaudeAgentSdkQueryToolList(
  tools: ClaudeAgentSdkQueryTools,
): tools is ClaudeAgentSdkQueryToolList {
  return Array.isArray(tools);
}

type ClaudeAgentSdkThreadIdentity =
  | {
      readonly sessionId: string;
      readonly resume?: never;
    }
  | {
      readonly sessionId?: never;
      readonly resume: string;
    };

export type ClaudeAgentSdkQueryOptions = Omit<
  ClaudeQueryOptions,
  "maxTurns" | "model" | "permissionMode" | "resume" | "sessionId" | "tools"
> & {
  readonly model: string;
  readonly tools: NonNullable<ClaudeQueryOptions["tools"]>;
  readonly permissionMode: NonNullable<ClaudeQueryOptions["permissionMode"]>;
} & ClaudeAgentSdkThreadIdentity;

export interface ClaudeAgentSdkQueryOpenInput {
  readonly options: ClaudeAgentSdkQueryOptions;
  readonly threadId: ThreadId;
  readonly providerSessionId: OrchestrationV2ProviderSession["id"];
}

export interface ClaudeAgentSdkQuerySession {
  readonly messages: Stream.Stream<SDKMessage, ClaudeAgentSdkQueryRunnerError>;
  readonly offer: (message: SDKUserMessage) => Effect.Effect<void, ClaudeAgentSdkQueryRunnerError>;
  readonly applySelection: (
    selection: ClaudeLiveSelection,
  ) => Effect.Effect<void, ClaudeAgentSdkQueryRunnerError>;
  /** Replace the host's current Project Sources without restarting the native process. */
  readonly setHostPermissions: (
    permissions: ClaudeHostPermissions,
  ) => Effect.Effect<void, ClaudeAgentSdkQueryRunnerError>;
  /** What Claude Code reports it is actually running with. */
  readonly readAppliedSettings: Effect.Effect<
    ClaudeAppliedSettings | null,
    ClaudeAgentSdkQueryRunnerError
  >;
  /**
   * Native occupancy and the window Claude Code measures it against. That window is
   * where the conversation compacts, which can be far below the model's capacity and
   * changes with the conversation. "summary" answers from local state in milliseconds,
   * "full" counts tokens through the API.
   */
  readonly readContextUsage?: (detail: "summary" | "full") => Effect.Effect<
    {
      readonly usedTokens: number;
      readonly maxTokens: number;
      readonly overhead?: OrchestrationV2ContextOverhead | undefined;
    },
    ClaudeAgentSdkQueryRunnerError
  >;
  readonly setPermissionMode: (
    mode: PermissionMode,
  ) => Effect.Effect<PermissionMode, ClaudeAgentSdkQueryRunnerError>;
  readonly stopTask: (taskId: string) => Effect.Effect<void, ClaudeAgentSdkQueryRunnerError>;
  readonly getTaskOutput?: (taskId: string) => Effect.Effect<
    {
      readonly output: string;
      readonly total_bytes: number;
      readonly truncated: boolean;
    },
    ClaudeAgentSdkQueryRunnerError
  >;
  readonly interrupt: Effect.Effect<void, ClaudeAgentSdkQueryRunnerError>;
  readonly close: Effect.Effect<void, ClaudeAgentSdkQueryRunnerError>;
}

export type { ClaudeLiveSelection } from "../../claudeModelOptions.ts";

export const claudeLiveSelectionsEqual = (
  left: ClaudeLiveSelection,
  right: ClaudeLiveSelection,
): boolean =>
  left.model === right.model &&
  left.effortLevel === right.effortLevel &&
  left.fastMode === right.fastMode &&
  left.ultracode === right.ultracode;

type ClaudeQueryStreamExit = Exit.Exit<void, ClaudeAgentSdkQueryRunnerError>;

export class ClaudeAgentSdkQueryRunnerError extends Schema.TaggedError<ClaudeAgentSdkQueryRunnerError>()(
  "ClaudeAgentSdkQueryRunnerError",
  {
    method: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Claude Agent SDK query failed.";
  }
}

export class ClaudeNativeSessionUnavailableError extends Schema.TaggedError<ClaudeNativeSessionUnavailableError>()(
  "ClaudeNativeSessionUnavailableError",
  { sessionId: Schema.String },
) {
  override get message(): string {
    return `Claude session ${this.sessionId} has no conversation to resume.`;
  }
}

export class ClaudeModelNotAppliedError extends Schema.TaggedError<ClaudeModelNotAppliedError>()(
  "ClaudeModelNotAppliedError",
  { requested: Schema.String, applied: Schema.NullOr(Schema.String) },
) {
  override get message(): string {
    const requested = formatModelSlugName(this.requested);
    return this.applied === null
      ? `Claude Code could not confirm ${requested}. The message was not sent.`
      : `Claude Code selected ${formatModelSlugName(this.applied)}. Your message for ${requested} was not sent.`;
  }
}

export class ClaudeBackgroundWorkBlocksQueryReplacementError extends Schema.TaggedError<ClaudeBackgroundWorkBlocksQueryReplacementError>()(
  "ClaudeBackgroundWorkBlocksQueryReplacementError",
  {},
) {
  override get message(): string {
    return "Claude is still running background agents or commands, and this model or setting change would end them. Wait for them to finish, or press Stop, then send the message again.";
  }
}

class ClaudeNativePluginConflict extends Schema.TaggedError<ClaudeNativePluginConflict>()(
  "ClaudeNativePluginConflict",
  { identity: Schema.String },
) {
  override get message(): string {
    return `Claude Code and Nodex both enable the Plugin "${this.identity}". Disable one copy before retrying.`;
  }
}

export interface ClaudeAgentSdkQueryRunnerShape {
  readonly allocateSessionId: Effect.Effect<string, ClaudeAgentSdkQueryRunnerError>;
  readonly sessionHistoryAvailable?: (
    input: ClaudeSessionHistory.ClaudeSessionHistoryInput,
  ) => Effect.Effect<boolean, ClaudeAgentSdkQueryRunnerError>;
  readonly open: (
    input: ClaudeAgentSdkQueryOpenInput,
  ) => Effect.Effect<ClaudeAgentSdkQuerySession, ClaudeAgentSdkQueryRunnerError>;
  readonly forkSession: (
    input: ClaudeAgentSdkSessionForkInput,
  ) => Effect.Effect<ForkSessionResult, ClaudeAgentSdkQueryRunnerError>;
  readonly deleteSession: (
    input: ClaudeAgentSdkSessionDeleteInput,
  ) => Effect.Effect<void, ClaudeAgentSdkQueryRunnerError>;
  /** The tool call that launched a subagent, read from the CLI's session storage. */
  readonly subagentLaunchToolUseId: (
    input: ClaudeAgentSdkSubagentLookupInput,
  ) => Effect.Effect<string | null, ClaudeAgentSdkQueryRunnerError>;
  readonly assertComplete: Effect.Effect<void, ClaudeAgentSdkQueryRunnerError>;
}

export class ClaudeAgentSdkQueryRunner extends Context.Service<
  ClaudeAgentSdkQueryRunner,
  ClaudeAgentSdkQueryRunnerShape
>()("nodex/runtime/orchestration-v2/Adapters/ClaudeAdapterV2/ClaudeAgentSdkQueryRunner") {}

export interface ClaudeAgentSdkSessionForkInput {
  readonly configDirectory?: string;
  readonly sessionId: string;
  readonly options: ForkSessionOptions;
  readonly threadId: ThreadId;
  readonly providerSessionId: OrchestrationV2ProviderSession["id"];
}

export interface ClaudeAgentSdkSessionDeleteInput extends Omit<
  ClaudeAgentSdkSessionForkInput,
  "options" | "threadId" | "providerSessionId"
> {
  readonly options: SessionMutationOptions;
}

export interface ClaudeAgentSdkSubagentLookupInput {
  readonly configDirectory?: string;
  readonly sessionId: string;
  readonly agentId: string;
  readonly dir: string | null;
  readonly threadId: ThreadId;
  readonly providerSessionId: OrchestrationV2ProviderSession["id"];
}

const isClaudeAgentSdkQueryRunnerError = Schema.is(ClaudeAgentSdkQueryRunnerError);
const isProviderAdapterRuntimeRequestResponseError = Schema.is(
  ProviderAdapter.ProviderAdapterRuntimeRequestResponseError,
);
const isProviderAdapterRollbackThreadError = Schema.is(
  ProviderAdapter.ProviderAdapterRollbackThreadError,
);

function queryRunnerError(cause: unknown, method: string): ClaudeAgentSdkQueryRunnerError {
  return isClaudeAgentSdkQueryRunnerError(cause)
    ? cause
    : new ClaudeAgentSdkQueryRunnerError({ cause, method });
}

function closeClaudeQuery(queryRuntime: ClaudeQuery) {
  return Effect.try({
    try: () => queryRuntime.close(),
    catch: (cause) => queryRunnerError(cause, "close"),
  });
}

// Iterate the Query itself, not query[Symbol.asyncIterator]() (the raw
// sdkMessages generator). The raw generator's return() queues behind the
// in-flight read of the next CLI message and never settles while the CLI is
// idle, deadlocking stream interruption (and with it, session scope close).
// Query.return() runs cleanup() first, which closes the transport and
// unblocks that read.
export function claudeQueryMessages(queryRuntime: ClaudeQuery): AsyncIterable<SDKMessage, void> {
  return { [Symbol.asyncIterator]: () => queryRuntime };
}

export interface ClaudeAgentSdkLoggedQueryOptions {
  readonly model: ClaudeAgentSdkQueryOptions["model"];
  readonly tools: ClaudeAgentSdkQueryOptions["tools"];
  readonly permissionMode: ClaudeAgentSdkQueryOptions["permissionMode"];
  readonly sessionId?: string;
  readonly resume?: string;
  readonly resumeSessionAt?: ClaudeAgentSdkQueryOptions["resumeSessionAt"];
  readonly cwd?: ClaudeAgentSdkQueryOptions["cwd"];
  readonly allowedTools?: ClaudeAgentSdkQueryOptions["allowedTools"];
  readonly disallowedTools?: ClaudeAgentSdkQueryOptions["disallowedTools"];
  readonly settings?: ClaudeAgentSdkQueryOptions["settings"];
  readonly effort?: ClaudeAgentSdkQueryOptions["effort"];
  readonly includePartialMessages?: true;
  readonly pathToClaudeCodeExecutable?: ClaudeAgentSdkQueryOptions["pathToClaudeCodeExecutable"];
  readonly hasExtraArgs?: true;
  readonly allowDangerouslySkipPermissions?: true;
  readonly hasCanUseTool?: true;
  readonly hasEnvironment?: true;
  readonly hasMcpServers?: true;
}

export type ClaudeAgentSdkProtocolLogEvent =
  | {
      readonly direction: "outgoing";
      readonly stage: "decoded";
      readonly payload: {
        readonly type: "query.open";
        readonly options: ClaudeAgentSdkLoggedQueryOptions;
      };
    }
  | {
      readonly direction: "outgoing";
      readonly stage: "decoded";
      readonly payload: {
        readonly type: "prompt.offer";
        readonly message: SDKUserMessage;
      };
    }
  | {
      readonly direction: "outgoing";
      readonly stage: "decoded";
      readonly payload: {
        readonly type: "query.apply_flag_settings";
        readonly settings:
          | ClaudeLiveSelection
          | { readonly permissions: NonNullable<ClaudeSdkSettings["permissions"]> };
      };
    }
  | {
      readonly direction: "outgoing";
      readonly stage: "decoded";
      readonly payload: {
        readonly type: "query.set_permission_mode";
        readonly mode: PermissionMode;
      };
    }
  | {
      readonly direction: "outgoing";
      readonly stage: "decoded";
      readonly payload: {
        readonly type: "query.stop_task";
        readonly taskId: string;
      };
    }
  | {
      readonly direction: "outgoing";
      readonly stage: "decoded";
      readonly payload: {
        readonly type: "query.interrupt";
      };
    }
  | {
      readonly direction: "outgoing";
      readonly stage: "decoded";
      readonly payload: {
        readonly type: "query.close";
      };
    }
  | {
      readonly direction: "outgoing";
      readonly stage: "decoded";
      readonly payload: {
        readonly type: "session.fork";
        readonly sessionId: string;
        readonly options: ForkSessionOptions;
      };
    }
  | {
      readonly direction: "incoming";
      readonly stage: "decoded";
      readonly payload: {
        readonly type: "session.forked";
        readonly sessionId: string;
      };
    }
  | {
      readonly direction: "outgoing";
      readonly stage: "decoded";
      readonly payload: {
        readonly type: "subagent.lookup";
        readonly sessionId: string;
        readonly agentId: string;
      };
    }
  | {
      readonly direction: "incoming";
      readonly stage: "decoded";
      readonly payload: {
        readonly type: "subagent.found";
        readonly toolUseId: string | null;
      };
    }
  | {
      readonly direction: "incoming";
      readonly stage: "decoded";
      readonly payload: SDKMessage;
    };

export type ClaudeAgentSdkProtocolLogger = (
  event: ClaudeAgentSdkProtocolLogEvent,
) => Effect.Effect<void>;

export function loggedClaudeQueryOptions(
  options: ClaudeAgentSdkQueryOptions,
): ClaudeAgentSdkLoggedQueryOptions {
  return {
    model: options.model,
    tools: options.tools,
    permissionMode: options.permissionMode,
    ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
    ...(options.resume === undefined ? {} : { resume: options.resume }),
    ...(options.resumeSessionAt === undefined ? {} : { resumeSessionAt: options.resumeSessionAt }),
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.allowedTools === undefined ? {} : { allowedTools: options.allowedTools }),
    ...(options.disallowedTools === undefined ? {} : { disallowedTools: options.disallowedTools }),
    ...(options.settings === undefined ? {} : { settings: options.settings }),
    ...(options.effort === undefined ? {} : { effort: options.effort }),
    ...(options.includePartialMessages === true ? { includePartialMessages: true } : {}),
    ...(options.pathToClaudeCodeExecutable === undefined
      ? {}
      : { pathToClaudeCodeExecutable: options.pathToClaudeCodeExecutable }),
    ...(options.extraArgs === undefined ? {} : { hasExtraArgs: true }),
    ...(options.allowDangerouslySkipPermissions === true
      ? { allowDangerouslySkipPermissions: true }
      : {}),
    ...(options.canUseTool === undefined ? {} : { hasCanUseTool: true }),
    ...(options.env === undefined ? {} : { hasEnvironment: true }),
    ...(options.mcpServers === undefined ? {} : { hasMcpServers: true }),
  };
}

export function makeClaudeAgentSdkProtocolLogger(input: {
  readonly nativeEventLogger: ProviderEventLoggers.EventNdjsonLogger | undefined;
  readonly threadId: ThreadId;
  readonly providerSessionId: OrchestrationV2ProviderSession["id"];
}): ClaudeAgentSdkProtocolLogger | undefined {
  const { nativeEventLogger } = input;
  if (nativeEventLogger === undefined) {
    return undefined;
  }

  return (event) => {
    if (!shouldPersistProviderEvent("native", event)) return Effect.void;
    return nativeEventLogger
      .write(
        {
          provider: CLAUDE_PROVIDER,
          protocol: CLAUDE_AGENT_SDK_QUERY_PROTOCOL,
          kind: "protocol",
          providerSessionId: input.providerSessionId,
          event: boundProviderEventForLogging(event),
        },
        input.threadId,
      )
      .pipe(Effect.ignore);
  };
}

export const layerQueryRunner: Layer.Layer<
  ClaudeAgentSdkQueryRunner,
  never,
  Crypto.Crypto | FileSystem.FileSystem | Path.Path | ProviderEventLoggers.ProviderEventLoggers
> = Layer.effect(
  ClaudeAgentSdkQueryRunner,
  Effect.gen(function* () {
    const queryRunnerScope = yield* Scope.Scope;
    const crypto = yield* Crypto.Crypto;
    const { native: nativeEventLogger } = yield* ProviderEventLoggers.ProviderEventLoggers;
    const agentScope = yield* AgentScope;
    const sessionStores = createClaudeSessionStores();
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    /** The Claude home that holds a chat's history: its instance's, or the person's own. */
    const claudeHome = Effect.fnUntraced(function* (
      input: { readonly configDirectory?: string },
      cwd: string | null,
    ) {
      const configured = path.resolve(
        cwd ?? ".",
        input.configDirectory?.trim() || path.join(yield* HostProcess.HomeDirectory, ".claude"),
      );
      return yield* fileSystem
        .realPath(configured)
        .pipe(
          Effect.catch((cause) =>
            cause.reason._tag === "NotFound" ? Effect.succeed(configured) : Effect.fail(cause),
          ),
        );
    });
    const standaloneHistoryPath = Effect.fnUntraced(function* (
      input: { readonly configDirectory?: string },
      cwd: string | null,
    ) {
      if (input.configDirectory === undefined) return undefined;
      return yield* fileSystem.realPath(path.resolve(cwd ?? ".", input.configDirectory));
    });

    return ClaudeAgentSdkQueryRunner.of({
      sessionHistoryAvailable: (input) =>
        ClaudeSessionHistory.available(input).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.mapError((cause) => queryRunnerError(cause, "sessionHistoryAvailable")),
        ),
      allocateSessionId: crypto
        .randomUUIDv4()
        .pipe(Effect.mapError((cause) => queryRunnerError(cause, "allocateSessionId"))),
      open: Effect.fn("ClaudeAgentSdkQueryRunner.open")(function* (
        input: ClaudeAgentSdkQueryOpenInput,
      ) {
        const sdk = yield* Effect.tryPromise({
          try: loadClaudeAgentSdk,
          catch: (cause) => queryRunnerError(cause, "query"),
        });
        const protocolLogger = makeClaudeAgentSdkProtocolLogger({
          nativeEventLogger,
          threadId: input.threadId,
          providerSessionId: input.providerSessionId,
        });
        const logProtocolEvent = (event: ClaudeAgentSdkProtocolLogEvent) =>
          protocolLogger === undefined ? Effect.void : protocolLogger(event);
        const promptQueue = yield* BoundedQueue.make<
          SDKUserMessage,
          ClaudeAgentSdkQueryRunnerError
        >({
          label: "Claude prompts",
          maxBytes: BoundedQueue.MAX_PROMPT_BYTES,
          mapOverflow: (cause) => queryRunnerError(cause, "prompt.admission"),
        });
        const prompt = BoundedQueue.stream(promptQueue).pipe(
          Stream.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause) ? Stream.empty : Stream.failCause(cause),
          ),
          Stream.toAsyncIterable,
        );
        // The SDK sends MCP configuration in initialize over stdin. Credentials
        // stay out of the CLI's argv and the environment inherited by tools.
        const queryOptions = input.options;
        // The SDK spawns a native binary as `path ...executableArgs ...sdkArgs`,
        // which lets the agent scope wrapper go in front of the CLI while the
        // SDK keeps its own stderr capture and exit reporting. The SDK runs a
        // script entry through node instead, so those launch unwrapped.
        const binaryPath = queryOptions.pathToClaudeCodeExecutable;
        const launch =
          binaryPath === undefined ||
          CLAUDE_SCRIPT_EXTENSIONS.some((ext) => binaryPath.endsWith(ext))
            ? undefined
            : yield* agentScope.wrap({
                command: binaryPath,
                args: [],
                name: "claude",
                threadId: input.threadId,
                env: queryOptions.env,
              });
        const options =
          launch === undefined || launch.args.length === 0
            ? queryOptions
            : {
                ...queryOptions,
                pathToClaudeCodeExecutable: launch.command,
                executableArgs: [...launch.args, ...(queryOptions.executableArgs ?? [])],
              };
        // The CLI is running once query() returns, so it is closed if anything
        // before the session is handed out fails or is interrupted.
        yield* Effect.tryPromise({
          try: () => verifyClaudeModelPolicy(options, (input) => sdk.resolveSettings(input)),
          catch: (cause) => queryRunnerError(cause, "model-policy"),
        });
        const queryRuntime = yield* Effect.uninterruptibleMask((restore) =>
          Effect.try({
            try: () => sdk.query({ prompt, options }),
            catch: (cause) => queryRunnerError(cause, "query"),
          }).pipe(
            Effect.tap((queryRuntime) =>
              restore(
                Effect.gen(function* () {
                  if (queryOptions.mcpServers !== undefined) {
                    // The SDK holds the first prompt for initialize. Bound that
                    // wait here; if it rejects, the message stream owns the
                    // native startup result and the process error.
                    yield* Effect.tryPromise(() => queryRuntime.initializationResult()).pipe(
                      Effect.ignore,
                      Effect.timeoutOrElse({
                        duration: CLAUDE_INITIALIZE_TIMEOUT,
                        orElse: () =>
                          Effect.fail(
                            queryRunnerError(
                              "Claude Code did not answer initialize.",
                              "initialize",
                            ),
                          ),
                      }),
                    );
                  }
                  yield* logProtocolEvent({
                    direction: "outgoing",
                    stage: "decoded",
                    payload: {
                      type: "query.open",
                      options: loggedClaudeQueryOptions(input.options),
                    },
                  });
                }),
              ).pipe(
                Effect.onError(() =>
                  BoundedQueue.shutdown(promptQueue).pipe(
                    Effect.andThen(closeClaudeQuery(queryRuntime)),
                    Effect.ignore,
                  ),
                ),
              ),
            ),
          ),
        );

        const messages = yield* BoundedQueue.make<SDKMessage, ClaudeAgentSdkQueryRunnerError>({
          label: "Claude SDK raw messages",
          ...BoundedQueue.AGENT_OUTPUT_BUDGET,
          mapOverflow: (cause) => queryRunnerError(cause, "message.admission"),
        });
        // Drain the SDK independently of application consumers: its own iterator
        // buffer must never become the backlog when event persistence is slow.
        const rawMessagePump = yield* Stream.fromAsyncIterable(
          claudeQueryMessages(queryRuntime),
          (cause) => queryRunnerError(cause, "fromAsyncIterable"),
        ).pipe(
          Stream.filter(isClaudeFrameConsumed),
          Stream.runForEach((message) =>
            BoundedQueue.offer(messages, message).pipe(
              Effect.flatMap((accepted) =>
                accepted
                  ? Effect.void
                  : BoundedQueue.failure(messages).pipe(
                      Effect.flatMap((failure) =>
                        Effect.fail(
                          Option.getOrElse(failure, () =>
                            queryRunnerError("Message intake closed", "message.admission"),
                          ),
                        ),
                      ),
                    ),
              ),
            ),
          ),
          Effect.matchEffect({
            onSuccess: () => BoundedQueue.end(messages),
            onFailure: (error) =>
              BoundedQueue.fail(messages, error).pipe(
                Effect.andThen(closeClaudeQuery(queryRuntime)),
                Effect.ignore,
              ),
          }),
          Effect.forkIn(queryRunnerScope),
        );
        return {
          messages: BoundedQueue.stream(messages).pipe(
            Stream.tap((message) =>
              logProtocolEvent({ direction: "incoming", stage: "decoded", payload: message }),
            ),
            Stream.mapEffect((message) =>
              message.type === "system" && message.subtype === "mirror_error"
                ? Effect.fail(queryRunnerError(message.error, "sessionStore.append"))
                : Effect.succeed(message),
            ),
          ),
          offer: (message) =>
            BoundedQueue.offer(promptQueue, message).pipe(
              Effect.flatMap((accepted) =>
                accepted
                  ? Effect.void
                  : BoundedQueue.failure(promptQueue).pipe(
                      Effect.flatMap((failure) =>
                        Effect.fail(
                          Option.getOrElse(failure, () =>
                            queryRunnerError("Prompt intake closed", "prompt.admission"),
                          ),
                        ),
                      ),
                    ),
              ),
              Effect.tap(() =>
                logProtocolEvent({
                  direction: "outgoing",
                  stage: "decoded",
                  payload: {
                    type: "prompt.offer",
                    message,
                  },
                }),
              ),
            ),
          applySelection: (selection) =>
            Effect.tryPromise({
              // The SDK's flag layer accepts the whole choice in one control request.
              try: () =>
                queryRuntime.applyFlagSettings(
                  selection as Parameters<ClaudeQuery["applyFlagSettings"]>[0],
                ),
              catch: (cause) => queryRunnerError(cause, "applyFlagSettings"),
            }).pipe(
              Effect.tap(() =>
                logProtocolEvent({
                  direction: "outgoing",
                  stage: "decoded",
                  payload: { type: "query.apply_flag_settings", settings: selection },
                }),
              ),
            ),
          setHostPermissions: (host) => {
            // Flag settings shallow-merge permissions. Preserve the caller's own
            // inline rules and directories while replacing only the host's.
            const permissions =
              typeof queryOptions.settings === "object"
                ? queryOptions.settings.permissions
                : undefined;
            const allow = [...new Set([...(permissions?.allow ?? []), ...host.allow])];
            const settings = {
              permissions: {
                ...permissions,
                ...(allow.length === 0 ? {} : { allow }),
                additionalDirectories: [
                  ...new Set([
                    ...(permissions?.additionalDirectories ?? []),
                    ...host.sourceRoots,
                    ...host.directories,
                  ]),
                ],
              },
            };
            return Effect.tryPromise({
              try: () => queryRuntime.applyFlagSettings(settings),
              catch: (cause) => queryRunnerError(cause, "setHostPermissions"),
            }).pipe(
              Effect.tap(() =>
                logProtocolEvent({
                  direction: "outgoing",
                  stage: "decoded",
                  payload: { type: "query.apply_flag_settings", settings },
                }),
              ),
            );
          },
          readContextUsage: (detail) =>
            Effect.tryPromise({
              try: () => queryRuntime.getContextUsage({ detail }),
              catch: (cause) => queryRunnerError(cause, "getContextUsage"),
            }).pipe(
              Effect.map((usage) => ({
                usedTokens: usage.totalTokens,
                maxTokens: usage.maxTokens,
                overhead: claudeContextOverhead(usage.categories),
              })),
            ),
          readAppliedSettings: Effect.tryPromise({
            try: () => queryClaudeAppliedSettings(queryRuntime),
            catch: (cause) => queryRunnerError(cause, "getSettings"),
          }),
          setPermissionMode: (mode) =>
            Effect.tryPromise({
              try: () => queryRuntime.setPermissionMode(mode),
              catch: (cause) => queryRunnerError(cause, "setPermissionMode"),
            }).pipe(
              Effect.map((response) => response?.mode ?? mode),
              Effect.tap(() =>
                logProtocolEvent({
                  direction: "outgoing",
                  stage: "decoded",
                  payload: {
                    type: "query.set_permission_mode",
                    mode,
                  },
                }),
              ),
            ),
          stopTask: (taskId) =>
            Effect.tryPromise({
              try: () => queryRuntime.stopTask(taskId),
              catch: (cause) => queryRunnerError(cause, "stopTask"),
            }).pipe(
              Effect.tap(() =>
                logProtocolEvent({
                  direction: "outgoing",
                  stage: "decoded",
                  payload: { type: "query.stop_task", taskId },
                }),
              ),
            ),
          getTaskOutput: (taskId) =>
            Effect.tryPromise({
              try: async () => {
                // The pinned SDK implements this control request but omits it from Query's public type.
                const getTaskOutput = Reflect.get(queryRuntime, "getTaskOutput");
                if (typeof getTaskOutput !== "function")
                  throw new Error("Task output is unavailable.");
                const output: unknown = await Reflect.apply(getTaskOutput, queryRuntime, [taskId]);
                return Schema.decodeUnknownSync(
                  Schema.Struct({
                    output: Schema.String.check(Schema.isMaxLength(8192)),
                    total_bytes: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
                    truncated: Schema.Boolean,
                  }),
                )(output);
              },
              catch: (cause) => queryRunnerError(cause, "getTaskOutput"),
            }),
          interrupt: Effect.tryPromise({
            try: () => queryRuntime.interrupt(),
            catch: (cause) => queryRunnerError(cause, "interrupt"),
          }).pipe(
            Effect.tap(() =>
              logProtocolEvent({
                direction: "outgoing",
                stage: "decoded",
                payload: {
                  type: "query.interrupt",
                },
              }),
            ),
          ),
          close: BoundedQueue.shutdown(promptQueue).pipe(
            Effect.andThen(closeClaudeQuery(queryRuntime)),
            Effect.andThen(Fiber.interrupt(rawMessagePump)),
            // An interrupted pump never reports its end; readers see it here, so a stopped
            // Turn settles now instead of after the close timeout.
            Effect.andThen(BoundedQueue.end(messages)),
            Effect.asVoid,
            Effect.tap(() =>
              logProtocolEvent({
                direction: "outgoing",
                stage: "decoded",
                payload: {
                  type: "query.close",
                },
              }),
            ),
          ),
        } satisfies ClaudeAgentSdkQuerySession;
      }),
      forkSession: Effect.fn("ClaudeAgentSdkQueryRunner.forkSession")(function* (
        input: ClaudeAgentSdkSessionForkInput,
      ) {
        const protocolLogger = makeClaudeAgentSdkProtocolLogger({
          nativeEventLogger,
          threadId: input.threadId,
          providerSessionId: input.providerSessionId,
        });
        const logProtocolEvent = (event: ClaudeAgentSdkProtocolLogEvent) =>
          protocolLogger === undefined ? Effect.void : protocolLogger(event);
        yield* logProtocolEvent({
          direction: "outgoing",
          stage: "decoded",
          payload: {
            type: "session.fork",
            sessionId: input.sessionId,
            options: input.options,
          },
        });
        // Standalone SDK operations do not inherit query({ env }). Bind their
        // storage explicitly so concurrent Claude instances never share history.
        const home = yield* claudeHome(input, input.options.dir ?? null).pipe(
          Effect.mapError((cause) => queryRunnerError(cause, "forkSession")),
        );
        const result = yield* Effect.tryPromise({
          try: async () => {
            const sdk = await loadClaudeAgentSdk();
            return sessionStores(home).fork(
              (sessionStore) =>
                sdk.forkSession(input.sessionId, { ...input.options, sessionStore }),
              { personal: input.configDirectory === undefined },
            );
          },
          catch: (cause) => queryRunnerError(cause, "forkSession"),
        });
        yield* logProtocolEvent({
          direction: "incoming",
          stage: "decoded",
          payload: {
            type: "session.forked",
            sessionId: result.sessionId,
          },
        });
        return result;
      }),
      deleteSession: Effect.fn("ClaudeAgentSdkQueryRunner.deleteSession")(function* (
        input: ClaudeAgentSdkSessionDeleteInput,
      ) {
        const home = yield* claudeHome(input, input.options.dir ?? null).pipe(
          Effect.mapError((cause) => queryRunnerError(cause, "deleteSession")),
        );
        yield* Effect.tryPromise({
          try: async () =>
            (await loadClaudeAgentSdk()).deleteSession(input.sessionId, {
              ...input.options,
              sessionStore: sessionStores(home),
            }),
          catch: (cause) => queryRunnerError(cause, "deleteSession"),
        });
      }),
      subagentLaunchToolUseId: Effect.fn("ClaudeAgentSdkQueryRunner.subagentLaunchToolUseId")(
        function* (input: ClaudeAgentSdkSubagentLookupInput) {
          const protocolLogger = makeClaudeAgentSdkProtocolLogger({
            nativeEventLogger,
            threadId: input.threadId,
            providerSessionId: input.providerSessionId,
          });
          const logProtocolEvent = (event: ClaudeAgentSdkProtocolLogEvent) =>
            protocolLogger === undefined ? Effect.void : protocolLogger(event);
          yield* logProtocolEvent({
            direction: "outgoing",
            stage: "decoded",
            payload: {
              type: "subagent.lookup",
              sessionId: input.sessionId,
              agentId: input.agentId,
            },
          });
          // The CLI stamps every message of a subagent's transcript with the
          // tool call that launched it; one message is enough.
          const historyPath = yield* standaloneHistoryPath(input, input.dir).pipe(
            Effect.mapError((cause) => queryRunnerError(cause, "getSubagentMessages")),
          );
          const messages = yield* Effect.tryPromise({
            try: async () =>
              (await loadClaudeAgentSdk()).getSubagentMessages(input.sessionId, input.agentId, {
                ...(input.dir === null ? {} : { dir: input.dir }),
                ...(historyPath === undefined ? {} : { sessionStore: sessionStores(historyPath) }),
                limit: 1,
              }),
            catch: (cause) => queryRunnerError(cause, "getSubagentMessages"),
          });
          const toolUseId = messages[0]?.parent_tool_use_id ?? null;
          yield* logProtocolEvent({
            direction: "incoming",
            stage: "decoded",
            payload: { type: "subagent.found", toolUseId },
          });
          return toolUseId;
        },
      ),
      assertComplete: Effect.void,
    });
  }),
);

// Claude Code normally delegates Grep to ripgrep, but matches task-output filters
// with its embedded picomatch. Reject repeated extglobs before that path can run.
const guardBundledClaudeGrep: HookCallback = async (input) => {
  if (input.hook_event_name !== "PreToolUse" || input.tool_name !== "Grep") return {};
  const glob = field(input.tool_input, "glob");
  if (typeof glob !== "string" || !/[*+]\(/.test(glob)) return {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "Retry Grep with a file glob that does not use repeated extglobs.",
    },
  };
};

/**
 * The chat's own prompt stands where Claude Code's would, and what Nodex and the person add follows
 * whichever is used. Claude Code otherwise records the first prompt of a conversation and sends it
 * for good, so `snapshot: false` is what lets an edit to those additions reach a chat that has
 * started. An unchanged prompt renders the same bytes, which keeps its cache.
 */
function claudeSystemPrompt(input: {
  readonly systemPrompt?: OrchestrationV2SystemPrompt | undefined;
  readonly hasAppTools: boolean;
  readonly hostInstructions?: string;
  readonly hostOrchestrationInstructions?: string;
}): NonNullable<ClaudeAgentSdkQueryOptions["systemPrompt"]> {
  const guidance =
    input.systemPrompt?.nodex === false
      ? ""
      : buildRuntimeInstructions({ harness: "Claude Code" }) +
        (input.hasAppTools ? (input.hostOrchestrationInstructions ?? "") : "");
  const append = [guidance, input.hostInstructions].filter(Boolean).join("\n\n");
  const own = input.systemPrompt?.text;
  return own == null
    ? { type: "preset", preset: "claude_code", append, snapshot: false }
    : { type: "custom", prompt: [own, append].filter(Boolean).join("\n\n"), snapshot: false };
}

/** Claude Code reads CLAUDE.md files and its own memory unless these say otherwise. */
const CLAUDE_WITHOUT_INSTRUCTION_FILES = {
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
} as const;

export function makeClaudeQueryOptions(input: {
  readonly modelCatalog?: import("../../provider/ClaudeModelCatalog.ts").ClaudeModelCatalog;
  readonly hostInstructions?: string;
  readonly hostOrchestrationInstructions?: string;
  readonly systemPrompt?: OrchestrationV2SystemPrompt | undefined;
  readonly modelSelection: ModelSelection;
  readonly nativeThreadId: string;
  readonly resume: boolean;
  readonly resumeSessionAt?: string;
  readonly cwd: string | null;
  /**
   * The attachments dir grant lets the agent Read/copy pasted images at the
   * paths appended to the turn text, without an approval prompt. It is a leaf
   * directory holding only attachment files; siblings like secrets/ and
   * state.sqlite stay ungranted.
   */
  readonly attachmentsDir?: string;
  readonly settings?: ClaudeSettings;
  readonly sdkSettings?: string | ClaudeSdkSettings;
  readonly environment?: NodeJS.ProcessEnv;
  readonly mcpServers?: ClaudeQueryOptions["mcpServers"];
  readonly plugins?: ClaudeQueryOptions["plugins"];
  readonly tools?: ClaudeAgentSdkQueryTools;
  readonly allowedTools?: ReadonlyArray<string>;
  readonly disallowedTools?: ReadonlyArray<string>;
  readonly permissionMode?: PermissionMode;
  readonly allowDangerouslySkipPermissions?: true;
  readonly canUseTool?: CanUseTool;
  readonly onElicitation?: ClaudeQueryOptions["onElicitation"];
  readonly hooks?: ClaudeQueryOptions["hooks"];
  readonly onUserDialog?: ClaudeQueryOptions["onUserDialog"];
  readonly supportedDialogKinds?: ClaudeQueryOptions["supportedDialogKinds"];
}): ClaudeAgentSdkQueryOptions {
  const compiledSelection = compileClaudeModelSelection(
    input.modelSelection,
    input.modelCatalog ??
      scopeClaudeModelCatalog(BUNDLED_CLAUDE_MODEL_CATALOG, input.settings?.customModels ?? []),
    input.settings?.modelTraits,
  );
  const {
    "permission-mode": _launchArgPermissionMode,
    "dangerously-skip-permissions": _launchArgSkipPermissions,
    // The SDK's extra arguments can override its typed model and policy options.
    model: _launchArgModel,
    "managed-settings": _launchArgManagedSettings,
    ...extraArgs
  } = input.settings === undefined ? {} : parseCliArgs(input.settings.launchArgs).flags;
  const requestThinkingSummaries =
    compiledSelection.settings.alwaysThinkingEnabled !== false &&
    extraArgs["thinking-display"] !== "omitted";
  if (requestThinkingSummaries && extraArgs["thinking-display"] === undefined) {
    extraArgs["thinking-display"] = "summarized";
  }
  const threadIdentity: ClaudeAgentSdkThreadIdentity = input.resume
    ? { resume: input.nativeThreadId }
    : { sessionId: input.nativeThreadId };
  const selectedTools = input.tools ?? CLAUDE_CODE_PRESET_TOOLS;
  const chatSettings = {
    ...compiledSelection.settings,
    // Claude Code's commit and pull request rules belong to the prompt the person replaced.
    ...(input.systemPrompt?.text == null ? {} : { includeGitInstructions: false }),
  } as ClaudeSdkSettings;
  const selectionSettings = Object.keys(chatSettings).length === 0 ? undefined : chatSettings;
  const querySettings =
    selectionSettings === undefined
      ? input.sdkSettings
      : typeof input.sdkSettings === "object" && input.sdkSettings !== null
        ? ({ ...input.sdkSettings, ...selectionSettings } as ClaudeSdkSettings)
        : selectionSettings;
  const effectiveQuerySettings =
    input.settings?.autoCompactWindow === undefined || input.settings.autoCompactWindow.length === 0
      ? querySettings
      : ({
          ...(typeof querySettings === "object" && querySettings !== null ? querySettings : {}),
          autoCompactWindow: Number(input.settings.autoCompactWindow),
        } as ClaudeSdkSettings);
  const executable = input.settings?.isolated
    ? input.settings.claudeCode?.executable
    : input.settings?.binaryPath;
  const hooks: ClaudeQueryOptions["hooks"] =
    !input.settings?.isolated && executable
      ? input.hooks
      : {
          ...input.hooks,
          PreToolUse: [
            ...(input.hooks?.PreToolUse ?? []),
            { matcher: "Grep", hooks: [guardBundledClaudeGrep], onFailure: "block" },
          ],
        };
  const options: ClaudeAgentSdkQueryOptions = {
    model: compiledSelection.apiModelId,
    tools: claudeAgentSdkQueryToolsForSdk(selectedTools),
    permissionMode: input.permissionMode ?? "acceptEdits",
    ...(input.allowDangerouslySkipPermissions === true
      ? { allowDangerouslySkipPermissions: true }
      : {}),
    includePartialMessages: true,
    ...(compiledSelection.effort === undefined
      ? {}
      : {
          effort: compiledSelection.effort as NonNullable<ClaudeQueryOptions["effort"]>,
        }),
    ...threadIdentity,
    ...(input.resumeSessionAt === undefined ? {} : { resumeSessionAt: input.resumeSessionAt }),
    ...(input.allowedTools === undefined ? {} : { allowedTools: [...input.allowedTools] }),
    ...(input.disallowedTools === undefined ? {} : { disallowedTools: [...input.disallowedTools] }),
    ...(input.canUseTool === undefined ? {} : { canUseTool: input.canUseTool }),
    ...(input.onElicitation === undefined ? {} : { onElicitation: input.onElicitation }),
    ...(hooks === undefined ? {} : { hooks }),
    ...(requestThinkingSummaries
      ? {
          thinking: { type: "adaptive" as const, display: "summarized" as const },
          settings:
            typeof effectiveQuerySettings === "string"
              ? effectiveQuerySettings
              : {
                  ...effectiveQuerySettings,
                  showThinkingSummaries: true,
                },
        }
      : effectiveQuerySettings === undefined
        ? {}
        : { settings: effectiveQuerySettings }),
    // The oldest Claude Code Nodex runs cannot take settings over stdin, and these hold no secrets.
    settingsDelivery: "argv",
    ...(input.onUserDialog === undefined ? {} : { onUserDialog: input.onUserDialog }),
    ...(input.supportedDialogKinds === undefined
      ? {}
      : { supportedDialogKinds: input.supportedDialogKinds }),
    ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
    ...(input.environment === undefined ? {} : { env: input.environment }),
    ...(input.settings?.isolated ? { settingSources: [] } : {}),
    ...(input.mcpServers === undefined ? {} : { mcpServers: input.mcpServers }),
    ...(input.plugins === undefined ? {} : { plugins: input.plugins }),
    systemPrompt: claudeSystemPrompt({
      ...input,
      hasAppTools: input.mcpServers?.[NODEX_APP_MCP_SERVER] !== undefined,
    }),
    ...(Object.keys(extraArgs).length === 0 ? {} : { extraArgs }),
  };
  const additionalDirectories = [
    ...(input.cwd === null ? [] : [input.cwd]),
    ...(input.attachmentsDir === undefined ? [] : [input.attachmentsDir]),
  ];
  const withDirectories =
    additionalDirectories.length === 0 ? options : { ...options, additionalDirectories };
  return input.cwd === null ? withDirectories : { ...withDirectories, cwd: input.cwd };
}

/** Claude names MCP tools `mcp__<server>__<tool>`; native call capture keys on this prefix. */
const CLAUDE_NODEX_APP_TOOL_PREFIX = `mcp__${NODEX_APP_MCP_SERVER}__`;
/** The Desktop Tool runtime's server name; its skills address `mcp__node_repl__js`. */
const CLAUDE_DESKTOP_TOOL_MCP_SERVER = "node_repl";
const CLAUDE_NODEX_APP_TOOL_MATCHER = `${CLAUDE_NODEX_APP_TOOL_PREFIX}.*`;

// Claude Code aborts an HTTP MCP call after 60 s ("The operation timed out.")
// unless the server config sets `timeout`. Session and task waits can block for
// an hour, so the provider leaves time for the server's final observation and reply.
export const CLAUDE_NODEX_APP_TOOL_TIMEOUT_MS = 65 * 60 * 1_000;

// The MCP credential travels over CLI stdin, never argv or environment.
export function claudeMcpQueryOverrides(input: {
  readonly mcpSession: McpProviderSession.McpProviderSessionConfig | undefined;
  readonly allowedTools?: ReadonlyArray<string>;
}): {
  readonly allowedTools?: ReadonlyArray<string>;
  readonly mcpServers?: ClaudeQueryOptions["mcpServers"];
  readonly plugins?: ClaudeQueryOptions["plugins"];
} {
  const session = input.mcpSession;
  if (session === undefined) {
    return input.allowedTools === undefined ? {} : { allowedTools: input.allowedTools };
  }
  const registeredTools = (session.registeredToolNames ?? []).map(
    (name) => `${CLAUDE_NODEX_APP_TOOL_PREFIX}${name}`,
  );
  const desktop = session.desktopTools;
  const allowedTools =
    input.allowedTools === undefined && registeredTools.length === 0 && desktop === undefined
      ? undefined
      : Array.from(
          new Set([
            ...(input.allowedTools ?? []).filter(
              (tool) => tool !== `${CLAUDE_NODEX_APP_TOOL_PREFIX}*`,
            ),
            ...registeredTools,
            // The Runtime authorizes Desktop Tool calls and presents approvals itself.
            ...(desktop === undefined ? [] : [`mcp__${CLAUDE_DESKTOP_TOOL_MCP_SERVER}__*`]),
          ]),
        );
  const httpServer = (url: string) => ({
    type: "http" as const,
    url,
    headers: { Authorization: session.authorizationHeader },
    timeout: CLAUDE_NODEX_APP_TOOL_TIMEOUT_MS,
  });
  return {
    ...(allowedTools === undefined ? {} : { allowedTools }),
    mcpServers: {
      [NODEX_APP_MCP_SERVER]: httpServer(session.endpoint),
      ...(desktop === undefined
        ? {}
        : { [CLAUDE_DESKTOP_TOOL_MCP_SERVER]: httpServer(desktop.endpoint) }),
    },
    ...(desktop === undefined
      ? {}
      : {
          plugins: desktop.pluginRoots.map((path) => ({
            type: "local" as const,
            path,
            skipMcpDiscovery: true,
          })),
        }),
  };
}

export function claudePluginQueryDecision(
  live: { readonly key: string | null } | null,
  key: string | null,
): "open" | "reuse" | "add-when-idle" | "revoke-and-reopen" {
  if (live === null) return "open";
  if (live.key === key) return "reuse";
  // A process that received no plugins has nothing to revoke. It takes the new set when
  // reopening loses no background work.
  if (live.key === null) return "add-when-idle";
  return "revoke-and-reopen";
}

export function withClaudePluginQueryOptions(
  base: ReturnType<typeof claudeMcpQueryOverrides>,
  plugins: SessionPlugins | null,
): ReturnType<typeof claudeMcpQueryOverrides> {
  if (plugins === null) return base;
  const roots = [
    ...(plugins.skillsRoot === null ? [] : [plugins.skillsRoot]),
    ...plugins.claudePlugins.map(({ root }) => root),
  ];
  return {
    ...base,
    ...(roots.length === 0
      ? {}
      : {
          // Initialize delivery requires Claude Code 2.1.261, and configured binaries may be older.
          plugins: [
            ...(base.plugins ?? []),
            ...roots.map((path) => ({
              type: "local" as const,
              path,
              skipMcpDiscovery: true,
            })),
          ],
        }),
    ...(plugins.mcpServers.length === 0
      ? {}
      : {
          mcpServers: {
            ...base.mcpServers,
            ...Object.fromEntries(
              plugins.mcpServers.map(({ name, url, bearerToken }) => [
                name,
                { type: "http" as const, url, headers: { Authorization: `Bearer ${bearerToken}` } },
              ]),
            ),
          },
        }),
  };
}

function providerSession(input: {
  readonly providerSessionId: OrchestrationV2ProviderSession["id"];
  readonly providerInstanceId: ProviderInstanceId;
  readonly cwd: string | null;
  readonly model: string;
  readonly now: DateTime.Utc;
}): OrchestrationV2ProviderSession {
  return {
    id: input.providerSessionId,
    driver: CLAUDE_PROVIDER,
    providerInstanceId: input.providerInstanceId,
    status: "ready",
    cwd: input.cwd ?? process.cwd(),
    model: input.model,
    capabilities: ClaudeProviderCapabilitiesV2,
    createdAt: input.now,
    updatedAt: input.now,
    lastError: null,
  };
}

function textFromClaudeContent(content: SDKAssistantMessage["message"]["content"]): string {
  return content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

// Claude 5.1 and later return the text written ahead of a tool call as a
// thinking block, at most one per call, instead of a text block. Summarized
// thinking reads like that text, so only the second of two consecutive
// thinking blocks right before a tool call is the update; a lone block before
// a tool call is the model's thinking and stays a Thought.
function claudeWritesUpdatesAsThinking(model: string): boolean {
  const match = /claude-[a-z]+-(\d+)(?:-(\d{1,2}))?(?!\d)/u.exec(model);
  if (match === null) return false;
  const major = Number(match[1]);
  return major > 5 || (major === 5 && Number(match[2] ?? 0) >= 1);
}

// In SDK mode Claude reports `/goal` only through the transcript (its
// `active_goal` event is remote-only): synthetic command output names the
// goal, and each unmet evaluator check returns as Stop hook feedback.
const CLAUDE_GOAL_SET_PREFIX = "Goal set: ";
const CLAUDE_GOAL_ACTIVE = /^Goal active: ([\s\S]+?) \((?:not yet evaluated|(\d+) turns?)\)/u;

/**
 * The goal after one root SDK frame, or undefined when the frame says nothing
 * about it. Completion has no frame of its own; see finalizeActiveTurn.
 */
function nextClaudeGoal(
  current: OrchestrationV2ProviderGoal | null,
  message: SDKMessage,
): OrchestrationV2ProviderGoal | null | undefined {
  if (message.type === "assistant") {
    if (message.parent_tool_use_id !== null || message.message.model !== "<synthetic>") {
      return undefined;
    }
    const text = textFromClaudeContent(message.message.content).trim();
    if (text.startsWith(CLAUDE_GOAL_SET_PREFIX)) {
      const objective = text.slice(CLAUDE_GOAL_SET_PREFIX.length).trim();
      return objective.length === 0 ? undefined : { objective, status: "active", checks: 0 };
    }
    if (text.startsWith("Goal cleared: ") || text.startsWith("No goal set")) return null;
    const active = CLAUDE_GOAL_ACTIVE.exec(text);
    if (active?.[1] === undefined) return undefined;
    return {
      ...(current?.objective === active[1] ? current : {}),
      objective: active[1],
      status: "active",
      checks: Number(active[2] ?? 0),
    };
  }
  if (
    message.type !== "user" ||
    message.parent_tool_use_id !== null ||
    message.isSynthetic !== true ||
    current === null
  ) {
    return undefined;
  }
  const prefix = `Stop hook feedback:\n[${current.objective}]: `;
  const content = message.message.content;
  const text =
    typeof content === "string"
      ? content
      : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
  if (!text.startsWith(prefix)) return undefined;
  return {
    ...current,
    status: "active",
    checks: (current.checks ?? 0) + 1,
    lastCheck: text.slice(prefix.length).trim(),
  };
}

const providerGoalsEqual = Schema.toEquivalence(Schema.NullOr(OrchestrationV2ProviderGoal));

/** Compares a subagent result with its routed text regardless of block joins. */
function normalizeClaudeResultText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function resultTextFromSdkMessage(
  message: SDKMessage,
): { readonly nativeItemId: string; readonly text: string } | null {
  if (message.type !== "result" || message.subtype !== "success") {
    return null;
  }
  return {
    nativeItemId: message.uuid,
    text: message.result,
  };
}

function makeProviderThread(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly providerInstanceId: ProviderInstanceId;
  readonly appThreadId: OrchestrationV2ProviderThread["appThreadId"];
  readonly ownerNodeId?: OrchestrationV2ProviderThread["ownerNodeId"];
  readonly providerSessionId: OrchestrationV2ProviderThread["providerSessionId"];
  readonly nativeThreadId: string;
  readonly forkedFrom?: NonNullable<OrchestrationV2ProviderThread["forkedFrom"]>;
  readonly now: DateTime.Utc;
}): OrchestrationV2ProviderThread {
  return {
    id: input.idAllocator.derive.providerThread({
      driver: CLAUDE_PROVIDER,
      nativeThreadId: input.nativeThreadId,
    }),
    driver: CLAUDE_PROVIDER,
    providerInstanceId: input.providerInstanceId,
    providerSessionId: input.providerSessionId,
    appThreadId: input.appThreadId,
    ownerNodeId: input.ownerNodeId ?? null,
    nativeThreadRef: {
      driver: CLAUDE_PROVIDER,
      nativeId: input.nativeThreadId,
      strength: "strong",
    },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: input.forkedFrom ?? null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

const getNativeThreadId = Effect.fnUntraced(function* (
  providerThread: OrchestrationV2ProviderThread,
) {
  const nativeThreadId = providerThread.nativeThreadRef?.nativeId;
  if (nativeThreadId === undefined || nativeThreadId === null) {
    return yield* new ProviderAdapter.ProviderAdapterProtocolError({
      driver: CLAUDE_PROVIDER,
      detail: `Provider thread ${providerThread.id} is missing a native Claude session id.`,
    });
  }
  return nativeThreadId;
});

const isSyntheticClaudeTurnId = (nativeTurnId: string): boolean => nativeTurnId.startsWith("turn:");

const isTerminalProviderTurn = (turn: OrchestrationV2ProviderTurn): boolean =>
  turn.status === "completed" ||
  turn.status === "interrupted" ||
  turn.status === "failed" ||
  turn.status === "cancelled";

const getNativeConversationHeadId = Effect.fnUntraced(function* (
  providerThread: OrchestrationV2ProviderThread,
) {
  const nativeHeadRef = providerThread.nativeConversationHeadRef;
  if (nativeHeadRef === null) {
    return undefined;
  }
  if (nativeHeadRef.driver !== CLAUDE_PROVIDER) {
    return yield* new ProviderAdapter.ProviderAdapterProtocolError({
      driver: CLAUDE_PROVIDER,
      detail: `Provider thread ${providerThread.id} has a non-Claude native conversation head reference.`,
    });
  }
  if (nativeHeadRef.nativeId === null) {
    return yield* new ProviderAdapter.ProviderAdapterProtocolError({
      driver: CLAUDE_PROVIDER,
      detail: `Provider thread ${providerThread.id} has a Claude native conversation head reference without a native id.`,
    });
  }
  return nativeHeadRef.nativeId;
});

const resolveClaudeForkUpToMessageId = Effect.fn("ClaudeAdapterV2.resolveForkUpToMessageId")(
  function* (input: ProviderAdapter.ProviderAdapterV2ForkThreadInput) {
    if (input.providerTurnId === undefined || input.sourceProviderTurns === undefined) {
      return undefined;
    }

    const sourceTurns = input.sourceProviderTurns
      .filter((turn) => turn.providerThreadId === input.sourceProviderThread.id)
      .toSorted((left, right) => left.ordinal - right.ordinal);
    const boundaryIndex = sourceTurns.findIndex((turn) => turn.id === input.providerTurnId);
    if (boundaryIndex < 0) {
      return yield* new ProviderAdapter.ProviderAdapterForkThreadError({
        driver: CLAUDE_PROVIDER,
        providerThreadId: input.sourceProviderThread.id,
        cause: `Cannot fork Claude thread from provider turn ${input.providerTurnId}: source turn was not found in provider thread ${input.sourceProviderThread.id}.`,
      });
    }

    const boundaryNativeId = sourceTurns[boundaryIndex]?.nativeTurnRef?.nativeId;
    if (
      boundaryNativeId !== undefined &&
      boundaryNativeId !== null &&
      !isSyntheticClaudeTurnId(boundaryNativeId)
    ) {
      return boundaryNativeId;
    }

    const terminalTurnsAfterBoundary = sourceTurns
      .slice(boundaryIndex + 1)
      .filter(isTerminalProviderTurn);
    if (terminalTurnsAfterBoundary.length === 0) {
      return undefined;
    }

    return yield* new ProviderAdapter.ProviderAdapterForkThreadError({
      driver: CLAUDE_PROVIDER,
      providerThreadId: input.sourceProviderThread.id,
      cause: `Cannot fork Claude thread from prior provider turn ${input.providerTurnId}: no SDK assistant message cursor was recorded for that turn.`,
    });
  },
);

const resolveClaudeRollbackResumeSessionAt = Effect.fn(
  "ClaudeAdapterV2.resolveRollbackResumeSessionAt",
)(function* (input: ProviderAdapter.ProviderAdapterV2RollbackThreadInput) {
  switch (input.target.type) {
    case "thread_start":
      return null;
    case "provider_turn": {
      const target = input.target;
      if (target.providerTurn.providerThreadId !== input.providerThread.id) {
        return yield* new ProviderAdapter.ProviderAdapterRollbackThreadError({
          driver: CLAUDE_PROVIDER,
          providerThreadId: input.providerThread.id,
          cause: `Cannot roll back Claude thread ${input.providerThread.id} to provider turn ${target.providerTurn.id}: target turn belongs to provider thread ${target.providerTurn.providerThreadId}.`,
        });
      }

      const nativeTurnRef = target.providerTurn.nativeTurnRef;
      if (
        nativeTurnRef !== null &&
        nativeTurnRef.driver === CLAUDE_PROVIDER &&
        nativeTurnRef.nativeId !== null &&
        !isSyntheticClaudeTurnId(nativeTurnRef.nativeId)
      ) {
        return nativeTurnRef.nativeId;
      }

      const providerTurnsAfterTarget = input.providerThreadTurns.filter(
        (turn) => turn.ordinal > target.providerTurn.ordinal && isTerminalProviderTurn(turn),
      );
      if (providerTurnsAfterTarget.length === 0) {
        return null;
      }

      return yield* new ProviderAdapter.ProviderAdapterRollbackThreadError({
        driver: CLAUDE_PROVIDER,
        providerThreadId: input.providerThread.id,
        cause: `Cannot roll back Claude thread ${input.providerThread.id} to provider turn ${target.providerTurn.id}: no SDK assistant message cursor was recorded for that turn.`,
      });
    }
  }
});

type ClaudeUserContent = SDKUserMessage["message"]["content"];
type ClaudeUserContentBlock = Exclude<ClaudeUserContent, string>[number];

const SUPPORTED_CLAUDE_IMAGE_MIME_TYPES = [
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
type SupportedClaudeImageMimeType = (typeof SUPPORTED_CLAUDE_IMAGE_MIME_TYPES)[number];
const supportedClaudeImageMimeTypes = new Set<string>(SUPPORTED_CLAUDE_IMAGE_MIME_TYPES);

function isSupportedClaudeImageMimeType(
  mimeType: string,
): mimeType is SupportedClaudeImageMimeType {
  return supportedClaudeImageMimeTypes.has(mimeType);
}

/**
 * How a prompt enters Claude's queue. `uuid` comes back as user_message_uuid on the turn
 * that answers it. `isSynthetic` marks a Nodex notice: Claude Code frames it for the model
 * as "[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]" instead of as the person speaking.
 */
type ClaudePromptDelivery = Pick<SDKUserMessage, "priority" | "uuid" | "isSynthetic">;

function claudePromptDelivery(input: ClaudePromptDelivery): ClaudePromptDelivery {
  return {
    ...(input.priority === undefined ? {} : { priority: input.priority }),
    ...(input.uuid === undefined ? {} : { uuid: input.uuid }),
    ...(input.isSynthetic === true ? { isSynthetic: true } : {}),
  };
}

/**
 * A notice is not the person's words, so it goes as a synthetic message, which alone gives it
 * non-user framing. One that joins a turn keeps the boundary steer's priority. One that opens
 * a turn waits at `later` behind any turn Claude runs on its own, such as a background task's
 * wake: Claude never names a synthetic message it folds into a running turn, so the notice's
 * run would wait for an echo that never comes.
 */
function claudeNoticeDelivery(
  message: ProviderAdapter.ProviderAdapterV2TurnMessage,
  turn: "joins" | "opens",
): ClaudePromptDelivery {
  if (message.notice === undefined) return {};
  return turn === "opens" ? { isSynthetic: true, priority: "later" } : { isSynthetic: true };
}

export function makeClaudeUserMessage(
  input: {
    readonly text: string;
    readonly skillNames?: ReadonlySet<string>;
    readonly optionalSkills?: readonly string[];
  } & ClaudePromptDelivery,
): SDKUserMessage {
  // Claude Code expands a skill only from the LAST text block, and only when
  // `/name` is its first character. A `$skill` chip anywhere in the prompt is
  // therefore split into [leading text, "/name trailing text"] so the CLI
  // runs it natively and the prose around it survives. See ClaudeSkillDispatch.
  const dispatch =
    input.skillNames === undefined
      ? undefined
      : planClaudeSkillDispatch(input.text, input.skillNames, input.optionalSkills);
  return {
    type: "user",
    message: {
      role: "user",
      content: dispatch
        ? [
            ...(dispatch.leadingText === undefined
              ? []
              : [{ type: "text" as const, text: dispatch.leadingText }]),
            { type: "text" as const, text: dispatch.commandText },
          ]
        : input.text,
    },
    parent_tool_use_id: null,
    ...claudePromptDelivery(input),
  };
}

function withClaudeSideChatBoundary(message: SDKUserMessage): SDKUserMessage {
  const content = message.message.content;
  return {
    ...message,
    message: {
      ...message.message,
      // Native commands and skills must remain in the last text block.
      content: [
        { type: "text", text: SIDE_CHAT_BOUNDARY_TEXT },
        ...(typeof content === "string" ? [{ type: "text" as const, text: content }] : content),
      ],
    },
  };
}

type ClaudePromptSkills = Pick<
  Parameters<typeof makeClaudeUserMessage>[0],
  "skillNames" | "optionalSkills"
>;

const readClaudeOriginalImage = Effect.fnUntraced(function* (
  fileSystem: FileSystem.FileSystem,
  attachment: ChatAttachment,
  resolveOriginalPath: (attachment: ChatAttachment) => string | null,
) {
  const original = "original" in attachment ? attachment.original : undefined;
  if (!original || !isSupportedClaudeImageMimeType(original.mimeType)) return null;
  const path = resolveOriginalPath(attachment);
  if (path === null) return null;

  // Claude Code fits inline originals before model delivery. Bound the read so a
  // referenced file that changed after resolution can fall back to the stored copy.
  const chunks = yield* fileSystem.stream(path, { bytesToRead: original.sizeBytes + 1 }).pipe(
    Stream.runCollect,
    Effect.orElseSucceed(() => null),
  );
  if (chunks === null) return null;
  const bytes = Buffer.concat(chunks);
  if (bytes.length !== original.sizeBytes) return null;
  return {
    type: "image",
    source: { type: "base64", media_type: original.mimeType, data: bytes.toString("base64") },
  } satisfies ClaudeUserContentBlock;
});

const prepareClaudeUserMessage = Effect.fnUntraced(function* (
  input: {
    readonly text: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly attachmentsDir: string;
    readonly fileSystem: FileSystem.FileSystem;
  } & ClaudePromptDelivery,
) {
  const delivery = claudePromptDelivery(input);
  if (input.attachments.length === 0) {
    return (skills: ClaudePromptSkills) =>
      makeClaudeUserMessage({ text: input.text, ...skills, ...delivery });
  }

  const pathContext = { attachmentsDir: input.attachmentsDir };
  const resolveStoredPath = (attachment: ChatAttachment) =>
    resolveAttachmentPath({ ...pathContext, attachment });
  const resolveOriginalPath = (attachment: ChatAttachment) =>
    resolveSeparateOriginalPath({ ...pathContext, attachment });

  const images: ClaudeUserContentBlock[] = [];
  for (const attachment of input.attachments) {
    if (attachment.type === "file") continue;
    const originalImage = yield* readClaudeOriginalImage(
      input.fileSystem,
      attachment,
      resolveOriginalPath,
    );
    if (originalImage !== null) {
      images.push(originalImage);
      continue;
    }

    const mimeType = attachment.mimeType;
    if (!isSupportedClaudeImageMimeType(mimeType)) {
      return yield* new ProviderAdapter.ProviderAdapterProtocolError({
        driver: CLAUDE_PROVIDER,
        detail: `Unsupported Claude image attachment type '${mimeType}'`,
      });
    }

    const attachmentPath = resolveStoredPath(attachment);
    if (attachmentPath === null) {
      return yield* new ProviderAdapter.ProviderAdapterProtocolError({
        driver: CLAUDE_PROVIDER,
        detail: `Invalid attachment id '${attachment.id}'`,
      });
    }

    const bytes = yield* input.fileSystem.readFile(attachmentPath).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapter.ProviderAdapterProtocolError({
            driver: CLAUDE_PROVIDER,
            detail: `Failed to read attachment '${attachment.id}'`,
            payload: cause,
          }),
      ),
    );
    images.push({
      type: "image",
      source: {
        type: "base64",
        media_type: mimeType,
        data: Buffer.from(bytes).toString("base64"),
      },
    });
  }

  // The path lets the model's tools act on the file behind the inline image.
  const textWithAttachmentPaths = providerMessageTextWithAttachmentPaths({
    text: input.text,
    attachments: input.attachments,
    imageDelivery: "original-bytes",
    resolveAttachmentPath: resolveStoredPath,
    resolveSeparateOriginalPath: resolveOriginalPath,
  });

  return (skills: ClaudePromptSkills): SDKUserMessage => {
    const dispatch =
      skills.skillNames === undefined
        ? undefined
        : planClaudeSkillDispatch(
            textWithAttachmentPaths,
            skills.skillNames,
            skills.optionalSkills,
          );
    const content: ClaudeUserContentBlock[] = [];
    if (dispatch?.leadingText !== undefined) {
      content.push({ type: "text", text: dispatch.leadingText });
    }
    // Images go before the command block: a text block after them still expands.
    content.push(...images);
    if (dispatch) {
      content.push({ type: "text", text: dispatch.commandText });
    } else if (textWithAttachmentPaths.length > 0) {
      content.push({ type: "text", text: textWithAttachmentPaths });
    }
    return {
      type: "user",
      message: { role: "user", content },
      parent_tool_use_id: null,
      ...delivery,
    };
  };
});

export function isClaudePromptUuid(value: string): value is NonNullable<SDKUserMessage["uuid"]> {
  return /^[^-]+-[^-]+-[^-]+-[^-]+-[^-]+$/.test(value);
}

type ClaudeAssistantContentBlock = SDKAssistantMessage["message"]["content"][number];
type ClaudeToolUseContentBlock = Extract<
  ClaudeAssistantContentBlock,
  {
    readonly id: string;
    readonly name: string;
    readonly input: unknown;
  }
>;
type ClaudeAssistantToolResultContentBlock = Extract<
  ClaudeAssistantContentBlock,
  {
    readonly tool_use_id: string;
  }
>;
type ClaudeUserToolResultContentBlock = Extract<
  ClaudeUserContentBlock,
  {
    readonly tool_use_id: string;
  }
>;
type ClaudeToolResultContentBlock =
  | ClaudeAssistantToolResultContentBlock
  | ClaudeUserToolResultContentBlock;
type ClaudeTypedToolResultContentBlock = Exclude<
  ClaudeToolResultContentBlock,
  { readonly type: "mcp_tool_result" | "tool_result" }
>;
type ClaudeTypedToolResultContent = ClaudeTypedToolResultContentBlock["content"];
type ClaudeToolResultOutput =
  | Extract<ClaudeToolResultContentBlock, { readonly type: "tool_result" }>["content"]
  | Extract<ClaudeToolResultContentBlock, { readonly type: "mcp_tool_result" }>["content"]
  | ClaudeTypedToolResultContent;

function assertNever(value: never): never {
  throw new Error(`Unhandled Claude SDK variant: ${jsonStringifyForTool(value)}`);
}

export interface ClaudeRuntimeQueryPolicy {
  readonly permissionMode: PermissionMode;
  readonly tools?: ClaudeAgentSdkQueryTools;
  readonly allowedTools?: ReadonlyArray<string>;
  readonly allowDangerouslySkipPermissions?: true;
}

export interface ClaudePermissionAvailability {
  readonly bypassDisabled: boolean;
  readonly autoDisabled: boolean;
}

/** Plan is interaction intent; execution access follows the Session's mode. */
export function claudeRuntimeQueryPolicyForRuntimePolicy(
  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
  availability: ClaudePermissionAvailability = { bypassDisabled: false, autoDisabled: false },
): ClaudeRuntimeQueryPolicy {
  const requested =
    runtimePolicy.runtimeMode === "full-access"
      ? availability.bypassDisabled
        ? "auto"
        : "bypassPermissions"
      : runtimePolicy.runtimeMode === "auto"
        ? "auto"
        : "acceptEdits";
  const permissionMode =
    requested === "auto" && availability.autoDisabled ? "acceptEdits" : requested;
  return {
    permissionMode,
    // This launch opt-in permits a later setPermissionMode("bypassPermissions");
    // permissionMode still controls current access. Managed policy can withhold it.
    ...(availability.bypassDisabled ? {} : { allowDangerouslySkipPermissions: true }),
  };
}

const ClaudePermissionSettings = Schema.StructWithRest(
  Schema.Struct({
    disableAutoMode: Schema.optionalKey(Schema.Literals(["disable", false])),
    permissions: Schema.optionalKey(
      Schema.StructWithRest(
        Schema.Struct({
          disableBypassPermissionsMode: Schema.optionalKey(Schema.Literals(["disable", false])),
          disableAutoMode: Schema.optionalKey(Schema.Literals(["disable", false])),
        }),
        [Schema.Record(Schema.String, Schema.Unknown)],
      ),
    ),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
const decodeClaudePermissionSettings = Schema.decodeUnknownEffect(ClaudePermissionSettings);
const decodeClaudePermissionSettingsJson = Schema.decodeUnknownEffect(
  fromLenientJson(ClaudePermissionSettings),
);

export function claudePermissionAvailability(
  settings: typeof ClaudePermissionSettings.Type,
): ClaudePermissionAvailability {
  return {
    bypassDisabled: settings.permissions?.disableBypassPermissionsMode === "disable",
    autoDisabled:
      settings.disableAutoMode === "disable" || settings.permissions?.disableAutoMode === "disable",
  };
}

// The SDK settings type omits explicit false even though the native cascade accepts it.
function claudeSdkPermissionSettings(
  settings: typeof ClaudePermissionSettings.Type,
): ClaudeSdkSettings {
  const { disableAutoMode, permissions, ...rest } = settings;
  const {
    disableBypassPermissionsMode,
    disableAutoMode: nestedAutoMode,
    ...permissionRest
  } = permissions ?? {};
  return {
    ...rest,
    ...(disableAutoMode === "disable" ? { disableAutoMode } : {}),
    ...(permissions === undefined
      ? {}
      : {
          permissions: {
            ...permissionRest,
            ...(disableBypassPermissionsMode === "disable" ? { disableBypassPermissionsMode } : {}),
            ...(nestedAutoMode === "disable" ? { disableAutoMode: nestedAutoMode } : {}),
          },
        }),
  } as ClaudeSdkSettings;
}

function claudeRuntimeQueryPolicyKey(policy: ClaudeRuntimeQueryPolicy): string {
  return JSON.stringify({
    tools: policy.tools,
    allowedTools: policy.allowedTools,
  });
}

// Live-query reuse must key on the effective allowlist (including the
// MCP-derived pre-approvals), not just the runtime policy: policies that
// share a policy key can still differ in MCP pre-approvals.
export function claudeEffectiveQueryPolicyKey(
  queryPolicy: ClaudeRuntimeQueryPolicy,
  mcpOverrides: ReturnType<typeof claudeMcpQueryOverrides>,
): string {
  return JSON.stringify({
    runtimePolicy: claudeRuntimeQueryPolicyKey({
      ...queryPolicy,
      ...(mcpOverrides.allowedTools === undefined
        ? {}
        : { allowedTools: mcpOverrides.allowedTools }),
    }),
    mcpServers: mcpOverrides.mcpServers,
    plugins: mcpOverrides.plugins,
  });
}

type ClaudeToolItemType = Extract<
  OrchestrationV2TurnItem["type"],
  "command_execution" | "file_change" | "dynamic_tool" | "web_search"
>;

interface ClaudeToolClassification {
  readonly known: boolean;
  readonly normalizedName: string;
  readonly itemType: ClaudeToolItemType;
  readonly requestKind: ProviderRequestKind;
}

function normalizedClaudeToolName(toolName: string): string {
  return toolName.toLowerCase().replaceAll(/[\s_-]/g, "");
}

const CLAUDE_KNOWN_TOOL_CLASSIFICATIONS: Record<
  string,
  {
    readonly itemType: ClaudeToolItemType;
    readonly requestKind: ProviderRequestKind;
  }
> = {
  agent: { itemType: "dynamic_tool", requestKind: "command" },
  bash: { itemType: "command_execution", requestKind: "command" },
  edit: { itemType: "file_change", requestKind: "file-change" },
  glob: { itemType: "dynamic_tool", requestKind: "file-read" },
  grep: { itemType: "dynamic_tool", requestKind: "file-read" },
  ls: { itemType: "dynamic_tool", requestKind: "file-read" },
  monitor: { itemType: "dynamic_tool", requestKind: "command" },
  multiedit: { itemType: "file_change", requestKind: "file-change" },
  notebookedit: { itemType: "file_change", requestKind: "file-change" },
  read: { itemType: "dynamic_tool", requestKind: "file-read" },
  sendmessage: { itemType: "dynamic_tool", requestKind: "command" },
  task: { itemType: "dynamic_tool", requestKind: "command" },
  taskstop: { itemType: "dynamic_tool", requestKind: "command" },
  todowrite: { itemType: "dynamic_tool", requestKind: "command" },
  toolsearch: { itemType: "dynamic_tool", requestKind: "command" },
  webfetch: { itemType: "web_search", requestKind: "command" },
  websearch: { itemType: "web_search", requestKind: "command" },
  write: { itemType: "file_change", requestKind: "file-change" },
};

export function classifyClaudeNativeTool(toolName: string): ClaudeToolClassification {
  const normalizedName = normalizedClaudeToolName(toolName);
  const known = CLAUDE_KNOWN_TOOL_CLASSIFICATIONS[normalizedName];
  return known === undefined
    ? {
        known: false,
        normalizedName,
        itemType: "dynamic_tool",
        requestKind: "command",
      }
    : {
        known: true,
        normalizedName,
        ...known,
      };
}

function isClaudeWebSearchOutput(output: unknown): output is WebSearchOutput {
  return (
    typeof output === "object" &&
    output !== null &&
    typeof Reflect.get(output, "query") === "string" &&
    Array.isArray(Reflect.get(output, "results")) &&
    typeof Reflect.get(output, "durationSeconds") === "number"
  );
}

const ClaudeNativeToolInputRecord = Schema.Record(Schema.String, Schema.Unknown);
type ClaudeNativeToolInputRecord = typeof ClaudeNativeToolInputRecord.Type;
const isClaudeNativeToolInputRecord = Schema.is(ClaudeNativeToolInputRecord);

type ClaudeNativeToolInput =
  | {
      readonly type: "record";
      readonly value: ClaudeNativeToolInputRecord;
    }
  | {
      readonly type: "non_record";
      readonly value: unknown;
    };

const EMPTY_CLAUDE_NATIVE_TOOL_INPUT = {
  type: "record",
  value: {},
} satisfies ClaudeNativeToolInput;

function claudeNativeToolInputFromUnknown(input: unknown): ClaudeNativeToolInput {
  return isClaudeNativeToolInputRecord(input)
    ? { type: "record", value: input }
    : { type: "non_record", value: input };
}

function claudeNativeToolInputFromRecord(input: Record<string, unknown>): ClaudeNativeToolInput {
  return { type: "record", value: input };
}

function claudeNativeToolInputValue(input: ClaudeNativeToolInput): unknown {
  return publicMcpToolInput(input.value);
}

function inputRecordValue(input: ClaudeNativeToolInput, key: string): unknown {
  return input.type === "record" ? input.value[key] : undefined;
}

function firstStringInputField(
  input: ClaudeNativeToolInput,
  keys: ReadonlyArray<string>,
): string | undefined {
  for (const key of keys) {
    const value = inputRecordValue(input, key);
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function jsonStringifyForTool(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value) ?? String(value);
}

function commandInputFromClaudeTool(toolName: string, input: ClaudeNativeToolInput): string {
  return (
    firstStringInputField(input, ["command", "cmd", "script"]) ??
    `${toolName}: ${jsonStringifyForTool(claudeNativeToolInputValue(input))}`
  );
}

// Opaque non-subagent background work admitted onto the Waiting roster, by
// Claude SDK `task_type`, and the kind the roster names it by. Subagents
// project through the normal subagent lifecycle and must not be
// double-counted when background_tasks_changed includes them.
const CLAUDE_OPAQUE_BACKGROUND_TASK_KINDS: ReadonlyMap<
  string,
  Exclude<OrchestrationV2PendingBackgroundTask["kind"], "subagent">
> = new Map([["local_bash", "command"]]);

function isClaudeOpaqueBackgroundTaskType(taskType: string | null | undefined): boolean {
  return typeof taskType === "string" && CLAUDE_OPAQUE_BACKGROUND_TASK_KINDS.has(taskType);
}

function claudePendingBackgroundTask(input: {
  readonly taskId: string;
  readonly taskType: string | null;
  // Claude runs a Monitor as a local_bash task, so only the Monitor tool call
  // that started it tells it apart from a background Bash command.
  readonly startedByMonitor: boolean;
  readonly description: string | undefined;
  readonly command?: string;
  readonly startedAt?: DateTime.Utc;
  readonly turnItemId?: OrchestrationV2TurnItem["id"];
}): OrchestrationV2PendingBackgroundTask {
  return {
    taskId: input.taskId,
    ...(input.command === undefined ? {} : { command: input.command }),
    ...(input.startedAt === undefined ? {} : { startedAt: input.startedAt }),
    ...(input.turnItemId === undefined ? {} : { turnItemId: input.turnItemId }),
    kind: input.startedByMonitor
      ? "monitor"
      : ((input.taskType === null
          ? undefined
          : CLAUDE_OPAQUE_BACKGROUND_TASK_KINDS.get(input.taskType)) ?? "background_task"),
    ...(input.description !== undefined && input.description.trim().length > 0
      ? { description: input.description }
      : {}),
  };
}

function claudeTaskTypeFromSdkMessage(message: SDKMessage): string | null {
  if (typeof message !== "object" || message === null) {
    return null;
  }
  const taskType = Reflect.get(message, "task_type");
  return typeof taskType === "string" ? taskType : null;
}

function isClaudeNonSubagentTask(message: SDKMessage): boolean {
  return isClaudeOpaqueBackgroundTaskType(claudeTaskTypeFromSdkMessage(message));
}

function isClaudeBackgroundTasksChangedMessage(message: SDKMessage): boolean {
  return message.type === "system" && message.subtype === "background_tasks_changed";
}

// Claude opens native turns with a root `init`, seconds before model output.
// Resume's zero-turn orphan summaries also emit init; their lifecycle is
// filtered before it can be treated as a wake.
function isClaudeTurnStartMessage(message: SDKMessage): boolean {
  return message.type === "system" && message.subtype === "init";
}

// A frame only a root turn produces: its start, or its own model output.
function isClaudeRootTurnFrame(message: SDKMessage): boolean {
  return (
    isClaudeTurnStartMessage(message) ||
    ((message.type === "user" || message.type === "assistant" || message.type === "stream_event") &&
      message.parent_tool_use_id == null)
  );
}

function claudePendingBackgroundTasksFromRoster(
  roster: ReadonlyMap<string, OrchestrationV2PendingBackgroundTask>,
): ReadonlyArray<OrchestrationV2PendingBackgroundTask> {
  return Array.from(roster.values());
}

function parseClaudeBackgroundTaskEntry(
  entry: unknown,
  monitorTasks: ReadonlyMap<string, unknown>,
): OrchestrationV2PendingBackgroundTask | null {
  if (entry === null || typeof entry !== "object") {
    return null;
  }
  const taskId = Reflect.get(entry, "task_id");
  if (typeof taskId !== "string" || taskId.length === 0) {
    return null;
  }
  const rawTaskType = Reflect.get(entry, "task_type");
  const taskType = typeof rawTaskType === "string" ? rawTaskType : null;
  // Mirror the incremental path: only opaque non-subagent types currently
  // supported for Waiting. Subagent/agent entries stay on the subagent path.
  if (!isClaudeOpaqueBackgroundTaskType(taskType)) {
    return null;
  }
  const description = Reflect.get(entry, "description");
  return claudePendingBackgroundTask({
    taskId,
    taskType,
    startedByMonitor: monitorTasks.has(taskId),
    description: typeof description === "string" ? description : undefined,
  });
}

function fileNameFromClaudeTool(toolName: string, input: ClaudeNativeToolInput): string {
  return (
    firstStringInputField(input, ["file_path", "notebook_path", "path", "filename", "fileName"]) ??
    `${toolName} result`
  );
}

type ClaudeNativeToolOutput =
  | {
      readonly type: "none";
    }
  | {
      readonly type: "content_block";
      readonly value: ClaudeToolResultOutput;
    }
  | {
      readonly type: "structured_tool_use_result";
      readonly value: unknown;
      readonly fallbackValue?: ClaudeToolResultOutput;
    };

const NO_CLAUDE_NATIVE_TOOL_OUTPUT = { type: "none" } satisfies ClaudeNativeToolOutput;

function claudeNativeToolOutputFromToolResult(
  toolResult: ClaudeToolResultContentBlock,
): ClaudeNativeToolOutput {
  const value = outputFromClaudeToolResult(toolResult);
  return value === undefined ? NO_CLAUDE_NATIVE_TOOL_OUTPUT : { type: "content_block", value };
}

function claudeNativeToolOutputFromStructuredResult(input: {
  readonly structuredOutput: unknown;
  readonly fallbackValue?: ClaudeToolResultOutput;
}): ClaudeNativeToolOutput {
  return {
    type: "structured_tool_use_result",
    value: input.structuredOutput,
    ...(input.fallbackValue === undefined ? {} : { fallbackValue: input.fallbackValue }),
  };
}

function claudeNativeToolOutputValue(output: ClaudeNativeToolOutput): unknown | undefined {
  switch (output.type) {
    case "none":
      return undefined;
    case "content_block":
    case "structured_tool_use_result":
      return output.value;
    default:
      return assertNever(output);
  }
}

function claudeNativeToolOutputText(output: ClaudeNativeToolOutput): string {
  const value = claudeNativeToolOutputValue(output);
  return typeof value === "string" ? value : value === undefined ? "" : jsonStringifyForTool(value);
}

function claudeStructuredHunks(value: unknown): ReadonlyArray<StructuredHunk> | undefined {
  if (!Array.isArray(value)) return undefined;
  const hunks = value.filter(
    (hunk): hunk is StructuredHunk =>
      typeof hunk === "object" &&
      hunk !== null &&
      ["oldStart", "oldLines", "newStart", "newLines"].every(
        (key) => typeof Reflect.get(hunk, key) === "number",
      ) &&
      Array.isArray(Reflect.get(hunk, "lines")) &&
      (Reflect.get(hunk, "lines") as unknown[]).every((line) => typeof line === "string"),
  );
  return hunks.length === value.length ? hunks : undefined;
}

/**
 * The file an Edit or Write result changed, from its structured result. An empty patch is a
 * change only when a write left the content as it was; otherwise Claude Code could not diff the
 * file, so its git diff stands in, or the file is kept without inventing one.
 */
function claudeEditResultChange(value: unknown) {
  if (typeof value !== "object" || value === null) return null;
  const filePath = Reflect.get(value, "filePath");
  if (typeof filePath !== "string") return null;
  const content = Reflect.get(value, "content");
  if (Reflect.get(value, "type") === "create" && typeof content === "string")
    return fileChangeDetail({ operation: "add", path: filePath, diff: content });
  const hunks = claudeStructuredHunks(Reflect.get(value, "structuredPatch"));
  if (hunks !== undefined && hunks.length > 0)
    return fileChangeDetail({ operation: "modify", path: filePath, diff: unifiedHunksText(hunks) });
  if (
    hunks !== undefined &&
    typeof content === "string" &&
    content === Reflect.get(value, "originalFile")
  )
    return fileChangeDetail({ operation: "modify", path: filePath, diff: "" });
  const gitDiff = Reflect.get(value, "gitDiff");
  const gitPatch =
    typeof gitDiff === "object" && gitDiff !== null ? Reflect.get(gitDiff, "patch") : undefined;
  const reported =
    typeof gitPatch === "string"
      ? fileChangesFromPatch(gitPatch, filePath).find(
          (change) => change.operation === "add" || change.operation === "modify",
        )
      : undefined;
  return fileChangeDetail({
    operation: reported?.operation ?? "modify",
    path: filePath,
    ...(reported?.diff === undefined ? {} : { diff: reported.diff }),
  });
}

/** A file_change item records the files a Claude edit changed; only a failed edit keeps its text. */
function claudeFileChangeFields(input: {
  readonly toolName: string;
  readonly toolInput: ClaudeNativeToolInput;
  readonly output: ClaudeNativeToolOutput;
  readonly failed: boolean;
}) {
  const change =
    input.output.type === "structured_tool_use_result"
      ? claudeEditResultChange(input.output.value)
      : null;
  const fields = fileChangeItemFields(change === null ? [] : [change]);
  if (fields !== undefined) return fields;
  const text = input.failed ? claudeNativeToolOutputText(input.output) : "";
  return {
    fileName: fileNameFromClaudeTool(input.toolName, input.toolInput),
    ...(text.length === 0 ? {} : { diffStr: text }),
  };
}

/**
 * Bash results arrive as `{ stdout, stderr, interrupted, ... }`; keep only the
 * text. A background run has empty streams, so keep its acknowledgement instead.
 */
function claudeCommandOutputText(output: ClaudeNativeToolOutput): string {
  const value = claudeNativeToolOutputValue(output);
  if (typeof value === "object" && value !== null) {
    const stdout = Reflect.get(value, "stdout");
    const stderr = Reflect.get(value, "stderr");
    if (typeof stdout === "string" || typeof stderr === "string") {
      const text = [stdout, stderr]
        .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
        .join("\n");
      if (text.length > 0) return text;
      return output.type === "structured_tool_use_result" && output.fallbackValue !== undefined
        ? claudeSubagentResultText({ type: "content_block", value: output.fallbackValue })
        : "";
    }
  }
  return claudeNativeToolOutputText(output);
}

function claudeSubagentResultText(output: ClaudeNativeToolOutput): string {
  const value = claudeNativeToolOutputValue(output);
  const content = Array.isArray(value)
    ? value
    : typeof value === "object" && value !== null && "content" in value
      ? value.content
      : undefined;
  if (Array.isArray(content)) {
    const text = content
      .flatMap((part) =>
        typeof part === "object" &&
        part !== null &&
        "type" in part &&
        part.type === "text" &&
        "text" in part &&
        typeof part.text === "string"
          ? [part.text]
          : [],
      )
      .join("\n");
    if (text.length > 0) {
      return text;
    }
  }
  return claudeNativeToolOutputText(output);
}

function isClaudeSubagentAsyncLaunchAck(output: ClaudeNativeToolOutput): boolean {
  const value = claudeNativeToolOutputValue(output);
  if (typeof value === "object" && value !== null) {
    if ("isAsync" in value && value.isAsync === true) {
      return true;
    }
    if ("status" in value && value.status === "async_launched") {
      return true;
    }
  }
  return claudeSubagentResultText(output).startsWith("Async agent launched successfully.");
}

const WEB_FETCH_SNIPPET_MAX_CHARS = 8_000;

function webSearchPatternsFromClaudeTool(input: {
  readonly toolInput: ClaudeNativeToolInput;
  readonly output: ClaudeNativeToolOutput;
}): ReadonlyArray<string> {
  const output = claudeNativeToolOutputValue(input.output);
  const pattern =
    firstStringInputField(input.toolInput, ["query", "url", "pattern"]) ??
    (isClaudeWebSearchOutput(output) ? output.query : undefined);
  return pattern === undefined || pattern.trim().length === 0 ? [] : [pattern];
}

function outputFromClaudeToolResult(
  toolResult: ClaudeToolResultContentBlock,
): ClaudeToolResultOutput | undefined {
  switch (toolResult.type) {
    case "tool_result":
      return toolResult.content;
    case "mcp_tool_result":
      return toolResult.content;
    case "bash_code_execution_tool_result":
    case "code_execution_tool_result":
    case "advisor_tool_result":
    case "text_editor_code_execution_tool_result":
    case "tool_search_tool_result":
    case "web_fetch_tool_result":
    case "web_search_tool_result":
      return toolResult.content;
    default:
      return assertNever(toolResult);
  }
}

function isClaudeTypedToolResultErrorContent(content: ClaudeTypedToolResultContent): boolean {
  if (Array.isArray(content)) {
    return false;
  }

  switch (content.type) {
    case "bash_code_execution_tool_result_error":
    case "code_execution_tool_result_error":
    case "text_editor_code_execution_tool_result_error":
    case "tool_search_tool_result_error":
    case "web_fetch_tool_result_error":
    case "web_search_tool_result_error":
      return true;
    default:
      return false;
  }
}

function isClaudeToolResultError(toolResult: ClaudeToolResultContentBlock): boolean {
  switch (toolResult.type) {
    case "tool_result":
      return toolResult.is_error === true;
    case "mcp_tool_result":
      return toolResult.is_error;
    case "bash_code_execution_tool_result":
    case "code_execution_tool_result":
    case "advisor_tool_result":
    case "text_editor_code_execution_tool_result":
    case "tool_search_tool_result":
    case "web_fetch_tool_result":
    case "web_search_tool_result":
      return isClaudeTypedToolResultErrorContent(toolResult.content);
    default:
      return assertNever(toolResult);
  }
}

function toolNameFromClaudeToolResult(toolResult: ClaudeToolResultContentBlock): string {
  switch (toolResult.type) {
    case "bash_code_execution_tool_result":
      return "bash_code_execution";
    case "code_execution_tool_result":
      return "code_execution";
    case "advisor_tool_result":
      return "advisor";
    case "mcp_tool_result":
      return "mcp_tool";
    case "text_editor_code_execution_tool_result":
      return "text_editor_code_execution";
    case "tool_result":
      return "tool";
    case "tool_search_tool_result":
      return "tool_search";
    case "web_fetch_tool_result":
      return "web_fetch";
    case "web_search_tool_result":
      return "web_search";
    default:
      return assertNever(toolResult);
  }
}

function isClaudeAssistantToolResultContentBlock(
  part: ClaudeAssistantContentBlock,
): part is ClaudeAssistantToolResultContentBlock {
  return "tool_use_id" in part && typeof part.tool_use_id === "string";
}

function isClaudeUserToolResultContentBlock(
  part: ClaudeUserContentBlock,
): part is ClaudeUserToolResultContentBlock {
  return "tool_use_id" in part && typeof part.tool_use_id === "string";
}

function isClaudeToolUseContentBlock(
  part: ClaudeAssistantContentBlock,
): part is ClaudeToolUseContentBlock {
  return (
    "id" in part &&
    typeof part.id === "string" &&
    "name" in part &&
    typeof part.name === "string" &&
    "input" in part
  );
}

function claudeToolUseBlocksFromAssistantMessage(
  message: SDKMessage,
): ReadonlyArray<ClaudeToolUseContentBlock> {
  if (message.type !== "assistant") {
    return [];
  }
  return message.message.content.filter(isClaudeToolUseContentBlock);
}

type ClaudeToolPresentation = ReturnType<typeof mcpToolPresentation>;

function claudeToolPresentationsFromAssistantMessage(
  message: SDKMessage,
): ReadonlyMap<string, ClaudeToolPresentation> {
  const presentations = new Map<string, ClaudeToolPresentation>();
  const meta = message.type === "assistant" ? Reflect.get(message, "tool_use_meta") : undefined;
  if (!Array.isArray(meta)) return presentations;
  const toolNames = new Map(
    claudeToolUseBlocksFromAssistantMessage(message).map((tool) => [
      tool.id,
      tool.name.replace(/^mcp__claude_ai_/u, "mcp__"),
    ]),
  );
  for (const entry of meta) {
    if (typeof entry !== "object" || entry === null) continue;
    const id = normalizeMcpText(Reflect.get(entry, "id"), 512);
    if (id === undefined) continue;
    presentations.set(
      id,
      mcpToolPresentation({
        toolName: toolNames.get(id),
        title: Reflect.get(entry, "display_name"),
        serverDisplayName: Reflect.get(entry, "server_display_name"),
        iconUrl: Reflect.get(entry, "icon_url"),
      }),
    );
  }
  return presentations;
}

function claudeToolResultBlocksFromAssistantMessage(
  message: SDKMessage,
): ReadonlyArray<ClaudeToolResultContentBlock> {
  if (message.type !== "assistant") {
    return [];
  }
  return message.message.content.filter(isClaudeAssistantToolResultContentBlock);
}

function claudeToolResultBlocksFromUserMessage(
  message: SDKMessage,
): ReadonlyArray<ClaudeToolResultContentBlock> {
  if (message.type !== "user" || typeof message.message.content === "string") {
    return [];
  }
  return message.message.content.filter(isClaudeUserToolResultContentBlock);
}

function claudeToolResultEntriesFromMessage(message: SDKMessage): ReadonlyArray<{
  readonly toolResult: ClaudeToolResultContentBlock;
  readonly output: ClaudeNativeToolOutput;
}> {
  const assistantResults = claudeToolResultBlocksFromAssistantMessage(message).map(
    (toolResult) => ({ toolResult, output: claudeNativeToolOutputFromToolResult(toolResult) }),
  );
  const userResults = claudeToolResultBlocksFromUserMessage(message);
  const structuredOutput =
    message.type === "user" && userResults.length === 1 ? message.tool_use_result : undefined;
  return [
    ...assistantResults,
    ...userResults.map((toolResult) => ({
      toolResult,
      output:
        structuredOutput === undefined
          ? claudeNativeToolOutputFromToolResult(toolResult)
          : claudeNativeToolOutputFromStructuredResult({
              structuredOutput,
              fallbackValue: outputFromClaudeToolResult(toolResult),
            }),
    })),
  ];
}

// These wire fields are not yet declared by the SDK's SDKUserMessage type.
const ClaudeToolResultMetadata = Schema.Struct({
  tool_result_meta: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      non_execution_kind: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
const isClaudeToolResultMetadata = Schema.is(ClaudeToolResultMetadata);

function claudeToolNonExecutionKind(message: SDKMessage, toolUseId: string) {
  return isClaudeToolResultMetadata(message)
    ? (message.tool_result_meta.find((meta) => meta.id === toolUseId)?.non_execution_kind ??
        undefined)
    : undefined;
}

function parentToolUseIdFromSdkMessage(message: SDKMessage): string | null {
  return message.type === "assistant" || message.type === "user"
    ? message.parent_tool_use_id
    : null;
}

const awaitClaudeUserInputAnswers = Effect.fn("awaitClaudeUserInputAnswers")(function* (
  answers: Deferred.Deferred<ProviderUserInputAnswers>,
  signal: AbortSignal,
) {
  const cancellation = Effect.callback<ProviderUserInputAnswers>((resume) => {
    const abort = () => resume(Effect.succeed({}));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    return Effect.sync(() => signal.removeEventListener("abort", abort));
  });
  return yield* Effect.raceFirst(Deferred.await(answers), cancellation);
});

/**
 * First user-facing error from a non-success result. "[ede_diagnostic] ..."
 * entries are CLI-internal telemetry (the CLI hides them from its own UI too),
 * so they must never become the error banner (#5557).
 */
function resultUserFacingError(result: SDKResultMessage): string | undefined {
  const errors = "errors" in result && Array.isArray(result.errors) ? result.errors : [];
  if (result.subtype === "success" && !result.is_error) {
    return undefined;
  }
  return errors.find(
    (error): error is string => typeof error === "string" && !error.startsWith("[ede_diagnostic]"),
  );
}

type ClaudeStartupFailure = SDKResultError & {
  readonly startup_failure_reason: NonNullable<SDKResultError["startup_failure_reason"]>;
};

function isClaudeStartupFailure(message: SDKMessage): message is ClaudeStartupFailure {
  return (
    message.type === "result" &&
    message.subtype !== "success" &&
    message.startup_failure_reason !== undefined
  );
}

class ClaudeStartupError extends Schema.TaggedError<ClaudeStartupError>()("ClaudeStartupError", {
  code: Schema.String,
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

function claudeStartupError(message: ClaudeStartupFailure): ClaudeStartupError {
  return new ClaudeStartupError({
    code: message.startup_failure_reason,
    detail:
      resultUserFacingError(message) ??
      `Claude Code could not start (${message.startup_failure_reason}).`,
  });
}

function claudeUncheckedActionsError(result: SDKResultMessage): string | undefined {
  if (
    result.subtype !== "success" ||
    result.api_error_status != null ||
    !result.is_error ||
    !result.permission_denials?.some((denial) => denial.auto_mode_unchecked)
  ) {
    return undefined;
  }
  return "Claude Code could not check one or more tool calls in Auto mode and did not run them.";
}

function terminalResultError(
  reason: SDKResultMessage["terminal_reason"],
  failureHint?: string,
): string | undefined {
  switch (reason) {
    case "api_error":
      return failureHint ?? "Claude gave up after repeated API errors.";
    case "malformed_tool_use_exhausted":
      return "Claude gave up after repeated malformed tool calls.";
    case "budget_exhausted":
      return "Claude stopped: the turn's token budget was exhausted.";
    case "structured_output_retry_exhausted":
      return "Claude could not produce the requested structured output.";
    case "tool_deferred_unavailable":
      return "Claude could not resume a deferred tool call: the tool is no longer available.";
    case "turn_setup_failed":
      return "Claude could not start the turn.";
    case "blocking_limit":
      return "Claude stopped: a usage limit blocked the request.";
    case "rapid_refill_breaker":
      return "Claude stopped: the context refilled too quickly after compaction.";
    case "prompt_too_long":
      return "Claude stopped: the prompt exceeds the model's context window.";
    case "image_error":
      return "Claude stopped: an image in the conversation could not be processed.";
    case "model_error":
      return "Claude stopped: the model returned an error.";
    default:
      return undefined;
  }
}

function isOverloadedResult(result: SDKResultMessage): boolean {
  return result.subtype === "success" && result.api_error_status === 529;
}

function terminalStatusFromResult(
  message: SDKResultMessage,
  failureHint?: string,
): Extract<
  OrchestrationV2ProviderTurn["status"],
  "completed" | "interrupted" | "failed" | "cancelled"
> {
  if (isClaudeStartupFailure(message)) {
    return "failed";
  }
  // The CLI can label an abort as success with is_error=false. Its explicit
  // terminal reason takes precedence over that envelope.
  if (
    message.terminal_reason === "aborted_tools" ||
    message.terminal_reason === "aborted_streaming"
  ) {
    return "interrupted";
  }
  if (message.subtype === "success") {
    // The SDK reports API-level failures (401 auth, 529 overloaded, …) as
    // subtype "success" with is_error set; the turn produced no real work.
    return claudeUncheckedActionsError(message) !== undefined ||
      isOverloadedResult(message) ||
      message.api_error_status === 429 ||
      terminalResultError(message.terminal_reason, failureHint) !== undefined ||
      (message.is_error && failureHint !== undefined)
      ? "failed"
      : "completed";
  }
  const errorText = message.errors.join("\n").toLowerCase();
  if (errorText.includes("interrupt")) {
    return "interrupted";
  }
  if (errorText.includes("cancel")) {
    return "cancelled";
  }
  return "failed";
}

function isClaudeActiveSteeringAbortResult(message: SDKResultMessage): boolean {
  return (
    message.terminal_reason === "aborted_streaming" || message.terminal_reason === "aborted_tools"
  );
}

// Claude streams every content delta as its own frame, and one long tool call
// bursts thousands of them the moment its input is complete. Text and tool input
// are read from the finished assistant frame, so only thinking deltas have a reader.
function isClaudeFrameConsumed(message: SDKMessage): boolean {
  return (
    message.type !== "stream_event" ||
    message.event.type !== "content_block_delta" ||
    message.event.delta.type === "thinking_delta"
  );
}

// Root turn output whose owner (the offered prompt or a queued wake turn)
// the prompt echo decides. Subagent frames, lifecycle frames, and anything
// else not produced by the root model turn pass straight through.
function isClaudePromptEchoGatedFrame(message: SDKMessage): boolean {
  switch (message.type) {
    case "assistant":
    case "stream_event":
    case "user":
      return message.parent_tool_use_id === null;
    case "result":
      return true;
    default:
      return false;
  }
}

// The tool_use a non-root frame belongs to: a subagent frame's parent, or a
// task lifecycle frame's tool_use_id.
function claudeFrameToolUseIds(message: SDKMessage): ReadonlyArray<string> {
  const ids: Array<string> = [];
  const parent = Reflect.get(message, "parent_tool_use_id");
  if (typeof parent === "string") {
    ids.push(parent);
  }
  if (message.type === "system") {
    const toolUseId = Reflect.get(message, "tool_use_id");
    if (typeof toolUseId === "string") {
      ids.push(toolUseId);
    }
  }
  return ids;
}

function claudeEchoedPromptUuids(message: SDKMessage): ReadonlyArray<string> {
  const uuids = Reflect.get(message, "user_message_uuids");
  if (Array.isArray(uuids)) {
    return uuids.filter((uuid): uuid is string => typeof uuid === "string");
  }
  const uuid = Reflect.get(message, "user_message_uuid");
  return typeof uuid === "string" ? [uuid] : [];
}

// The prompt a command_lifecycle frame (queued, started, completed)
// acknowledges. A CLI that sends them also echoes that uuid on the result of
// the turn answering the prompt; one that does not keeps the old path.
function claudePromptLifecycle(
  message: SDKMessage,
): { readonly uuid: string; readonly state: string } | null {
  const type: unknown = Reflect.get(message, "type");
  if (type !== "command_lifecycle") return null;
  const uuid: unknown = Reflect.get(message, "command_uuid");
  const state: unknown = Reflect.get(message, "state");
  return typeof uuid === "string" && typeof state === "string" ? { uuid, state } : null;
}

// A result that answers a turn other than the pending prompt's. An echo
// names the prompts its turn consumed. Without one, only a process known to
// echo proves the turn foreign by its non-human origin; on a CLI that never
// echoes, that result can be the prompt turn's only result.
function isClaudeResultForOtherTurn(input: {
  readonly message: SDKResultMessage;
  readonly promptUuid: string;
  readonly promptEchoMode: ClaudeLiveQueryContext["promptEchoMode"];
}): boolean {
  const echoed = claudeEchoedPromptUuids(input.message);
  if (echoed.length > 0) return !echoed.includes(input.promptUuid);
  return (
    input.promptEchoMode !== "unknown" &&
    input.message.origin !== undefined &&
    input.message.origin.kind !== "human"
  );
}

function isClaudeTaskNotificationOriginResult(message: SDKMessage): message is SDKResultMessage & {
  readonly origin: Extract<
    NonNullable<SDKResultMessage["origin"]>,
    { readonly kind: "task-notification" }
  >;
} {
  return message.type === "result" && message.origin?.kind === "task-notification";
}

export function providerFailureFromResult(
  message: SDKResultMessage,
  completedAt: DateTime.Utc,
  failureHint?: string,
  usageLimited = false,
): OrchestrationV2ProviderFailure | null {
  if (isClaudeStartupFailure(message)) {
    return makeProviderFailure({
      class: "provider_error",
      cause: claudeStartupError(message),
    });
  }
  const uncheckedActionsError = claudeUncheckedActionsError(message);
  if (uncheckedActionsError !== undefined) {
    return makeProviderFailure({
      class: "provider_error",
      code: "auto_mode_unchecked",
      message: uncheckedActionsError,
    });
  }
  // shortcut: accept 9router's wrapped 429 cooldown; prefer native reset metadata when available.
  const gatewayLimit =
    failureHint === undefined &&
    message.subtype === "success" &&
    message.is_error &&
    message.terminal_reason === "api_error" &&
    message.api_error_status === 503
      ? /^API Error: 503 \[[^\]\r\n]+\] \[429\]: \{"type":"error","error":\{"type":"rate_limit_error",[^\r\n]*\} \(reset after (?:(\d+)h ?)?(?:(\d+)m ?)?(?:(\d+)s)?\)/.exec(
          message.result,
        )
      : null;
  if (gatewayLimit) {
    const seconds =
      Number(gatewayLimit[1] ?? 0) * 3_600 +
      Number(gatewayLimit[2] ?? 0) * 60 +
      Number(gatewayLimit[3] ?? 0);
    const resetMs = DateTime.toEpochMillis(completedAt) + seconds * 1_000;
    if (seconds > 0 && resetMs < 8.64e15) {
      return makeProviderFailure({
        class: "provider_error",
        httpStatusCode: 429,
        message: "Claude API rate limit reached. Try again later.",
        code: "api_error_429",
        retryable: true,
        resetAt: DateTime.formatIso(DateTime.makeUnsafe(resetMs)),
      });
    }
  }
  const failureClass =
    message.terminal_reason === "blocking_limit" || usageLimited ? "usage_limit" : "provider_error";
  const listedError = resultUserFacingError(message);
  const structuredError = isOverloadedResult(message)
    ? "Claude API is overloaded (529). Try again shortly."
    : message.subtype === "success" && message.api_error_status === 429
      ? "Claude API rate limit reached. Try again later."
      : terminalResultError(message.terminal_reason, failureHint);
  if (message.subtype !== "success") {
    return makeProviderFailure({
      message: listedError ?? structuredError ?? message.errors.join("\n"),
      code: message.subtype,
      class: failureClass,
    });
  }
  if (!message.is_error && structuredError === undefined) {
    return null;
  }
  const apiErrorStatus = message.api_error_status ?? null;
  return makeProviderFailure({
    message: listedError ?? structuredError ?? failureHint ?? message.result,
    code:
      apiErrorStatus === null
        ? (message.terminal_reason ?? "sdk_result_error")
        : `api_error_${apiErrorStatus}`,
    class: failureClass,
    httpStatusCode: apiErrorStatus,
    retryable:
      failureClass === "usage_limit"
        ? false
        : apiErrorStatus === 429 || apiErrorStatus === 529
          ? true
          : null,
  });
}

const CLAUDE_API_RETRY_ERRORS: Partial<Record<SDKAPIRetryMessage["error"], string>> = {
  authentication_failed: "Claude API authentication failed",
  oauth_org_not_allowed: "This Claude organization doesn't allow this sign-in",
  account_on_hold: "This Claude account is on hold",
  verification_required: "This Claude account needs verification",
  billing_error: "Claude API billing error",
  rate_limit: "Claude API rate limit reached",
  overloaded: "Claude API is overloaded",
  invalid_request: "Claude API rejected the request",
  model_not_found: "Claude model not found",
  server_error: "Claude API server error",
  unknown: "Claude API request failed",
  max_output_tokens: "Claude response reached its output token limit",
  cloud_credential_error: "Cloud provider credentials were rejected",
};

/**
 * Describes the failed attempt only; Claude Code is already retrying it. The HTTP status travels
 * in the failure code rather than being repeated here.
 */
export function claudeApiRetryFailureMessage(message: SDKAPIRetryMessage): string {
  if (message.no_response) {
    const seconds = Math.max(1, Math.round(message.no_response.waited_ms / 1_000));
    return `Claude API didn't respond within ${seconds}s.`;
  }
  if (message.error === "unknown" && message.error_status === null)
    return "Claude reported no HTTP status. Check your connection and proxy settings.";
  return `${
    CLAUDE_API_RETRY_ERRORS[message.error] ??
    `Claude API error: ${message.error.replaceAll("_", " ")}`
  }.`;
}

export function providerFailureFromApiRetry(
  message: SDKAPIRetryMessage,
): OrchestrationV2ProviderFailure {
  return makeProviderFailure({
    message: claudeApiRetryFailureMessage(message),
    code:
      message.error_status === null
        ? message.error
        : `api_error_${Math.trunc(message.error_status)}`,
    httpStatusCode: message.error_status,
    retryAfterMs: message.retry_delay_ms,
    class:
      message.error === "billing_error"
        ? "usage_limit"
        : message.error_status === null
          ? "transport_error"
          : "provider_error",
    retryable: true,
  });
}

function buildAssistantArtifacts(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly turnInput: ProviderAdapter.ProviderAdapterV2TurnInput;
  readonly providerTurnId: OrchestrationV2ProviderTurn["id"];
  readonly nativeItemId: string;
  readonly text: string;
  readonly ordinal: number;
  readonly startedAt: DateTime.Utc;
  readonly completedAt: DateTime.Utc;
}): {
  readonly node: OrchestrationV2ExecutionNode;
  readonly message: OrchestrationV2ConversationMessage;
  readonly turnItem: OrchestrationV2TurnItem;
} {
  const nodeId = input.idAllocator.derive.nodeFromProviderItem({
    driver: CLAUDE_PROVIDER,
    nativeItemId: input.nativeItemId,
  });
  const messageId = input.idAllocator.derive.messageFromProviderItem({
    driver: CLAUDE_PROVIDER,
    nativeItemId: input.nativeItemId,
  });
  const turnItemId = input.idAllocator.derive.turnItemFromProviderItem({
    driver: CLAUDE_PROVIDER,
    nativeItemId: input.nativeItemId,
  });
  const nativeItemRef = {
    driver: CLAUDE_PROVIDER,
    nativeId: input.nativeItemId,
    strength: "strong" as const,
  };

  return {
    node: {
      id: nodeId,
      threadId: input.turnInput.threadId,
      runId: input.turnInput.runId,
      parentNodeId: input.turnInput.rootNodeId,
      rootNodeId: input.turnInput.rootNodeId,
      kind: "assistant_message",
      status: "completed",
      countsForRun: false,
      providerThreadId: input.turnInput.providerThread.id,
      providerTurnId: input.providerTurnId,
      nativeItemRef,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: input.startedAt,
      completedAt: input.completedAt,
    },
    message: {
      createdBy: "agent",
      creationSource: "provider",
      id: messageId,
      threadId: input.turnInput.threadId,
      runId: input.turnInput.runId,
      nodeId,
      role: "assistant",
      text: input.text,
      attachments: [],
      streaming: false,
      createdAt: input.completedAt,
      updatedAt: input.completedAt,
    },
    turnItem: {
      id: turnItemId,
      threadId: input.turnInput.threadId,
      runId: input.turnInput.runId,
      nodeId,
      providerThreadId: input.turnInput.providerThread.id,
      providerTurnId: input.providerTurnId,
      nativeItemRef,
      parentItemId: null,
      ordinal: input.ordinal,
      status: "completed",
      title: null,
      startedAt: input.startedAt,
      completedAt: input.completedAt,
      updatedAt: input.completedAt,
      type: "assistant_message",
      messageId,
      text: input.text,
      streaming: false,
    },
  };
}

const CLAUDE_USAGE_LIMIT_WINDOWS = {
  five_hour: "5-hour",
  seven_day: "7-day",
  seven_day_opus: "7-day Opus",
  seven_day_sonnet: "7-day Sonnet",
  seven_day_overage_included: "7-day model",
  overage: "overage",
} satisfies Record<NonNullable<SDKRateLimitInfo["rateLimitType"]>, string>;

/** Beyond this the reset time is not credible, so the row ships without a wait. */
const CLAUDE_USAGE_LIMIT_MAX_WAIT_MS = 30 * 24 * 60 * 60 * 1000;

/** A turn still open this long after its limit was reached is paused rather than ending. */
const CLAUDE_USAGE_PAUSE_NOTICE_DELAY = "5 seconds";

/**
 * `resetsAt` is epoch seconds. The row states the remaining wait rather than a
 * wall-clock time: this renders on the server, while the row is read on clients
 * that may sit in another timezone and locale, and that carry their own
 * timestamp preference. A wait reads the same everywhere.
 */
function describeClaudeUsageLimit(
  info: SDKRateLimitInfo,
  nowMs: number,
  names: ClaudeScopedLimitNames,
): string {
  const label =
    info.rateLimitType === "seven_day_overage_included" && names.overageIncluded
      ? `7-day ${names.overageIncluded}`
      : info.rateLimitType
        ? CLAUDE_USAGE_LIMIT_WINDOWS[info.rateLimitType]
        : undefined;
  const resetsAtMs = info.resetsAt === undefined ? undefined : info.resetsAt * 1000;
  const waitMs =
    resetsAtMs === undefined || !Number.isFinite(nowMs) ? undefined : resetsAtMs - nowMs;
  const wait =
    waitMs !== undefined && waitMs > 0 && waitMs <= CLAUDE_USAGE_LIMIT_MAX_WAIT_MS
      ? formatClaudeUsageLimitWait(waitMs)
      : undefined;
  return `Claude usage limit reached. This turn is paused until the ${
    label ? `${label} ` : ""
  }limit resets${wait ? ` in ${wait}` : ""}.`;
}

/**
 * States the limit and its remaining wait only. Whether the reply waits it out or ends is the
 * Runtime's decision, so the provider's message never tells the person what to do next.
 */
function claudeUsageLimitFailureMessage(resetAt: string | null, nowMs: number): string {
  const waitMs = resetAt === null ? undefined : Date.parse(resetAt) - nowMs;
  return waitMs !== undefined && waitMs > 0 && waitMs <= CLAUDE_USAGE_LIMIT_MAX_WAIT_MS
    ? `Claude usage limit reached. The limit resets in ${formatClaudeUsageLimitWait(waitMs)}.`
    : "Claude usage limit reached.";
}

function formatClaudeUsageLimitWait(waitMs: number): string {
  const totalMinutes = Math.ceil(waitMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${totalMinutes}m`;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

interface ClaudeContextMeasurement {
  readonly usedTokens: number | undefined;
  readonly maxTokens: number | null;
  readonly overhead: OrchestrationV2ContextOverhead | undefined;
}

type ModelRequestReport = Extract<
  ProviderAdapter.ProviderAdapterV2Event,
  { type: "model_request.reported" }
>;

/** A question to the process about its context, asked beside the reply. */
interface ClaudeContextReading {
  /** Tells the newest usage with the answer. Usage that arrives meanwhile replaces it. */
  report: (measured: ClaudeContextMeasurement) => Effect.Effect<void>;
  readonly reported: Deferred.Deferred<void>;
}

interface ActiveClaudeTurnContext {
  readonly input: ProviderAdapter.ProviderAdapterV2TurnInput;
  readonly nativeThreadId: string;
  readonly nativeTurnId: string;
  nativeMessageCursor: string | null;
  readonly providerTurnId: OrchestrationV2ProviderTurn["id"];
  readonly providerTurnOrdinal: number;
  readonly startedAt: DateTime.Utc;
  // Item ordinals allocated in this turn. Later turns never look items up
  // here: a subagent resumed from another turn keeps its ordinal on the
  // session subagent registry.
  readonly itemOrdinals: Map<string, number>;
  contextReading?: ClaudeContextReading | undefined;
  readonly requestedModel: string;
  readonly otherResponseModels: Set<string>;
  readonly announcedFallbackModels: Set<string>;
  readonly assistant: {
    fallbackText: string;
    fallbackNativeItemId: string;
    emittedNativeItemIds: Set<string>;
  };
  readonly reasoning: {
    messageId: string | null;
    readonly streamBlocks: Map<number, string>;
    readonly nextBlockIndex: Map<string, number>;
    readonly snapshotBlockIndex: Map<string, number>;
    readonly snapshots: Set<string>;
    // The latest snapshot block, when it was non-empty thinking.
    lastThinking: {
      readonly messageId: string;
      readonly itemId: string;
      readonly text: string;
      // The block directly before it in the same message was also thinking.
      readonly followsThinking: boolean;
    } | null;
    readonly blocks: Map<
      string,
      {
        readonly startedAt: DateTime.Utc;
        readonly ordinal: number;
        text: string;
        completed?: boolean;
      }
    >;
  };
  readonly toolCalls: Map<string, ActiveClaudeToolCall>;
  readonly workflowLaunchHandles: Map<string, OrchestrationV2WorkflowRunHandles>;
  readonly ignoredTaskIds: Set<string>;
  readonly announcedUsageLimits: Set<string>;
  authenticationFailureMessage: string | undefined;
  readonly rejectedRateLimitTypes: Set<string>;
  readonly rateLimitResetTimes: Map<string, string | null>;
  latestAssistantRateLimited: boolean;
  billingLimited: boolean;
  readonly subagentsByTaskId: Map<string, ActiveClaudeSubagent>;
  readonly subagentsByToolUseId: Map<string, ActiveClaudeSubagent>;
  readonly subagentNodesByTaskId: Map<string, OrchestrationV2ExecutionNode["id"]>;
  // Set on turns that offered a prompt. Claude runs a wake turn it queued
  // for background work before the next prompt's turn, and only the
  // prompt's turn echoes this uuid (see handleSdkMessage).
  readonly promptUuid: string | null;
  promptEcho: "pending" | "confirmed";
  // Claude acknowledged starting the prompt (command_lifecycle "started").
  promptStarted: boolean;
  // Root frames seen before the echo; held only when the CLI echoes early.
  gatedFramesBeforeEcho: number;
  readonly heldRootFrames: Array<SDKMessage>;
  // On a continuation run: Claude has opened the wake turn it attaches to.
  nativeWakeStarted: boolean;
}

interface ActiveClaudeProviderRetry {
  readonly retry: OrchestrationV2ProviderRetry;
  readonly failure: OrchestrationV2ProviderFailure;
  readonly startedAt: DateTime.Utc;
  readonly itemOrdinal: number;
}

function claudeWorkflowThreadTitle(
  workflow: OrchestrationV2SubagentWorkflow,
  description: string | null,
): string {
  return workflow.name ?? text(description) ?? "Untitled";
}

// The byte offset orders replayed items without allocating new ordinals after
// restart. Reserve the last ordinal of each attempt for a provisional answer.
const WORKFLOW_MEMBER_ATTEMPT_ORDINALS = 1_000_000_000;
function workflowMemberItemOrdinal(attempt: number, offset: number): number {
  const stride = WORKFLOW_MEMBER_ATTEMPT_ORDINALS;
  const index = Math.min(
    Math.max(0, attempt - 1),
    Math.floor(Number.MAX_SAFE_INTEGER / stride) - 1,
  );
  return index * stride + Math.min(101 + offset, stride - 1);
}

interface WorkflowMemberTranscript {
  readonly source: string;
  readonly budget: ReturnType<typeof makeWorkflowTranscriptBudget>;
  readonly structuredAnswerToolIds: Set<string>;
  readonly toolCalls: Map<
    string,
    { call: ActiveClaudeToolCall; status: "running" | "interrupted" | "settled" }
  >;
  cursor: typeof initialWorkflowAgentTranscriptCursor;
  promptShown: boolean;
  answerShown: boolean;
  partialAnswer: string | undefined;
  effort: string | undefined;
  speed: string | undefined;
}

function workflowMemberModelSelection(
  instanceId: ModelSelection["instanceId"],
  model: string,
  transcript?: WorkflowMemberTranscript,
): ModelSelection {
  const options = [
    ...(transcript?.effort === undefined ? [] : [{ id: "effort", value: transcript.effort }]),
    ...(transcript?.speed === "fast" || transcript?.speed === "standard"
      ? [{ id: "fastMode", value: transcript.speed === "fast" }]
      : []),
  ];
  return { instanceId, model, ...(options.length === 0 ? {} : { options }) };
}

interface ActiveClaudeSubagent {
  readonly hostExecutionIdentity: ExecutionHost.HostTurnIdentity | undefined;
  task: OrchestrationV2Subagent;
  // The launch run's root node. task.parentNodeId is that same node, or the
  // owning subagent's node for a subagent another subagent started.
  readonly rootNodeId: OrchestrationV2ExecutionNode["id"];
  readonly childThreadId: ThreadId;
  /**
   * The child thread object itself, not just its id: workflow members are
   * parented to it long after the launching turn has settled, and building a
   * child thread needs the whole parent.
   */
  childThread: OrchestrationV2AppThread | null;
  readonly childRootNodeId: OrchestrationV2ExecutionNode["id"];
  readonly turnItemId: OrchestrationV2TurnItem["id"];
  readonly turnItemOrdinal: number;
  readonly providerThreadId: OrchestrationV2ProviderThread["id"];
  readonly providerTurnId: OrchestrationV2ProviderTurn["id"];
  /** The turn that put it to work, whose reply its model requests count toward. */
  readonly launchTurnId: OrchestrationV2ProviderTurn["id"];
  // The tool call that started the current run: the Agent launch, then each
  // SendMessage that resumes the subagent. A new one means a new prompt.
  readonly runToolUseId: string | null;
  // The API effort the subagent runs at: its Agent call's, else its owner's,
  // else the session's. Undefined when none is sent and the model default applies.
  readonly effort: string | undefined;
  nextChildItemOrdinal: number;
  resultItemOrdinal: number | null;
  // The subagent's latest assistant message routed into its child thread,
  // accumulated across the per-content-block snapshots that share one native
  // message id. A completion result equal to it is already on screen.
  lastAssistantText: string | null;
  lastAssistantMessageId: string | null;
}

type ClaudeQueryInput = Pick<
  ProviderAdapter.ProviderAdapterV2TurnInput,
  | "appThread"
  | "threadId"
  | "providerThread"
  | "modelSelection"
  | "runtimePolicy"
  | "hostInstructions"
  | "hostOrchestrationInstructions"
  | "hostCliShell"
> & {
  readonly nativeThreadHasTurns: boolean;
  readonly pluginProjectId?: string;
  readonly speculative?: true;
};

interface ClaudeLiveQueryContext {
  prewarmed: boolean;
  readonly launchInstructionKey: string;
  prewarmKey?: string;
  readonly nativeThreadId: string;
  readonly cwd: string | null;
  readonly query: ClaudeAgentSdkQuerySession;
  readonly queryPolicyKey: string;
  readonly pluginKey: string | null;
  readonly pluginRevision: Effect.Effect<string | null>;
  readonly pluginSkills: readonly {
    readonly name: string;
    readonly path: string;
    readonly userInvocable?: false;
  }[];
  readonly releasePlugins: Effect.Effect<void>;
  readonly cliShellKey: string | null;
  // Choices the process was launched with; a change needs a new process.
  readonly predictions: ReturnType<ClaudePredictions["Service"]["open"]> | undefined;
  readonly launchKey: string;
  // The Claude Code installation the process started from.
  readonly executableRevision: string | null;
  // Null after an unconfirmed native change; the next prompt must resynchronize every choice.
  confirmedLiveSelection: ClaudeLiveSelection | null;
  // A failed acknowledgement may have changed native state; retry the complete set.
  confirmedHostPermissions: ClaudeHostPermissions | null;
  // Ultracode was asked for and Claude Code has not yet confirmed it runs.
  verifyUltracode: boolean;
  readonly closed: Deferred.Deferred<void>;
  readonly boundarySteers: Map<
    string,
    {
      readonly input: ProviderAdapter.ProviderAdapterV2SteerInput;
      readonly accepted: Deferred.Deferred<void>;
      pickedUp: boolean;
    }
  >;
  // Retained for process-exit cleanup even when its last turn failed.
  lastTurn: ActiveClaudeTurnContext | null;
  startupFailure?: ClaudeStartupError;
  readonly startupWarnings: SDKInformationalMessage[];
  // Whether this CLI process echoes a prompt's uuid on the first frame of
  // the turn answering it ("early") or only on its result. Learned from the
  // first prompt turn. "acknowledged": the CLI confirmed it took a prompt's
  // uuid before any echo, so it echoes, but a resume's own turns can still
  // run ahead of that prompt.
  promptEchoMode: "unknown" | "acknowledged" | "early" | "result_only";
  // Desired Session policy and the last mode reported by the native process.
  runtimeMode: ProviderAdapter.ProviderAdapterV2RuntimePolicy["runtimeMode"];
  permissionMode: PermissionMode;
  // Stop, rollback or fork is closing this process; its work is ending. Stop
  // also discards the wake output it leaves, which the others keep.
  stopping: "discard" | "keep" | null;
  // Registry entries still running when this process opened. Their process
  // is gone and never reports their end; any later task_started replaces the
  // entry, so an entry still in this set runs nowhere.
  readonly subagentsFromEarlierProcesses: ReadonlySet<ActiveClaudeSubagent>;
  // Resume reports stopped tasks from the previous process before answering
  // the next prompt. Their init and zero-turn result are lifecycle cleanup.
  orphanedTaskSummaryPending: boolean;
  readonly modelRequests: ClaudeModelRequests;
  /** Where each request was recorded, to complete it there. */
  readonly modelRequestReports: WeakMap<ClaudeModelRequest, ModelRequestReport>;
}

interface ActiveClaudeToolCall {
  readonly nativeItemId: string;
  readonly toolName: string;
  readonly classification: ClaudeToolClassification;
  readonly input: ClaudeNativeToolInput;
  readonly threadId: ThreadId;
  readonly runId: ProviderAdapter.ProviderAdapterV2TurnInput["runId"] | null;
  readonly rootNodeId: OrchestrationV2ExecutionNode["id"];
  readonly parentNodeId: OrchestrationV2ExecutionNode["id"];
  readonly ordinal: number;
  readonly startedAt: DateTime.Utc;
  readonly presentation?: ClaudeToolPresentation;
}

const makeClaudeToolCallArtifacts =
  (derive: IdAllocator.IdAllocatorV2Derive) =>
  (input: {
    readonly context: ActiveClaudeTurnContext | null;
    readonly nativeItemId: string;
    readonly toolName: string;
    readonly classification: ClaudeToolClassification;
    readonly toolInput: ClaudeNativeToolInput;
    readonly threadId: ThreadId;
    readonly runId: ProviderAdapter.ProviderAdapterV2TurnInput["runId"] | null;
    readonly rootNodeId: OrchestrationV2ExecutionNode["id"];
    readonly parentNodeId: OrchestrationV2ExecutionNode["id"];
    readonly ordinal: number;
    readonly output: ClaudeNativeToolOutput;
    readonly status: Extract<
      OrchestrationV2TurnItem["status"],
      "running" | "completed" | "failed" | "interrupted" | "cancelled"
    >;
    readonly startedAt: DateTime.Utc;
    readonly updatedAt: DateTime.Utc;
    readonly presentation: ClaudeToolPresentation | undefined;
    readonly toolNonExecutionKind?: string;
  }) => {
    const completedAt = input.status === "running" ? null : input.updatedAt;
    const nativeToolInput = claudeNativeToolInputValue(input.toolInput);
    const outputValue = claudeNativeToolOutputValue(input.output);
    const mcpToolCall = claudeMcpToolCall({
      toolName: input.toolName,
      nativeItemId: input.nativeItemId,
      arguments: nativeToolInput,
      output: outputValue,
      status: input.status,
      startedAtMs: DateTime.toEpochMillis(input.startedAt),
      updatedAtMs: DateTime.toEpochMillis(input.updatedAt),
    });
    const status =
      input.status === "completed" && mcpToolCall?.status === "failed" ? "failed" : input.status;
    const nodeId = derive.nodeFromProviderItem({
      driver: CLAUDE_PROVIDER,
      nativeItemId: input.nativeItemId,
    });
    const turnItemId = derive.turnItemFromProviderItem({
      driver: CLAUDE_PROVIDER,
      nativeItemId: input.nativeItemId,
    });
    const nativeItemRef = {
      driver: CLAUDE_PROVIDER,
      nativeId: input.nativeItemId,
      strength: "strong" as const,
    };
    const node: OrchestrationV2ExecutionNode = {
      id: nodeId,
      threadId: input.threadId,
      runId: input.runId,
      parentNodeId: input.parentNodeId,
      rootNodeId: input.rootNodeId,
      kind: "tool_call",
      status,
      countsForRun: false,
      providerThreadId:
        input.runId === null ? null : (input.context?.input.providerThread.id ?? null),
      providerTurnId: input.runId === null ? null : (input.context?.providerTurnId ?? null),
      nativeItemRef,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: input.startedAt,
      completedAt,
    };
    const readPath = ["read", "read file"].includes(input.classification.normalizedName)
      ? firstStringInputField(input.toolInput, ["file_path", "path"])?.trim()
      : undefined;
    const searchTitle = ["grep", "glob", "ls"].includes(input.classification.normalizedName)
      ? formatSearchToolLabel({
          input:
            nativeToolInput !== null &&
            typeof nativeToolInput === "object" &&
            !Array.isArray(nativeToolInput)
              ? (nativeToolInput as Record<string, unknown>)
              : undefined,
        })
      : undefined;
    const itemBase = {
      ...(input.toolNonExecutionKind === undefined
        ? {}
        : { toolNonExecutionKind: input.toolNonExecutionKind }),
      id: turnItemId,
      threadId: input.threadId,
      runId: input.runId,
      nodeId,
      providerThreadId:
        input.runId === null ? null : (input.context?.input.providerThread.id ?? null),
      providerTurnId: input.runId === null ? null : (input.context?.providerTurnId ?? null),
      nativeItemRef,
      parentItemId: null,
      ordinal: input.ordinal,
      status,
      title:
        readPath !== undefined
          ? formatReadToolLabel(readPath)
          : (searchTitle ??
            dynamicToolTitle(input.toolName, nativeToolInput) ??
            input.presentation?.title ??
            null),
      startedAt: input.startedAt,
      completedAt,
      updatedAt: input.updatedAt,
    } satisfies Pick<
      OrchestrationV2TurnItem,
      | "id"
      | "threadId"
      | "runId"
      | "nodeId"
      | "providerThreadId"
      | "providerTurnId"
      | "nativeItemRef"
      | "parentItemId"
      | "ordinal"
      | "status"
      | "title"
      | "startedAt"
      | "completedAt"
      | "updatedAt"
    >;
    const viewedImagePath = toolReadImagePath(readPath);
    const fallbackImage =
      viewedImagePath !== undefined &&
      input.output.type === "structured_tool_use_result" &&
      !viewedToolOutputImage(outputValue)
        ? viewedToolOutputImage(input.output.fallbackValue)
        : undefined;
    const pictureSource: ViewedPictureSource | undefined =
      fallbackImage === undefined ? undefined : { type: "data", name: "Image", ...fallbackImage };
    const itemType = input.classification.itemType;
    const webSearchPatterns = webSearchPatternsFromClaudeTool({
      toolInput: input.toolInput,
      output: input.output,
    });
    const webSearchResults = readClaudeWebSearchResults(claudeNativeToolOutputValue(input.output));
    const webFetchUrl = firstStringInputField(input.toolInput, ["url"])?.trim();
    const outputText =
      itemType === "command_execution"
        ? claudeCommandOutputText(input.output)
        : claudeNativeToolOutputText(input.output);
    const turnItem: OrchestrationV2TurnItem =
      itemType === "command_execution"
        ? {
            ...itemBase,
            type: "command_execution",
            input: commandInputFromClaudeTool(input.toolName, input.toolInput),
            ...(outputText.length === 0 ? {} : { output: outputText }),
          }
        : itemType === "file_change"
          ? {
              ...itemBase,
              type: "file_change",
              ...claudeFileChangeFields({
                toolName: input.toolName,
                toolInput: input.toolInput,
                output: input.output,
                failed: input.status === "failed",
              }),
            }
          : itemType === "web_search"
            ? {
                ...itemBase,
                type: "web_search",
                ...(webSearchPatterns.length === 0 ? {} : { patterns: [...webSearchPatterns] }),
                ...(webSearchResults.length > 0
                  ? { results: [...webSearchResults] }
                  : input.classification.normalizedName === "webfetch" &&
                      outputText.trim().length > 0
                    ? {
                        // WebFetch returns page text, not search hits. Keep a
                        // bounded preview so the row has something to show.
                        results: [
                          {
                            ...(webFetchUrl === undefined ? {} : { url: webFetchUrl }),
                            snippet: outputText.slice(0, WEB_FETCH_SNIPPET_MAX_CHARS),
                          },
                        ],
                      }
                    : {}),
              }
            : {
                ...itemBase,
                type: "dynamic_tool",
                ...(mcpToolCall === undefined ? {} : { mcpToolCall }),
                ...(input.presentation?.toolIcon === undefined
                  ? {}
                  : { toolIcon: input.presentation.toolIcon }),
                ...(input.presentation?.toolSource === undefined
                  ? {}
                  : { toolSource: input.presentation.toolSource }),
                toolName: input.toolName,
                ...(viewedImagePath === undefined ? {} : { viewedImagePath }),
                input: claudeNativeToolInputValue(input.toolInput),
                ...(outputValue === undefined ? {} : { output: outputValue }),
              };
    return {
      node,
      turnItem,
      pictureSource,
      cwd: input.context?.input.runtimePolicy.cwd ?? null,
    };
  };

export function claudeSubagentTurnItem(input: {
  readonly task: OrchestrationV2Subagent;
  readonly id: OrchestrationV2TurnItem["id"];
  readonly ordinal: number;
  readonly providerThreadId: ProviderThreadId | null;
  readonly providerTurnId: OrchestrationV2ProviderTurn["id"] | null;
}): OrchestrationV2TurnItem {
  const { task } = input;
  const workflow = task.workflow === undefined ? undefined : summarizeWorkflowRun(task.workflow);
  return {
    id: input.id,
    threadId: task.threadId,
    runId: task.runId,
    nodeId: task.id,
    providerThreadId: input.providerThreadId,
    providerTurnId: input.providerTurnId,
    nativeItemRef: task.nativeTaskRef,
    parentItemId: null,
    ordinal: input.ordinal,
    status: task.status,
    title: task.title,
    startedAt: task.startedAt,
    completedAt: task.completedAt,
    updatedAt: task.updatedAt,
    type: "subagent",
    subagentId: task.id,
    origin: task.origin,
    driver: task.driver,
    providerInstanceId: task.providerInstanceId,
    childThreadId: task.childThreadId,
    ...(workflow === undefined
      ? {
          prompt: task.prompt,
          result: task.result,
          ...(task.progress === undefined ? {} : { progress: task.progress }),
        }
      : { workflow, prompt: "", result: null }),
  };
}

const claudeWorkflowMemberKey = (coordinatorChildThreadId: ThreadId, index: number) =>
  `${coordinatorChildThreadId}:agent:${index}`;

export function assignClaudeWorkflowMemberThreads(
  workflow: OrchestrationV2SubagentWorkflow,
  coordinatorChildThreadId: ThreadId,
  derive: IdAllocator.IdAllocatorV2Derive,
): OrchestrationV2SubagentWorkflow {
  return {
    ...workflow,
    agents: workflow.agents.map((member) => ({
      ...member,
      childThreadId: derive.threadFromProviderThread({
        driver: CLAUDE_PROVIDER,
        nativeThreadId: claudeWorkflowMemberKey(coordinatorChildThreadId, member.index),
      }),
    })),
  };
}

export type ClaudeWorkflowProjectionEvent = Extract<
  ProviderAdapter.ProviderAdapterV2Event,
  {
    type:
      | "app_thread.created"
      | "node.updated"
      | "subagent.updated"
      | "message.updated"
      | "turn_item.updated";
  }
>;

/** When a member was seen to start and end, which its progress snapshot does not say. */
interface ClaudeWorkflowMemberTimes {
  readonly attempt: number;
  readonly createdAt: DateTime.Utc;
  readonly startedAt: DateTime.Utc | null;
  readonly completedAt: DateTime.Utc | null;
}

interface ClaudeWorkflowMemberState extends ClaudeWorkflowMemberTimes {
  readonly status: OrchestrationV2Subagent["status"];
  readonly transcript: WorkflowMemberTranscript;
  readonly result: string | undefined;
  readonly label: string;
  readonly prompt: string;
  readonly model: string;
}

/**
 * Projects the same read-only member conversations from live frames, from imported history and,
 * with the `observed` times of the live ones, again for a reader that missed them.
 */
export const makeClaudeWorkflowMemberProjection = Effect.fnUntraced(function* (
  derive: IdAllocator.IdAllocatorV2Derive,
  emitProviderEvent: (event: ClaudeWorkflowProjectionEvent) => Effect.Effect<void>,
  observed?: ReadonlyMap<string, ClaudeWorkflowMemberTimes>,
) {
  const buildToolCallArtifacts = makeClaudeToolCallArtifacts(derive);
  // Survives turn settle: members mostly finish after the launching
  // turn has ended, and each transition must be emitted exactly once.
  const workflowMemberStates = yield* Ref.make(new Map<string, ClaudeWorkflowMemberState>());
  /** Emits one conversation message into a subagent's own thread. */
  const emitSubagentConversationMessage = Effect.fnUntraced(function* (input: {
    readonly nativeItemId: string;
    readonly threadId: ThreadId;
    readonly senderThreadId?: ThreadId;
    readonly rootNodeId: OrchestrationV2ExecutionNode["id"];
    readonly role: "user" | "assistant";
    readonly text: string;
    readonly ordinal: number;
    readonly now: DateTime.Utc;
  }) {
    const artifacts = makeSubagentConversationArtifacts({
      messageId: derive.messageFromProviderItem({
        driver: CLAUDE_PROVIDER,
        nativeItemId: input.nativeItemId,
      }),
      turnItemId: derive.turnItemFromProviderItem({
        driver: CLAUDE_PROVIDER,
        nativeItemId: input.nativeItemId,
      }),
      threadId: input.threadId,
      ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
      rootNodeId: input.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: {
        driver: CLAUDE_PROVIDER,
        nativeId: input.nativeItemId,
        strength: "strong",
      },
      role: input.role,
      text: input.text,
      ordinal: input.ordinal,
      now: input.now,
    });
    yield* emitProviderEvent({
      type: "message.updated",
      driver: CLAUDE_PROVIDER,
      message: artifacts.message,
    });
    yield* emitProviderEvent({
      type: "turn_item.updated",
      driver: CLAUDE_PROVIDER,
      turnItem: artifacts.turnItem,
    });
  });

  const emitSubagentThinking = (input: {
    readonly nativeItemId: string;
    readonly threadId: ThreadId;
    readonly rootNodeId: OrchestrationV2ExecutionNode["id"];
    readonly text: string;
    readonly ordinal: number;
    readonly now: DateTime.Utc;
  }) =>
    emitProviderEvent({
      type: "turn_item.updated",
      driver: CLAUDE_PROVIDER,
      turnItem: {
        id: derive.turnItemFromProviderItem({
          driver: CLAUDE_PROVIDER,
          nativeItemId: input.nativeItemId,
        }),
        threadId: input.threadId,
        runId: null,
        nodeId: input.rootNodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: {
          driver: CLAUDE_PROVIDER,
          nativeId: input.nativeItemId,
          strength: "strong",
        },
        parentItemId: null,
        ordinal: input.ordinal,
        type: "reasoning",
        title: "Thinking",
        text: input.text,
        streaming: false,
        status: "completed",
        startedAt: input.now,
        completedAt: input.now,
        updatedAt: input.now,
      },
    });

  const emitWorkflowMemberTool = Effect.fnUntraced(function* (
    call: ActiveClaudeToolCall,
    status: "running" | "completed" | "failed" | "interrupted",
    at: DateTime.Utc,
    output: ClaudeNativeToolOutput = NO_CLAUDE_NATIVE_TOOL_OUTPUT,
  ) {
    const { node, turnItem } = buildToolCallArtifacts({
      ...call,
      context: null,
      toolInput: call.input,
      output,
      status,
      updatedAt: at,
      presentation: call.presentation,
    });
    yield* emitProviderEvent({ type: "node.updated", driver: CLAUDE_PROVIDER, node });
    // The transcript is the only file authority for these items. A logged
    // Read input must not trigger a new read of that working-tree file.
    yield* emitProviderEvent({
      type: "turn_item.updated",
      driver: CLAUDE_PROVIDER,
      turnItem,
    });
  });

  const interruptWorkflowMemberTools = Effect.fnUntraced(function* (
    transcript: WorkflowMemberTranscript,
    at: DateTime.Utc,
  ) {
    for (const tool of transcript.toolCalls.values()) {
      if (tool.status !== "running") continue;
      yield* emitWorkflowMemberTool(tool.call, "interrupted", at);
      tool.status = "interrupted";
      yield* Effect.yieldNow;
    }
  });

  const projectWorkflowMemberTool = Effect.fnUntraced(function* (input: {
    readonly block: Extract<
      WorkflowTranscriptLine["blocks"][number],
      { type: "tool_use" | "tool_result" }
    >;
    readonly transcript: WorkflowMemberTranscript;
    readonly nativeItemId: string;
    readonly threadId: ThreadId;
    readonly rootNodeId: OrchestrationV2ExecutionNode["id"];
    readonly ordinal: number;
    readonly now: DateTime.Utc;
  }) {
    const { block, transcript, now } = input;
    if (
      block.type === "tool_result" &&
      !block.failed &&
      block.output === "Structured output provided successfully" &&
      transcript.structuredAnswerToolIds.has(block.id)
    )
      return;
    const previous = transcript.toolCalls.get(block.id);
    if (block.type === "tool_use" && previous !== undefined) return;
    if (block.type === "tool_result" && previous?.status === "settled") return;
    const toolName = block.type === "tool_use" ? block.name : "tool";
    const call: ActiveClaudeToolCall = previous?.call ?? {
      nativeItemId: input.nativeItemId,
      toolName,
      classification: classifyClaudeNativeTool(toolName),
      input:
        block.type === "tool_use"
          ? claudeNativeToolInputFromUnknown(block.input)
          : EMPTY_CLAUDE_NATIVE_TOOL_INPUT,
      threadId: input.threadId,
      runId: null,
      rootNodeId: input.rootNodeId,
      parentNodeId: input.rootNodeId,
      ordinal: input.ordinal,
      startedAt: now,
    };
    if (block.type === "tool_use") {
      yield* emitWorkflowMemberTool(call, "running", now);
      transcript.toolCalls.set(block.id, { call, status: "running" });
      return;
    }
    const value = block.structuredOutput ?? block.output;
    const output =
      value === undefined
        ? NO_CLAUDE_NATIVE_TOOL_OUTPUT
        : claudeNativeToolOutputFromStructuredResult({
            structuredOutput: value,
            ...(typeof block.output === "string" ? { fallbackValue: block.output } : {}),
          });
    yield* emitWorkflowMemberTool(call, block.failed ? "failed" : "completed", now, output);
    transcript.toolCalls.set(block.id, { call, status: "settled" });
  });

  const projectWorkflowMemberLine = Effect.fnUntraced(function* (input: {
    readonly line: WorkflowTranscriptLine;
    readonly mode: "full" | "answer";
    readonly transcript: WorkflowMemberTranscript;
    readonly memberKey: string;
    readonly agentId: string;
    readonly attempt: number;
    readonly threadId: ThreadId;
    readonly senderThreadId: ThreadId;
    readonly rootNodeId: OrchestrationV2ExecutionNode["id"];
    readonly now: DateTime.Utc;
  }) {
    const { line, transcript, memberKey, agentId, threadId, rootNodeId } = input;
    if (line.effort !== undefined) transcript.effort = line.effort;
    if (line.speed !== undefined) transcript.speed = line.speed;
    const blocks = admitWorkflowTranscriptLine(
      transcript.budget,
      agentId,
      line,
      input.mode,
      !transcript.answerShown,
    );
    if (blocks.length === 0) return;
    const now = Option.getOrUndefined(DateTime.make(line.timestamp ?? "")) ?? input.now;
    const target = { threadId, rootNodeId, now };
    if (line.role === "user" && !transcript.promptShown) {
      const prompt = blocks
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n\n");
      if (prompt.length > 0) {
        yield* emitSubagentConversationMessage({
          ...target,
          nativeItemId: `${memberKey}:prompt`,
          senderThreadId: input.senderThreadId,
          role: "user",
          text: unwrapWorkflowMemberPrompt(prompt),
          ordinal: 100,
        });
        transcript.promptShown = true;
      }
    }

    for (const [index, block] of blocks.entries()) {
      const ordinal = workflowMemberItemOrdinal(input.attempt, line.offset + index);
      const blockId = `${memberKey}:${agentId}:line:${line.uuid}:${index}`;
      if (
        line.role === "assistant" &&
        (block.type === "text" || block.type === "structured_answer")
      ) {
        const structured = block.type === "structured_answer";
        if (structured) transcript.structuredAnswerToolIds.add(block.id);
        const isFirstAnswer = (structured || line.isAnswer) && !transcript.answerShown;
        yield* emitSubagentConversationMessage({
          ...target,
          nativeItemId: isFirstAnswer ? `${memberKey}:answer:${input.attempt}` : blockId,
          role: "assistant",
          text: block.text,
          ordinal,
        });
        if (isFirstAnswer) transcript.answerShown = true;
      } else if (block.type === "thinking" && line.role === "assistant") {
        yield* emitSubagentThinking({
          ...target,
          nativeItemId: blockId,
          text: block.text,
          ordinal,
        });
      } else if (
        block.type === "tool_result" ||
        (block.type === "tool_use" && line.role === "assistant")
      ) {
        yield* projectWorkflowMemberTool({
          ...target,
          block,
          transcript,
          nativeItemId: `${memberKey}:${agentId}:tool:${block.id}`,
          ordinal,
        });
      }
      yield* Effect.yieldNow;
    }
  });

  const makeMemberThread = (input: {
    readonly parentThread: OrchestrationV2AppThread;
    readonly childThreadId: ThreadId;
    readonly member: OrchestrationV2SubagentWorkflow["agents"][number];
    readonly model: string;
    readonly transcript?: WorkflowMemberTranscript;
    readonly createdAt: DateTime.Utc;
  }) =>
    makeSubagentChildThread({
      parentThread: input.parentThread,
      childThreadId: input.childThreadId,
      parentNodeId: derive.nodeFromProviderItem({
        driver: CLAUDE_PROVIDER,
        nativeItemId: claudeWorkflowMemberKey(input.parentThread.id, input.member.index),
      }),
      activeProviderThreadId: null,
      providerInstanceId: input.parentThread.providerInstanceId,
      modelSelection: workflowMemberModelSelection(
        input.parentThread.providerInstanceId,
        input.model,
        input.transcript,
      ),
      title: input.member.label,
      now: input.createdAt,
      createdBy: "agent",
      creationSource: "provider",
    });

  /**
   * Projects a workflow's members as ordinary subagents.
   *
   * A member is not a provider task — it exists only inside the
   * coordinator's progress snapshot — but everything the user expects
   * from a subagent (a thread to open, a prompt, an answer) uses the
   * ordinary Thread and transcript projections. Members are children
   * of the coordinator's thread, keeping the lead's lineage compact.
   */
  const projectMembers = Effect.fnUntraced(function* (input: {
    readonly parentThread: OrchestrationV2AppThread;
    readonly rootNodeId: OrchestrationV2ExecutionNode["id"];
    readonly status: OrchestrationV2Subagent["status"];
    readonly coordinator?: OrchestrationV2Subagent;
    readonly workflow: OrchestrationV2SubagentWorkflow;
    /** The members to project, when that is not all of them. */
    readonly members?: OrchestrationV2SubagentWorkflow["agents"];
    readonly configDir: string | undefined;
    readonly sessionDir?: string;
    readonly now: DateTime.Utc;
    readonly ownsProjection: Effect.Effect<boolean>;
  }) {
    const { parentThread, now } = input;
    const seen = yield* Ref.get(workflowMemberStates);
    const transcriptDir = input.workflow.runHandles?.transcriptDir;

    if (input.coordinator !== undefined) {
      if (!(yield* input.ownsProjection)) return;
      // Register and publish all new threads with their links in one update, before
      // reading any member transcript. A manual or coalesced snapshot can name many at once.
      const workflowMemberThreads = input.workflow.agents.flatMap((member) => {
        if (
          member.childThreadId === undefined ||
          seen.has(claudeWorkflowMemberKey(parentThread.id, member.index))
        )
          return [];
        return [
          makeMemberThread({
            parentThread,
            childThreadId: member.childThreadId,
            member,
            model: member.model ?? parentThread.modelSelection.model,
            createdAt: now,
          }),
        ];
      });
      yield* emitProviderEvent({
        type: "subagent.updated",
        driver: CLAUDE_PROVIDER,
        subagent: input.coordinator,
        ...(workflowMemberThreads.length === 0 ? {} : { workflowMemberThreads }),
      });
    }

    for (const member of input.members ?? input.workflow.agents) {
      if (!(yield* input.ownsProjection)) return;
      const memberKey = claudeWorkflowMemberKey(parentThread.id, member.index);
      const previous = seen.get(memberKey);
      const times = previous ?? observed?.get(memberKey);
      // A member the run left unfinished settles as interrupted, like a stopped subagent.
      const status: OrchestrationV2Subagent["status"] =
        member.state === "stopped"
          ? "interrupted"
          : member.state === "queued"
            ? "pending"
            : member.state;
      const settled = status !== "pending" && status !== "running";
      const prompt = unwrapWorkflowMemberPrompt(member.prompt ?? member.label);
      const model = member.model ?? parentThread.modelSelection.model;
      const attempt = member.attempt ?? times?.attempt ?? 1;
      const restarted = times !== undefined && attempt > times.attempt;
      const createdAt = times?.createdAt ?? now;
      const startedAt =
        status === "pending"
          ? null
          : member.startedAt !== undefined
            ? DateTime.makeUnsafe(member.startedAt)
            : ((restarted ? null : times?.startedAt) ?? (status === "running" ? now : null));
      const completedAt = settled ? ((restarted ? null : times?.completedAt) ?? now) : null;
      // Nothing a member did came after its end, whenever this learns of it.
      const at = completedAt ?? now;
      const changed =
        restarted ||
        previous?.status !== status ||
        !Equal.equals(previous?.startedAt, startedAt) ||
        previous?.result !== member.result ||
        previous?.label !== member.label ||
        previous?.prompt !== prompt ||
        previous?.model !== model;
      const agentId = member.agentId;
      const canRead = status !== "pending" && transcriptDir !== undefined && agentId !== undefined;
      const source = JSON.stringify([transcriptDir, agentId, attempt]);
      const previousTranscript = previous?.transcript;
      const sourceChanged =
        previousTranscript !== undefined && previousTranscript.source !== source;
      if (!changed && !canRead && !sourceChanged) continue;
      const transcript: WorkflowMemberTranscript =
        previousTranscript !== undefined && !sourceChanged
          ? previousTranscript
          : {
              source,
              budget: previousTranscript?.budget ?? makeWorkflowTranscriptBudget(),
              structuredAnswerToolIds: new Set(),
              toolCalls: new Map(),
              cursor: initialWorkflowAgentTranscriptCursor,
              promptShown: previousTranscript?.promptShown ?? false,
              answerShown: false,
              partialAnswer: undefined,
              effort: undefined,
              speed: undefined,
            };

      const nodeId = derive.nodeFromProviderItem({
        driver: CLAUDE_PROVIDER,
        nativeItemId: memberKey,
      });
      const childRootNodeId = derive.nodeFromProviderItem({
        driver: CLAUDE_PROVIDER,
        nativeItemId: `${memberKey}:thread-root`,
      });
      const childThreadId = member.childThreadId;
      if (childThreadId === undefined) continue;

      const publishThread = () =>
        emitProviderEvent({
          type: "app_thread.created",
          driver: CLAUDE_PROVIDER,
          appThread: makeMemberThread({
            parentThread,
            childThreadId,
            member,
            model,
            transcript,
            createdAt,
          }),
        });
      const isNew = previous === undefined;
      if (
        (isNew && input.coordinator === undefined) ||
        (!isNew && (previous.label !== member.label || previous.model !== model))
      ) {
        yield* publishThread();
      }
      if (!transcript.promptShown && (previous === undefined || previous.prompt !== prompt)) {
        yield* emitSubagentConversationMessage({
          nativeItemId: `${memberKey}:prompt`,
          threadId: childThreadId,
          senderThreadId: parentThread.id,
          rootNodeId: childRootNodeId,
          role: "user",
          text: prompt,
          ordinal: 100,
          now: createdAt,
        });
      }
      const task = {
        id: nodeId,
        threadId: parentThread.id,
        runId: null,
        parentNodeId: input.rootNodeId,
        origin: "provider_native" as const,
        createdBy: "agent" as const,
        driver: CLAUDE_PROVIDER,
        providerInstanceId: parentThread.providerInstanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: {
          driver: CLAUDE_PROVIDER,
          nativeId: memberKey,
          strength: "strong" as const,
        },
        prompt,
        title: member.label,
        model,
        status,
        result: member.result ?? null,
        startedAt,
        completedAt,
        updatedAt: at,
      } satisfies OrchestrationV2Subagent;

      const nodeBase = {
        runId: null,
        status,
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: task.nativeTaskRef,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt,
        completedAt,
      };
      if (changed) {
        for (const node of [
          {
            ...nodeBase,
            id: nodeId,
            threadId: parentThread.id,
            parentNodeId: input.rootNodeId,
            rootNodeId: input.rootNodeId,
            kind: "subagent" as const,
          },
          {
            ...nodeBase,
            id: childRootNodeId,
            threadId: childThreadId,
            parentNodeId: null,
            rootNodeId: childRootNodeId,
            kind: "root_turn" as const,
          },
        ]) {
          yield* emitProviderEvent({ type: "node.updated", driver: CLAUDE_PROVIDER, node });
        }
      }

      if (sourceChanged) yield* interruptWorkflowMemberTools(previousTranscript, at);
      const previousEffort = previousTranscript?.effort;
      const previousSpeed = previousTranscript?.speed;
      if (canRead) {
        const followed = yield* followWorkflowAgentTranscript({
          transcriptDir,
          agentId,
          configDir: input.configDir,
          ...(input.sessionDir === undefined ? {} : { sessionDir: input.sessionDir }),
          cursor: transcript.cursor,
          stage:
            input.status !== "running"
              ? "coordinator-settled"
              : settled
                ? "member-settled"
                : "live",
          ownsProjection: input.ownsProjection,
          needsAnswer: () => !transcript.answerShown,
          project: (line, mode) =>
            projectWorkflowMemberLine({
              line,
              mode,
              transcript,
              memberKey,
              agentId,
              attempt,
              threadId: childThreadId,
              senderThreadId: parentThread.id,
              rootNodeId: childRootNodeId,
              now: at,
            }).pipe(Effect.uninterruptible),
        });
        if (followed === undefined) return;
        transcript.cursor = followed;
      }
      if (settled) {
        yield* interruptWorkflowMemberTools(transcript, at);
        if (
          !transcript.answerShown &&
          member.result !== undefined &&
          member.result !== transcript.partialAnswer
        ) {
          yield* emitSubagentConversationMessage({
            nativeItemId: `${memberKey}:answer:${attempt}`,
            threadId: childThreadId,
            rootNodeId: childRootNodeId,
            role: "assistant",
            text: `Partial answer from workflow progress:\n\n${member.result}`,
            ordinal: workflowMemberItemOrdinal(attempt, WORKFLOW_MEMBER_ATTEMPT_ORDINALS),
            now: at,
          });
          transcript.partialAnswer = member.result;
        }
      }
      const metadataChanged =
        transcript.effort !== previousEffort || transcript.speed !== previousSpeed;
      if (metadataChanged) yield* publishThread();
      if (changed || metadataChanged) {
        yield* emitProviderEvent({
          type: "subagent.updated",
          driver: CLAUDE_PROVIDER,
          subagent: {
            ...task,
            modelSelection: workflowMemberModelSelection(
              parentThread.providerInstanceId,
              model,
              transcript,
            ),
          },
        });
      }

      yield* Ref.update(workflowMemberStates, (current) =>
        new Map(current).set(memberKey, {
          status,
          attempt,
          result: member.result,
          label: member.label,
          prompt,
          model,
          transcript,
          createdAt,
          startedAt,
          completedAt,
        }),
      );
    }
  });

  return {
    projectMembers,
    observedTimes: Ref.get(workflowMemberStates),
    emitSubagentConversationMessage,
    emitSubagentThinking,
  };
});

/** The subagent that launched a nested one, while the session still knows it. */
function claudeSubagentOwner(
  registry: ReadonlyMap<string, ActiveClaudeSubagent>,
  subagent: ActiveClaudeSubagent,
): ActiveClaudeSubagent | undefined {
  for (const candidate of registry.values()) {
    if (candidate.task.id === subagent.task.parentNodeId) return candidate;
  }
  return undefined;
}

// What is known about a subagent before its task_started registers it,
// keyed by the tool_use_id that launches it.
interface PendingClaudeSubagentLaunch {
  readonly model?: string;
  readonly effort?: string;
  // parent_tool_use_id of the subagent whose own Agent call launches this one.
  readonly ownerToolUseId?: string;
}

/**
 * Agent calls name aliases ("opus") and replies name dated ids; both resolve
 * to the catalog slug. A subagent's thread then keeps one model name across
 * its launch, its replies and a resume after a restart, so a later report of
 * the same model never reads as a model change that drops its effort. The
 * catalog is the instance's, so a custom model keeps its own name.
 */
function canonicalClaudeSubagentModel(catalog: ClaudeModelCatalog, model: string): string {
  return resolveClaudeModelSlug(catalog, model);
}

/**
 * The selection a subagent's thread shows. An effort its model does not offer
 * is not sent for it, so it is left out (a nested subagent still inherits it).
 */
function claudeSubagentModelSelection(
  catalog: ClaudeModelCatalog,
  instanceId: ModelSelection["instanceId"],
  model: string,
  effort: string | undefined,
): ModelSelection {
  const descriptor = getClaudeCatalogModelCapabilities(catalog, model).optionDescriptors?.find(
    (candidate) => candidate.id === "effort",
  );
  const offered =
    effort !== undefined &&
    descriptor?.type === "select" &&
    descriptor.options.some((option) => option.id === effort);
  return { instanceId, model, ...(offered ? { options: [{ id: "effort", value: effort }] } : {}) };
}

const PENDING_CLAUDE_SUBAGENT_CAP = 64;
// Per-subagent bound on frames held while waiting for task_started.
const PENDING_CLAUDE_SUBAGENT_FRAME_CAP = 256;

function rememberPendingClaudeSubagentLaunch(
  pending: Map<string, PendingClaudeSubagentLaunch>,
  toolUseId: string,
  launch: PendingClaudeSubagentLaunch,
): void {
  pending.set(toolUseId, { ...pending.get(toolUseId), ...launch });
  if (pending.size <= PENDING_CLAUDE_SUBAGENT_CAP) {
    return;
  }
  const oldest = pending.keys().next();
  if (!oldest.done) {
    pending.delete(oldest.value);
  }
}

/**
 * Agent calls carry model and effort overrides even when the SDK omits child
 * assistant snapshots. A subagent's own Agent call arrives only in its
 * snapshot, so the owner recorded here is all that links the subagent it
 * starts back to it.
 */
function rememberClaudeSubagentLaunch(
  catalog: ClaudeModelCatalog,
  context: ActiveClaudeTurnContext,
  pending: Map<string, PendingClaudeSubagentLaunch>,
  toolUseId: string,
  input: ClaudeNativeToolInput,
  ownerToolUseId: string | null,
): void {
  if (context.subagentsByToolUseId.has(toolUseId)) return;
  const requested = firstStringInputField(input, ["model"]);
  // "inherit" is the caller's model: the session's here, an owner's once
  // task_started resolves it.
  const model =
    requested !== "inherit"
      ? requested && canonicalClaudeSubagentModel(catalog, requested)
      : ownerToolUseId === null
        ? context.input.modelSelection.model
        : undefined;
  const effort = firstStringInputField(input, ["effort"]);
  // A model already known (a snapshot's, or an earlier sighting of this
  // call) wins over the requested one.
  const launch: PendingClaudeSubagentLaunch = {
    ...(model === undefined || pending.get(toolUseId)?.model !== undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(ownerToolUseId === null ? {} : { ownerToolUseId }),
  };
  if (
    launch.model !== undefined ||
    launch.effort !== undefined ||
    launch.ownerToolUseId !== undefined
  ) {
    rememberPendingClaudeSubagentLaunch(pending, toolUseId, launch);
  }
}

/**
 * What the host keeps in the CLI's flag settings: the Project's source roots and a chat's standing
 * allows. They travel over stdin as a list, so rule text never meets the CLI's `--allowedTools`
 * parser, which ends a rule at the first `)` it sees and would cut one that contains a space.
 */
export interface ClaudeHostPermissions {
  readonly sourceRoots: readonly string[];
  readonly allow: readonly string[];
  readonly directories: readonly string[];
}

interface ClaudeApprovalResponse {
  readonly decision: ProviderApprovalDecision;
  readonly feedback?: string;
}

type PendingClaudeRuntimeRequest =
  | {
      readonly type: "user_input";
      readonly requestId: OrchestrationV2RuntimeRequest["id"];
      readonly answers: Deferred.Deferred<ProviderUserInputAnswers>;
    }
  | {
      readonly type: "approval";
      readonly providerTurnId: OrchestrationV2ProviderTurn["id"];
      readonly decision: Deferred.Deferred<ClaudeApprovalResponse>;
    };

const ClaudeElicitationForm = Schema.Struct({
  properties: Schema.Record(
    Schema.String,
    Schema.Struct({
      type: Schema.optionalKey(Schema.String),
      title: Schema.optionalKey(Schema.String),
      enum: Schema.optionalKey(Schema.Array(Schema.String)),
      oneOf: Schema.optionalKey(Schema.Array(Schema.Struct({ const: Schema.String }))),
    }),
  ),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
});
const decodeClaudeElicitationForm = Schema.decodeUnknownOption(ClaudeElicitationForm);

/** Consent cards can answer only explicit one-time approval fields, never schema defaults. */
export function claudeMcpElicitationAcceptance(
  request: ElicitationRequest,
): ElicitationResult | undefined {
  if (request.mode === "url") return undefined;
  const form = decodeClaudeElicitationForm(request.requestedSchema);
  if (Option.isNone(form)) return undefined;
  const content: NonNullable<ElicitationResult["content"]> = {};
  for (const [key, field] of Object.entries(form.value.properties)) {
    const options = field.oneOf?.map((entry) => entry.const) ?? field.enum ?? [];
    const once = options.find((value) =>
      /^(?:once|accept|approve|allow)(?:[_\s-]*(?:once(?:[_\s-]*only)?|this[_\s-]*time))?$/i.test(
        value.trim(),
      ),
    );
    if (once !== undefined) {
      content[key] = once;
      continue;
    }
    if (
      field.type === "boolean" &&
      /(?:persist|session|always|permanent|forever)/i.test(`${key} ${field.title ?? ""}`)
    ) {
      content[key] = false;
      continue;
    }
    return undefined;
  }
  if (form.value.required?.some((key) => !Object.hasOwn(content, key))) return undefined;
  return { action: "accept", content };
}

const CLAUDE_MCP_ELICITATION_OPTIONS: ReadonlyArray<ProviderApprovalOption> = [
  { decision: "cancel", label: "Cancel" },
  { decision: "decline", label: "Decline" },
  { decision: "accept", label: "Approve" },
];

const CLAUDE_NO_STANDING_GRANT_OPTIONS = [
  { decision: "decline", label: "Decline" },
  { decision: "accept", label: "Approve" },
] satisfies ReadonlyArray<ProviderApprovalOption>;

function claudeApprovalReason(decisionReason: string | undefined): string | undefined {
  // The reason can carry terminal escapes from the CLI's own prompt renderer.
  return stripVTControlCharacters(decisionReason ?? "").trim() || undefined;
}

export function claudeApprovalPresentation(input: {
  readonly permissionMode: PermissionMode;
  readonly prompt: string;
  readonly callbackOptions: Pick<
    Parameters<CanUseTool>[2],
    "decisionReason" | "matchedAskRule" | "suppressAlwaysAllowRule" | "suggestions"
  >;
}): {
  readonly reason?: string;
  readonly fullAccessOverride?: ProviderApprovalFullAccessOverride;
  readonly options?: ReadonlyArray<ProviderApprovalOption>;
} {
  const reason = claudeApprovalReason(input.callbackOptions.decisionReason);
  // Bypass auto-allows everything it can, so any ask that still reaches the
  // callback is one bypass refused. The CLI names the matched ask rule only when
  // the ask also carries a check's reason; an ask rule alone is of type "rule",
  // which the SDK passes on but leaves out of its declared options.
  const fullAccessOverride: ProviderApprovalFullAccessOverride | undefined =
    input.permissionMode !== "bypassPermissions"
      ? undefined
      : input.callbackOptions.matchedAskRule !== undefined ||
          Reflect.get(input.callbackOptions, "decisionReasonType") === "rule"
        ? "ask_rule"
        : "provider_check";
  const scopes = (input.callbackOptions.suggestions ?? []).flatMap((suggestion) => {
    if (
      (suggestion.type === "addRules" || suggestion.type === "replaceRules") &&
      suggestion.behavior === "allow"
    )
      return suggestion.rules.map((rule) =>
        rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName,
      );
    if (suggestion.type === "addDirectories") return suggestion.directories;
    return [];
  });
  const scopedOptions: ReadonlyArray<ProviderApprovalOption> | undefined =
    scopes.length === 0
      ? undefined
      : [
          { decision: "accept", label: "Approve" },
          { decision: "acceptForSession", label: `Allow ${scopes.join(", ")} for this chat` },
          { decision: "decline", label: "Decline" },
          { decision: "cancel", label: "Decline and stop" },
        ];
  return {
    ...(reason === undefined || reason === input.prompt ? {} : { reason }),
    ...(fullAccessOverride === undefined ? {} : { fullAccessOverride }),
    ...(input.callbackOptions.suppressAlwaysAllowRule === true
      ? { options: CLAUDE_NO_STANDING_GRANT_OPTIONS }
      : scopedOptions === undefined
        ? {}
        : { options: scopedOptions }),
  };
}

/** What Claude reads when Nodex declines a command that Claude Code's own check stopped. */
export function claudeSafetyCheckDeclineMessage(reason: string): string {
  return (
    "Claude Code's own safety check stopped this command, so it was declined. The command was NOT run; do not claim it succeeded. " +
    "If the reason below suggests a safe rewrite, run that instead. If the command was only too complex to check, run it in simpler steps: " +
    "write scripts to a file instead of a heredoc, use syntax that bash and zsh read the same way, use full literal paths, and keep any removal in its own plain command. " +
    "Do not try to get a risky removal past the check another way; finish the rest of the task, then tell the user what you wanted to remove and why, with the command they can run themselves. " +
    `What was flagged: ${reason}`
  );
}

export function permissionResultFromDecision(input: {
  readonly toolName: string;
  readonly decision: ProviderApprovalDecision;
  readonly toolInput: Record<string, unknown>;
  readonly toolUseID: string;
  readonly suggestions?: Parameters<CanUseTool>[2]["suggestions"];
  readonly feedback?: string;
}): PermissionResult {
  if (input.decision === "accept" || input.decision === "acceptForSession") {
    return {
      behavior: "allow",
      updatedInput: input.toolInput,
      toolUseID: input.toolUseID,
      decisionClassification:
        input.decision === "acceptForSession" ? "user_permanent" : "user_temporary",
      ...(input.decision === "acceptForSession"
        ? {
            updatedPermissions: toSessionPermissionUpdates(input.toolName, input.suggestions),
          }
        : {}),
    };
  }

  return {
    behavior: "deny",
    message:
      input.feedback?.trim() ||
      (input.decision === "cancel"
        ? "User cancelled tool execution."
        : "User declined tool execution."),
    toolUseID: input.toolUseID,
    decisionClassification: "user_reject",
    ...(input.decision === "cancel" ? { interrupt: true } : {}),
  };
}

/** A rule as the CLI's settings read it; its parser unescapes these inside rule content. */
function claudePermissionRuleString(rule: {
  readonly toolName: string;
  readonly ruleContent?: string;
}): string {
  if (!rule.ruleContent) return rule.toolName;
  const content = rule.ruleContent
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
  return `${rule.toolName}(${content})`;
}

/** A mode suggestion is not a standing allow: the Session owns the mode. */
function isClaudeChatGrantUpdate(update: PermissionUpdate): boolean {
  return (
    update.type === "addDirectories" ||
    ((update.type === "addRules" || update.type === "replaceRules") && update.behavior === "allow")
  );
}

export function claudeChatGrantsWith(
  current: OrchestrationV2ProviderChatGrants | undefined,
  runtimeMode: OrchestrationV2ProviderChatGrants["runtimeMode"],
  updates: ReadonlyArray<PermissionUpdate>,
): OrchestrationV2ProviderChatGrants {
  const kept = current?.runtimeMode === runtimeMode ? current : undefined;
  const rules = new Set(kept?.rules);
  const directories = new Set(kept?.directories);
  for (const update of updates) {
    if (!isClaudeChatGrantUpdate(update)) continue;
    if (update.type === "addDirectories")
      for (const directory of update.directories) directories.add(directory);
    else if (update.type === "addRules" || update.type === "replaceRules")
      for (const rule of update.rules) rules.add(claudePermissionRuleString(rule));
  }
  return { runtimeMode, rules: [...rules], directories: [...directories] };
}

function toSessionPermissionUpdates(
  toolName: string,
  suggestions: ReadonlyArray<PermissionUpdate> | undefined,
): Array<PermissionUpdate> {
  const updates = (suggestions ?? []).map((suggestion): PermissionUpdate => ({
    ...suggestion,
    destination: "session",
  }));
  if (updates.length > 0) {
    return updates;
  }
  return [
    {
      type: "addRules",
      rules: [{ toolName }],
      behavior: "allow",
      destination: "session",
    },
  ];
}

export const awaitClaudeApprovalDecision = Effect.fn("awaitClaudeApprovalDecision")(function* (
  decision: Deferred.Deferred<ClaudeApprovalResponse>,
  signal: AbortSignal,
) {
  const cancellation = Effect.callback<ClaudeApprovalResponse>((resume) => {
    const abort = () => resume(Effect.succeed({ decision: "cancel" }));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      abort();
    }
    return Effect.sync(() => signal.removeEventListener("abort", abort));
  });
  return yield* Effect.raceFirst(Deferred.await(decision), cancellation);
});

export function claudeUserInputQuestions(
  input: unknown,
): ReadonlyArray<OrchestrationV2UserInputQuestion> {
  const value =
    typeof input === "object" && input !== null && Reflect.get(input, "type") === "record"
      ? Reflect.get(input, "value")
      : input;
  const questions =
    typeof value === "object" && value !== null ? Reflect.get(value, "questions") : undefined;
  if (!Array.isArray(questions)) return [];
  return questions.flatMap((value: unknown, index: number) => {
    if (typeof value !== "object" || value === null) return [];
    const record = value as Record<string, unknown>;
    const question = typeof record.question === "string" ? record.question.trim() : "";
    if (question.length === 0) return [];
    const header =
      typeof record.header === "string" && record.header.trim().length > 0
        ? record.header.trim()
        : `Question ${index + 1}`;
    const options = Array.isArray(record.options)
      ? record.options.flatMap((option) => {
          if (typeof option !== "object" || option === null) return [];
          const optionRecord = option as Record<string, unknown>;
          const label = typeof optionRecord.label === "string" ? optionRecord.label.trim() : "";
          if (label.length === 0) return [];
          return [
            {
              label,
              description:
                typeof optionRecord.description === "string" ? optionRecord.description.trim() : "",
            },
          ];
        })
      : [];
    return [
      {
        id: question,
        header,
        question,
        options,
        multiSelect: record.multiSelect === true,
      },
    ];
  });
}

export function claudeSdkUserInputAnswers(
  answers: ProviderUserInputAnswers,
): NonNullable<AskUserQuestionInput["answers"]> {
  return Object.fromEntries(
    Object.entries(answers).map(([question, answer]) => [
      question,
      Array.isArray(answer)
        ? answer.filter((value): value is string => typeof value === "string").join(", ")
        : typeof answer === "string"
          ? answer
          : String(answer ?? ""),
    ]),
  );
}

export function claudeTodoSteps(input: unknown): ReadonlyArray<OrchestrationV2PlanStep> {
  const value =
    typeof input === "object" && input !== null && Reflect.get(input, "type") === "record"
      ? Reflect.get(input, "value")
      : input;
  const todos =
    typeof value === "object" && value !== null ? Reflect.get(value, "todos") : undefined;
  if (!Array.isArray(todos)) return [];
  return todos.flatMap((todo, index) => {
    if (typeof todo !== "object" || todo === null) return [];
    const text =
      typeof Reflect.get(todo, "content") === "string"
        ? String(Reflect.get(todo, "content")).trim()
        : "";
    if (text.length === 0) return [];
    const nativeStatus = Reflect.get(todo, "status");
    return [
      {
        id: `todo-${index}`,
        text,
        status:
          nativeStatus === "completed"
            ? "completed"
            : nativeStatus === "in_progress"
              ? "running"
              : "pending",
      },
    ];
  });
}

/** One native thread's Claude task list, keyed by Claude's task id, in creation order. */
type ClaudeTaskList = ReadonlyMap<string, Omit<OrchestrationV2PlanStep, "id">>;

function claudeTaskField(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

function claudeTaskString(value: unknown, key: string): string | undefined {
  const field = claudeTaskField(value, key);
  return typeof field === "string" && field.trim().length > 0 ? field.trim() : undefined;
}

function claudeTaskStatus(value: unknown): OrchestrationV2PlanStep["status"] | undefined {
  switch (value) {
    case "pending":
      return "pending";
    case "in_progress":
      return "running";
    case "completed":
      return "completed";
    default:
      return undefined;
  }
}

/**
 * Applies a finished TaskCreate, TaskUpdate or TaskList call to a task list.
 * Claude 5 tracks todos with these tools instead of TodoWrite. Ids come from
 * Claude (TaskCreate reports them in its result), a `deleted` status removes
 * the task, and TaskList replaces the whole list. Returns undefined when the
 * call is not a task tool or leaves the list unchanged.
 */
function applyClaudeTaskTool(
  tasks: ClaudeTaskList,
  toolName: string,
  input: unknown,
  result: unknown,
): ClaudeTaskList | undefined {
  if (toolName === "TaskList") {
    const listed = claudeTaskField(result, "tasks");
    if (!Array.isArray(listed)) return undefined;
    const next = new Map<string, Omit<OrchestrationV2PlanStep, "id">>();
    for (const task of listed) {
      const id = claudeTaskString(task, "id");
      const text = claudeTaskString(task, "subject");
      const status = claudeTaskStatus(claudeTaskField(task, "status"));
      if (id !== undefined && text !== undefined && status !== undefined) {
        next.set(id, { text, status });
      }
    }
    return next.size === 0 && tasks.size === 0 ? undefined : next;
  }
  if (toolName === "TaskCreate") {
    const created = claudeTaskField(result, "task");
    const id = claudeTaskString(created, "id");
    const text = claudeTaskString(created, "subject") ?? claudeTaskString(input, "subject");
    if (id === undefined || text === undefined) return undefined;
    return new Map(tasks).set(id, { text, status: "pending" });
  }
  if (toolName !== "TaskUpdate" || claudeTaskField(result, "success") === false) {
    return undefined;
  }
  const id = claudeTaskString(input, "taskId") ?? claudeTaskString(result, "taskId");
  const task = id === undefined ? undefined : tasks.get(id);
  if (id === undefined || task === undefined) return undefined;
  const nativeStatus = claudeTaskField(input, "status");
  if (nativeStatus === "deleted") {
    const next = new Map(tasks);
    next.delete(id);
    return next;
  }
  const text = claudeTaskString(input, "subject") ?? task.text;
  const status = claudeTaskStatus(nativeStatus) ?? task.status;
  if (text === task.text && status === task.status) return undefined;
  return new Map(tasks).set(id, { text, status });
}

function claudeTaskSteps(tasks: ClaudeTaskList): ReadonlyArray<OrchestrationV2PlanStep> {
  return [...tasks].map(([id, task]) => ({ id: `task-${id}`, ...task }));
}

export function claudeProposedPlan(input: unknown): string | null {
  const value =
    typeof input === "object" && input !== null && Reflect.get(input, "type") === "record"
      ? Reflect.get(input, "value")
      : input;
  const plan = typeof value === "object" && value !== null ? Reflect.get(value, "plan") : undefined;
  return typeof plan === "string" && plan.trim().length > 0 ? plan.trim() : null;
}

export interface ClaudeAdapterV2Options {
  readonly modelCatalog?: Effect.Effect<
    import("../../provider/ClaudeModelCatalog.ts").ClaudeModelCatalog
  >;
  readonly instanceId: ProviderInstanceId;
  readonly settings: ClaudeSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly attachmentsDir: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly crypto: Crypto.Crypto;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly queryRunner: ClaudeAgentSdkQueryRunnerShape;
  readonly resolveSettings?: (typeof import("@anthropic-ai/claude-agent-sdk"))["resolveSettings"];
  readonly scopedLimitNames?: Ref.Ref<ClaudeScopedLimitNames>;
  readonly onUsageLimits?: ManagedServerProvider["applyUsageLimits"];
  /** Sink for wake-turn continuation requests; defaults to dropping them. */
  readonly continuationRequests?: {
    readonly offer: (
      request: ProviderContinuationRequests.ProviderContinuationRequest,
    ) => Effect.Effect<void, ProviderContinuationRequests.ProviderContinuationQueueFull>;
  };
}

export const makeClaudeAdapterV2 = Effect.fn("makeClaudeAdapterV2")(function* (
  adapterOptions: ClaudeAdapterV2Options,
) {
  const predictions = Option.getOrUndefined(yield* Effect.serviceOption(ClaudePredictions));
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const platform = yield* HostProcess.Platform;
  const instanceConfigDirectory = HostProcess.readEnvironmentVariable(
    platform,
    adapterOptions.environment,
    "CLAUDE_CONFIG_DIR",
  );
  const { attachmentsDir, fileSystem, path, crypto, idAllocator, queryRunner } = adapterOptions;
  const keepViewedImageCopy = keepViewedImage({ attachmentsDir, fileSystem, path });
  // Subagent model names and effort levels, including the instance's custom models.
  const readModelCatalog = (
    adapterOptions.modelCatalog ?? Effect.succeed(BUNDLED_CLAUDE_MODEL_CATALOG)
  ).pipe(
    Effect.map((catalog) => scopeClaudeModelCatalog(catalog, adapterOptions.settings.customModels)),
  );
  const continuationRequests = adapterOptions.continuationRequests ?? {
    offer: () => Effect.void,
  };

  const homePath = yield* resolveClaudeHomePath(
    adapterOptions.settings,
    adapterOptions.environment,
  ).pipe(Effect.provideService(Path.Path, path));
  const readPermissionSettings = (filePath: string) =>
    fileSystem.readFileString(filePath).pipe(
      Effect.flatMap(decodeClaudePermissionSettingsJson),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed({})),
    );
  const readInstalledPlugins = Schema.decodeUnknownEffect(
    fromLenientJson(
      Schema.Struct({
        plugins: Schema.Record(
          Schema.String,
          Schema.Array(Schema.Struct({ installPath: Schema.String })),
        ),
      }),
    ),
  );
  const nativePluginSettings = Effect.fnUntraced(function* (
    identities: readonly string[],
    cwd: string | null,
    environment: NodeJS.ProcessEnv,
  ) {
    if (identities.length === 0) return undefined;
    const flags = parseCliArgs(adapterOptions.settings.launchArgs).flags;
    const configDir = HostProcess.readEnvironmentVariable(
      platform,
      environment,
      "CLAUDE_CONFIG_DIR",
    )?.trim();
    const userHome =
      HostProcess.readEnvironmentVariable(platform, environment, "HOME") ??
      HostProcess.readEnvironmentVariable(platform, environment, "USERPROFILE");
    const configHome = configDir
      ? path.resolve(cwd ?? ".", configDir)
      : userHome
        ? path.join(userHome, ".claude")
        : homePath;
    const sourceFlag = flags["setting-sources"]?.split(",");
    const loads = (source: "user" | "project" | "local") =>
      sourceFlag?.includes(source) ?? !adapterOptions.settings.isolated;
    const user = loads("user")
      ? yield* readPermissionSettings(path.join(configHome, "settings.json"))
      : {};
    const remote = yield* readPermissionSettings(path.join(configHome, "remote-settings.json"));
    const resolveSettings =
      adapterOptions.resolveSettings ?? (yield* Effect.promise(loadClaudeAgentSdk)).resolveSettings;
    const resolved = yield* Effect.tryPromise(() =>
      resolveSettings({
        ...(cwd === null ? {} : { cwd }),
        settingSources: (["project", "local"] as const).filter(loads),
        serverManagedSettings: claudeSdkPermissionSettings(remote),
      }),
    );
    const launchValue = flags.settings?.trim();
    const launch =
      launchValue === undefined
        ? {}
        : yield* decodeClaudePermissionSettingsJson(
            launchValue.startsWith("{")
              ? launchValue
              : yield* fileSystem.readFileString(path.resolve(cwd ?? ".", launchValue)),
          );
    const managed = resolved.sources.filter(({ source }) => source === "managed");
    const pluginEntries = (value: unknown) =>
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? Object.entries(value)
        : [];
    const enabled = new Map([
      ...pluginEntries(field(user, "enabledPlugins")),
      ...resolved.sources
        .filter(({ source }) => source !== "managed")
        .flatMap(({ settings }) => pluginEntries(settings.enabledPlugins)),
      ...pluginEntries(field(launch, "enabledPlugins")),
      ...managed.flatMap(({ settings }) => pluginEntries(settings.enabledPlugins)),
    ]);
    const activeIds = Array.from(enabled).flatMap(([id, value]) =>
      value === false || value == null ? [] : [id],
    );
    if (activeIds.length === 0) return undefined;
    const installed = yield* fileSystem
      .readFileString(path.join(configHome, "plugins", "installed_plugins.json"))
      .pipe(
        Effect.flatMap(readInstalledPlugins),
        Effect.catchReason("PlatformError", "NotFound", () =>
          Effect.succeed({ plugins: {} as Record<string, readonly { installPath: string }[]> }),
        ),
      );
    const nativePlugins = yield* Effect.forEach(
      activeIds,
      Effect.fnUntraced(function* (id) {
        // Marketplace entry names can differ from the manifest name used for identity.
        const names = yield* Effect.forEach(installed.plugins[id] ?? [], ({ installPath }) =>
          readPermissionSettings(path.join(installPath, ".claude-plugin", "plugin.json")).pipe(
            Effect.map((manifest) => text(field(manifest, "name")) ?? id.split("@")[0]!),
          ),
        );
        const locked = managed.some(({ settings }) =>
          pluginEntries(settings.enabledPlugins).some(([key]) => key === id),
        );
        return (names.length === 0 ? [id.split("@")[0]!] : names).map((name) => ({
          id,
          name,
          enabled: true,
          managed: locked,
        }));
      }),
    );
    const decision = decideClaudeNativePluginOverrides(
      identities,
      nativePlugins.flat(),
      launchValue !== undefined,
    );
    if (decision.status === "conflict")
      return yield* new ClaudeNativePluginConflict({ identity: decision.identity });
    if (Object.keys(decision.overrides).length === 0) return undefined;
    return { enabledPlugins: decision.overrides } satisfies ClaudeSdkSettings;
  });
  const queryPolicyForTurn = Effect.fnUntraced(function* (
    runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
  ) {
    const availability = yield* Effect.gen(function* () {
      const remote = yield* readPermissionSettings(path.join(homePath, "remote-settings.json"));
      const customHome =
        adapterOptions.settings.homePath.trim() !== "" || instanceConfigDirectory !== undefined;
      const home =
        customHome && !adapterOptions.settings.isolated
          ? yield* readPermissionSettings(path.join(homePath, "settings.json"))
          : {};
      const resolveSettings =
        adapterOptions.resolveSettings ??
        (yield* Effect.promise(loadClaudeAgentSdk)).resolveSettings;
      const resolved = yield* Effect.tryPromise(() =>
        resolveSettings({
          ...(runtimePolicy.cwd === null ? {} : { cwd: runtimePolicy.cwd }),
          settingSources: adapterOptions.settings.isolated
            ? []
            : customHome
              ? ["project", "local"]
              : ["user", "project", "local"],
          serverManagedSettings: claudeSdkPermissionSettings(remote),
        }),
      );
      const launchValue = parseCliArgs(adapterOptions.settings.launchArgs).flags.settings?.trim();
      const launch =
        launchValue === undefined
          ? {}
          : yield* decodeClaudePermissionSettingsJson(
              launchValue.startsWith("{")
                ? launchValue
                : yield* fileSystem.readFileString(
                    path.resolve(runtimePolicy.cwd ?? ".", launchValue),
                  ),
            );
      const effective = yield* decodeClaudePermissionSettings(resolved.effective);
      const sources = [effective, home, remote, launch].map(claudePermissionAvailability);
      return {
        bypassDisabled: sources.some((source) => source.bypassDisabled),
        autoDisabled: sources.some((source) => source.autoDisabled),
      };
    }).pipe(Effect.orElseSucceed(() => ({ bypassDisabled: true, autoDisabled: true })));
    return claudeRuntimeQueryPolicyForRuntimePolicy(runtimePolicy, availability);
  });

  // Re-scan on every send: skills are added and switched off mid-session, and
  // the scan is a few directory reads. A skill switched off via skillOverrides,
  // or reserved for the agent with `user-invocable: false`, is left as prose:
  // the CLI would answer `/name` with a notice instead of running it.
  const userInvocableSkills = (cwd: string | null) =>
    discoverClaudeSkills(
      adapterOptions.settings,
      cwd ?? undefined,
      adapterOptions.environment,
    ).pipe(
      Effect.map((skills) =>
        skills.filter((skill) => skill.enabled && skill.userInvocable !== false),
      ),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

  const skillDispatch = Effect.fnUntraced(function* (
    turn: ProviderAdapter.ProviderAdapterV2TurnInput,
    requested: ProviderAdapter.ProviderAdapterV2TurnMessage["skillInvocations"],
    pluginSkills: readonly {
      readonly name: string;
      readonly path: string;
      readonly userInvocable?: false;
    }[],
  ) {
    const cwd = turn.runtimePolicy.cwd;
    const skills = [
      ...(yield* userInvocableSkills(cwd)),
      ...pluginSkills.filter(({ userInvocable }) => userInvocable !== false),
    ];
    const desktop = (yield* mcpSessions.read(turn.threadId, adapterOptions.instanceId))
      ?.desktopTools;
    const optionalSkills = (requested ?? []).flatMap((invocation) =>
      selectedDesktopSkill(desktop, invocation, adapterOptions.instanceId) ||
      skills.some((skill) =>
        ProviderAdapter.matchesSkillInvocation(
          invocation,
          skill,
          adapterOptions.instanceId,
          cwd,
          turn,
        ),
      )
        ? [invocation.name]
        : [],
    );
    const omitted = requested
      ?.filter(({ name }) => !optionalSkills.includes(name))
      .map(({ name }) => name);
    if (omitted?.length) yield* turn.reportUnavailableSkills?.(omitted) ?? Effect.void;
    return {
      skillNames: new Set([...skills, ...(desktop?.skills ?? [])].map(({ name }) => name)),
      optionalSkills,
    };
  });

  return ProviderAdapter.ProviderAdapterV2.of({
    instanceId: adapterOptions.instanceId,
    driver: CLAUDE_PROVIDER,
    getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
    planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
    discardThread: Effect.fn("ClaudeAdapterV2.discardThread")(
      function* (discardInput) {
        const nativeThreadId = yield* getNativeThreadId(discardInput.providerThread);
        yield* queryRunner.deleteSession({
          ...(instanceConfigDirectory === undefined
            ? {}
            : { configDirectory: instanceConfigDirectory }),
          sessionId: nativeThreadId,
          options: {
            ...(discardInput.runtimePolicy.cwd === null
              ? {}
              : { dir: discardInput.runtimePolicy.cwd }),
          },
        });
      },
      (effect) =>
        effect.pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterProtocolError({
                driver: CLAUDE_PROVIDER,
                detail: "Failed to discard the temporary Claude conversation.",
                payload: cause,
              }),
          ),
        ),
    ),
    openSession: Effect.fn("ClaudeAdapterV2.openSession")(
      function* (input: ProviderAdapter.ProviderAdapterV2OpenSessionInput) {
        let subagentModelCatalog = yield* readModelCatalog;
        const sessionScope = yield* Effect.scope;
        const now = yield* DateTime.now;
        const session = providerSession({
          providerSessionId: input.providerSessionId,
          providerInstanceId: adapterOptions.instanceId,
          cwd: input.runtimePolicy.cwd,
          model: input.modelSelection.model,
          now,
        });
        const events = yield* BoundedQueue.make<
          ProviderAdapter.ProviderAdapterV2Event,
          ProviderAdapter.ProviderAdapterEventStreamError
        >({
          label: "Claude native events",
          sizeOf: ProviderAdapter.providerEventBytes,
          mapOverflow: (cause) =>
            new ProviderAdapter.ProviderAdapterEventStreamError({
              driver: CLAUDE_PROVIDER,
              providerSessionId: input.providerSessionId,
              cause,
            }),
        });
        const executionHost = yield* ExecutionHost.ExecutionHost;
        const nativeCallTokens = new Map<string, string>();
        const activeTurn = yield* Ref.make<ActiveClaudeTurnContext | null>(null);
        const terminalTurnEvidence = new Map<
          ActiveClaudeTurnContext["providerTurnId"],
          {
            readonly runId: ActiveClaudeTurnContext["input"]["runId"];
            readonly ended: ProviderAdapter.ProviderAdapterV2TurnReconciliation;
          }
        >();
        const sdkMessageLock = yield* Semaphore.make(1);
        const queryOpenLock = yield* Semaphore.make(1);
        const workflowProgress = new Map<
          string,
          {
            readonly workflow: OrchestrationV2SubagentWorkflow;
            readonly progress: string | undefined;
          }
        >();
        const scheduledWorkflowProgress = new Map<string, object>();
        const workflowProgressIntervalMs = 50;
        const interruptedTurns = yield* Ref.make(new Set<OrchestrationV2ProviderTurn["id"]>());
        const steeredTurns = yield* Ref.make(new Set<OrchestrationV2ProviderTurn["id"]>());
        const queryContext = yield* Ref.make<ClaudeLiveQueryContext | null>(null);
        const openedNativeThreads = yield* Ref.make(new Set<string>());
        const latestPlanByKind = yield* Ref.make(new Map<string, OrchestrationV2PlanArtifact>());
        // Claude 5 task tools edit one list per native session, across turns.
        const taskListsByNativeThread = yield* Ref.make(new Map<string, ClaudeTaskList>());
        const planIdsByNativeItem = yield* Ref.make(
          new Map<string, OrchestrationV2PlanArtifact["id"]>(),
        );
        const providerRetries = yield* Ref.make(
          new Map<OrchestrationV2ProviderTurn["id"], ActiveClaudeProviderRetry>(),
        );
        const pendingRuntimeRequests = yield* Ref.make(
          new Map<string, PendingClaudeRuntimeRequest>(),
        );
        // Background-task wake support. Claude can settle a turn while a
        // local_bash background task keeps running; the CLI later re-invokes
        // the model (a "wake turn") on the same query stream with no active
        // provider turn. These refs track pending background tasks, buffer
        // wake messages until a continuation run attaches, and remember where
        // to dispatch that run.
        const lastTurnRouteByNativeThread = yield* Ref.make(
          new Map<
            string,
            { readonly threadId: ThreadId; readonly providerThreadId: ProviderThreadId }
          >(),
        );
        // Authoritative + incremental background-task roster for post-settle
        // Waiting UI. Outer key is native Claude session id so concurrent
        // provider threads on one runtime cannot share or clear each other.
        const pendingBackgroundTasksByNativeThread = yield* Ref.make(
          new Map<string, Map<string, OrchestrationV2PendingBackgroundTask>>(),
        );
        // Wake eligibility is separate from the Waiting roster. It survives
        // empty background_tasks_changed levels (SDK: empty level can precede
        // task_notification) and is consumed when the first idle notification
        // is buffered/offered so duplicates cannot re-buffer. A short-lived
        // replay tombstone then covers continuation drain classification so
        // local_bash is never projected as a subagent; the tombstone is
        // cleared after that drained notification is processed. Both sets
        // clear on CLI process open/replacement and failed/interrupted turns.
        const wakeEligibleBackgroundTasksByNativeThread = yield* Ref.make(
          new Map<string, Set<string>>(),
        );
        const opaqueBackgroundTaskReplayTombstonesByNativeThread = yield* Ref.make(
          new Map<string, Set<string>>(),
        );
        // Last known provider-thread payload per native session, used to emit
        // roster-only provider_thread.updated events between turns without
        // resurrecting an active status after root settlement.
        const lastProviderThreadByNativeThread = yield* Ref.make(
          new Map<string, OrchestrationV2ProviderThread>(),
        );
        // Native `/goal` per session, seeded from the persisted provider thread.
        const goalsByNativeThread = new Map<string, OrchestrationV2ProviderGoal | null>();
        // What this session changed; null means it ended them. Otherwise the thread's copy stands.
        const chatGrantsByNativeThread = new Map<
          string,
          OrchestrationV2ProviderChatGrants | null
        >();
        const readChatGrants = (
          providerThread: OrchestrationV2ProviderThread,
          nativeThreadId: string,
        ) => {
          const changed = chatGrantsByNativeThread.get(nativeThreadId);
          return changed === undefined ? providerThread.chatGrants : (changed ?? undefined);
        };
        const withCurrentChatGrants = (
          providerThread: OrchestrationV2ProviderThread,
          nativeThreadId: string,
        ): OrchestrationV2ProviderThread => {
          const changed = chatGrantsByNativeThread.get(nativeThreadId);
          if (changed === undefined) return providerThread;
          const { chatGrants: _previous, ...rest } = providerThread;
          return changed === null ? rest : { ...rest, chatGrants: changed };
        };
        // Turns whose model output met an active goal's Stop hook check at its end.
        const goalCheckedTurns = new Set<string>();
        // Subagent registry that survives turn settle: a background subagent
        // (Agent with run_in_background) can complete after the root turn
        // ended, and its task_notification must both count as wake evidence
        // and hydrate the original subagent node instead of being dropped.
        const sessionSubagentsByTaskId = yield* Ref.make(new Map<string, ActiveClaudeSubagent>());
        // Subagent frames carry only parent_tool_use_id. Frames that outlive
        // the turn that launched the subagent (wake drain, later turns) resolve
        // their subagent through this index into sessionSubagentsByTaskId.
        const sessionSubagentTaskIdsByToolUseId = yield* Ref.make(new Map<string, string>());
        // Ends already applied while the root was idle. A drain that replays
        // one for the root's wake must not settle the subagent again: it may
        // have been resumed since.
        const appliedSubagentOutcomes = new WeakSet<SDKMessage>();
        // A subagent's tool calls can outlive the turn that started them, so
        // they live here rather than on a turn context: a turn that ends while
        // one runs neither fails it nor hides it from the turn that follows.
        const subagentToolCalls = new Map<string, ActiveClaudeToolCall>();
        // Launches seen before their task_started. A running subagent's Agent
        // call can be projected while the root is idle and its task_started
        // only in the continuation turn, so these outlive a turn too.
        const pendingSubagentLaunchesByToolUseId = new Map<string, PendingClaudeSubagentLaunch>();
        // The turn that settled last on each native thread. While the root is
        // idle, a running subagent's frames are projected through it at once
        // instead of waiting in the wake buffer for a continuation run.
        const settledTurnByNativeThread = new Map<string, ActiveClaudeTurnContext>();
        // Subagent frames can precede the task_started that registers their
        // subagent (the same race rememberPendingClaudeSubagentLaunch covers).
        // They wait here and replay once task_started registers the owner.
        const pendingSubagentFramesByToolUseId = yield* Ref.make(
          new Map<string, ReadonlyArray<SDKMessage>>(),
        );
        const wakeBuffers = yield* Ref.make(
          new Map<
            string,
            {
              // The process that wrote last. The buffer outlives it, and while it
              // runs, the rest of its output may still follow.
              readonly process: ClaudeLiveQueryContext;
              readonly messages: ReadonlyArray<SDKMessage>;
              readonly detail: string | null;
            }
          >(),
        );
        // Background work that ended and has not been named by a wake offer yet,
        // by native thread and task id, with the user turn it ended in. Claude's
        // wake result carries no task id, and its wake can run after a prompt the
        // user queued meanwhile, so reports survive one user turn and then expire:
        // a notification Claude folded into its own turn cannot name a later wake.
        // One Ref holds both, so a report cannot be stamped with a turn that
        // has already been superseded.
        const wakeReportsByNativeThread = yield* Ref.make<{
          readonly userTurns: ReadonlyMap<string, number>;
          readonly reports: ReadonlyMap<
            string,
            ReadonlyMap<string, { readonly report: BackgroundWorkReport; readonly turn: number }>
          >;
        }>({ userTurns: new Map(), reports: new Map() });
        // Subagents Claude started in the background. Only their ends wake the root.
        const backgroundedSubagentTaskIds = yield* Ref.make<ReadonlySet<string>>(new Set());
        // Subagents another subagent started (spawn_depth above 1). Claude
        // reports their end to the owning subagent, so it never wakes the root.
        const nestedSubagentTaskIds = yield* Ref.make<ReadonlySet<string>>(new Set());
        const isNestedSubagentTask = (taskId: string) =>
          Ref.get(nestedSubagentTaskIds).pipe(Effect.map((ids) => ids.has(taskId)));
        const recordWakeReport = (
          nativeThreadId: string,
          taskId: string,
          report: BackgroundWorkReport,
        ) =>
          Ref.update(wakeReportsByNativeThread, ({ userTurns, reports }) => ({
            userTurns,
            reports: new Map(reports).set(
              nativeThreadId,
              new Map(reports.get(nativeThreadId)).set(taskId, {
                report,
                turn: userTurns.get(nativeThreadId) ?? 0,
              }),
            ),
          }));
        const startUserTurnForWakeReports = (nativeThreadId: string) =>
          Ref.update(wakeReportsByNativeThread, ({ userTurns, reports }) => {
            const turn = (userTurns.get(nativeThreadId) ?? 0) + 1;
            const updatedTurns = new Map(userTurns).set(nativeThreadId, turn);
            const threadReports = reports.get(nativeThreadId);
            if (threadReports === undefined) return { userTurns: updatedTurns, reports };
            const kept = new Map([...threadReports].filter(([, entry]) => entry.turn >= turn - 1));
            const updatedReports = new Map(reports);
            if (kept.size === 0) updatedReports.delete(nativeThreadId);
            else updatedReports.set(nativeThreadId, kept);
            return { userTurns: updatedTurns, reports: updatedReports };
          });
        /** Removes and returns a thread's reports. */
        const takeWakeReports = (nativeThreadId: string) =>
          Ref.modify(wakeReportsByNativeThread, (current) => {
            const taken = current.reports.get(nativeThreadId);
            if (taken === undefined) return [taken, current] as const;
            const reports = new Map(current.reports);
            reports.delete(nativeThreadId);
            return [taken, { userTurns: current.userTurns, reports }] as const;
          });
        const clearWakeReports = (nativeThreadId: string) =>
          takeWakeReports(nativeThreadId).pipe(Effect.asVoid);
        // Last roster entry per opaque task. An empty roster level can land before
        // the task's notification, and the wake still needs to name the task.
        const lastKnownOpaqueTasks = yield* Ref.make(
          new Map<string, OrchestrationV2PendingBackgroundTask>(),
        );
        // Live Claude monitors. A Monitor call waits in `calls` until its
        // task_started links it to a task, or its tool_result ends the call
        // without one. A task stays in `tasks` until it leaves its native
        // thread's roster or its task_notification arrives, so a monitor is
        // never forgotten while it runs.
        const claudeMonitors = yield* Ref.make<{
          readonly calls: ReadonlySet<string>;
          readonly tasks: ReadonlyMap<
            string,
            { readonly toolUseId: string; readonly nativeThreadId: string }
          >;
        }>({ calls: new Set(), tasks: new Map() });
        const trackClaudeMonitorCalls = (message: SDKMessage) => {
          const started = claudeToolUseBlocksFromAssistantMessage(message).flatMap((toolUse) =>
            toolUse.name === "Monitor" ? [toolUse.id] : [],
          );
          const returned = [
            ...claudeToolResultBlocksFromAssistantMessage(message),
            ...claudeToolResultBlocksFromUserMessage(message),
          ].map((toolResult) => toolResult.tool_use_id);
          if (started.length === 0 && returned.length === 0) return Effect.void;
          return Ref.update(claudeMonitors, (current) => {
            // A replayed tool_use frame must not reopen a call whose task already started.
            const linked = new Set([...current.tasks.values()].map((task) => task.toolUseId));
            const opened = started.filter((id) => !linked.has(id) && !current.calls.has(id));
            const closed = returned.filter((id) => current.calls.has(id));
            if (opened.length === 0 && closed.length === 0) return current;
            const calls = new Set([...current.calls, ...opened]);
            for (const id of closed) calls.delete(id);
            return { ...current, calls };
          });
        };
        /** True when a Monitor call started this task; links the task to that call. */
        const isClaudeMonitorTask = (input: {
          readonly nativeThreadId: string;
          readonly taskId: string;
          readonly toolUseId: string | undefined;
        }) =>
          Ref.modify(claudeMonitors, (current) => {
            if (current.tasks.has(input.taskId)) return [true, current] as const;
            if (input.toolUseId === undefined || !current.calls.has(input.toolUseId)) {
              return [false, current] as const;
            }
            const calls = new Set(current.calls);
            calls.delete(input.toolUseId);
            const tasks = new Map(current.tasks).set(input.taskId, {
              toolUseId: input.toolUseId,
              nativeThreadId: input.nativeThreadId,
            });
            return [true, { calls, tasks }] as const;
          });
        /** Drops monitor tasks that ended: gone from the thread's roster, or notified. */
        const endClaudeMonitorTasks = (
          ended: (taskId: string, task: { readonly nativeThreadId: string }) => boolean,
        ) =>
          Ref.modify(claudeMonitors, (current) => {
            const endedIds = [...current.tasks].filter(([taskId, task]) => ended(taskId, task));
            if (endedIds.length === 0) return [current.tasks, current] as const;
            const tasks = new Map(current.tasks);
            for (const [taskId] of endedIds) tasks.delete(taskId);
            return [tasks, { ...current, tasks }] as const;
          });
        const claudeTaskOutcome = (
          status: "completed" | "failed" | "stopped",
        ): "completed" | "cancelled" | "failed" =>
          status === "completed" ? "completed" : status === "stopped" ? "cancelled" : "failed";
        const subagentTaskWakeReport = (
          message: Extract<SDKMessage, { readonly subtype: "task_notification" }>,
          registered: ActiveClaudeSubagent | undefined,
          fallbackLabel?: string,
        ): Extract<BackgroundWorkReport, { readonly kind: "subagent" }> => {
          const report = {
            kind: "subagent" as const,
            label: registered?.task.title ?? fallbackLabel,
            outcome: claudeTaskOutcome(message.status),
            childThreadId: registered?.childThreadId,
          };
          if (registered?.task.workflow === undefined) return report;
          // The wake can be offered before the terminal frame is replayed into the
          // run. Fold in the last coalesced progress and terminal usage here too.
          const settledWorkflow = mergeClaudeWorkflowProgress({
            previous: workflowProgress.get(message.task_id)?.workflow ?? registered.task.workflow,
            settled: true,
            message,
          });
          if (settledWorkflow === undefined) return report;
          const label = claudeWorkflowThreadTitle(settledWorkflow, registered.task.title);
          return {
            ...report,
            label,
            workflow: summarizeWorkflowRun({ ...settledWorkflow, name: label }),
          };
        };
        // Reads the roster, so call it before the notification clears the task from it.
        const opaqueTaskWakeReport = Effect.fnUntraced(function* (
          nativeThreadId: string,
          message: Extract<SDKMessage, { readonly subtype: "task_notification" }>,
        ): Effect.fn.Return<BackgroundWorkReport> {
          const task =
            rosterForNativeThread(
              yield* Ref.get(pendingBackgroundTasksByNativeThread),
              nativeThreadId,
            ).get(message.task_id) ?? (yield* Ref.get(lastKnownOpaqueTasks)).get(message.task_id);
          yield* Ref.update(lastKnownOpaqueTasks, (current) => {
            if (!current.has(message.task_id)) return current;
            const updated = new Map(current);
            updated.delete(message.task_id);
            return updated;
          });
          const registered = (yield* Ref.get(sessionSubagentsByTaskId)).get(message.task_id);
          if (registered?.task.workflow !== undefined)
            return subagentTaskWakeReport(message, registered);
          const outcome = claudeTaskOutcome(message.status);
          const label = task?.description;
          switch (task?.kind) {
            case "subagent":
              return { kind: "subagent", label, outcome, childThreadId: task.childThreadId };
            case "monitor":
            case "background_task":
              return { kind: task.kind, label, outcome };
            case "command":
            case undefined:
              // Only local_bash is opaque background work today.
              return { kind: "command", label, outcome };
          }
        });
        const requestedContinuations = yield* Ref.make(new Set<string>());
        // ExitPlanMode plans whose permission callback fired while the tool's
        // root frames were held for a prompt echo. Each projects when its
        // tool_use frame is handled, in whichever run that frame is routed
        // to (the prompt's turn, or the continuation that drains a wake).
        const heldProposedPlansByToolUseId = new Map<string, string>();
        const runtimeContext = yield* Effect.context();
        const runPromise = Effect.runPromiseWith(runtimeContext);

        const emitProviderEvent = (event: ProviderAdapter.ProviderAdapterV2Event) =>
          BoundedQueue.offer(
            events,
            event.type === "provider_thread.updated" && input.reportBackgroundTasks !== undefined
              ? {
                  ...event,
                  providerThread: { ...event.providerThread, pendingBackgroundTasks: undefined },
                }
              : event,
          ).pipe(Effect.asVoid);

        // Claude emits retry progress but no recovered frame; the next
        // assistant message is the first reliable evidence of recovery.
        const completeProviderRetry = Effect.fn("ClaudeAdapterV2.completeProviderRetry")(function* (
          context: ActiveClaudeTurnContext,
          updatedAt: DateTime.Utc,
        ) {
          const providerRetry = yield* Ref.modify(providerRetries, (current) => {
            const retry = current.get(context.providerTurnId);
            if (retry === undefined) {
              return [undefined, current] as const;
            }
            const updated = new Map(current);
            updated.delete(context.providerTurnId);
            return [retry, updated] as const;
          });
          if (providerRetry === undefined) {
            return;
          }
          yield* emitProviderEvent({
            type: "turn_item.updated",
            driver: CLAUDE_PROVIDER,
            turnItem: makeProviderRetryTurnItem({
              driver: CLAUDE_PROVIDER,
              threadId: context.input.threadId,
              runId: context.input.runId,
              nodeId: context.input.rootNodeId,
              providerThreadId: context.input.providerThread.id,
              providerTurnId: context.providerTurnId,
              itemOrdinal: providerRetry.itemOrdinal,
              failure: providerRetry.failure,
              retry: providerRetry.retry,
              status: "completed",
              startedAt: providerRetry.startedAt,
              updatedAt,
            }),
          });
        });

        const rememberProviderThread = (providerThread: OrchestrationV2ProviderThread) =>
          Effect.gen(function* () {
            const nativeThreadId = providerThread.nativeThreadRef?.nativeId;
            if (nativeThreadId === undefined || nativeThreadId === null) {
              return;
            }
            yield* Ref.update(lastProviderThreadByNativeThread, (current) =>
              new Map(current).set(nativeThreadId, providerThread),
            );
          });

        const rosterForNativeThread = (
          all: ReadonlyMap<string, Map<string, OrchestrationV2PendingBackgroundTask>>,
          nativeThreadId: string,
        ): Map<string, OrchestrationV2PendingBackgroundTask> =>
          all.get(nativeThreadId) ?? new Map<string, OrchestrationV2PendingBackgroundTask>();

        const hasPendingBackgroundTaskOnNativeThread = (nativeThreadId: string, taskId: string) =>
          Ref.get(pendingBackgroundTasksByNativeThread).pipe(
            Effect.map((all) => rosterForNativeThread(all, nativeThreadId).has(taskId)),
          );

        const taskIdSetForNativeThread = (
          all: ReadonlyMap<string, Set<string>>,
          nativeThreadId: string,
        ): Set<string> => all.get(nativeThreadId) ?? new Set<string>();

        const addTaskIdsToNativeThreadSet = (
          ref: Ref.Ref<Map<string, Set<string>>>,
          nativeThreadId: string,
          taskIds: ReadonlyArray<string>,
        ) =>
          Ref.update(ref, (current) => {
            if (taskIds.length === 0) {
              return current;
            }
            const next = new Set(taskIdSetForNativeThread(current, nativeThreadId));
            let changed = false;
            for (const taskId of taskIds) {
              if (!next.has(taskId)) {
                next.add(taskId);
                changed = true;
              }
            }
            return changed ? new Map(current).set(nativeThreadId, next) : current;
          });

        const clearTaskIdFromNativeThreadSet = (
          ref: Ref.Ref<Map<string, Set<string>>>,
          nativeThreadId: string,
          taskId: string,
        ) =>
          Ref.update(ref, (current) => {
            const existing = taskIdSetForNativeThread(current, nativeThreadId);
            if (!existing.has(taskId)) {
              return current;
            }
            const next = new Set(existing);
            next.delete(taskId);
            const updated = new Map(current);
            if (next.size === 0) {
              updated.delete(nativeThreadId);
            } else {
              updated.set(nativeThreadId, next);
            }
            return updated;
          });

        const clearNativeThreadTaskIdSet = (
          ref: Ref.Ref<Map<string, Set<string>>>,
          nativeThreadId: string,
        ) =>
          Ref.update(ref, (current) => {
            if (!current.has(nativeThreadId)) {
              return current;
            }
            const updated = new Map(current);
            updated.delete(nativeThreadId);
            return updated;
          });

        // First-notification wake offering only: not the Waiting roster and
        // not the post-buffer replay tombstone.
        const isWakeEligibleOpaqueBackgroundTaskOnNativeThread = (
          nativeThreadId: string,
          taskId: string,
        ) =>
          Ref.get(wakeEligibleBackgroundTasksByNativeThread).pipe(
            Effect.map((all) => taskIdSetForNativeThread(all, nativeThreadId).has(taskId)),
          );

        const hasOpaqueBackgroundTaskReplayTombstoneOnNativeThread = (
          nativeThreadId: string,
          taskId: string,
        ) =>
          Ref.get(opaqueBackgroundTaskReplayTombstonesByNativeThread).pipe(
            Effect.map((all) => taskIdSetForNativeThread(all, nativeThreadId).has(taskId)),
          );

        // Classify a task_notification as opaque local_bash (not a subagent):
        // live roster, still-eligible first notification, or short-lived
        // replay tombstone left after the idle notification was buffered.
        const isKnownOpaqueBackgroundTaskOnNativeThread = (
          nativeThreadId: string,
          taskId: string,
        ) =>
          Effect.gen(function* () {
            if (yield* hasPendingBackgroundTaskOnNativeThread(nativeThreadId, taskId)) {
              return true;
            }
            if (yield* isWakeEligibleOpaqueBackgroundTaskOnNativeThread(nativeThreadId, taskId)) {
              return true;
            }
            return yield* hasOpaqueBackgroundTaskReplayTombstoneOnNativeThread(
              nativeThreadId,
              taskId,
            );
          });

        // Admit onto wake eligibility only. Replay tombstones are created when
        // the first idle notification is buffered, not at task start.
        const markWakeEligibleOpaqueBackgroundTasks = (
          nativeThreadId: string,
          taskIds: ReadonlyArray<string>,
        ) =>
          addTaskIdsToNativeThreadSet(
            wakeEligibleBackgroundTasksByNativeThread,
            nativeThreadId,
            taskIds,
          );

        // After the first idle opaque notification is buffered/offered: stop
        // further wake buffering for this task id, but keep a replay tombstone
        // until the continuation drain classifies the buffered notification.
        const consumeWakeEligibilityForBufferedNotification = (
          nativeThreadId: string,
          taskId: string,
        ) =>
          Effect.gen(function* () {
            yield* clearTaskIdFromNativeThreadSet(
              wakeEligibleBackgroundTasksByNativeThread,
              nativeThreadId,
              taskId,
            );
            yield* addTaskIdsToNativeThreadSet(
              opaqueBackgroundTaskReplayTombstonesByNativeThread,
              nativeThreadId,
              [taskId],
            );
          });

        const clearOpaqueBackgroundTaskReplayTombstone = (nativeThreadId: string, taskId: string) =>
          clearTaskIdFromNativeThreadSet(
            opaqueBackgroundTaskReplayTombstonesByNativeThread,
            nativeThreadId,
            taskId,
          );

        const emitProviderThreadRoster = Effect.fnUntraced(function* (update: {
          readonly nativeThreadId: string;
          readonly providerThread: OrchestrationV2ProviderThread;
          readonly status?: OrchestrationV2ProviderThread["status"];
        }) {
          const roster = rosterForNativeThread(
            yield* Ref.get(pendingBackgroundTasksByNativeThread),
            update.nativeThreadId,
          );
          const now = yield* DateTime.now;
          const providerThread: OrchestrationV2ProviderThread = {
            ...withCurrentChatGrants(update.providerThread, update.nativeThreadId),
            providerSessionId: session.id,
            ...(update.status === undefined ? {} : { status: update.status }),
            pendingBackgroundTasks: claudePendingBackgroundTasksFromRoster(roster),
            ...(goalsByNativeThread.has(update.nativeThreadId)
              ? { goal: goalsByNativeThread.get(update.nativeThreadId) ?? null }
              : {}),
            updatedAt: now,
          };
          yield* rememberProviderThread(providerThread);
          yield* (
            input.reportBackgroundTasks?.(providerThread) ??
            emitProviderEvent({
              type: "provider_thread.updated",
              driver: CLAUDE_PROVIDER,
              providerThread,
            })
          );
        });

        /** Records a chat's standing allows at once, so a Stop right after cannot lose them. */
        const writeChatGrants = Effect.fnUntraced(function* (input: {
          readonly nativeThreadId: string;
          readonly providerThread: OrchestrationV2ProviderThread;
          readonly grants: OrchestrationV2ProviderChatGrants | null;
        }) {
          chatGrantsByNativeThread.set(input.nativeThreadId, input.grants);
          const updated = {
            ...withCurrentChatGrants(
              (yield* Ref.get(lastProviderThreadByNativeThread)).get(input.nativeThreadId) ??
                input.providerThread,
              input.nativeThreadId,
            ),
            updatedAt: yield* DateTime.now,
          };
          yield* rememberProviderThread(updated);
          yield* emitProviderEvent({
            type: "provider_thread.updated",
            driver: CLAUDE_PROVIDER,
            providerThread: updated,
          });
        });

        /** Changing the permission mode is how a person takes these back. */
        const endChatGrantsOnModeChange = Effect.fnUntraced(function* (
          turnInput: Pick<ClaudeQueryInput, "providerThread" | "runtimePolicy">,
          nativeThreadId: string,
        ) {
          const grants = readChatGrants(turnInput.providerThread, nativeThreadId);
          if (grants === undefined || grants.runtimeMode === turnInput.runtimePolicy.runtimeMode)
            return;
          yield* writeChatGrants({
            nativeThreadId,
            providerThread: turnInput.providerThread,
            grants: null,
          });
        });

        /** Applies one root frame's goal signal and writes any change onto the provider thread. */
        const trackClaudeGoal = Effect.fnUntraced(function* (input: {
          readonly nativeThreadId: string;
          readonly context: ActiveClaudeTurnContext;
          readonly message: SDKMessage;
        }) {
          const current = goalsByNativeThread.get(input.nativeThreadId) ?? null;
          if (
            current?.status === "active" &&
            input.message.type === "assistant" &&
            input.message.parent_tool_use_id === null &&
            input.message.message.model !== "<synthetic>"
          ) {
            goalCheckedTurns.add(input.context.providerTurnId);
          }
          const next = nextClaudeGoal(current, input.message);
          if (next === undefined || providerGoalsEqual(current, next)) return;
          const updatedAt = yield* DateTime.now;
          const goal = next === null ? null : { ...next, updatedAt };
          goalsByNativeThread.set(input.nativeThreadId, goal);
          const providerThread = (yield* Ref.get(lastProviderThreadByNativeThread)).get(
            input.nativeThreadId,
          );
          if (providerThread === undefined) return;
          const updated = { ...providerThread, goal, updatedAt };
          yield* rememberProviderThread(updated);
          yield* emitProviderEvent({
            type: "provider_thread.updated",
            driver: CLAUDE_PROVIDER,
            providerThread: updated,
          });
        });

        const rememberOpaqueTasks = (tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>) =>
          tasks.length === 0
            ? Effect.void
            : Ref.update(lastKnownOpaqueTasks, (current) => {
                const updated = new Map(current);
                for (const task of tasks) updated.set(task.taskId, task);
                // Bounded: an entry only outlives its task when no notification came.
                for (const oldest of updated.keys()) {
                  if (updated.size <= 64) break;
                  updated.delete(oldest);
                }
                return updated;
              });

        const replacePendingBackgroundTasks = (
          nativeThreadId: string,
          tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
        ) =>
          Effect.gen(function* () {
            yield* Ref.update(pendingBackgroundTasksByNativeThread, (current) => {
              const updated = new Map(current);
              if (tasks.length === 0) {
                updated.delete(nativeThreadId);
              } else {
                updated.set(
                  nativeThreadId,
                  new Map(tasks.map((task) => [task.taskId, task] as const)),
                );
              }
              return updated;
            });
            yield* rememberOpaqueTasks(tasks);
            // Empty level must not drop wake eligibility: notification may
            // still be in flight. Non-empty level admits new task ids to
            // wake eligibility only (replay tombstones are edge-created).
            if (tasks.length > 0) {
              yield* markWakeEligibleOpaqueBackgroundTasks(
                nativeThreadId,
                tasks.map((task) => task.taskId),
              );
            }
          });

        const upsertPendingBackgroundTask = (
          nativeThreadId: string,
          task: OrchestrationV2PendingBackgroundTask,
        ) =>
          Effect.gen(function* () {
            yield* Ref.update(pendingBackgroundTasksByNativeThread, (current) => {
              const roster = new Map(rosterForNativeThread(current, nativeThreadId));
              roster.set(task.taskId, task);
              return new Map(current).set(nativeThreadId, roster);
            });
            yield* rememberOpaqueTasks([task]);
            yield* markWakeEligibleOpaqueBackgroundTasks(nativeThreadId, [task.taskId]);
          });

        const clearPendingBackgroundTask = (nativeThreadId: string, taskId: string) =>
          Ref.modify(pendingBackgroundTasksByNativeThread, (current) => {
            const roster = rosterForNativeThread(current, nativeThreadId);
            if (!roster.has(taskId)) {
              return [false, current] as const;
            }
            const nextRoster = new Map(roster);
            nextRoster.delete(taskId);
            const updated = new Map(current);
            if (nextRoster.size === 0) {
              updated.delete(nativeThreadId);
            } else {
              updated.set(nativeThreadId, nextRoster);
            }
            return [true, updated] as const;
          });

        const clearPendingBackgroundTasksForNativeThread = (nativeThreadId: string) =>
          Effect.gen(function* () {
            yield* Ref.update(pendingBackgroundTasksByNativeThread, (current) => {
              if (!current.has(nativeThreadId)) {
                return current;
              }
              const updated = new Map(current);
              updated.delete(nativeThreadId);
              return updated;
            });
            // The thread's process died or its turn failed; those monitors never notify.
            yield* endClaudeMonitorTasks((_taskId, task) => task.nativeThreadId === nativeThreadId);
          });

        // Drop idle wake traffic for a dead native process so it cannot pin
        // session-wide pending work after sibling query replacement.
        const clearWakeStateForNativeThread = (nativeThreadId: string) =>
          Effect.gen(function* () {
            yield* clearWakeReports(nativeThreadId);
            yield* Ref.update(wakeBuffers, (current) => {
              if (!current.has(nativeThreadId)) {
                return current;
              }
              const updated = new Map(current);
              updated.delete(nativeThreadId);
              return updated;
            });
            yield* Ref.update(requestedContinuations, (current) => {
              if (!current.has(nativeThreadId)) {
                return current;
              }
              const updated = new Set(current);
              updated.delete(nativeThreadId);
              return updated;
            });
          });

        // Process-scoped level: SDK emits nothing at CLI start, so both the
        // Waiting roster and wake eligibility reset when a live query opens
        // or is replaced for this native thread. Opaque replay tombstones that
        // already covered buffered task_notification frames are restored so a
        // model/policy query replacement still classifies those local_bash
        // completions on continuation drain. Buffer membership alone must not
        // invent opaque classification: session-registered subagent
        // notifications share the same buffer.
        const resetBackgroundTaskStateForNativeThreadProcess = Effect.fnUntraced(function* (
          nativeThreadId: string,
          options?: {
            // openQuery during startTurn: activeTurn is not installed yet, but
            // ProviderTurnStartService already marked the provider thread active.
            readonly status?: OrchestrationV2ProviderThread["status"];
          },
        ) {
          const hadRoster =
            rosterForNativeThread(
              yield* Ref.get(pendingBackgroundTasksByNativeThread),
              nativeThreadId,
            ).size > 0;
          const remembered = (yield* Ref.get(lastProviderThreadByNativeThread)).get(nativeThreadId);
          const hadPersistedRoster = (remembered?.pendingBackgroundTasks?.length ?? 0) > 0;
          const priorOpaqueTombstones = taskIdSetForNativeThread(
            yield* Ref.get(opaqueBackgroundTaskReplayTombstonesByNativeThread),
            nativeThreadId,
          );
          const bufferedTaskNotificationIds = new Set<string>();
          const buffered = (yield* Ref.get(wakeBuffers)).get(nativeThreadId);
          if (buffered !== undefined) {
            for (const message of buffered.messages) {
              if (message.type === "system" && message.subtype === "task_notification") {
                bufferedTaskNotificationIds.add(message.task_id);
              }
            }
          }
          const preservedOpaqueTombstones = [...priorOpaqueTombstones].filter((taskId) =>
            bufferedTaskNotificationIds.has(taskId),
          );
          yield* clearPendingBackgroundTasksForNativeThread(nativeThreadId);
          yield* clearNativeThreadTaskIdSet(
            wakeEligibleBackgroundTasksByNativeThread,
            nativeThreadId,
          );
          yield* clearNativeThreadTaskIdSet(
            opaqueBackgroundTaskReplayTombstonesByNativeThread,
            nativeThreadId,
          );
          if (preservedOpaqueTombstones.length > 0) {
            yield* addTaskIdsToNativeThreadSet(
              opaqueBackgroundTaskReplayTombstonesByNativeThread,
              nativeThreadId,
              preservedOpaqueTombstones,
            );
          }
          if (!hadRoster && !hadPersistedRoster) {
            return;
          }
          if (remembered === undefined) {
            return;
          }
          // Prefer an explicit starting-turn status so a successful openQuery
          // replacement clear cannot emit idle over an already-active thread.
          // Otherwise: between turns never resurrect active from process reset;
          // with a live activeTurn context, upgrade idle → active.
          const activeContext = yield* Ref.get(activeTurn);
          const status =
            options?.status ??
            (activeContext === null
              ? ("idle" as const)
              : remembered.status === "idle"
                ? ("active" as const)
                : remembered.status);
          yield* emitProviderThreadRoster({
            nativeThreadId,
            providerThread: remembered,
            status,
          });
        });

        /** Forgets the background work and wake output of a process that is gone for good. */
        const forgetProcessWork = Effect.fnUntraced(function* (nativeThreadId: string) {
          yield* clearWakeStateForNativeThread(nativeThreadId);
          yield* resetBackgroundTaskStateForNativeThreadProcess(nativeThreadId, { status: "idle" });
        });

        // A subagent's projection ids derive from its task id, so they are
        // the same whether this process created the subagent or not.
        const claudeSubagentIds = (context: ActiveClaudeTurnContext, taskId: string) => ({
          nodeId: idAllocator.derive.nodeFromProviderItem({
            driver: CLAUDE_PROVIDER,
            nativeItemId: `task:${taskId}`,
          }),
          childRootNodeId: idAllocator.derive.nodeFromProviderItem({
            driver: CLAUDE_PROVIDER,
            nativeItemId: `task:${taskId}:thread-root`,
          }),
          childThreadId: idAllocator.derive.threadFromProviderThread({
            driver: CLAUDE_PROVIDER,
            nativeThreadId: `${context.input.providerThread.id}:${taskId}`,
          }),
          turnItemId: idAllocator.derive.turnItemFromProviderItem({
            driver: CLAUDE_PROVIDER,
            nativeItemId: `task:${taskId}:subagent`,
          }),
        });

        const resolveItemOrdinal = (context: ActiveClaudeTurnContext, nativeItemId: string) =>
          Effect.sync(() => {
            const existing = context.itemOrdinals.get(nativeItemId);
            if (existing !== undefined) {
              return existing;
            }
            const ordinal = context.input.providerTurnOrdinal * 100 + context.itemOrdinals.size + 1;
            context.itemOrdinals.set(nativeItemId, ordinal);
            return ordinal;
          });

        const emitSystemNotice = Effect.fn("ClaudeAdapterV2.emitSystemNotice")(function* (
          context: ActiveClaudeTurnContext,
          nativeItemId: string,
          notice: string,
          modelChange?: { readonly from: string; readonly to: string },
        ) {
          const now = yield* DateTime.now;
          yield* emitProviderEvent({
            type: "turn_item.updated",
            driver: CLAUDE_PROVIDER,
            turnItem: {
              id: idAllocator.derive.turnItemFromProviderItem({
                driver: CLAUDE_PROVIDER,
                nativeItemId,
              }),
              threadId: context.input.threadId,
              runId: context.input.runId,
              nodeId: context.input.rootNodeId,
              providerThreadId: context.input.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: { driver: CLAUDE_PROVIDER, nativeId: nativeItemId, strength: "weak" },
              parentItemId: null,
              ordinal: yield* resolveItemOrdinal(context, nativeItemId),
              type: "system_notice",
              status: "completed",
              title: notice,
              message: notice,
              ...(modelChange === undefined ? {} : { modelChange }),
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
          });
        });

        const providerTurnPayload = (input: {
          readonly context: ActiveClaudeTurnContext;
          readonly status: OrchestrationV2ProviderTurn["status"];
          readonly completedAt: DateTime.Utc | null;
        }): OrchestrationV2ProviderTurn => ({
          id: input.context.providerTurnId,
          providerThreadId: input.context.input.providerThread.id,
          nodeId: input.context.input.rootNodeId,
          runAttemptId: input.context.input.attemptId,
          nativeTurnRef: {
            driver: CLAUDE_PROVIDER,
            nativeId: input.context.nativeMessageCursor ?? input.context.nativeTurnId,
            strength: "weak",
          },
          ordinal: input.context.providerTurnOrdinal,
          status: input.status,
          startedAt: input.context.startedAt,
          completedAt: input.completedAt,
        });

        const buildToolCallArtifacts = makeClaudeToolCallArtifacts(idAllocator.derive);

        const emitToolCallArtifacts = Effect.fnUntraced(function* (artifacts: {
          readonly node: OrchestrationV2ExecutionNode;
          readonly turnItem: OrchestrationV2TurnItem;
          readonly cwd: string | null;
          readonly pictureSource: ViewedPictureSource | undefined;
        }) {
          yield* emitProviderEvent({
            type: "node.updated",
            driver: CLAUDE_PROVIDER,
            node: artifacts.node,
          });
          yield* emitProviderEvent({
            type: "turn_item.updated",
            driver: CLAUDE_PROVIDER,
            turnItem: yield* keepViewedImageCopy(
              artifacts.turnItem,
              artifacts.pictureSource,
              artifacts.cwd,
            ),
          });
        });

        // A subagent launched before a server restart is missing from the
        // registry when SendMessage resumes it. The resume's task_started
        // names only the SendMessage call, while the resumed run's frames
        // carry the launch call as parent_tool_use_id, which only the CLI's
        // session storage still records. Registering the subagent as a
        // finished run lets the resume reopen it like an in-session resume:
        // same child thread, launch prompt kept, the new prompt appended.
        const recoverResumedClaudeSubagent = Effect.fnUntraced(function* (resume: {
          readonly context: ActiveClaudeTurnContext;
          readonly nativeThreadId: string;
          readonly taskId: string;
          readonly toolUseId: string | undefined;
          readonly title: string;
        }) {
          // An Agent launch never enters toolCalls, so a task_started under a
          // tracked tool call is a resume.
          if (
            resume.toolUseId === undefined ||
            findToolCall(resume.context, resume.toolUseId) === undefined ||
            resume.context.subagentsByTaskId.has(resume.taskId) ||
            (yield* Ref.get(sessionSubagentsByTaskId)).has(resume.taskId)
          ) {
            return;
          }
          const launchToolUseId = yield* queryRunner
            .subagentLaunchToolUseId({
              ...(instanceConfigDirectory === undefined
                ? {}
                : { configDirectory: instanceConfigDirectory }),
              sessionId: resume.nativeThreadId,
              agentId: resume.taskId,
              dir: resume.context.input.runtimePolicy.cwd,
              threadId: resume.context.input.threadId,
              providerSessionId: input.providerSessionId,
            })
            .pipe(
              Effect.catch(() =>
                Effect.logWarning("orchestration-v2.claude-subagent-launch-lookup-failed", {
                  taskId: resume.taskId,
                }).pipe(Effect.as(null)),
              ),
            );
          if (launchToolUseId === null || launchToolUseId === resume.toolUseId) {
            return;
          }
          const ids = claudeSubagentIds(resume.context, resume.taskId);
          const now = yield* DateTime.now;
          const subagent: ActiveClaudeSubagent = {
            hostExecutionIdentity: resume.context.input.hostExecutionIdentity,
            childThread: null,
            task: {
              id: ids.nodeId,
              threadId: resume.context.input.threadId,
              runId: resume.context.input.runId,
              parentNodeId: resume.context.input.rootNodeId,
              origin: "provider_native",
              stoppable: true,
              createdBy: "agent",
              driver: CLAUDE_PROVIDER,
              providerInstanceId: resume.context.input.modelSelection.instanceId,
              providerThreadId: null,
              childThreadId: ids.childThreadId,
              nativeTaskRef: {
                driver: CLAUDE_PROVIDER,
                nativeId: resume.taskId,
                strength: "strong",
              },
              prompt: "",
              title: resume.title,
              model: null,
              result: null,
              status: "completed",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
            rootNodeId: resume.context.input.rootNodeId,
            childThreadId: ids.childThreadId,
            childRootNodeId: ids.childRootNodeId,
            turnItemId: ids.turnItemId,
            turnItemOrdinal: yield* resolveItemOrdinal(
              resume.context,
              `task:${resume.taskId}:subagent`,
            ),
            providerThreadId: resume.context.input.providerThread.id,
            providerTurnId: resume.context.providerTurnId,
            launchTurnId: resume.context.providerTurnId,
            runToolUseId: launchToolUseId,
            // The launch's effort went with the old process. Without a task
            // modelSelection the child thread keeps the one it was given.
            effort: undefined,
            nextChildItemOrdinal: 100,
            resultItemOrdinal: null,
            lastAssistantText: null,
            lastAssistantMessageId: null,
          };
          yield* Ref.update(sessionSubagentsByTaskId, (current) =>
            new Map(current).set(resume.taskId, subagent),
          );
          yield* Ref.update(sessionSubagentTaskIdsByToolUseId, (current) =>
            new Map(current).set(launchToolUseId, resume.taskId),
          );
        });

        const {
          projectMembers,
          observedTimes,
          emitSubagentConversationMessage,
          emitSubagentThinking,
        } = yield* makeClaudeWorkflowMemberProjection(idAllocator.derive, emitProviderEvent);
        const claudeWorkflowProjectionInput = (
          coordinator: ActiveClaudeSubagent,
          parentThread: OrchestrationV2AppThread,
          workflow: OrchestrationV2SubagentWorkflow,
        ) => ({
          parentThread,
          rootNodeId: coordinator.childRootNodeId,
          status: coordinator.task.status,
          workflow,
          configDir:
            instanceConfigDirectory === undefined
              ? undefined
              : path.resolve(session.cwd, instanceConfigDirectory),
        });

        const withWorkflowMemberThreadIds = (
          workflow: OrchestrationV2SubagentWorkflow,
          coordinatorChildThreadId: ThreadId,
        ) =>
          assignClaudeWorkflowMemberThreads(workflow, coordinatorChildThreadId, idAllocator.derive);

        const projectClaudeWorkflowMembers = Effect.fnUntraced(function* (input: {
          readonly coordinator: ActiveClaudeSubagent;
          readonly workflow: OrchestrationV2SubagentWorkflow;
        }) {
          const parentThread = input.coordinator.childThread;
          const taskId = input.coordinator.task.nativeTaskRef?.nativeId;
          if (parentThread === null || taskId == null) {
            yield* emitProviderEvent({
              type: "subagent.updated",
              driver: CLAUDE_PROVIDER,
              subagent: input.coordinator.task,
            });
            return;
          }
          yield* projectMembers({
            ...claudeWorkflowProjectionInput(input.coordinator, parentThread, input.workflow),
            coordinator: input.coordinator.task,
            now: yield* DateTime.now,
            ownsProjection: Ref.get(sessionSubagentsByTaskId).pipe(
              Effect.map((current) => current.get(taskId) === input.coordinator),
            ),
          });
        });

        const subagentTurnItemEvent = (
          subagent: ActiveClaudeSubagent,
        ): ProviderAdapter.ProviderAdapterV2Event => ({
          type: "turn_item.updated",
          driver: CLAUDE_PROVIDER,
          turnItem: claudeSubagentTurnItem({
            task: subagent.task,
            id: subagent.turnItemId,
            ordinal: subagent.turnItemOrdinal,
            providerThreadId: subagent.providerThreadId,
            providerTurnId: subagent.providerTurnId,
          }),
        });

        const subagentNodeEvent = (
          subagent: ActiveClaudeSubagent,
        ): ProviderAdapter.ProviderAdapterV2Event => ({
          type: "node.updated",
          driver: CLAUDE_PROVIDER,
          node: {
            id: subagent.task.id,
            // Parenting stays with the launch run's root node (or the
            // owning subagent) even on wake-replay; runId follows
            // task.runId, which a reopen re-attributes to the resuming run
            // (see task construction).
            threadId: subagent.task.threadId,
            runId: subagent.task.runId,
            parentNodeId: subagent.task.parentNodeId,
            rootNodeId: subagent.rootNodeId,
            kind: "subagent",
            status: subagent.task.status,
            countsForRun: false,
            providerThreadId: subagent.providerThreadId,
            providerTurnId: subagent.providerTurnId,
            nativeItemRef: subagent.task.nativeTaskRef,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: subagent.task.startedAt,
            completedAt: subagent.task.completedAt,
          },
        });

        /** The root of the subagent's own conversation. */
        const subagentChildRootEvent = (
          subagent: ActiveClaudeSubagent,
        ): ProviderAdapter.ProviderAdapterV2Event => ({
          type: "node.updated",
          driver: CLAUDE_PROVIDER,
          node: {
            id: subagent.childRootNodeId,
            threadId: subagent.childThreadId,
            runId: null,
            parentNodeId: null,
            rootNodeId: subagent.childRootNodeId,
            kind: "root_turn",
            status: subagent.task.status,
            countsForRun: false,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: subagent.task.nativeTaskRef,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: subagent.task.startedAt,
            completedAt: subagent.task.completedAt,
          },
        });

        /**
         * Whether a finished subagent's result needs a message of its own in the child thread.
         * It is normally the final assistant message, which is already there when its text was
         * routed; failures and cancellations always get the message.
         */
        const hasUnshownResult = ({ task, lastAssistantText }: ActiveClaudeSubagent) =>
          task.workflow === undefined &&
          task.status !== "running" &&
          task.result !== null &&
          task.result.trim().length > 0 &&
          !(
            task.status === "completed" &&
            normalizeClaudeResultText(lastAssistantText ?? "") ===
              normalizeClaudeResultText(task.result)
          );
        const subagentResultMessage = (subagent: ActiveClaudeSubagent, ordinal: number) => ({
          nativeItemId: `task:${subagent.task.nativeTaskRef?.nativeId}:result`,
          threadId: subagent.childThreadId,
          rootNodeId: subagent.childRootNodeId,
          role: "assistant" as const,
          text: subagent.task.result ?? "",
          ordinal,
          now: subagent.task.updatedAt,
        });

        /**
         * Tells how a subagent stands, then each member of its workflow, for a reader that may
         * have missed any of it. Every read tells what the session knows when it runs, so
         * repeating one never brings back an older state.
         */
        const readSubagent = Effect.fnUntraced(function* (taskId: string) {
          const registered = Ref.get(sessionSubagentsByTaskId).pipe(
            Effect.map((current) => current.get(taskId)),
          );
          const read = (
            tell: (
              subagent: ActiveClaudeSubagent,
              tellEvent: (event: ProviderAdapter.ProviderAdapterV2Event) => Effect.Effect<void>,
              projection: Effect.Success<ReturnType<typeof makeClaudeWorkflowMemberProjection>>,
            ) => Effect.Effect<void>,
          ): ProviderAdapter.ProviderAdapterV2SubagentRead =>
            Effect.gen(function* () {
              const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
              const tellEvent = (event: ProviderAdapter.ProviderAdapterV2Event) =>
                Effect.sync(() => void events.push(event));
              const subagent = yield* registered;
              if (subagent !== undefined)
                yield* tell(
                  subagent,
                  tellEvent,
                  yield* makeClaudeWorkflowMemberProjection(
                    idAllocator.derive,
                    tellEvent,
                    yield* observedTimes,
                  ),
                );
              return { events };
            });
          const members = (yield* registered)?.task.workflow?.agents ?? [];
          return [
            read((subagent, tellEvent, projection) =>
              Effect.gen(function* () {
                const { childThread, task } = subagent;
                yield* tellEvent(subagentNodeEvent(subagent));
                if (childThread !== null)
                  yield* tellEvent({
                    type: "app_thread.created",
                    driver: CLAUDE_PROVIDER,
                    appThread: childThread,
                  });
                yield* tellEvent(subagentChildRootEvent(subagent));
                if (childThread === null || task.workflow === undefined)
                  yield* tellEvent({
                    type: "subagent.updated",
                    driver: CLAUDE_PROVIDER,
                    subagent: task,
                  });
                else
                  yield* projection.projectMembers({
                    ...claudeWorkflowProjectionInput(subagent, childThread, task.workflow),
                    coordinator: task,
                    members: [],
                    now: task.updatedAt,
                    ownsProjection: Effect.succeed(true),
                  });
                yield* tellEvent(subagentTurnItemEvent(subagent));
                if (subagent.resultItemOrdinal !== null && hasUnshownResult(subagent))
                  yield* projection.emitSubagentConversationMessage(
                    subagentResultMessage(subagent, subagent.resultItemOrdinal),
                  );
              }),
            ),
            ...members.map(({ index }) =>
              read((subagent, _tellEvent, projection) => {
                const { childThread, task } = subagent;
                if (childThread === null || task.workflow === undefined) return Effect.void;
                return projection.projectMembers({
                  ...claudeWorkflowProjectionInput(subagent, childThread, task.workflow),
                  members: task.workflow.agents.filter((member) => member.index === index),
                  now: task.updatedAt,
                  ownsProjection: Effect.succeed(true),
                });
              }),
            ),
          ];
        });

        const updateClaudeSubagentNode = Effect.fnUntraced(function* (input: {
          readonly context: ActiveClaudeTurnContext;
          readonly taskId: string;
          readonly toolUseId?: string;
          readonly prompt?: string;
          readonly title?: string;
          readonly model?: string;
          // The Agent call's effort and the subagent whose own Agent call
          // started this one; read only when this call registers the subagent.
          readonly effort?: string;
          readonly owner?: ActiveClaudeSubagent;
          readonly progress?: string;
          /** Raw SDK frame, folded into the coordinator's workflow snapshot. */
          readonly workflowFrame?: unknown;
          readonly workflowName?: string;
          readonly workflowRunHandles?: OrchestrationV2WorkflowRunHandles;
          readonly result?: string;
          readonly status: Extract<
            OrchestrationV2ExecutionNode["status"],
            "running" | "completed" | "failed" | "cancelled"
          >;
          readonly reopen?: boolean;
          readonly onlyIfRunningInRun?: RunId | null;
          /** The notification that reports this end; an accepted end marks it applied. */
          readonly outcome?: SDKMessage;
        }) {
          // The session registry lets a wake-replay turn (fresh context maps)
          // hydrate a subagent that was created by an earlier, settled turn.
          const registeredSubagent = (yield* Ref.get(sessionSubagentsByTaskId)).get(input.taskId);
          // Terminal cleanup must include snapshots received after the turn settled.
          const existingSubagent =
            input.onlyIfRunningInRun !== undefined ||
            registeredSubagent?.task.workflow !== undefined
              ? registeredSubagent
              : (input.context.subagentsByTaskId.get(input.taskId) ??
                (input.toolUseId === undefined
                  ? undefined
                  : input.context.subagentsByToolUseId.get(input.toolUseId)) ??
                registeredSubagent);
          if (existingSubagent === undefined && input.status !== "running") {
            return;
          }
          if (
            input.onlyIfRunningInRun !== undefined &&
            (existingSubagent?.task.status !== "running" ||
              existingSubagent.task.runId !== input.onlyIfRunningInRun)
          )
            return;
          // Status is monotone with one exception: task_started for a known
          // task id is an authoritative CLI lifecycle event (SendMessage to a
          // completed subagent resumes it and re-emits task_started with the
          // same id), so it may re-open a terminal entry. A late or
          // out-of-order task_progress must not.
          const isReopen =
            input.reopen === true &&
            existingSubagent !== undefined &&
            existingSubagent.task.status !== "running" &&
            input.status === "running";
          if (
            existingSubagent !== undefined &&
            existingSubagent.task.status !== "running" &&
            input.status === "running" &&
            !isReopen
          ) {
            return;
          }
          // A task_started under a tool call other than the current run's is
          // a resume: SendMessage re-emits task_started for the same task id
          // under its own tool_use_id, with the sent message as the prompt.
          const resumeToolUseId =
            input.reopen === true &&
            existingSubagent !== undefined &&
            input.toolUseId !== undefined &&
            input.toolUseId !== existingSubagent.runToolUseId &&
            input.prompt !== undefined
              ? input.toolUseId
              : null;
          if (input.status !== "running") scheduledWorkflowProgress.delete(input.taskId);
          const lifecycleChanged =
            existingSubagent === undefined ||
            existingSubagent.task.status !== input.status ||
            // A drain-replayed resume task_started finds the registry entry
            // already pre-opened to running by bufferWakeMessage while the
            // projection node still holds the old terminal status; re-emit
            // the node lifecycle for authoritative task_started updates.
            (input.reopen === true && input.status === "running");

          const now = yield* DateTime.now;
          const nativeItemId = `task:${input.taskId}`;
          const derivedIds = claudeSubagentIds(input.context, input.taskId);
          const nodeId = existingSubagent?.task.id ?? derivedIds.nodeId;
          const childRootNodeId = existingSubagent?.childRootNodeId ?? derivedIds.childRootNodeId;
          const childThreadId = existingSubagent?.childThreadId ?? derivedIds.childThreadId;
          if (existingSubagent === undefined) {
            input.context.subagentNodesByTaskId.set(input.taskId, nodeId);
          }
          const turnItemOrdinal =
            existingSubagent?.turnItemOrdinal ??
            (yield* resolveItemOrdinal(input.context, `${nativeItemId}:subagent`));
          // A resumed subagent's previous final answer and progress no longer
          // represent its outcome; the next task_progress/task_notification
          // carry the new ones.
          const priorTask =
            existingSubagent === undefined
              ? undefined
              : isReopen
                ? (({ progress: _staleProgress, ...rest }) => ({ ...rest, result: null }))(
                    existingSubagent.task,
                  )
                : existingSubagent.task;
          // Workflow telemetry is cumulative: fold this frame into whatever the
          // coordinator already carried, so a usage-only frame cannot blank the
          // member roster the user is watching.
          const pendingWorkflow = workflowProgress.get(input.taskId);
          workflowProgress.delete(input.taskId);
          const workflow = mergeClaudeWorkflowProgress({
            previous: pendingWorkflow?.workflow ?? priorTask?.workflow,
            name: input.workflowName,
            meta:
              input.reopen === true && input.workflowFrame !== undefined
                ? parseClaudeWorkflowMeta(input.prompt)
                : undefined,
            runHandles: input.workflowRunHandles,
            settled: input.status !== "running",
            observedAt: DateTime.toEpochMillis(now),
            message: input.workflowFrame,
          });
          const workflowWithThreads =
            workflow === undefined
              ? undefined
              : withWorkflowMemberThreadIds(workflow, childThreadId);
          const effort =
            existingSubagent === undefined
              ? (input.effort ??
                input.owner?.effort ??
                compileClaudeModelSelection(
                  input.context.input.modelSelection,
                  subagentModelCatalog,
                  adapterOptions.settings.modelTraits,
                ).effort)
              : existingSubagent.effort;
          const model = input.model ?? priorTask?.model ?? null;
          const progress = input.progress ?? pendingWorkflow?.progress;
          // A turn that has settled starts no work of its own. A nested subagent
          // that its owner starts or resumes while the root is idle joins the run
          // that follows that owner, which stays open while the owner works.
          const owner =
            input.owner ??
            (existingSubagent === undefined
              ? undefined
              : claudeSubagentOwner(yield* Ref.get(sessionSubagentsByTaskId), existingSubagent));
          const runId =
            (yield* Ref.get(activeTurn)) !== input.context && owner?.task.runId != null
              ? owner.task.runId
              : input.context.input.runId;
          const task = {
            ...(priorTask ?? {
              id: nodeId,
              threadId: input.context.input.threadId,
              runId,
              parentNodeId: input.owner?.task.id ?? input.context.input.rootNodeId,
              origin: "provider_native" as const,
              stoppable: true,
              createdBy: "agent" as const,
              driver: CLAUDE_PROVIDER,
              providerInstanceId: input.context.input.modelSelection.instanceId,
              providerThreadId: null,
              childThreadId,
              nativeTaskRef: {
                driver: CLAUDE_PROVIDER,
                nativeId: input.taskId,
                strength: "strong" as const,
              },
              prompt: input.prompt ?? "",
              title: input.title ?? null,
              model: input.model ?? null,
              result: null,
              startedAt: now,
            }),
            status: input.status,
            // A reopen re-attributes the subagent to the run that resumes it (a
            // continuation run, or the run following a nested subagent's owner).
            // RunExecutionService routes parent-thread events by runId, and only
            // the resuming run's ingestion fiber is guaranteed alive (the launch
            // run's fiber stops once its child subagents terminalize);
            // attribution also enrolls the subagent in the resuming run's
            // active-child tracking so its fiber outlives settle until the
            // resumed task completes.
            ...(input.reopen === true &&
            input.status === "running" &&
            existingSubagent !== undefined
              ? { runId }
              : {}),
            ...(input.prompt === undefined ||
            (priorTask?.workflow !== undefined && priorTask.prompt.length > 0)
              ? {}
              : { prompt: input.prompt }),
            ...(input.title === undefined ? {} : { title: input.title }),
            model,
            // What the subagent runs with, unless it was recovered after a
            // restart. The parent's other options belong to the parent's session.
            ...(existingSubagent === undefined || existingSubagent.task.modelSelection !== undefined
              ? {
                  modelSelection: claudeSubagentModelSelection(
                    subagentModelCatalog,
                    input.context.input.modelSelection.instanceId,
                    model || input.context.input.modelSelection.model,
                    effort,
                  ),
                }
              : {}),
            ...(progress === undefined ? {} : { progress }),
            ...(workflowWithThreads === undefined ? {} : { workflow: workflowWithThreads }),
            ...(input.result === undefined ? {} : { result: input.result }),
            ...(isReopen ? { startedAt: now } : {}),
            completedAt: input.status === "running" ? null : (priorTask?.completedAt ?? now),
            updatedAt: now,
          } satisfies OrchestrationV2Subagent;
          const subagent = {
            hostExecutionIdentity: input.context.input.hostExecutionIdentity,
            task,
            rootNodeId: existingSubagent?.rootNodeId ?? input.context.input.rootNodeId,
            childThreadId,
            childRootNodeId,
            turnItemId: existingSubagent?.turnItemId ?? derivedIds.turnItemId,
            turnItemOrdinal,
            providerThreadId:
              existingSubagent?.task.workflow !== undefined && input.reopen !== true
                ? existingSubagent.providerThreadId
                : input.context.input.providerThread.id,
            providerTurnId:
              existingSubagent?.task.workflow !== undefined && input.reopen !== true
                ? existingSubagent.providerTurnId
                : input.context.providerTurnId,
            launchTurnId:
              existingSubagent === undefined || input.reopen === true
                ? input.context.providerTurnId
                : existingSubagent.launchTurnId,
            runToolUseId:
              existingSubagent === undefined
                ? (input.toolUseId ?? null)
                : (resumeToolUseId ?? existingSubagent.runToolUseId),
            childThread: existingSubagent?.childThread ?? null,
            effort,
            nextChildItemOrdinal: existingSubagent?.nextChildItemOrdinal ?? 100,
            resultItemOrdinal: existingSubagent?.resultItemOrdinal ?? null,
            // Every task_started begins a new run of the subagent (including a
            // resume that bufferWakeMessage already pre-opened), so text from
            // an earlier run can no longer stand in for the next result.
            lastAssistantText:
              input.reopen === true ? null : (existingSubagent?.lastAssistantText ?? null),
            lastAssistantMessageId:
              input.reopen === true ? null : (existingSubagent?.lastAssistantMessageId ?? null),
          } satisfies ActiveClaudeSubagent;
          // The same terminal protection, applied atomically: a concurrent
          // fiber (live stream vs continuation drain) may have terminalized
          // the registry entry after this update's lookup read it. A resume
          // re-open (task_started) bypasses it only when the registered entry
          // is still the terminal generation the lookup resolved; if a
          // concurrent fiber installed a newer terminal entry meanwhile, the
          // re-open must not clobber its result.
          const accepted = yield* Ref.modify(sessionSubagentsByTaskId, (current) => {
            const registered = current.get(input.taskId);
            if (
              (input.onlyIfRunningInRun !== undefined &&
                (registered?.task.status !== "running" ||
                  registered.task.runId !== input.onlyIfRunningInRun)) ||
              (registered !== undefined &&
                registered.task.status !== "running" &&
                input.status === "running" &&
                !(isReopen && registered === existingSubagent))
            ) {
              return [false, current] as const;
            }
            return [true, new Map(current).set(input.taskId, subagent)] as const;
          });
          if (!accepted) return;
          if (input.outcome !== undefined) appliedSubagentOutcomes.add(input.outcome);
          // A call the subagent left open never returns once it ends. It ends
          // first, while the run that owns the child thread still takes its
          // events.
          if (existingSubagent !== undefined && input.status !== "running") {
            const openCalls = [...subagentToolCalls.values()].filter(
              (toolCall) => toolCall.threadId === existingSubagent.childThreadId,
            );
            yield* endToolCalls({
              context: input.context,
              toolCalls: openCalls,
              status: input.status === "cancelled" ? "interrupted" : "failed",
              completedAt: yield* DateTime.now,
            });
            for (const toolCall of openCalls) {
              subagentToolCalls.delete(toolCall.nativeItemId);
            }
          }
          input.context.subagentsByTaskId.set(input.taskId, subagent);
          if (input.toolUseId !== undefined) {
            input.context.subagentsByToolUseId.set(input.toolUseId, subagent);
            const toolUseId = input.toolUseId;
            yield* Ref.update(sessionSubagentTaskIdsByToolUseId, (current) =>
              current.get(toolUseId) === input.taskId
                ? current
                : new Map(current).set(toolUseId, input.taskId),
            );
          }

          // The subagent comes first and its conversation after it: a run that
          // carries the subagent follows what is forked from it.
          if (lifecycleChanged) {
            yield* emitProviderEvent(subagentNodeEvent(subagent));
          }
          if (subagent.childThread === null) {
            const childThread = {
              ...makeSubagentChildThread({
                parentThread: input.context.input.appThread,
                childThreadId,
                parentNodeId: nodeId,
                activeProviderThreadId: null,
                providerInstanceId: input.context.input.modelSelection.instanceId,
                modelSelection: task.modelSelection ?? input.context.input.modelSelection,
                title:
                  workflowWithThreads === undefined
                    ? subagentThreadTitle({
                        parentTitle: input.context.input.appThread.title,
                        prompt: task.prompt,
                        title: task.title,
                        ordinal: input.context.subagentsByTaskId.size,
                      })
                    : claudeWorkflowThreadTitle(workflowWithThreads, task.title),
                now,
                createdBy: "agent",
                creationSource: "provider",
              }),
              ...(workflowWithThreads === undefined ? {} : { workflowRun: true as const }),
            };
            if (existingSubagent === undefined) {
              yield* emitProviderEvent({
                type: "app_thread.created",
                driver: CLAUDE_PROVIDER,
                appThread: childThread,
              });
            }
            subagent.childThread = childThread;
          }

          if (lifecycleChanged) {
            yield* emitProviderEvent(subagentChildRootEvent(subagent));
          }
          // Each run opens with its own prompt in the child thread: the launch
          // task, then every message that resumes the subagent.
          const promptNativeItemId =
            existingSubagent === undefined
              ? `${nativeItemId}:prompt`
              : resumeToolUseId === null
                ? null
                : `${nativeItemId}:prompt:${resumeToolUseId}`;
          if (promptNativeItemId !== null && workflowWithThreads === undefined) {
            yield* emitSubagentConversationMessage({
              nativeItemId: promptNativeItemId,
              senderThreadId: input.context.input.threadId,
              threadId: childThreadId,
              rootNodeId: childRootNodeId,
              role: "user",
              text: task.prompt,
              ordinal: existingSubagent === undefined ? 100 : ++subagent.nextChildItemOrdinal,
              now,
            });
          }
          if (workflowWithThreads === undefined) {
            yield* emitProviderEvent({
              type: "subagent.updated",
              driver: CLAUDE_PROVIDER,
              subagent: task,
            });
          } else {
            yield* projectClaudeWorkflowMembers({
              coordinator: subagent,
              workflow: workflowWithThreads,
            });
            if ((yield* Ref.get(sessionSubagentsByTaskId)).get(input.taskId) !== subagent) return;
          }
          yield* emitProviderEvent(subagentTurnItemEvent(subagent));

          if (input.result !== undefined && hasUnshownResult(subagent)) {
            const ordinal = subagent.resultItemOrdinal ?? ++subagent.nextChildItemOrdinal;
            subagent.resultItemOrdinal = ordinal;
            yield* emitSubagentConversationMessage(subagentResultMessage(subagent, ordinal));
          }
        });

        const emitClaudePlanProjection = Effect.fnUntraced(function* (input: {
          readonly context: ActiveClaudeTurnContext;
          readonly nativeItemId: string;
          readonly kind: "todo_list" | "proposed_plan";
          readonly steps?: ReadonlyArray<OrchestrationV2PlanStep>;
          readonly markdown?: string;
        }) {
          const updatedAt = yield* DateTime.now;
          const projectionNativeItemId = `${input.kind}:${input.nativeItemId}`;
          const planKey = `${input.context.input.threadId}:${projectionNativeItemId}`;
          const existingPlanId = (yield* Ref.get(planIdsByNativeItem)).get(planKey);
          const planId =
            existingPlanId ??
            (yield* idAllocator.allocate.plan({
              threadId: input.context.input.threadId,
              runId: input.context.input.runId,
              driver: CLAUDE_PROVIDER,
            }));
          if (existingPlanId === undefined) {
            yield* Ref.update(planIdsByNativeItem, (current) => {
              const updated = new Map(current);
              updated.set(planKey, planId);
              return updated;
            });
          }
          const nodeId = idAllocator.derive.nodeFromProviderItem({
            driver: CLAUDE_PROVIDER,
            nativeItemId: projectionNativeItemId,
          });
          const nativeItemRef = {
            driver: CLAUDE_PROVIDER,
            nativeId: input.nativeItemId,
            strength: "strong" as const,
          };
          const ordinal = yield* resolveItemOrdinal(input.context, projectionNativeItemId);
          const steps = [...(input.steps ?? [])];
          const todoStatus = steps.every((step) => step.status === "completed")
            ? "completed"
            : "active";
          const plan: OrchestrationV2PlanArtifact =
            input.kind === "todo_list"
              ? {
                  id: planId,
                  threadId: input.context.input.threadId,
                  runId: input.context.input.runId,
                  nodeId,
                  kind: "todo_list",
                  status: todoStatus,
                  steps,
                }
              : {
                  id: planId,
                  threadId: input.context.input.threadId,
                  runId: input.context.input.runId,
                  nodeId,
                  kind: "proposed_plan",
                  status: "active",
                  markdown: input.markdown ?? "",
                };
          const node: OrchestrationV2ExecutionNode = {
            id: nodeId,
            threadId: input.context.input.threadId,
            runId: input.context.input.runId,
            parentNodeId: input.context.input.rootNodeId,
            rootNodeId: input.context.input.rootNodeId,
            kind: input.kind === "todo_list" ? "todo_list" : "plan",
            status: "completed",
            countsForRun: false,
            providerThreadId: input.context.input.providerThread.id,
            providerTurnId: input.context.providerTurnId,
            nativeItemRef,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: updatedAt,
            completedAt: updatedAt,
          };
          const common = {
            id: idAllocator.derive.turnItemFromProviderItem({
              driver: CLAUDE_PROVIDER,
              nativeItemId: projectionNativeItemId,
            }),
            threadId: input.context.input.threadId,
            runId: input.context.input.runId,
            nodeId,
            providerThreadId: input.context.input.providerThread.id,
            providerTurnId: input.context.providerTurnId,
            nativeItemRef,
            parentItemId: null,
            ordinal,
            status: "completed" as const,
            title: null,
            startedAt: updatedAt,
            completedAt: updatedAt,
            updatedAt,
          };
          const turnItem: OrchestrationV2TurnItem =
            input.kind === "todo_list"
              ? { ...common, type: "todo_list", planId, steps }
              : {
                  ...common,
                  type: "proposed_plan",
                  planId,
                  markdown: input.markdown ?? "",
                  streaming: false,
                };
          const latestPlanKey = `${input.context.input.threadId}:${input.kind}`;
          const previousPlan = (yield* Ref.get(latestPlanByKind)).get(latestPlanKey);
          yield* Effect.all(
            [
              ...(previousPlan === undefined ||
              previousPlan.id === plan.id ||
              previousPlan.status === "completed"
                ? []
                : [
                    emitProviderEvent({
                      type: "plan.updated" as const,
                      driver: CLAUDE_PROVIDER,
                      plan: { ...previousPlan, status: "superseded" as const },
                    }),
                  ]),
              emitProviderEvent({ type: "node.updated", driver: CLAUDE_PROVIDER, node }),
              emitProviderEvent({ type: "plan.updated", driver: CLAUDE_PROVIDER, plan }),
              emitProviderEvent({ type: "turn_item.updated", driver: CLAUDE_PROVIDER, turnItem }),
            ],
            { concurrency: 1 },
          );
          yield* Ref.update(latestPlanByKind, (current) => {
            const updated = new Map(current);
            updated.set(latestPlanKey, plan);
            return updated;
          });
        });

        // Resolves the subagent that owns a parent_tool_use_id. The session
        // registry is authoritative: every update replaces the subagent
        // object, and per-turn tool-use aliases can lag behind (updates
        // without a toolUseId) or be empty (a turn other than the one that
        // launched the subagent). Mutations must land on the current object.
        const resolveSubagentByToolUseId = Effect.fnUntraced(function* (
          context: ActiveClaudeTurnContext,
          toolUseId: string,
        ) {
          const taskId = (yield* Ref.get(sessionSubagentTaskIdsByToolUseId)).get(toolUseId);
          const registered =
            taskId === undefined
              ? undefined
              : (yield* Ref.get(sessionSubagentsByTaskId)).get(taskId);
          return registered ?? context.subagentsByToolUseId.get(toolUseId);
        });
        // A subagent's end supersedes its start and progress still waiting in
        // the wake buffer from before it: a later drain must not reopen the
        // subagent it just ended.
        const discardBufferedSubagentStarts = (
          nativeThreadId: string,
          taskId: string,
          outcome: SDKMessage,
        ) =>
          Ref.update(wakeBuffers, (current) => {
            const entry = current.get(nativeThreadId);
            if (entry === undefined) return current;
            const outcomeIndex = entry.messages.indexOf(outcome);
            const messages = entry.messages.filter(
              (buffered, index) =>
                !(
                  (outcomeIndex === -1 || index < outcomeIndex) &&
                  buffered.type === "system" &&
                  (buffered.subtype === "task_started" || buffered.subtype === "task_progress") &&
                  buffered.task_id === taskId
                ),
            );
            return messages.length === entry.messages.length
              ? current
              : new Map(current).set(nativeThreadId, { ...entry, messages });
          });
        /** The subagent whose own Agent call is launching a subagent through this call. */
        const pendingSubagentLaunchOwner = Effect.fnUntraced(function* (
          toolUseId: string | undefined,
        ) {
          const ownerToolUseId =
            toolUseId === undefined
              ? undefined
              : pendingSubagentLaunchesByToolUseId.get(toolUseId)?.ownerToolUseId;
          if (ownerToolUseId === undefined) return undefined;
          const taskId = (yield* Ref.get(sessionSubagentTaskIdsByToolUseId)).get(ownerToolUseId);
          return taskId === undefined
            ? undefined
            : (yield* Ref.get(sessionSubagentsByTaskId)).get(taskId);
        });

        const findToolCall = (context: ActiveClaudeTurnContext, nativeItemId: string) =>
          context.toolCalls.get(nativeItemId) ?? subagentToolCalls.get(nativeItemId);
        // Only a subagent's calls have no run: they belong to its child thread.
        const toolCallsFor = (context: ActiveClaudeTurnContext, toolCall: ActiveClaudeToolCall) =>
          toolCall.runId === null ? subagentToolCalls : context.toolCalls;

        const ensureToolCallStarted = Effect.fnUntraced(function* (input: {
          readonly context: ActiveClaudeTurnContext;
          readonly nativeItemId: string;
          readonly toolName: string;
          readonly toolInput: ClaudeNativeToolInput;
          readonly parentToolUseId: string | null;
          readonly presentation?: ClaudeToolPresentation | undefined;
        }) {
          const existing = findToolCall(input.context, input.nativeItemId);
          if (existing !== undefined) {
            // The permission callback can start a call before its assistant
            // frame arrives with the tool's display name and icon.
            if (input.presentation === undefined || existing.presentation !== undefined) {
              return existing;
            }
            const presented = { ...existing, presentation: input.presentation };
            toolCallsFor(input.context, presented).set(input.nativeItemId, presented);
            if (presented.toolName === "Workflow") return presented;
            const updatedAt = yield* DateTime.now;
            yield* emitToolCallArtifacts(
              buildToolCallArtifacts({
                context: input.context,
                nativeItemId: presented.nativeItemId,
                toolName: presented.toolName,
                classification: presented.classification,
                toolInput: presented.input,
                threadId: presented.threadId,
                runId: presented.runId,
                rootNodeId: presented.rootNodeId,
                parentNodeId: presented.parentNodeId,
                ordinal: presented.ordinal,
                output: NO_CLAUDE_NATIVE_TOOL_OUTPUT,
                status: "running",
                startedAt: presented.startedAt,
                updatedAt,
                presentation: input.presentation,
              }),
            );
            return presented;
          }
          const startedAt = yield* DateTime.now;
          const classification = classifyClaudeNativeTool(input.toolName);
          const subagent =
            input.parentToolUseId === null
              ? undefined
              : yield* resolveSubagentByToolUseId(input.context, input.parentToolUseId);
          const threadId = subagent?.childThreadId ?? input.context.input.threadId;
          const runId = subagent === undefined ? input.context.input.runId : null;
          const rootNodeId = subagent?.childRootNodeId ?? input.context.input.rootNodeId;
          const parentNodeId = rootNodeId;
          const ordinal =
            subagent === undefined
              ? yield* resolveItemOrdinal(input.context, input.nativeItemId)
              : ++subagent.nextChildItemOrdinal;
          const toolCall: ActiveClaudeToolCall = {
            nativeItemId: input.nativeItemId,
            toolName: input.toolName,
            classification,
            input: input.toolInput,
            threadId,
            runId,
            rootNodeId,
            parentNodeId,
            ordinal,
            startedAt,
            ...(input.presentation === undefined ? {} : { presentation: input.presentation }),
          };
          toolCallsFor(input.context, toolCall).set(input.nativeItemId, toolCall);
          if (toolCall.toolName === "Workflow") return toolCall;
          yield* emitToolCallArtifacts(
            buildToolCallArtifacts({
              context: input.context,
              nativeItemId: input.nativeItemId,
              toolName: input.toolName,
              classification,
              toolInput: input.toolInput,
              threadId,
              runId,
              rootNodeId,
              parentNodeId,
              ordinal,
              output: NO_CLAUDE_NATIVE_TOOL_OUTPUT,
              status: "running",
              startedAt,
              updatedAt: startedAt,
              presentation: input.presentation,
            }),
          );
          return toolCall;
        });

        const buildApprovalRequestArtifacts = Effect.fnUntraced(function* (input: {
          readonly context: ActiveClaudeTurnContext;
          readonly nativeItemId: string;
          readonly nativeRequestId: string;
          readonly parentNodeId?: OrchestrationV2ExecutionNode["id"];
          readonly requestKind: OrchestrationV2RuntimeRequest["kind"];
          readonly prompt?: string;
          readonly appName?: string;
          readonly options?: ReadonlyArray<ProviderApprovalOption>;
          readonly presentation?: ReturnType<typeof claudeApprovalPresentation>;
          readonly questions?: ReadonlyArray<OrchestrationV2UserInputQuestion>;
        }) {
          const createdAt = yield* DateTime.now;
          const requestId = yield* idAllocator.allocate.runtimeRequest({
            driver: CLAUDE_PROVIDER,
            providerTurnId: input.context.providerTurnId,
            nativeRequestId: input.nativeRequestId,
          });
          const nodeId = idAllocator.derive.approvalNode({ requestId });
          const providerSessionId = input.context.input.providerThread.providerSessionId;
          if (providerSessionId === null) {
            return yield* new ProviderAdapter.ProviderAdapterProtocolError({
              driver: CLAUDE_PROVIDER,
              detail: `Provider thread ${input.context.input.providerThread.id} is missing a provider session id.`,
            });
          }
          const ordinal = yield* resolveItemOrdinal(
            input.context,
            `${input.nativeItemId}:approval:${input.nativeRequestId}`,
          );
          const nativeItemRef = {
            driver: CLAUDE_PROVIDER,
            nativeId: input.nativeRequestId,
            strength: "strong" as const,
          };
          const node: OrchestrationV2ExecutionNode = {
            id: nodeId,
            threadId: input.context.input.threadId,
            runId: input.context.input.runId,
            parentNodeId:
              input.parentNodeId ??
              idAllocator.derive.nodeFromProviderItem({
                driver: CLAUDE_PROVIDER,
                nativeItemId: input.nativeItemId,
              }),
            rootNodeId: input.context.input.rootNodeId,
            kind: input.questions === undefined ? "approval_request" : "user_input_request",
            status: "waiting",
            countsForRun: false,
            providerThreadId: input.context.input.providerThread.id,
            providerTurnId: input.context.providerTurnId,
            nativeItemRef,
            runtimeRequestId: requestId,
            checkpointScopeId: null,
            startedAt: createdAt,
            completedAt: null,
          };
          const request: OrchestrationV2RuntimeRequest = {
            id: requestId,
            nodeId,
            providerTurnId: input.context.providerTurnId,
            nativeRequestRef: {
              driver: CLAUDE_PROVIDER,
              nativeId: input.nativeRequestId,
              strength: "strong",
            },
            kind: input.requestKind,
            status: "pending",
            responseCapability: {
              type: "live",
              providerSessionId,
              ...(input.questions === undefined && input.requestKind !== "mcp-elicitation"
                ? { supportsFeedback: true }
                : {}),
            },
            createdAt,
            resolvedAt: null,
          };
          const turnItem: OrchestrationV2TurnItem = {
            id: idAllocator.derive.approvalTurnItem({ requestId }),
            threadId: input.context.input.threadId,
            runId: input.context.input.runId,
            nodeId,
            providerThreadId: input.context.input.providerThread.id,
            providerTurnId: input.context.providerTurnId,
            nativeItemRef,
            parentItemId: null,
            ordinal,
            status: "waiting",
            title: null,
            startedAt: createdAt,
            completedAt: null,
            updatedAt: createdAt,
            ...(input.questions === undefined
              ? {
                  type: "approval_request" as const,
                  requestId,
                  requestKind: input.requestKind as ProviderRequestKind,
                  ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
                  ...(input.appName === undefined ? {} : { appName: input.appName }),
                  ...(input.options === undefined ? {} : { options: input.options }),
                  ...input.presentation,
                }
              : {
                  type: "user_input_request" as const,
                  requestId,
                  questions: [...input.questions],
                }),
          };
          return { node, request, turnItem };
        });

        const ensureReasoningBlock = Effect.fnUntraced(function* (
          context: ActiveClaudeTurnContext,
          itemId: string,
        ) {
          if (!context.reasoning.blocks.has(itemId)) {
            context.reasoning.blocks.set(itemId, {
              startedAt: yield* DateTime.now,
              ordinal: yield* resolveItemOrdinal(context, itemId),
              text: "",
            });
          }
        });
        const reasoningDeltas = yield* makeProviderTextDeltaCoalescer({
          flushIntervalMs: 50,
          emit: (update) =>
            Effect.gen(function* () {
              const context = yield* Ref.get(activeTurn);
              if (context === null || context.nativeTurnId !== update.turnId) return;
              const block = context.reasoning.blocks.get(update.itemId);
              if (block === undefined || update.text.length === 0) return;
              if (update.completed && block.completed && block.text === update.text) return;
              block.text = update.text;
              block.completed = update.completed;
              const now = yield* DateTime.now;
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CLAUDE_PROVIDER,
                ...(update.textAppend === undefined ? {} : { textAppend: update.textAppend }),
                turnItem: {
                  id: idAllocator.derive.turnItemFromProviderItem({
                    driver: CLAUDE_PROVIDER,
                    nativeItemId: update.itemId,
                  }),
                  threadId: context.input.threadId,
                  runId: context.input.runId,
                  nodeId: context.input.rootNodeId,
                  providerThreadId: context.input.providerThread.id,
                  providerTurnId: context.providerTurnId,
                  nativeItemRef: {
                    driver: CLAUDE_PROVIDER,
                    nativeId: update.itemId,
                    strength: "strong",
                  },
                  parentItemId: null,
                  ordinal: block.ordinal,
                  type: "reasoning",
                  title: "Thinking",
                  text: update.text,
                  streaming: !update.completed,
                  status: update.completed ? "completed" : "running",
                  startedAt: block.startedAt,
                  completedAt: update.completed ? now : null,
                  updatedAt: now,
                },
              });
            }),
        });

        // Ends open calls whose results will never arrive.
        const endToolCalls = Effect.fnUntraced(function* (input: {
          readonly context: ActiveClaudeTurnContext;
          readonly toolCalls: ReadonlyArray<ActiveClaudeToolCall>;
          readonly status: Extract<
            OrchestrationV2ProviderTurn["status"],
            "interrupted" | "failed" | "cancelled"
          >;
          readonly completedAt: DateTime.Utc;
        }) {
          for (const toolCall of input.toolCalls) {
            yield* emitToolCallArtifacts(
              buildToolCallArtifacts({
                context: input.context,
                nativeItemId: toolCall.nativeItemId,
                toolName: toolCall.toolName,
                classification: toolCall.classification,
                toolInput: toolCall.input,
                threadId: toolCall.threadId,
                runId: toolCall.runId,
                rootNodeId: toolCall.rootNodeId,
                parentNodeId: toolCall.parentNodeId,
                ordinal: toolCall.ordinal,
                output: NO_CLAUDE_NATIVE_TOOL_OUTPUT,
                status: input.status,
                startedAt: toolCall.startedAt,
                updatedAt: input.completedAt,
                presentation: toolCall.presentation,
              }),
            );
          }
        });
        // Ends the calls a subagent kept open past the root's last turn, once
        // the CLI process that ran them is gone.
        const endSubagentCallsOfClosedQuery = Effect.fnUntraced(function* (
          nativeThreadId: string,
          status: "interrupted" | "failed",
        ) {
          const settled = settledTurnByNativeThread.get(nativeThreadId);
          if (settled === undefined || subagentToolCalls.size === 0) {
            return;
          }
          yield* endToolCalls({
            context: settled,
            toolCalls: [...subagentToolCalls.values()],
            status,
            completedAt: yield* DateTime.now,
          });
          subagentToolCalls.clear();
        });

        const flushClaudeWorkflowProgress = Effect.fnUntraced(function* (taskId: string) {
          const pending = workflowProgress.get(taskId);
          workflowProgress.delete(taskId);
          if (pending === undefined) return;
          const registered = (yield* Ref.get(sessionSubagentsByTaskId)).get(taskId);
          if (registered?.task.status !== "running") return;
          const workflow = withWorkflowMemberThreadIds(pending.workflow, registered.childThreadId);
          const task = {
            ...registered.task,
            ...(pending.progress === undefined ? {} : { progress: pending.progress }),
            workflow,
            updatedAt: yield* DateTime.now,
          } satisfies OrchestrationV2Subagent;
          const coordinator = { ...registered, task };
          const accepted = yield* Ref.modify(sessionSubagentsByTaskId, (current) => {
            if (current.get(taskId) !== registered) return [false, current] as const;
            return [true, new Map(current).set(taskId, coordinator)] as const;
          });
          if (!accepted) return;
          yield* projectClaudeWorkflowMembers({ coordinator, workflow });
          if ((yield* Ref.get(sessionSubagentsByTaskId)).get(taskId) !== coordinator) return;
          yield* emitProviderEvent(subagentTurnItemEvent(coordinator));
        });

        // Publish the first frame promptly, then fold frames within the interval into
        // one update. Merge before coalescing to retain members missing from later frames.
        // Use the SDK message lane so a terminal notification cannot race a flush.
        const scheduleClaudeWorkflowProgress = Effect.fnUntraced(function* (message: SDKMessage) {
          if (message.type !== "system" || message.subtype !== "task_progress") return false;
          const taskId = message.task_id;
          const registered = (yield* Ref.get(sessionSubagentsByTaskId)).get(taskId);
          if (registered?.task.workflow === undefined) return false;
          if (registered.task.status !== "running") return true;
          if (!hasClaudeWorkflowSnapshot(message) && field(message, "usage") === undefined)
            return true;
          const observedAt = yield* Clock.currentTimeMillis;
          if ((yield* Ref.get(sessionSubagentsByTaskId)).get(taskId) !== registered) return true;
          const pending = workflowProgress.get(taskId);
          const workflow = mergeClaudeWorkflowProgress({
            previous: pending?.workflow ?? registered.task.workflow,
            observedAt,
            message,
          });
          if (workflow === undefined) return true;
          workflowProgress.set(taskId, {
            workflow,
            progress: text(message.description) ?? pending?.progress,
          });
          if (scheduledWorkflowProgress.has(taskId)) return true;
          const window = {};
          scheduledWorkflowProgress.set(taskId, window);
          yield* flushClaudeWorkflowProgress(taskId);
          yield* Effect.sleep(workflowProgressIntervalMs).pipe(
            Effect.andThen(
              sdkMessageLock.withPermits(1)(
                Effect.gen(function* () {
                  if (scheduledWorkflowProgress.get(taskId) !== window) return;
                  scheduledWorkflowProgress.delete(taskId);
                  yield* flushClaudeWorkflowProgress(taskId);
                }),
              ),
            ),
            Effect.forkIn(sessionScope),
          );
          return true;
        });

        const finalizeActiveTurn = Effect.fnUntraced(function* (input: {
          readonly context: ActiveClaudeTurnContext;
          readonly status: Extract<
            OrchestrationV2ProviderTurn["status"],
            "completed" | "interrupted" | "failed" | "cancelled"
          >;
          readonly completedAt: DateTime.Utc;
          readonly failure?: OrchestrationV2ProviderFailure;
          readonly threadDisposition?: "reusable" | "broken";
          readonly result?: SDKResultMessage;
        }) {
          // A terminal turn cannot leave a live native approval waiter behind.
          const pendingApprovals = yield* Ref.modify(pendingRuntimeRequests, (current) => {
            const next = new Map(current);
            const approvals: Array<Deferred.Deferred<ClaudeApprovalResponse>> = [];
            for (const [id, request] of current) {
              if (
                request.type !== "approval" ||
                request.providerTurnId !== input.context.providerTurnId
              )
                continue;
              approvals.push(request.decision);
              next.delete(id);
            }
            return [approvals, next];
          });
          for (const decision of pendingApprovals)
            yield* Deferred.succeed(decision, { decision: "cancel" });
          // A reply Claude ended keeps its last measurement. One cut short does not wait for it.
          if (input.result !== undefined && input.context.contextReading !== undefined)
            yield* Deferred.await(input.context.contextReading.reported);
          input.context.contextReading = undefined;
          yield* reasoningDeltas.flushTurn(input.context.nativeTurnId);
          if (input.status === "completed") {
            for (const [taskId, registered] of yield* Ref.get(sessionSubagentsByTaskId)) {
              if (registered.task.runId !== input.context.input.runId) continue;
              scheduledWorkflowProgress.delete(taskId);
              yield* flushClaudeWorkflowProgress(taskId);
            }
          }
          for (const model of input.context.otherResponseModels) {
            if (input.context.announcedFallbackModels.has(model)) continue;
            yield* emitSystemNotice(
              input.context,
              `model-used:${input.context.providerTurnId}:${model}`,
              `Used ${formatModelSlugName(model)} · Selected ${formatModelSlugName(input.context.requestedModel)}`,
              { from: input.context.requestedModel, to: model },
            );
          }
          if (input.status !== "completed") {
            // The run stops following its subagents once its root turn fails or is
            // interrupted, so a workflow it follows is stopped rather than left
            // running where Lineage can no longer see or stop it.
            const liveQuery = yield* Ref.get(queryContext);
            for (const [taskId, subagent] of yield* Ref.get(sessionSubagentsByTaskId)) {
              if (
                subagent.task.workflow === undefined ||
                subagent.task.status !== "running" ||
                subagent.task.runId !== input.context.input.runId
              )
                continue;
              if (liveQuery !== null && !liveQuery.stopping) {
                // Best effort and off the terminal path: an unanswered stop must
                // not keep the turn from ending.
                yield* liveQuery.query
                  .stopTask(taskId)
                  .pipe(Effect.timeout("15 seconds"), Effect.ignore, Effect.forkIn(sessionScope));
              }
              yield* updateClaudeSubagentNode({
                context: input.context,
                taskId,
                status: input.status === "failed" ? "failed" : "cancelled",
                onlyIfRunningInRun: input.context.input.runId,
              });
            }
          }
          // A subagent still running in the background keeps its open calls:
          // their results arrive after this turn. One left by an earlier CLI
          // process is gone and never reports them.
          const liveQuery = yield* Ref.get(queryContext);
          if (
            liveQuery?.lastTurn === input.context &&
            input.status === "completed" &&
            input.result &&
            !isClaudeTaskNotificationOriginResult(input.result)
          )
            liveQuery.predictions?.completed({
              runId: input.context.input.runId,
              model: input.context.requestedModel,
              sessionId: input.result.session_id,
            });
          const runningChildThreadIds = new Set(
            [...(yield* Ref.get(sessionSubagentsByTaskId)).values()].flatMap((subagent) =>
              subagent.task.status === "running" &&
              (input.status === "completed" ||
                (liveQuery !== null && subagent.task.runId !== input.context.input.runId)) &&
              liveQuery?.subagentsFromEarlierProcesses.has(subagent) !== true
                ? [subagent.childThreadId]
                : [],
            ),
          );
          const endingSubagentCalls = [...subagentToolCalls.values()].filter(
            (toolCall) => !runningChildThreadIds.has(toolCall.threadId),
          );
          yield* endToolCalls({
            context: input.context,
            toolCalls: [...input.context.toolCalls.values(), ...endingSubagentCalls],
            // A stopped turn cuts its open tools short; only a turn that
            // ended on its own leaves them failed.
            status: input.status === "completed" ? "failed" : input.status,
            completedAt: input.completedAt,
          });
          input.context.toolCalls.clear();
          for (const toolCall of endingSubagentCalls) {
            subagentToolCalls.delete(toolCall.nativeItemId);
          }

          if (
            input.context.assistant.emittedNativeItemIds.size === 0 &&
            input.context.assistant.fallbackText.length > 0
          ) {
            const ordinal = yield* resolveItemOrdinal(
              input.context,
              input.context.assistant.fallbackNativeItemId,
            );
            const artifacts = buildAssistantArtifacts({
              idAllocator,
              turnInput: input.context.input,
              providerTurnId: input.context.providerTurnId,
              nativeItemId: input.context.assistant.fallbackNativeItemId,
              text: input.context.assistant.fallbackText,
              ordinal,
              startedAt: input.context.startedAt,
              completedAt: input.completedAt,
            });
            yield* Effect.all(
              [
                emitProviderEvent({
                  type: "node.updated",
                  driver: CLAUDE_PROVIDER,
                  node: artifacts.node,
                }),
                emitProviderEvent({
                  type: "message.updated",
                  driver: CLAUDE_PROVIDER,
                  message: artifacts.message,
                }),
                emitProviderEvent({
                  type: "turn_item.updated",
                  driver: CLAUDE_PROVIDER,
                  turnItem: artifacts.turnItem,
                }),
              ],
              { concurrency: 1 },
            );
          }

          const providerRetry = yield* Ref.modify(providerRetries, (current) => {
            const retry = current.get(input.context.providerTurnId);
            if (retry === undefined) {
              return [undefined, current] as const;
            }
            const updated = new Map(current);
            updated.delete(input.context.providerTurnId);
            return [retry, updated] as const;
          });
          if (providerRetry !== undefined && input.status !== "failed") {
            yield* emitProviderEvent({
              type: "turn_item.updated",
              driver: CLAUDE_PROVIDER,
              turnItem: makeProviderRetryTurnItem({
                driver: CLAUDE_PROVIDER,
                threadId: input.context.input.threadId,
                runId: input.context.input.runId,
                nodeId: input.context.input.rootNodeId,
                providerThreadId: input.context.input.providerThread.id,
                providerTurnId: input.context.providerTurnId,
                itemOrdinal: providerRetry.itemOrdinal,
                failure: providerRetry.failure,
                retry: providerRetry.retry,
                status: input.status,
                startedAt: providerRetry.startedAt,
                updatedAt: input.completedAt,
              }),
            });
          }

          const threadDisposition = input.threadDisposition ?? "reusable";
          const reportedFailure = input.failure;
          const retryFailure = providerRetry?.failure;
          const terminalFailure =
            reportedFailure !== undefined &&
            retryFailure !== undefined &&
            reportedFailure.class !== "usage_limit" &&
            (reportedFailure.code === "api_error" || reportedFailure.code === "sdk_result_error")
              ? { ...retryFailure, message: reportedFailure.message }
              : reportedFailure !== undefined &&
                  retryFailure !== undefined &&
                  reportedFailure.code === retryFailure.code
                ? { ...retryFailure, ...reportedFailure }
                : reportedFailure;
          const terminalEvent: ProviderAdapter.ProviderAdapterV2Event =
            input.status === "failed"
              ? {
                  type: "turn.terminal",
                  driver: CLAUDE_PROVIDER,
                  providerThreadId: input.context.input.providerThread.id,
                  providerTurnId: input.context.providerTurnId,
                  runOrdinal: input.context.input.runOrdinal,
                  failureItemOrdinal: yield* resolveItemOrdinal(
                    input.context,
                    `terminal-failure:${input.context.providerTurnId}`,
                  ),
                  status: input.status,
                  failure:
                    terminalFailure ??
                    makeProviderFailure({
                      class: "provider_error",
                      message: "Claude ended the turn with a provider error.",
                    }),
                  ...(providerRetry === undefined
                    ? {}
                    : {
                        retry: providerRetry.retry,
                        retryStartedAt: providerRetry.startedAt,
                      }),
                  threadDisposition,
                }
              : {
                  type: "turn.terminal",
                  driver: CLAUDE_PROVIDER,
                  providerThreadId: input.context.input.providerThread.id,
                  providerTurnId: input.context.providerTurnId,
                  runOrdinal: input.context.input.runOrdinal,
                  status: input.status,
                  failure: null,
                  threadDisposition,
                };
          terminalTurnEvidence.set(input.context.providerTurnId, {
            runId: input.context.input.runId,
            ended: {
              status: input.status === "cancelled" ? "interrupted" : input.status,
              events: [terminalEvent],
              ...(terminalEvent.failure === null ? {} : { failure: terminalEvent.failure }),
            },
          });
          if (terminalTurnEvidence.size > 256)
            terminalTurnEvidence.delete(terminalTurnEvidence.keys().next().value!);
          yield* Effect.all(
            [
              emitProviderEvent({
                type: "provider_turn.updated",
                driver: CLAUDE_PROVIDER,
                providerTurn: {
                  ...providerTurnPayload({
                    context: input.context,
                    status: input.status,
                    completedAt: input.completedAt,
                  }),
                  turnTokenUsage: normalizeClaudeTurnTokenUsage(
                    input.result,
                    input.context.subagentsByTaskId.size > 0 ||
                      input.context.subagentsByToolUseId.size > 0,
                    input.status,
                  ),
                },
              }),
              // A result ends this Turn. The query still owns any live background tasks.
              Effect.gen(function* () {
                const nativeThreadId =
                  input.context.input.providerThread.nativeThreadRef?.nativeId ?? null;
                const roster =
                  nativeThreadId === null
                    ? new Map<string, OrchestrationV2PendingBackgroundTask>()
                    : rosterForNativeThread(
                        yield* Ref.get(pendingBackgroundTasksByNativeThread),
                        nativeThreadId,
                      );
                const clearConversationHead =
                  input.status === "completed" &&
                  input.context.input.providerThread.nativeConversationHeadRef !== null;
                // While a goal is set, Claude ends a turn on its own only after the
                // goal's Stop hook passes. It defers that check while background
                // work runs, and a hook that stops the turn reports another reason.
                // SDK mode does not report an evaluator timeout or an impossible
                // verdict, so those still read as complete.
                const goal =
                  nativeThreadId === null ? undefined : goalsByNativeThread.get(nativeThreadId);
                const goalChecked = goalCheckedTurns.delete(input.context.providerTurnId);
                const terminalReason = input.result?.terminal_reason;
                if (
                  nativeThreadId !== null &&
                  goal?.status === "active" &&
                  goalChecked &&
                  input.status === "completed" &&
                  (terminalReason === undefined || terminalReason === "completed") &&
                  roster.size === 0
                ) {
                  goalsByNativeThread.set(nativeThreadId, {
                    objective: goal.objective,
                    status: "complete",
                    updatedAt: input.completedAt,
                    ...(goal.checks === undefined ? {} : { checks: goal.checks }),
                  });
                }
                const providerThread: OrchestrationV2ProviderThread = {
                  ...withCurrentChatGrants(
                    input.context.input.providerThread,
                    input.context.nativeThreadId,
                  ),
                  providerSessionId: session.id,
                  ...(clearConversationHead ? { nativeConversationHeadRef: null } : {}),
                  ...(nativeThreadId !== null && goalsByNativeThread.has(nativeThreadId)
                    ? { goal: goalsByNativeThread.get(nativeThreadId) ?? null }
                    : {}),
                  firstRunOrdinal:
                    input.context.input.providerThread.firstRunOrdinal ??
                    input.context.input.runOrdinal,
                  lastRunOrdinal: input.context.input.runOrdinal,
                  pendingBackgroundTasks: claudePendingBackgroundTasksFromRoster(roster),
                  status: input.status === "completed" ? "active" : "idle",
                  updatedAt: input.completedAt,
                };
                yield* rememberProviderThread(providerThread);
                yield* emitProviderEvent({
                  type: "provider_thread.updated" as const,
                  driver: CLAUDE_PROVIDER,
                  providerThread,
                });
              }),
              emitProviderEvent(terminalEvent),
            ],
            { concurrency: 1 },
          );
          yield* Ref.update(activeTurn, (current) =>
            current?.providerTurnId === input.context.providerTurnId ? null : current,
          );
          if (input.status === "completed") {
            settledTurnByNativeThread.set(input.context.nativeThreadId, input.context);
          } else {
            settledTurnByNativeThread.delete(input.context.nativeThreadId);
          }
          yield* Ref.update(interruptedTurns, (current) => {
            const next = new Set(current);
            next.delete(input.context.providerTurnId);
            return next;
          });
        });

        const emitAssistantTextArtifacts = Effect.fnUntraced(function* (input: {
          readonly context: ActiveClaudeTurnContext;
          readonly nativeItemId: string;
          readonly text: string;
        }) {
          if (input.context.assistant.emittedNativeItemIds.has(input.nativeItemId)) {
            return;
          }
          input.context.assistant.emittedNativeItemIds.add(input.nativeItemId);
          const now = yield* DateTime.now;
          const ordinal = yield* resolveItemOrdinal(input.context, input.nativeItemId);
          const artifacts = buildAssistantArtifacts({
            idAllocator,
            turnInput: input.context.input,
            providerTurnId: input.context.providerTurnId,
            nativeItemId: input.nativeItemId,
            text: input.text,
            ordinal,
            startedAt: now,
            completedAt: now,
          });
          yield* Effect.all(
            [
              emitProviderEvent({
                type: "node.updated",
                driver: CLAUDE_PROVIDER,
                node: artifacts.node,
              }),
              emitProviderEvent({
                type: "message.updated",
                driver: CLAUDE_PROVIDER,
                message: artifacts.message,
              }),
              emitProviderEvent({
                type: "turn_item.updated",
                driver: CLAUDE_PROVIDER,
                turnItem: artifacts.turnItem,
              }),
            ],
            { concurrency: 1 },
          );
        });

        const processExitedFailure = (cause?: Cause.Cause<ClaudeAgentSdkQueryRunnerError>) =>
          makeProviderFailure({
            cause: cause === undefined ? undefined : Cause.squash(cause),
            class: "transport_error",
            message: "Claude Code stopped before finishing this reply.",
            code: "provider_process_exited",
          });

        const finalizeActiveTurnAfterQueryExit = Effect.fnUntraced(function* (
          closedQuery: ClaudeLiveQueryContext,
          cause?: Cause.Cause<ClaudeAgentSdkQueryRunnerError>,
        ) {
          const current = yield* Ref.get(activeTurn);
          const context =
            current?.nativeThreadId === closedQuery.nativeThreadId ? current : closedQuery.lastTurn;
          if (context === null) {
            yield* resetBackgroundTaskStateForNativeThreadProcess(closedQuery.nativeThreadId);
            return;
          }
          const interrupted =
            closedQuery.stopping !== null ||
            (yield* Ref.get(interruptedTurns)).has(context.providerTurnId);
          const subagents = yield* Ref.get(sessionSubagentsByTaskId);
          const buffered = (yield* Ref.get(wakeBuffers)).get(closedQuery.nativeThreadId)?.messages;
          yield* resetBackgroundTaskStateForNativeThreadProcess(closedQuery.nativeThreadId);
          if (current === context) {
            yield* finalizeActiveTurn({
              context,
              status: interrupted ? "interrupted" : "failed",
              completedAt: yield* DateTime.now,
              ...(interrupted ? {} : { failure: processExitedFailure(cause) }),
            });
          }
          // A workflow can outlive its launching turn, but not its CLI process.
          // Apply buffered outcomes before Stop can discard their wake buffer.
          // Capture ownership before finalization, which may yield to a new process.
          for (const [taskId, subagent] of subagents) {
            if (
              subagent.task.workflow === undefined ||
              subagent.task.status !== "running" ||
              closedQuery.subagentsFromEarlierProcesses.has(subagent)
            )
              continue;
            const latestLifecycle = buffered?.findLast(
              (
                message,
              ): message is Extract<
                SDKMessage,
                { readonly subtype: "task_started" | "task_notification" }
              > =>
                message.type === "system" &&
                (message.subtype === "task_started" || message.subtype === "task_notification") &&
                message.task_id === taskId,
            );
            // A later start resumes the same task and invalidates its older outcome.
            const completion =
              latestLifecycle?.subtype === "task_notification" ? latestLifecycle : undefined;
            yield* updateClaudeSubagentNode({
              context,
              taskId,
              status: completion
                ? claudeTaskOutcome(completion.status)
                : interrupted
                  ? "cancelled"
                  : "failed",
              ...(completion === undefined
                ? {}
                : { workflowFrame: completion, result: completion.summary }),
              onlyIfRunningInRun: subagent.task.runId,
            });
          }
          yield* Ref.update(interruptedTurns, (current) => {
            const next = new Set(current);
            next.delete(context.providerTurnId);
            return next;
          });
          if (cause !== undefined) {
            yield* Effect.logWarning("orchestration-v2.claude-query-stream-failed", {
              providerSessionId: input.providerSessionId,
              providerThreadId: context.input.providerThread.id,
              providerTurnId: context.providerTurnId,
              cause,
            });
          }
        });

        /** Settles everything a process leaves once it has ended. Only its last owner calls this. */
        const settleClosedQuery = Effect.fnUntraced(function* (
          closedQuery: ClaudeLiveQueryContext,
          cause?: Cause.Cause<ClaudeAgentSdkQueryRunnerError>,
        ) {
          yield* finalizeActiveTurnAfterQueryExit(closedQuery, cause);
          yield* endSubagentCallsOfClosedQuery(
            closedQuery.nativeThreadId,
            closedQuery.stopping === null ? "failed" : "interrupted",
          );
          // A turn that started meanwhile may have opened the next process, whose
          // background work and wake output are its own.
          if (closedQuery.stopping === "discard" && (yield* Ref.get(queryContext)) === null)
            yield* forgetProcessWork(closedQuery.nativeThreadId);
        });

        const bufferWakeMessage = Effect.fnUntraced(function* (wakeInput: {
          readonly process: ClaudeLiveQueryContext;
          readonly message: SDKMessage;
        }) {
          const { message, process } = wakeInput;
          const { nativeThreadId } = process;
          const isNotification =
            message.type === "system" && message.subtype === "task_notification";
          // Only notifications for tracked tasks count as wake evidence: a
          // wake-eligible local_bash task (eligibility set, not the Waiting
          // roster), or a session-registered subagent that is still running
          // (Agent with run_in_background settling after the root turn). A
          // stray notification for an unknown task is dropped as before
          // instead of triggering a spurious continuation.
          const isPendingTaskNotification =
            isNotification &&
            (yield* isWakeEligibleOpaqueBackgroundTaskOnNativeThread(
              nativeThreadId,
              message.task_id,
            ));
          const bufferedMessages =
            (yield* Ref.get(wakeBuffers)).get(nativeThreadId)?.messages ?? [];
          // A nested subagent's end goes to the subagent that started it, not
          // the root, so it is never a wake. It waits here only when it cannot
          // go through at once, typically behind its own start, which the drain
          // that registers it replays first.
          const isNestedSubagentNotification =
            isNotification &&
            !isPendingTaskNotification &&
            (yield* isNestedSubagentTask(message.task_id));
          const isPendingSubagentNotification =
            isNotification &&
            !isPendingTaskNotification &&
            !isNestedSubagentNotification &&
            ((yield* Ref.get(sessionSubagentsByTaskId)).get(message.task_id)?.task.status ===
              "running" ||
              bufferedMessages.some(
                (entry) =>
                  entry.type === "system" &&
                  entry.subtype === "task_started" &&
                  entry.task_id === message.task_id,
              ));
          // A subagent launched while the root is idle (inside a native wake
          // turn) must reach the continuation drain with its task_started, or
          // its frames have no registered owner and are held indefinitely.
          const isNewSubagentTaskStarted =
            message.type === "system" &&
            message.subtype === "task_started" &&
            !isClaudeNonSubagentTask(message);
          // A task_started for a session-registered subagent that races past
          // settle is a resume (SendMessage to a completed subagent re-emits
          // task_started with the same task id). Re-open the registry entry
          // so the resumed run pins idle and its eventual notification counts
          // as wake evidence again, and buffer the frame so the continuation
          // drain re-opens the projection row.
          const isKnownSubagentTaskStarted =
            message.type === "system" &&
            message.subtype === "task_started" &&
            (yield* Ref.get(sessionSubagentsByTaskId)).has(message.task_id);
          // A finished subagent that Claude resumes on its own, under its launch
          // call (a subagent it started has ended), has no run left to follow
          // it while the root is idle: it offers a continuation that does.
          let isResumedSubagentTaskStarted = false;
          if (
            isKnownSubagentTaskStarted &&
            message.type === "system" &&
            message.subtype === "task_started"
          ) {
            const now = yield* DateTime.now;
            const reopened = yield* Ref.modify(sessionSubagentsByTaskId, (current) => {
              const registered = current.get(message.task_id);
              if (registered === undefined || registered.task.status === "running") {
                return [undefined, current] as const;
              }
              const { progress: _staleProgress, ...priorTask } = registered.task;
              return [
                registered,
                new Map(current).set(message.task_id, {
                  ...registered,
                  task: {
                    ...priorTask,
                    status: "running",
                    result: null,
                    startedAt: now,
                    completedAt: null,
                    updatedAt: now,
                  },
                }),
              ] as const;
            });
            isResumedSubagentTaskStarted =
              reopened !== undefined && reopened.runToolUseId === message.tool_use_id;
          }
          // Rate-limit frames park with the wake output so the drain can
          // replay them to the turn that was still starting when they
          // arrived; the offer gate below keeps them from requesting a
          // continuation on their own.
          const isWakeTurnStart = isClaudeTurnStartMessage(message);
          const isWakeEvidence =
            isPendingTaskNotification ||
            isPendingSubagentNotification ||
            isNestedSubagentNotification ||
            isKnownSubagentTaskStarted ||
            isNewSubagentTaskStarted ||
            isWakeTurnStart ||
            message.type === "assistant" ||
            message.type === "user" ||
            message.type === "result" ||
            message.type === "rate_limit_event";
          if (!isWakeEvidence) {
            return;
          }
          const notificationSummary =
            isNotification && typeof message.summary === "string" && message.summary.length > 0
              ? message.summary
              : null;
          if (isPendingTaskNotification) {
            yield* recordWakeReport(
              nativeThreadId,
              message.task_id,
              yield* opaqueTaskWakeReport(nativeThreadId, message),
            );
          } else if (isPendingSubagentNotification) {
            const registered = (yield* Ref.get(sessionSubagentsByTaskId)).get(message.task_id);
            const started = bufferedMessages.find(
              (entry) =>
                entry.type === "system" &&
                entry.subtype === "task_started" &&
                entry.task_id === message.task_id,
            );
            yield* recordWakeReport(
              nativeThreadId,
              message.task_id,
              subagentTaskWakeReport(
                message,
                registered,
                started?.type === "system" && started.subtype === "task_started"
                  ? started.description
                  : undefined,
              ),
            );
          }
          yield* Ref.update(wakeBuffers, (current) => {
            const existing = current.get(nativeThreadId);
            const updated = new Map(current);
            updated.set(nativeThreadId, {
              process,
              messages: BoundedQueue.appendSdkUnsafe(events, existing?.messages ?? [], message),
              detail: notificationSummary ?? existing?.detail ?? null,
            });
            return updated;
          });
          // First idle opaque notification: consume wake eligibility so a
          // duplicate cannot re-buffer, and leave a short-lived replay
          // tombstone for continuation-drain classification.
          if (isPendingTaskNotification) {
            yield* consumeWakeEligibilityForBufferedNotification(nativeThreadId, message.task_id);
          }
          // A terminal task notification can clear the Waiting roster without
          // Claude dequeuing it into a native model turn. Buffer it for replay,
          // but do not open an opaque-task continuation until the turn's `init`,
          // or native user, assistant, or result output, proves that Claude
          // actually began the wake turn. `init` comes first, so the thread
          // shows working while Claude thinks instead of looking finished.
          // Subagent notifications retain their existing immediate offer
          // because their projected lifecycle owns the continuation. Only
          // root frames prove it: a background subagent keeps streaming its
          // own frames while the root is idle.
          const buffered = (yield* Ref.get(wakeBuffers)).get(nativeThreadId);
          const hasBufferedNotification =
            buffered?.messages.some(
              (entry) => entry.type === "system" && entry.subtype === "task_notification",
            ) ?? false;
          const isNativeOpaqueWakeFrame =
            hasBufferedNotification &&
            (message.type === "assistant" || message.type === "user") &&
            parentToolUseIdFromSdkMessage(message) === null;
          if (
            !isPendingSubagentNotification &&
            !isResumedSubagentTaskStarted &&
            !isNativeOpaqueWakeFrame &&
            !isWakeTurnStart &&
            message.type !== "result"
          ) {
            return;
          }
          const route = (yield* Ref.get(lastTurnRouteByNativeThread)).get(nativeThreadId);
          if (route === undefined) {
            yield* Effect.logWarning("orchestration-v2.claude-wake-turn-unroutable", {
              providerSessionId: input.providerSessionId,
              nativeThreadId: nativeThreadId,
            });
            return;
          }
          const shouldOffer = yield* Ref.modify(requestedContinuations, (current) => {
            if (current.has(nativeThreadId)) {
              return [false, current] as const;
            }
            const updated = new Set(current);
            updated.add(nativeThreadId);
            return [true, updated] as const;
          });
          if (!shouldOffer) {
            return;
          }
          const detail = (yield* Ref.get(wakeBuffers)).get(nativeThreadId)?.detail ?? null;
          const reports = yield* takeWakeReports(nativeThreadId);
          const notification = backgroundWorkNotification(
            [...(reports?.values() ?? [])].map((entry) => entry.report),
          );
          yield* Effect.logInfo("orchestration-v2.claude-wake-turn-detected", {
            providerSessionId: input.providerSessionId,
            threadId: route.threadId,
            providerThreadId: route.providerThreadId,
          });
          yield* continuationRequests
            .offer({
              threadId: route.threadId,
              providerThreadId: route.providerThreadId,
              driver: CLAUDE_PROVIDER,
              detail,
              ...(notification === null ? {} : { notification }),
            })
            .pipe(
              Effect.catch((cause) =>
                BoundedQueue.fail(
                  events,
                  new ProviderAdapter.ProviderAdapterEventStreamError({
                    driver: CLAUDE_PROVIDER,
                    providerSessionId: input.providerSessionId,
                    cause,
                  }),
                ),
              ),
            );
        });

        const applyBackgroundTaskRosterMessage = Effect.fnUntraced(function* (input: {
          readonly nativeThreadId: string;
          readonly message: SDKMessage;
          readonly activeContext: ActiveClaudeTurnContext | null;
        }) {
          const message = input.message;
          let rosterChanged = false;

          if (isClaudeBackgroundTasksChangedMessage(message)) {
            const roster = Reflect.get(message, "tasks");
            if (!Array.isArray(roster)) {
              return false;
            }
            const nextTasks: OrchestrationV2PendingBackgroundTask[] = [];
            const knownTasks = yield* Ref.get(lastKnownOpaqueTasks);
            const currentRoster = rosterForNativeThread(
              yield* Ref.get(pendingBackgroundTasksByNativeThread),
              input.nativeThreadId,
            );
            const listedTaskIds = new Set(
              roster.flatMap((entry) => {
                const taskId =
                  entry !== null && typeof entry === "object"
                    ? Reflect.get(entry, "task_id")
                    : undefined;
                return typeof taskId === "string" ? [taskId] : [];
              }),
            );
            const monitorTasks = yield* endClaudeMonitorTasks(
              (taskId, task) =>
                task.nativeThreadId === input.nativeThreadId && !listedTaskIds.has(taskId),
            );
            for (const entry of roster) {
              const task = parseClaudeBackgroundTaskEntry(entry, monitorTasks);
              if (task !== null) {
                const previous = currentRoster.get(task.taskId) ?? knownTasks.get(task.taskId);
                nextTasks.push({ ...previous, ...task });
              }
            }
            yield* replacePendingBackgroundTasks(input.nativeThreadId, nextTasks);
            rosterChanged = true;
          } else if (message.type === "system" && message.subtype === "task_started") {
            // Incremental fallback when background_tasks_changed is absent.
            // Subagent tasks project as subagent turn items; only non-subagent
            // background work (e.g. local_bash) lives on the provider-thread roster.
            // A foreground task blocks its tool call (a subagent's own Bash
            // steps included), so it is not background work; one moved to
            // the background later arrives in background_tasks_changed.
            if (!isClaudeNonSubagentTask(message) || message.is_backgrounded === false) {
              return false;
            }
            const toolCall =
              message.tool_use_id == null || input.activeContext === null
                ? undefined
                : findToolCall(input.activeContext, message.tool_use_id);
            const command =
              toolCall === undefined
                ? undefined
                : firstStringInputField(toolCall.input, ["command", "cmd", "script"]);
            yield* upsertPendingBackgroundTask(
              input.nativeThreadId,
              claudePendingBackgroundTask({
                ...(command === undefined ? {} : { command: command.slice(0, 2000).trimEnd() }),
                startedAt: toolCall?.startedAt ?? (yield* DateTime.now),
                ...(message.tool_use_id == null
                  ? {}
                  : {
                      turnItemId: idAllocator.derive.turnItemFromProviderItem({
                        driver: CLAUDE_PROVIDER,
                        nativeItemId: message.tool_use_id,
                      }),
                    }),
                taskId: message.task_id,
                taskType: claudeTaskTypeFromSdkMessage(message),
                startedByMonitor: yield* isClaudeMonitorTask({
                  nativeThreadId: input.nativeThreadId,
                  taskId: message.task_id,
                  toolUseId: message.tool_use_id,
                }),
                description:
                  typeof message.description === "string" ? message.description : undefined,
              }),
            );
            rosterChanged = true;
          } else if (message.type === "system" && message.subtype === "task_notification") {
            yield* endClaudeMonitorTasks((taskId) => taskId === message.task_id);
            const removed = yield* clearPendingBackgroundTask(
              input.nativeThreadId,
              message.task_id,
            );
            // Waiting roster clears on the notification edge. Wake eligibility
            // is consumed when the first idle notification is buffered; clear
            // here too for same-turn active notifications that never entered
            // the idle buffer path. Replay tombstones are not cleared here.
            yield* clearTaskIdFromNativeThreadSet(
              wakeEligibleBackgroundTasksByNativeThread,
              input.nativeThreadId,
              message.task_id,
            );
            rosterChanged = removed;
          }

          if (!rosterChanged) {
            return false;
          }

          const baseThread =
            input.activeContext?.input.providerThread ??
            (yield* Ref.get(lastProviderThreadByNativeThread)).get(input.nativeThreadId);
          if (baseThread === undefined) {
            return true;
          }

          // Between turns, never resurrect active status from a late empty
          // roster update. During an active turn, preserve the thread status.
          const status =
            input.activeContext === null
              ? ("idle" as const)
              : baseThread.status === "idle"
                ? ("active" as const)
                : baseThread.status;
          yield* emitProviderThreadRoster({
            nativeThreadId: input.nativeThreadId,
            providerThread: baseThread,
            status,
          });
          return true;
        });

        /** Whether a subagent's start, or an end no drain has applied, waits in the wake buffer. */
        const lifecycleWaits = Effect.fnUntraced(function* (
          nativeThreadId: string,
          taskId: string | null | undefined,
          subtypes: ReadonlyArray<"task_started" | "task_notification">,
        ) {
          if (taskId == null) return false;
          const buffered = (yield* Ref.get(wakeBuffers)).get(nativeThreadId)?.messages ?? [];
          return buffered.some(
            (entry) =>
              entry.type === "system" &&
              (entry.subtype === "task_started" || entry.subtype === "task_notification") &&
              subtypes.includes(entry.subtype) &&
              entry.task_id === taskId &&
              !appliedSubagentOutcomes.has(entry),
          );
        });

        // A subagent that ends while the root is idle reaches its card at once,
        // through the turn that settled last and the run that follows the
        // subagent. An end behind its start in the wake buffer waits for the
        // drain that registers it, and a workflow settles there with its last
        // telemetry.
        const subagentEndingWhileIdle = Effect.fnUntraced(function* (
          nativeThreadId: string,
          message: Extract<SDKMessage, { readonly subtype: "task_notification" }>,
        ) {
          const settled = settledTurnByNativeThread.get(nativeThreadId);
          const registered = (yield* Ref.get(sessionSubagentsByTaskId)).get(message.task_id);
          if (
            settled === undefined ||
            registered?.task.status !== "running" ||
            registered.task.workflow !== undefined ||
            registered.task.runId === null ||
            (yield* lifecycleWaits(nativeThreadId, message.task_id, ["task_started"]))
          ) {
            return undefined;
          }
          return { settled, runId: registered.task.runId };
        });

        // A nested subagent is its owner's work: Claude reports its start to the
        // subagent that launched or resumes it, never to the root, so no wake of
        // the root ever carries it. It goes through at once while its owner runs
        // here, followed by the run that follows that owner, unless anything of
        // either still waits in the wake buffer.
        const nestedSubagentStartGoesAtOnce = Effect.fnUntraced(function* (
          nativeThreadId: string,
          message: Extract<SDKMessage, { readonly subtype: "task_started" }>,
        ) {
          const both = ["task_started", "task_notification"] as const;
          if (
            !(yield* isNestedSubagentTask(message.task_id)) ||
            (yield* lifecycleWaits(nativeThreadId, message.task_id, both))
          ) {
            return false;
          }
          const registry = yield* Ref.get(sessionSubagentsByTaskId);
          const registered = registry.get(message.task_id);
          const owner =
            registered === undefined
              ? yield* pendingSubagentLaunchOwner(message.tool_use_id)
              : claudeSubagentOwner(registry, registered);
          return (
            owner?.task.status === "running" &&
            owner.task.runId !== null &&
            !(yield* lifecycleWaits(nativeThreadId, owner.task.nativeTaskRef?.nativeId, both))
          );
        });

        // A background subagent keeps working after the root turn settles. Its
        // own frames, progress and nested subagents reach their threads and
        // cards at once, through the turn that settled last; root output and
        // wake evidence still wait in the wake buffer for a continuation run.
        const settledTurnForSubagentFrame = Effect.fnUntraced(function* (
          nativeThreadId: string,
          message: SDKMessage,
        ) {
          const settled = settledTurnByNativeThread.get(nativeThreadId);
          if (settled === undefined) {
            return null;
          }
          // A start goes through here only for a nested subagent; every end
          // takes the idle path, which also keeps what wakes the root.
          if (message.type === "system" && message.subtype === "task_started") {
            return (yield* nestedSubagentStartGoesAtOnce(nativeThreadId, message)) ? settled : null;
          }
          if (message.type === "system" && message.subtype === "task_notification") return null;
          // A tracked call's result only updates its own row, so it never waits.
          // A Workflow acknowledgement attaches handles to the coordinator's row.
          const userResults = claudeToolResultBlocksFromUserMessage(message);
          if (
            message.type === "user" &&
            userResults.length > 0 &&
            userResults.length === message.message.content.length
          ) {
            const recognized = yield* Effect.forEach(userResults, (toolResult) =>
              findToolCall(settled, toolResult.tool_use_id) !== undefined
                ? Effect.succeed(true)
                : resolveSubagentByToolUseId(settled, toolResult.tool_use_id).pipe(
                    Effect.map((subagent) => subagent?.task.workflow !== undefined),
                  ),
            );
            if (recognized.every(Boolean)) return settled;
          }
          // A subagent's task_started still in the wake buffer registers or
          // re-opens it only when a continuation drains it, and only that run
          // stores the work that follows. So that subagent's own frames, and
          // the result of the Agent call that launched it, wait behind it.
          const bufferedStarts = (
            (yield* Ref.get(wakeBuffers)).get(nativeThreadId)?.messages ?? []
          ).flatMap((entry) =>
            entry.type === "system" &&
            entry.subtype === "task_started" &&
            !isClaudeNonSubagentTask(entry)
              ? [entry]
              : [],
          );
          const parentToolUseId = parentToolUseIdFromSdkMessage(message);
          const taskId =
            message.type === "system" && message.subtype === "task_progress"
              ? message.task_id
              : parentToolUseId === null
                ? undefined
                : (yield* Ref.get(sessionSubagentTaskIdsByToolUseId)).get(parentToolUseId);
          const returnedToolUseIds = new Set(
            [...claudeToolResultBlocksFromAssistantMessage(message), ...userResults].map(
              (toolResult) => toolResult.tool_use_id,
            ),
          );
          if (
            bufferedStarts.some(
              (start) =>
                start.task_id === taskId ||
                (start.tool_use_id !== undefined &&
                  (start.tool_use_id === parentToolUseId ||
                    returnedToolUseIds.has(start.tool_use_id))),
            )
          ) {
            return null;
          }
          // A frame whose owner is named later, by progress, waits in the hold
          // used during a turn, keyed by that owner, so its later frames queue
          // behind it there and are released in order.
          if (taskId === undefined) {
            return parentToolUseId === null ? null : settled;
          }
          // Without the launching call's id, any result may be its launch.
          if (
            returnedToolUseIds.size > 0 &&
            bufferedStarts.some((start) => start.tool_use_id === undefined)
          ) {
            return null;
          }
          const subagent = (yield* Ref.get(sessionSubagentsByTaskId)).get(taskId);
          return subagent?.task.status === "running" ? settled : null;
        });

        const projectRootAssistantThinking = Effect.fnUntraced(function* (
          context: ActiveClaudeTurnContext,
          message: SDKAssistantMessage,
          block: SDKAssistantMessage["message"]["content"][number],
        ) {
          if (block.type !== "thinking") {
            const update = context.reasoning.lastThinking;
            context.reasoning.lastThinking = null;
            if (
              block.type === "tool_use" &&
              update !== null &&
              update.messageId === message.message.id &&
              update.followsThinking &&
              claudeWritesUpdatesAsThinking(message.message.model)
            ) {
              // Same item ID, so the update replaces the Thought in place.
              yield* emitAssistantTextArtifacts({
                context,
                nativeItemId: update.itemId,
                text: update.text,
              });
            }
            return;
          }
          const index = context.reasoning.snapshotBlockIndex.get(message.message.id) ?? 0;
          context.reasoning.snapshotBlockIndex.set(message.message.id, index + 1);
          const itemId = `${message.message.id}:thinking:${index}`;
          yield* ensureReasoningBlock(context, itemId);
          const finalText = block.thinking || context.reasoning.blocks.get(itemId)?.text;
          const completedText = yield* reasoningDeltas.complete({
            turnId: context.nativeTurnId,
            itemId,
            ...(finalText ? { finalText } : {}),
            emitEmpty: false,
          });
          const previous = context.reasoning.lastThinking;
          context.reasoning.lastThinking = completedText.trim()
            ? {
                messageId: message.message.id,
                itemId,
                text: completedText,
                followsThinking: previous !== null && previous.messageId === message.message.id,
              }
            : null;
        });

        const projectAssistantToolUse = Effect.fnUntraced(function* (
          context: ActiveClaudeTurnContext,
          message: SDKAssistantMessage,
          toolUse: ClaudeToolUseContentBlock,
        ) {
          const nativeToolInput = claudeNativeToolInputFromUnknown(toolUse.input);
          if (toolUse.name === "Agent") {
            rememberClaudeSubagentLaunch(
              subagentModelCatalog,
              context,
              pendingSubagentLaunchesByToolUseId,
              toolUse.id,
              nativeToolInput,
              parentToolUseIdFromSdkMessage(message),
            );
            return;
          }
          if (
            toolUse.name === "Workflow" &&
            (yield* resolveSubagentByToolUseId(context, toolUse.id))?.task.workflow !== undefined
          )
            return;
          if (toolUse.name === "TodoWrite" && parentToolUseIdFromSdkMessage(message) === null) {
            yield* emitClaudePlanProjection({
              context,
              nativeItemId: toolUse.id,
              kind: "todo_list",
              steps: claudeTodoSteps(nativeToolInput),
            }).pipe(Effect.orDie);
          }
          yield* ensureToolCallStarted({
            context,
            nativeItemId: toolUse.id,
            toolName: toolUse.name,
            toolInput: nativeToolInput,
            parentToolUseId: parentToolUseIdFromSdkMessage(message),
            presentation:
              claudeToolPresentationsFromAssistantMessage(message).get(toolUse.id) ??
              mcpToolPresentation({
                toolName: toolUse.name.replace(/^mcp__claude_ai_/u, "mcp__"),
              }),
          });
          const heldPlan = heldProposedPlansByToolUseId.get(toolUse.id);
          if (heldPlan !== undefined) {
            heldProposedPlansByToolUseId.delete(toolUse.id);
            yield* emitClaudePlanProjection({
              context,
              nativeItemId: toolUse.id,
              kind: "proposed_plan",
              markdown: heldPlan,
            }).pipe(Effect.orDie);
          }
        });

        /** SDK block snapshots and full assistant frames share the same transcript order. */
        const projectAssistantBlocks = Effect.fnUntraced(function* (
          context: ActiveClaudeTurnContext,
          message: SDKAssistantMessage,
        ) {
          const parentToolUseId = parentToolUseIdFromSdkMessage(message);
          const subagent =
            parentToolUseId === null
              ? undefined
              : yield* resolveSubagentByToolUseId(context, parentToolUseId);
          if (parentToolUseId !== null && subagent === undefined) return;
          const projectThinking = !context.reasoning.snapshots.has(message.uuid);
          context.reasoning.snapshots.add(message.uuid);
          let thinkingIndex = 0;
          for (const [index, block] of message.message.content.entries()) {
            if (subagent === undefined && projectThinking)
              yield* projectRootAssistantThinking(context, message, block);
            if (isClaudeToolUseContentBlock(block)) {
              yield* projectAssistantToolUse(context, message, block);
              continue;
            }
            if (block.type === "thinking" && subagent !== undefined) {
              const nativeItemId = `${message.uuid}:thinking:${thinkingIndex++}`;
              if (!block.thinking.trim()) continue;
              const now = yield* DateTime.now;
              yield* emitSubagentThinking({
                nativeItemId,
                threadId: subagent.childThreadId,
                rootNodeId: subagent.childRootNodeId,
                text: block.thinking,
                ordinal: ++subagent.nextChildItemOrdinal,
                now,
              });
              continue;
            }
            if (block.type !== "text" || !block.text.length) continue;
            // The CLI's own words for a refused request; the failure that ends the turn carries it.
            if (subagent === undefined && message.error === "rate_limit") continue;
            // Native cursors stay on the SDK frame; text separated by work needs separate items.
            const nativeItemId =
              message.message.content.length === 1 ? message.uuid : `${message.uuid}:text:${index}`;
            if (subagent === undefined) {
              yield* emitAssistantTextArtifacts({ context, nativeItemId, text: block.text });
              continue;
            }
            const nativeMessageId =
              typeof message.message.id === "string" ? message.message.id : null;
            subagent.lastAssistantText =
              nativeMessageId !== null && nativeMessageId === subagent.lastAssistantMessageId
                ? `${subagent.lastAssistantText ?? ""}\n${block.text}`
                : block.text;
            subagent.lastAssistantMessageId = nativeMessageId;
            yield* emitSubagentConversationMessage({
              nativeItemId,
              threadId: subagent.childThreadId,
              rootNodeId: subagent.childRootNodeId,
              role: "assistant",
              text: block.text,
              ordinal: ++subagent.nextChildItemOrdinal,
              now: yield* DateTime.now,
            });
          }
        });

        const emitContextUsage = (
          context: ActiveClaudeTurnContext,
          tokenUsage: NonNullable<OrchestrationV2ProviderTurn["tokenUsage"]>,
        ) =>
          emitProviderEvent({
            type: "provider_turn.updated",
            driver: CLAUDE_PROVIDER,
            threadId: context.input.threadId,
            providerTurn: {
              id: context.providerTurnId,
              providerThreadId: context.input.providerThread.id,
              nodeId: context.input.rootNodeId,
              runAttemptId: context.input.attemptId,
              nativeTurnRef: {
                driver: CLAUDE_PROVIDER,
                nativeId: context.nativeTurnId,
                strength: "strong",
              },
              ordinal: context.providerTurnOrdinal,
              status: "running",
              startedAt: context.startedAt,
              completedAt: null,
              tokenUsage,
            },
          });

        // Claude Code settles the window once it starts a prompt, and moves it when it
        // compacts or resumes a long conversation, so every measurement reads it again.
        // The model's capacity stands in only when the process cannot answer.
        const readNativeContext = Effect.fnUntraced(function* (
          query: ClaudeAgentSdkQuerySession,
          context: ActiveClaudeTurnContext,
          detail: "summary" | "full",
        ) {
          const reported =
            // A replay can outlive the process that would answer.
            query.readContextUsage === undefined || (yield* Ref.get(queryContext))?.query !== query
              ? undefined
              : yield* query.readContextUsage(detail).pipe(
                  Effect.timeoutOption(detail === "full" ? "30 seconds" : "5 seconds"),
                  Effect.map(Option.getOrUndefined),
                  Effect.catchCause(() =>
                    Effect.logWarning("Could not read native context usage", {
                      threadId: context.input.threadId,
                    }).pipe(Effect.as(undefined)),
                  ),
                );
          return {
            usedTokens:
              reported !== undefined &&
              Number.isFinite(reported.usedTokens) &&
              reported.usedTokens >= 0
                ? Math.ceil(reported.usedTokens)
                : undefined,
            maxTokens:
              reported !== undefined &&
              Number.isFinite(reported.maxTokens) &&
              reported.maxTokens > 0
                ? Math.floor(reported.maxTokens)
                : claudeContextWindow(subagentModelCatalog, context.input.modelSelection),
            overhead: reported?.overhead,
          };
        });

        // A busy process can take seconds to say how full its context is, and a reply must not
        // wait for that. One question at a time runs beside it and answers for the newest usage.
        const measureContext = Effect.fnUntraced(function* (input: {
          readonly query: ClaudeAgentSdkQuerySession;
          readonly context: ActiveClaudeTurnContext;
          readonly report: ClaudeContextReading["report"];
          /** Compacting moves the window, so an answer from before it no longer counts. */
          readonly compacted?: boolean;
          /** Learns how much is in the context when Claude did not say what compacting left. */
          readonly count?: (usedTokens: number) => Effect.Effect<void>;
        }) {
          const { context } = input;
          if (context.contextReading !== undefined && input.compacted !== true) {
            context.contextReading.report = input.report;
            return;
          }
          const reading: ClaudeContextReading = {
            report: input.report,
            reported: yield* Deferred.make<void>(),
          };
          context.contextReading = reading;
          yield* Effect.gen(function* () {
            const measured = yield* readNativeContext(
              input.query,
              context,
              input.count === undefined ? "summary" : "full",
            );
            const isCurrent = () => context.contextReading === reading;
            if (isCurrent() && input.count !== undefined && measured.usedTokens !== undefined)
              yield* input.count(measured.usedTokens);
            let told: ClaudeContextReading["report"] | undefined;
            while (isCurrent() && told !== reading.report) {
              told = reading.report;
              yield* told(measured);
            }
            if (isCurrent()) context.contextReading = undefined;
          }).pipe(
            Effect.ensuring(Deferred.succeed(reading.reported, undefined)),
            Effect.forkIn(sessionScope, { startImmediately: true }),
          );
        });

        const reportModelRequest = Effect.fnUntraced(function* (
          context: ActiveClaudeTurnContext,
          liveQuery: ClaudeLiveQueryContext,
          found: ClaudeModelRequest,
        ) {
          const { parentToolUseId, request } = found;
          const subagent =
            parentToolUseId === null
              ? undefined
              : yield* resolveSubagentByToolUseId(context, parentToolUseId);
          const turnId = subagent?.launchTurnId ?? context.providerTurnId;
          const report: ModelRequestReport = {
            type: "model_request.reported",
            driver: CLAUDE_PROVIDER,
            threadId: subagent?.childThreadId ?? context.input.threadId,
            providerTurnId: turnId,
            rootProviderTurnId: turnId,
            request:
              request.kind === "remainder" &&
              (context.subagentsByTaskId.size > 0 || context.subagentsByToolUseId.size > 0)
                ? { ...request, subagent: true }
                : request,
          };
          liveQuery.modelRequestReports.set(found, report);
          yield* emitProviderEvent(report);
        });

        /** Records what this message told about model requests, in the turn that handles it. */
        const reportModelRequests = Effect.fnUntraced(function* (
          liveQuery: ClaudeLiveQueryContext,
          context: ActiveClaudeTurnContext,
          message: SDKMessage,
        ) {
          const { requests, completed } = liveQuery.modelRequests.take(message);
          for (const found of requests) yield* reportModelRequest(context, liveQuery, found);
          for (const found of completed) {
            const report = liveQuery.modelRequestReports.get(found);
            if (report !== undefined)
              yield* emitProviderEvent({ ...report, request: found.request });
          }
        });

        const handleSdkMessageFrame = Effect.fnUntraced(function* (input: {
          /** The process that wrote the message. A replay can outlive it. */
          readonly process: ClaudeLiveQueryContext;
          readonly message: SDKMessage;
          // A held subagent frame replayed after its owner registered. Its
          // turn-level assistant bookkeeping already ran when it arrived.
          readonly replayed?: boolean;
        }) {
          const { message, process: liveQuery } = input;
          if (message.type === "system" && message.subtype === "task_notification") {
            // This notification closes a transcript entry without starting a wake turn.
            if (message.reason === "unfinished_at_resume") return;
            const subagent = (yield* Ref.get(sessionSubagentsByTaskId)).get(message.task_id);
            const hasCurrentSubagent =
              subagent !== undefined && !liveQuery.subagentsFromEarlierProcesses.has(subagent);
            const hasBufferedStart = (yield* Ref.get(wakeBuffers))
              .get(liveQuery.nativeThreadId)
              ?.messages.some(
                (entry) =>
                  entry.type === "system" &&
                  entry.subtype === "task_started" &&
                  entry.task_id === message.task_id,
              );
            const isOrphanedTask =
              message.status === "stopped" &&
              !hasCurrentSubagent &&
              !hasBufferedStart &&
              !(yield* isKnownOpaqueBackgroundTaskOnNativeThread(
                liveQuery.nativeThreadId,
                message.task_id,
              ));
            liveQuery.orphanedTaskSummaryPending = isOrphanedTask;
            // The process-scoped roster was reset on open. An unowned stopped
            // task cannot be live work; Claude reports its orphaned transcript
            // entry with init and an empty result, without invoking the model.
            if (isOrphanedTask) return;
          }
          if (message.type === "result") {
            const isOrphanedTaskSummary =
              liveQuery.orphanedTaskSummaryPending &&
              isClaudeTaskNotificationOriginResult(message) &&
              message.num_turns === 0;
            liveQuery.orphanedTaskSummaryPending = false;
            if (isOrphanedTaskSummary) return;
          }
          if (isClaudeTurnStartMessage(message) && liveQuery.orphanedTaskSummaryPending) return;
          // Before any routing: a Monitor started during an idle wake turn
          // reports its task before the drain replays the tool call.
          yield* trackClaudeMonitorCalls(message);
          // Before routing too: the wake gate reads it while the root is idle.
          if (
            message.type === "system" &&
            message.subtype === "task_started" &&
            !isClaudeNonSubagentTask(message) &&
            (message.spawn_depth ?? 1) > 1
          ) {
            yield* Ref.update(nestedSubagentTaskIds, (current) =>
              current.has(message.task_id) ? current : new Set(current).add(message.task_id),
            );
          }
          if (message.type === "rate_limit_event") {
            const rateLimitInfo = message.rate_limit_info;
            if (!rateLimitInfo) return;
            const names = adapterOptions.scopedLimitNames
              ? yield* Ref.get(adapterOptions.scopedLimitNames)
              : { overageIncluded: undefined };
            const update = claudeRateLimitEventToUpdate(rateLimitInfo, names);
            const now = yield* DateTime.now;
            if (update && adapterOptions.onUsageLimits) {
              yield* adapterOptions.onUsageLimits({
                ...update,
                checkedAt: DateTime.formatIso(now),
              });
            }
            const context = yield* Ref.get(activeTurn);
            if (context === null) {
              // A rejected window can open the CLI's notification wake,
              // before the continuation turn exists to record it on. Park
              // the frame with the wake output so the drain replays it to
              // the turn; dropping it here loses the reset time the
              // provider just reported.
              yield* bufferWakeMessage({ process: liveQuery, message });
              return;
            }
            const overageAllowed =
              rateLimitInfo.overageStatus === "allowed" ||
              rateLimitInfo.overageStatus === "allowed_warning" ||
              rateLimitInfo.isUsingOverage === true ||
              rateLimitInfo.overageInUse === true;
            const blocked = rateLimitInfo.status === "rejected" && !overageAllowed;
            const limitType = rateLimitInfo.rateLimitType ?? "unknown";
            if (blocked) {
              context.rejectedRateLimitTypes.add(limitType);
              const resetMs = (rateLimitInfo.resetsAt ?? NaN) * 1000;
              context.rateLimitResetTimes.set(
                limitType,
                Number.isFinite(resetMs) && resetMs > 0 && resetMs < 8.64e15
                  ? DateTime.formatIso(DateTime.makeUnsafe(resetMs))
                  : null,
              );
            } else if (
              rateLimitInfo.status === "allowed" ||
              rateLimitInfo.status === "allowed_warning" ||
              overageAllowed
            ) {
              context.rejectedRateLimitTypes.delete(limitType);
              context.rateLimitResetTimes.delete(limitType);
            }
            // Rejected windows can pause the SDK without ending its turn. Overage
            // and warnings keep running; repeats of a window need only one notice.
            const limitKey = `${limitType}:${rateLimitInfo.resetsAt ?? "unknown"}`;
            if (blocked && !context.announcedUsageLimits.has(limitKey)) {
              context.announcedUsageLimits.add(limitKey);
              // Usually the limit ends the turn at once, and its failure says so.
              yield* Effect.gen(function* () {
                yield* Effect.sleep(CLAUDE_USAGE_PAUSE_NOTICE_DELAY);
                const current = yield* Ref.get(activeTurn);
                if (
                  current?.providerTurnId !== context.providerTurnId ||
                  !current.rejectedRateLimitTypes.has(limitType)
                )
                  return;
                yield* emitSystemNotice(
                  current,
                  `usage-limit:${current.providerTurnId}:${limitKey}`,
                  describeClaudeUsageLimit(
                    rateLimitInfo,
                    DateTime.toEpochMillis(yield* DateTime.now),
                    names,
                  ),
                );
              }).pipe(Effect.forkIn(sessionScope));
            }
            return;
          }
          const context =
            (yield* Ref.get(activeTurn)) ??
            (yield* settledTurnForSubagentFrame(liveQuery.nativeThreadId, message));
          if (context === null) {
            if (
              liveQuery.lastTurn === null &&
              message.type === "system" &&
              message.subtype === "informational" &&
              message.level === "warning"
            ) {
              BoundedQueue.pushSdkUnsafe(events, liveQuery.startupWarnings, message);
              return;
            }
            yield* scheduleClaudeWorkflowProgress(message);
            // task_notification must buffer wake evidence while still tracked
            // on the roster; clearing first would drop the wake pin.
            if (message.type === "system" && message.subtype === "task_notification") {
              const ending = yield* subagentEndingWhileIdle(liveQuery.nativeThreadId, message);
              // A nested subagent's end never wakes the root, so one that ends
              // here leaves nothing for a drain.
              if (ending === undefined || !(yield* isNestedSubagentTask(message.task_id))) {
                yield* bufferWakeMessage({ process: liveQuery, message });
              }
              yield* applyBackgroundTaskRosterMessage({
                nativeThreadId: liveQuery.nativeThreadId,
                message,
                activeContext: null,
              });
              if (ending !== undefined) {
                yield* discardBufferedSubagentStarts(
                  liveQuery.nativeThreadId,
                  message.task_id,
                  message,
                );
                yield* updateClaudeSubagentNode({
                  context: ending.settled,
                  taskId: message.task_id,
                  ...(message.tool_use_id === undefined ? {} : { toolUseId: message.tool_use_id }),
                  workflowFrame: message,
                  outcome: message,
                  result: message.summary,
                  status: claudeTaskOutcome(message.status),
                  onlyIfRunningInRun: ending.runId,
                });
              }
            } else {
              yield* applyBackgroundTaskRosterMessage({
                nativeThreadId: liveQuery.nativeThreadId,
                message,
                activeContext: null,
              });
              yield* bufferWakeMessage({ process: liveQuery, message });
            }
            return;
          }
          if (
            message.type === "system" &&
            message.subtype === "informational" &&
            message.level === "warning"
          ) {
            yield* emitSystemNotice(context, message.uuid, message.content.slice(0, 8192));
            return;
          }
          yield* trackClaudeGoal({ nativeThreadId: liveQuery.nativeThreadId, context, message });

          // Subagent narration belongs to its child thread, never the parent log.
          if (message.type === "stream_event" && !message.parent_tool_use_id) {
            yield* reportModelRequests(liveQuery, context, message);
            const event = message.event;
            const reasoning = context.reasoning;
            if (event.type === "message_start") {
              reasoning.messageId = event.message.id;
              reasoning.streamBlocks.clear();
            } else if (
              event.type === "content_block_start" &&
              event.content_block.type === "thinking" &&
              reasoning.messageId !== null
            ) {
              const index = reasoning.nextBlockIndex.get(reasoning.messageId) ?? 0;
              reasoning.nextBlockIndex.set(reasoning.messageId, index + 1);
              const itemId = `${reasoning.messageId}:thinking:${index}`;
              reasoning.streamBlocks.set(event.index, itemId);
              yield* ensureReasoningBlock(context, itemId);
              yield* reasoningDeltas.append({
                turnId: context.nativeTurnId,
                itemId,
                delta: event.content_block.thinking,
              });
            } else if (
              event.type === "content_block_delta" &&
              event.delta.type === "thinking_delta"
            ) {
              const itemId = reasoning.streamBlocks.get(event.index);
              if (itemId !== undefined) {
                yield* reasoningDeltas.append({
                  turnId: context.nativeTurnId,
                  itemId,
                  delta: event.delta.thinking,
                });
              }
            } else if (event.type === "content_block_stop") {
              const itemId = reasoning.streamBlocks.get(event.index);
              if (itemId !== undefined) {
                yield* reasoningDeltas.complete({
                  turnId: context.nativeTurnId,
                  itemId,
                  emitEmpty: false,
                });
                reasoning.streamBlocks.delete(event.index);
              }
            }
            return;
          }

          if (message.type === "assistant" && input.replayed !== true) {
            context.nativeMessageCursor = message.uuid;
            if (message.parent_tool_use_id === null) {
              context.latestAssistantRateLimited = message.error === "rate_limit";
              context.billingLimited = message.error === "billing_error";
              if (message.error === "authentication_failed") {
                context.authenticationFailureMessage = claudeSignedOutMessage({
                  configDir: instanceConfigDirectory,
                  cwd: path.resolve(context.input.runtimePolicy.cwd ?? "."),
                });
              }
            }
          }

          if (message.type === "system" && message.subtype === "compact_boundary") {
            const now = yield* DateTime.now;
            const nativeItemId = message.uuid;
            const postTokens = message.compact_metadata.post_tokens;
            const reportedPostTokens =
              typeof postTokens === "number" && Number.isFinite(postTokens) && postTokens > 0
                ? Math.round(postTokens)
                : undefined;
            const ordinal = yield* resolveItemOrdinal(context, nativeItemId);
            const emitCompaction = (afterTokenCount: number | undefined) =>
              emitProviderEvent({
                type: "turn_item.updated",
                driver: CLAUDE_PROVIDER,
                turnItem: {
                  id: idAllocator.derive.turnItemFromProviderItem({
                    driver: CLAUDE_PROVIDER,
                    nativeItemId,
                  }),
                  threadId: context.input.threadId,
                  runId: context.input.runId,
                  nodeId: context.input.rootNodeId,
                  providerThreadId: context.input.providerThread.id,
                  providerTurnId: context.providerTurnId,
                  nativeItemRef: {
                    driver: CLAUDE_PROVIDER,
                    nativeId: nativeItemId,
                    strength: "strong",
                  },
                  parentItemId: null,
                  ordinal,
                  type: "compaction",
                  driver: CLAUDE_PROVIDER,
                  status: "completed",
                  title: "Context compacted",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  ...(message.compact_metadata.pre_tokens === undefined
                    ? {}
                    : { beforeTokenCount: message.compact_metadata.pre_tokens }),
                  ...(afterTokenCount === undefined ? {} : { afterTokenCount }),
                },
              });
            yield* emitCompaction(reportedPostTokens);
            yield* measureContext({
              query: liveQuery.query,
              context,
              compacted: true,
              ...(reportedPostTokens === undefined ? { count: emitCompaction } : {}),
              report: (measured) => {
                const usedTokens = reportedPostTokens ?? measured.usedTokens;
                return usedTokens === undefined
                  ? Effect.void
                  : emitContextUsage(context, {
                      usedTokens,
                      maxTokens: measured.maxTokens,
                      ...(measured.overhead === undefined ? {} : { overhead: measured.overhead }),
                      updatedAt: DateTime.formatIso(now),
                    });
              },
            });
            return;
          }

          if (message.type === "system" && message.subtype === "model_refusal_fallback") {
            if (message.scope !== "local") {
              context.announcedFallbackModels.add(
                claudeResponseModel(subagentModelCatalog, message.fallback_model),
              );
            }
            const now = yield* DateTime.now;
            const nativeItemId = message.uuid;
            yield* emitProviderEvent({
              type: "turn_item.updated",
              driver: CLAUDE_PROVIDER,
              turnItem: {
                id: idAllocator.derive.turnItemFromProviderItem({
                  driver: CLAUDE_PROVIDER,
                  nativeItemId,
                }),
                threadId: context.input.threadId,
                runId: context.input.runId,
                nodeId: context.input.rootNodeId,
                providerThreadId: context.input.providerThread.id,
                providerTurnId: context.providerTurnId,
                nativeItemRef: {
                  driver: CLAUDE_PROVIDER,
                  nativeId: nativeItemId,
                  strength: "strong",
                },
                parentItemId: null,
                ordinal: yield* resolveItemOrdinal(context, nativeItemId),
                type: "system_notice",
                status: "completed",
                title: message.content,
                message: message.content,
                ...(message.scope !== "local"
                  ? { modelChange: { from: message.original_model, to: message.fallback_model } }
                  : {}),
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            });
            return;
          }

          if (message.type === "system" && message.subtype === "api_retry") {
            const updatedAt = yield* DateTime.now;
            const previous = (yield* Ref.get(providerRetries)).get(context.providerTurnId);
            const retry: OrchestrationV2ProviderRetry = {
              attempt: Math.max(1, Math.trunc(message.attempt)),
              maxAttempts: Math.max(1, Math.trunc(message.max_retries)),
              retryDelayMs: Math.max(0, Math.trunc(message.retry_delay_ms)),
            };
            const failure = providerFailureFromApiRetry(message);
            if (message.error === "billing_error") context.billingLimited = true;
            const itemOrdinal =
              previous?.itemOrdinal ??
              (yield* resolveItemOrdinal(context, `terminal-failure:${context.providerTurnId}`));
            const state: ActiveClaudeProviderRetry = {
              retry,
              failure,
              startedAt: previous?.startedAt ?? updatedAt,
              itemOrdinal,
            };
            yield* Ref.update(providerRetries, (current) => {
              const updated = new Map(current);
              updated.set(context.providerTurnId, state);
              return updated;
            });
            yield* emitProviderEvent({
              type: "turn_item.updated",
              driver: CLAUDE_PROVIDER,
              turnItem: makeProviderRetryTurnItem({
                driver: CLAUDE_PROVIDER,
                threadId: context.input.threadId,
                runId: context.input.runId,
                nodeId: context.input.rootNodeId,
                providerThreadId: context.input.providerThread.id,
                providerTurnId: context.providerTurnId,
                itemOrdinal,
                failure,
                retry,
                status: "running",
                startedAt: state.startedAt,
                updatedAt,
              }),
            });
            return;
          }

          if (message.type === "assistant" && input.replayed !== true) {
            const now = yield* DateTime.now;
            if (message.error !== "rate_limit") yield* completeProviderRetry(context, now);
            // `<synthetic>` frames (usage limits, sign-in errors, /goal status)
            // are generated by the CLI and report zero usage, not the context.
            if (
              message.parent_tool_use_id === null &&
              message.message.usage !== undefined &&
              message.message.model !== "<synthetic>"
            ) {
              const { usage } = message.message;
              yield* measureContext({
                query: liveQuery.query,
                context,
                report: ({ maxTokens, overhead }) =>
                  emitContextUsage(context, {
                    ...claudeProviderTurnTokenUsage(usage, maxTokens, DateTime.formatIso(now)),
                    ...(overhead === undefined ? {} : { overhead }),
                  }),
              });
            }
            const parentToolUseId = message.parent_tool_use_id;
            const snapshotModel =
              typeof message.message.model === "string" ? message.message.model.trim() : "";
            if (parentToolUseId === null && snapshotModel && snapshotModel !== "<synthetic>") {
              const model = claudeResponseModel(subagentModelCatalog, snapshotModel);
              if (context.requestedModel !== "default" && model !== context.requestedModel)
                context.otherResponseModels.add(model);
            }
            const model =
              snapshotModel.length === 0
                ? undefined
                : canonicalClaudeSubagentModel(subagentModelCatalog, snapshotModel);
            if (parentToolUseId !== null && model !== undefined) {
              const subagent = yield* resolveSubagentByToolUseId(context, parentToolUseId);
              if (subagent === undefined) {
                rememberPendingClaudeSubagentLaunch(
                  pendingSubagentLaunchesByToolUseId,
                  parentToolUseId,
                  { model },
                );
              } else if (subagent.task.status === "running" && subagent.task.model !== model) {
                yield* updateClaudeSubagentNode({
                  context,
                  taskId: subagent.task.nativeTaskRef?.nativeId ?? String(subagent.task.id),
                  toolUseId: parentToolUseId,
                  model,
                  status: subagent.task.status,
                });
              }
            }
          }

          const frameParentToolUseId = parentToolUseIdFromSdkMessage(message);
          if (
            frameParentToolUseId !== null &&
            (yield* resolveSubagentByToolUseId(context, frameParentToolUseId)) === undefined
          ) {
            // Owner not registered yet: hold the frame rather than letting its
            // text and tools fall back to the parent thread.
            const droppedToolUseId = yield* Ref.modify(
              pendingSubagentFramesByToolUseId,
              (current) => {
                const frames = current.get(frameParentToolUseId) ?? [];
                if (frames.length >= PENDING_CLAUDE_SUBAGENT_FRAME_CAP) {
                  return [frameParentToolUseId, current] as const;
                }
                const next = new Map(current).set(frameParentToolUseId, [...frames, message]);
                const oldest = next.keys().next();
                if (next.size > PENDING_CLAUDE_SUBAGENT_CAP && !oldest.done) {
                  next.delete(oldest.value);
                  return [oldest.value, next] as const;
                }
                return [null, next] as const;
              },
            );
            if (droppedToolUseId !== null) {
              yield* Effect.logWarning("orchestration-v2.claude-subagent-frames-dropped", {
                providerTurnId: context.providerTurnId,
                parentToolUseId: droppedToolUseId,
              });
            }
            return;
          }
          yield* reportModelRequests(liveQuery, context, message);

          if (isClaudeBackgroundTasksChangedMessage(message)) {
            yield* applyBackgroundTaskRosterMessage({
              nativeThreadId: liveQuery.nativeThreadId,
              message,
              activeContext: context,
            });
            return;
          }

          if (message.type === "system" && message.subtype === "task_started") {
            if (isClaudeNonSubagentTask(message)) {
              context.ignoredTaskIds.add(message.task_id);
              yield* applyBackgroundTaskRosterMessage({
                nativeThreadId: liveQuery.nativeThreadId,
                message,
                activeContext: context,
              });
            } else {
              const launch =
                message.tool_use_id === undefined
                  ? undefined
                  : pendingSubagentLaunchesByToolUseId.get(message.tool_use_id);
              if (message.tool_use_id !== undefined) {
                pendingSubagentLaunchesByToolUseId.delete(message.tool_use_id);
              }
              const owner =
                launch?.ownerToolUseId === undefined
                  ? undefined
                  : yield* resolveSubagentByToolUseId(context, launch.ownerToolUseId);
              // With no model of its own, a nested subagent runs on its
              // owner's (the SDK's default for a subagent's Agent call).
              const model = launch?.model ?? owner?.task.model ?? undefined;
              // A nested subagent's end goes to its owner, so it never wakes the root.
              if (
                message.is_backgrounded === true &&
                !(yield* isNestedSubagentTask(message.task_id))
              ) {
                yield* Ref.update(backgroundedSubagentTaskIds, (current) =>
                  new Set(current).add(message.task_id),
                );
              }
              const isWorkflow =
                claudeTaskTypeFromSdkMessage(message) === CLAUDE_WORKFLOW_TASK_TYPE;
              if (isWorkflow && message.tool_use_id !== undefined) {
                const workflowCall = findToolCall(context, message.tool_use_id);
                if (workflowCall?.toolName === "Workflow")
                  toolCallsFor(context, workflowCall).delete(message.tool_use_id);
              }
              yield* recoverResumedClaudeSubagent({
                context,
                nativeThreadId: liveQuery.nativeThreadId,
                taskId: message.task_id,
                toolUseId: message.tool_use_id,
                title: message.description,
              });
              const workflowRunHandles =
                message.tool_use_id === undefined
                  ? undefined
                  : context.workflowLaunchHandles.get(message.tool_use_id);
              if (message.tool_use_id !== undefined)
                context.workflowLaunchHandles.delete(message.tool_use_id);
              // The SDK name is the fallback when the script doesn't declare meta.name.
              const workflowName = isWorkflow ? text(field(message, "workflow_name")) : undefined;

              yield* updateClaudeSubagentNode({
                context,
                taskId: message.task_id,
                ...(message.tool_use_id === undefined ? {} : { toolUseId: message.tool_use_id }),
                ...(message.prompt === undefined ? {} : { prompt: message.prompt }),
                ...(model === undefined ? {} : { model }),
                ...(launch?.effort === undefined ? {} : { effort: launch.effort }),
                ...(owner === undefined ? {} : { owner }),
                ...(isWorkflow
                  ? {
                      workflowFrame: message,
                      ...(workflowRunHandles === undefined ? {} : { workflowRunHandles }),
                      ...(workflowName === undefined ? {} : { workflowName }),
                    }
                  : {}),

                title: message.description,
                status: "running",
                reopen: true,
              });
              // A resume supersedes earlier buffered starts and outcomes for this task.
              // Replaying a start preserves the completion buffered after it.
              yield* Ref.update(wakeBuffers, (current) => {
                const entry = current.get(liveQuery.nativeThreadId);
                if (entry === undefined) return current;
                const replayIndex = entry.messages.indexOf(message);
                const messages = entry.messages.filter(
                  (buffered, index) =>
                    !(
                      (replayIndex === -1 || index < replayIndex) &&
                      buffered.type === "system" &&
                      (buffered.subtype === "task_started" ||
                        buffered.subtype === "task_notification") &&
                      buffered.task_id === message.task_id
                    ),
                );
                return messages.length === entry.messages.length
                  ? current
                  : new Map(current).set(liveQuery.nativeThreadId, { ...entry, messages });
              });
            }
          }

          if (message.type === "system" && message.subtype === "task_progress") {
            const progress = message.description.trim();
            const isBackgroundTask = yield* hasPendingBackgroundTaskOnNativeThread(
              liveQuery.nativeThreadId,
              message.task_id,
            );
            const scheduled = yield* scheduleClaudeWorkflowProgress(message);
            if (
              !scheduled &&
              (hasClaudeWorkflowSnapshot(message) || progress.length > 0) &&
              !context.ignoredTaskIds.has(message.task_id) &&
              !isBackgroundTask
            ) {
              yield* updateClaudeSubagentNode({
                context,
                taskId: message.task_id,
                ...(message.tool_use_id === undefined ? {} : { toolUseId: message.tool_use_id }),
                ...(progress.length === 0 ? {} : { progress }),
                workflowFrame: message,
                status: "running",
              });
            }
          }

          if (message.type === "system" && message.subtype === "task_notification") {
            const isRegistered = (yield* Ref.get(sessionSubagentsByTaskId)).has(message.task_id);
            const applied = appliedSubagentOutcomes.has(message);
            if (!isRegistered) {
              // A subagent whose start still waits in the wake buffer has no
              // node to end yet: its end waits behind that start, or the drain
              // would register the subagent and leave it running.
              yield* Ref.update(wakeBuffers, (current) => {
                const entry = current.get(liveQuery.nativeThreadId);
                if (
                  entry === undefined ||
                  entry.messages.includes(message) ||
                  !entry.messages.some(
                    (buffered) =>
                      buffered.type === "system" &&
                      buffered.subtype === "task_started" &&
                      buffered.task_id === message.task_id,
                  )
                ) {
                  return current;
                }
                return new Map(current).set(liveQuery.nativeThreadId, {
                  ...entry,
                  messages: [...entry.messages, message],
                });
              });
            } else if (!applied) {
              yield* discardBufferedSubagentStarts(
                liveQuery.nativeThreadId,
                message.task_id,
                message,
              );
            }
            // A wake-replay turn has empty ignoredTaskIds, so opaque-task
            // tracking (live roster, wake eligibility, or the short-lived
            // post-buffer replay tombstone) classifies local_bash before any
            // subagent handling.
            const wasBackgroundTask = yield* isKnownOpaqueBackgroundTaskOnNativeThread(
              liveQuery.nativeThreadId,
              message.task_id,
            );
            // Backgrounded work that ends during a user turn wakes the root after
            // it. Drained wake frames replay here too; they were recorded idle.
            if (!ProviderAdapter.attachesToAgentWake(context.input)) {
              if (wasBackgroundTask) {
                yield* recordWakeReport(
                  liveQuery.nativeThreadId,
                  message.task_id,
                  yield* opaqueTaskWakeReport(liveQuery.nativeThreadId, message),
                );
              } else if ((yield* Ref.get(backgroundedSubagentTaskIds)).has(message.task_id)) {
                const registered = (yield* Ref.get(sessionSubagentsByTaskId)).get(message.task_id);
                yield* recordWakeReport(
                  liveQuery.nativeThreadId,
                  message.task_id,
                  subagentTaskWakeReport(message, registered),
                );
              }
            }
            // A resume starts the subagent again and says again whether it is backgrounded.
            yield* Ref.update(backgroundedSubagentTaskIds, (current) => {
              if (!current.has(message.task_id)) return current;
              const updated = new Set(current);
              updated.delete(message.task_id);
              return updated;
            });
            yield* applyBackgroundTaskRosterMessage({
              nativeThreadId: liveQuery.nativeThreadId,
              message,
              activeContext: context,
            });
            if (!wasBackgroundTask && !applied && !context.ignoredTaskIds.has(message.task_id)) {
              yield* updateClaudeSubagentNode({
                context,
                taskId: message.task_id,
                ...(message.tool_use_id === undefined ? {} : { toolUseId: message.tool_use_id }),
                // Terminal usage totals arrive here, after the last snapshot.
                workflowFrame: message,
                outcome: message,
                result: message.summary,
                status: claudeTaskOutcome(message.status),
              });
            }
            // Replay tombstone only needs to outlive buffering until this
            // drained/live classification runs; drop it so it cannot leak.
            if (wasBackgroundTask) {
              yield* clearOpaqueBackgroundTaskReplayTombstone(
                liveQuery.nativeThreadId,
                message.task_id,
              );
            }
          }

          if (message.type === "assistant") {
            yield* projectAssistantBlocks(context, message);
          }

          for (const { toolResult, output } of claudeToolResultEntriesFromMessage(message)) {
            const subagent = yield* resolveSubagentByToolUseId(context, toolResult.tool_use_id);
            const value = claudeNativeToolOutputValue(output);
            const runHandles = parseClaudeWorkflowRunHandles(value);
            if (subagent?.task.workflow !== undefined) {
              const toolCall = findToolCall(context, toolResult.tool_use_id);
              if (toolCall?.toolName === "Workflow")
                toolCallsFor(context, toolCall).delete(toolResult.tool_use_id);
              // The launch acknowledgement is the only source of the filesystem handles.
              // Lifecycle belongs to task_notification, even when the reply has no handles.
              if (runHandles !== undefined) {
                yield* updateClaudeSubagentNode({
                  context,
                  taskId: subagent.task.nativeTaskRef?.nativeId ?? String(subagent.task.id),
                  toolUseId: toolResult.tool_use_id,
                  workflowRunHandles: runHandles,
                  status: "running",
                });
              }
              continue;
            }
            if (
              !isClaudeToolResultError(toolResult) &&
              text(field(value, "taskType")) === CLAUDE_WORKFLOW_TASK_TYPE
            ) {
              // The acknowledgement may precede task_started. Keep its handles
              // for registration and omit its tool item in either delivery order.
              const toolCall = findToolCall(context, toolResult.tool_use_id);
              if (toolCall?.toolName === "Workflow")
                toolCallsFor(context, toolCall).delete(toolResult.tool_use_id);
              if (runHandles !== undefined)
                context.workflowLaunchHandles.set(toolResult.tool_use_id, runHandles);
              continue;
            }
            // A resume task_started reuses the resuming tool call's
            // tool_use_id (e.g. SendMessage), whose tool_result only
            // acknowledges delivery. Only the Agent launch's tool_result may
            // terminalize the subagent, and Agent tool_uses never enter
            // toolCalls (they project as subagent rows instead).
            if (
              subagent !== undefined &&
              findToolCall(context, toolResult.tool_use_id) === undefined
            ) {
              // A background Agent launch resolves its tool_use immediately
              // with an async-launch ACK while the task keeps running; only
              // the eventual task_notification terminalizes the subagent.
              if (
                !isClaudeToolResultError(toolResult) &&
                (runHandles !== undefined || isClaudeSubagentAsyncLaunchAck(output))
              ) {
                continue;
              }
              const result = claudeSubagentResultText(output);
              yield* updateClaudeSubagentNode({
                context,
                taskId: subagent.task.nativeTaskRef?.nativeId ?? String(subagent.task.id),
                toolUseId: toolResult.tool_use_id,
                ...(result.length === 0 ? {} : { result }),
                status: isClaudeToolResultError(toolResult) ? "failed" : "completed",
              });
              continue;
            }
            const parentToolUseId = parentToolUseIdFromSdkMessage(message);
            const toolCall =
              findToolCall(context, toolResult.tool_use_id) ??
              (yield* ensureToolCallStarted({
                context,
                nativeItemId: toolResult.tool_use_id,
                toolName: toolNameFromClaudeToolResult(toolResult),
                toolInput: EMPTY_CLAUDE_NATIVE_TOOL_INPUT,
                parentToolUseId,
              }));
            const completedAt = yield* DateTime.now;
            const toolNonExecutionKind = claudeToolNonExecutionKind(
              message,
              toolResult.tool_use_id,
            );
            const artifacts = buildToolCallArtifacts({
              context,
              nativeItemId: toolCall.nativeItemId,
              toolName: toolCall.toolName,
              classification: toolCall.classification,
              toolInput: toolCall.input,
              threadId: toolCall.threadId,
              runId: toolCall.runId,
              rootNodeId: toolCall.rootNodeId,
              parentNodeId: toolCall.parentNodeId,
              ordinal: toolCall.ordinal,
              output,
              status:
                toolNonExecutionKind === "cancelled"
                  ? "cancelled"
                  : isClaudeToolResultError(toolResult)
                    ? "failed"
                    : "completed",
              ...(toolNonExecutionKind === undefined ? {} : { toolNonExecutionKind }),
              startedAt: toolCall.startedAt,
              updatedAt: completedAt,
              presentation: toolCall.presentation,
            });
            yield* emitToolCallArtifacts(artifacts);
            toolCallsFor(context, toolCall).delete(toolCall.nativeItemId);
            // A subagent's task tools must not replace the parent's list.
            if (parentToolUseId === null && !isClaudeToolResultError(toolResult)) {
              const taskLists = yield* Ref.get(taskListsByNativeThread);
              const taskList = applyClaudeTaskTool(
                taskLists.get(liveQuery.nativeThreadId) ?? new Map(),
                toolCall.toolName,
                claudeNativeToolInputValue(toolCall.input),
                claudeNativeToolOutputValue(output),
              );
              if (taskList !== undefined) {
                yield* Ref.set(
                  taskListsByNativeThread,
                  new Map(taskLists).set(liveQuery.nativeThreadId, taskList),
                );
                // One list per turn, updated in place; a later turn supersedes it.
                yield* emitClaudePlanProjection({
                  context,
                  nativeItemId: `claude-tasks:${context.providerTurnId}`,
                  kind: "todo_list",
                  steps: claudeTaskSteps(taskList),
                }).pipe(Effect.orDie);
              }
            }
          }

          if (message.type === "assistant") return;

          // A zero-turn task-notification-origin result is almost always
          // lifecycle debris, so it must not finalize a normal turn or supply
          // fallback assistant text. Provider continuation turns still consume
          // it when draining buffered wake messages.
          //
          // "Almost always" is the honest word: num_turns is a workload count,
          // not a causal link to the prompt this turn is waiting on. A genuine
          // wake that fails before any model turn also reports zero, and is
          // dropped here, so that turn hangs until query exit. Narrowing the
          // drop to zero-turn results only shrinks a pre-existing drop; closing
          // the residue needs a correlation id on the result, which the wire
          // does not carry today.
          if (
            isClaudeTaskNotificationOriginResult(message) &&
            !ProviderAdapter.attachesToAgentWake(context.input) &&
            message.num_turns === 0
          ) {
            // Routine lifecycle noise, so debug rather than warning: interrupt
            // recovery produces this every time.
            yield* Effect.logDebug("orchestration-v2.claude-task-notification-result-dropped", {
              providerTurnId: context.providerTurnId,
              num_turns: message.num_turns,
              stop_reason: message.stop_reason,
              terminal_reason: message.terminal_reason,
              uuid: message.uuid,
              session_id: message.session_id,
              createdBy: context.input.message.createdBy,
              creationSource: context.input.message.creationSource,
            });
            return;
          }

          // The converse of the drop above, and the case actually worth
          // watching: a positive-turn task-notification result settling a turn
          // Nodex did not mark as a continuation. That is the hang fix working,
          // but it is also the shape a stale result would take if one ever
          // carried model turns, which nothing on the wire lets us rule out.
          if (
            isClaudeTaskNotificationOriginResult(message) &&
            !ProviderAdapter.attachesToAgentWake(context.input)
          ) {
            // This user turn ran the wake itself, so no offer will name its work.
            yield* clearWakeReports(liveQuery.nativeThreadId);
            yield* Effect.logInfo("orchestration-v2.claude-task-notification-result-accepted", {
              providerTurnId: context.providerTurnId,
              num_turns: message.num_turns,
              stop_reason: message.stop_reason,
              terminal_reason: message.terminal_reason,
              uuid: message.uuid,
              session_id: message.session_id,
              createdBy: context.input.message.createdBy,
              creationSource: context.input.message.creationSource,
            });
          }

          // Failed result text belongs on the terminal-failure item, including
          // structured failures whose SDK result still has is_error=false.
          const resultText =
            message.type === "result" &&
            ((message.subtype === "success" && message.is_error) ||
              terminalStatusFromResult(message) === "failed")
              ? null
              : resultTextFromSdkMessage(message);
          if (
            context.assistant.emittedNativeItemIds.size === 0 &&
            context.assistant.fallbackText.length === 0 &&
            resultText !== null &&
            resultText.text.length > 0
          ) {
            context.assistant.fallbackText = resultText.text;
            context.assistant.fallbackNativeItemId = resultText.nativeItemId;
          }

          if (message.type === "result") {
            const completedAt = yield* DateTime.now;
            const interrupted = (yield* Ref.get(interruptedTurns)).has(context.providerTurnId);
            const wasSteered = (yield* Ref.get(steeredTurns)).has(context.providerTurnId);
            if (!interrupted && wasSteered && isClaudeActiveSteeringAbortResult(message)) {
              return;
            }
            yield* Ref.update(steeredTurns, (current) => {
              const next = new Set(current);
              next.delete(context.providerTurnId);
              return next;
            });
            const usageLimited =
              context.authenticationFailureMessage === undefined &&
              (context.rejectedRateLimitTypes.size > 0 ||
                context.latestAssistantRateLimited ||
                context.billingLimited) &&
              (message.subtype !== "success" ||
                message.api_error_status == null ||
                message.api_error_status === 429) &&
              (message.terminal_reason == null ||
                message.terminal_reason === "api_error" ||
                message.terminal_reason === "blocking_limit");
            const resetTimes = Array.from(context.rateLimitResetTimes.values());
            const resetAt =
              resetTimes.length > 0 && resetTimes.every((time) => time !== null)
                ? resetTimes.reduce((latest, time) => (time! > latest ? time! : latest), "")
                : null;
            const failureHint =
              context.authenticationFailureMessage ??
              (usageLimited
                ? claudeUsageLimitFailureMessage(resetAt, DateTime.toEpochMillis(completedAt))
                : undefined);
            const resultFailure = interrupted
              ? null
              : providerFailureFromResult(message, completedAt, failureHint, usageLimited);
            const terminalFailure =
              resultFailure?.class === "usage_limit"
                ? { ...resultFailure, resetAt: resetAt ?? resultFailure.resetAt ?? null }
                : resultFailure;
            yield* finalizeActiveTurn({
              context,
              status: interrupted ? "interrupted" : terminalStatusFromResult(message, failureHint),
              completedAt,
              result: message,
              ...(terminalFailure === null ? {} : { failure: terminalFailure }),
            });
          }
        });

        // Held subagent frames whose owner this lifecycle frame resolves. The
        // frame's (task_id, tool_use_id) pair is authoritative, so it also
        // fills the tool-use index when task_started lacked a tool_use_id.
        const takeReleasableSubagentFrames = Effect.fnUntraced(function* (message: SDKMessage) {
          if (
            message.type !== "system" ||
            (message.subtype !== "task_started" &&
              message.subtype !== "task_progress" &&
              message.subtype !== "task_notification") ||
            message.tool_use_id === undefined ||
            !(yield* Ref.get(sessionSubagentsByTaskId)).has(message.task_id)
          ) {
            return [];
          }
          const toolUseId = message.tool_use_id;
          const taskId = message.task_id;
          yield* Ref.update(sessionSubagentTaskIdsByToolUseId, (current) =>
            current.get(toolUseId) === taskId ? current : new Map(current).set(toolUseId, taskId),
          );
          return yield* Ref.modify(pendingSubagentFramesByToolUseId, (current) => {
            const frames = current.get(toolUseId);
            if (frames === undefined) {
              return [[] as ReadonlyArray<SDKMessage>, current] as const;
            }
            const next = new Map(current);
            next.delete(toolUseId);
            return [frames, next] as const;
          });
        });

        const handleRoutedSdkMessage = Effect.fnUntraced(function* (input: {
          readonly process: ClaudeLiveQueryContext;
          readonly message: SDKMessage;
        }) {
          // Progress or a notification can be the first frame naming a known
          // subagent's tool_use_id; its held frames must precede the result.
          if (input.message.type !== "system" || input.message.subtype !== "task_started") {
            for (const message of yield* takeReleasableSubagentFrames(input.message)) {
              yield* handleSdkMessageFrame({ process: input.process, message, replayed: true });
            }
          }
          yield* handleSdkMessageFrame(input);
          // task_started registers its subagent while being handled.
          for (const message of yield* takeReleasableSubagentFrames(input.message)) {
            yield* handleSdkMessageFrame({ process: input.process, message, replayed: true });
          }
        });

        // Root tool_use ids among a turn's held frames.
        const heldToolUseIds = (context: ActiveClaudeTurnContext): ReadonlySet<string> =>
          new Set(
            context.heldRootFrames.flatMap((frame) =>
              parentToolUseIdFromSdkMessage(frame) === null
                ? claudeToolUseBlocksFromAssistantMessage(frame).map((toolUse) => toolUse.id)
                : [],
            ),
          );

        // Gives held root output to the pending prompt turn.
        const releaseHeldRootFrames = Effect.fnUntraced(function* (
          context: ActiveClaudeTurnContext,
        ) {
          context.promptEcho = "confirmed";
          const liveQuery = yield* Ref.get(queryContext);
          const held = context.heldRootFrames.splice(0);
          if (liveQuery === null) {
            return;
          }
          for (const message of held) {
            yield* handleRoutedSdkMessage({ process: liveQuery, message });
          }
        });

        const recordBoundarySteerReceipts = Effect.fnUntraced(function* (
          liveQuery: ClaudeLiveQueryContext,
          message: SDKMessage,
        ) {
          const lifecycle = claudePromptLifecycle(message);
          const echoed = claudeEchoedPromptUuids(message);
          for (const [uuid, steer] of liveQuery.boundarySteers) {
            const queued = lifecycle?.uuid === uuid && lifecycle.state === "queued";
            const completed = lifecycle?.uuid === uuid && lifecycle.state === "completed";
            const pickedUp =
              (lifecycle?.uuid === uuid && lifecycle.state === "started") ||
              completed ||
              echoed.includes(uuid) ||
              (message.type === "user" &&
                "isReplay" in message &&
                message.isReplay === true &&
                message.uuid === uuid);
            if (!queued && !pickedUp) continue;
            if (!(yield* Deferred.isDone(steer.accepted))) {
              yield* emitProviderEvent({
                type: "message.delivery.updated",
                driver: CLAUDE_PROVIDER,
                threadId: steer.input.threadId,
                messageId: steer.input.message.messageId,
                delivery: "accepted",
                nativeItemRef: { driver: CLAUDE_PROVIDER, nativeId: uuid, strength: "strong" },
              });
              yield* Deferred.succeed(steer.accepted, undefined);
            }
            if (pickedUp && !steer.pickedUp) {
              steer.pickedUp = true;
              yield* Effect.logDebug("orchestration-v2.claude-boundary-steer-picked-up", {
                messageId: steer.input.message.messageId,
                promptUuid: uuid,
              });
            }
            // Claude no longer holds it once a result names it or its lifecycle
            // completes. A result never names a notice folded into a running turn,
            // since Claude does not echo synthetic messages it folds in.
            if (completed || (message.type === "result" && echoed.includes(uuid)))
              liveQuery.boundarySteers.delete(uuid);
          }
        });

        // A prompt offered while Claude has a turn of its own queued (a
        // background task or subagent finished, a peer message arrived, a
        // resume reports work the previous process left) is answered only
        // after that turn runs, and the two look alike until each turn's
        // result. Claude echoes the prompt's uuid on the turn that answers
        // it, so a result for another turn (see isClaudeResultForOtherTurn)
        // never settles this one. On a CLI that echoes on the turn's first
        // frame, root output that arrives before the echo is held: the echo
        // releases it to this turn, and another turn's result sends it to the
        // wake buffer and so to a continuation run. The echo lands on the
        // turn's first frame, so the prompt's own turn streams without delay.
        // A CLI that echoes only on the result (or not at all) is never held,
        // exactly as before this gate.
        const handleSdkMessage = Effect.fnUntraced(function* (input: {
          readonly process: ClaudeLiveQueryContext;
          readonly message: SDKMessage;
        }) {
          const { message, process: liveQuery } = input;
          const context = yield* Ref.get(activeTurn);
          yield* recordBoundarySteerReceipts(liveQuery, message);
          if (context?.promptUuid === null && isClaudeRootTurnFrame(message)) {
            context.nativeWakeStarted = true;
          }
          // A merged notice never replaces the prompt owner. If its UUID appears
          // only after that prompt's result, the normal idle/prompt-echo gate routes
          // the CLI's already-started turn to a wake continuation, without resending.
          if (
            context === null ||
            context.promptUuid === null ||
            context.promptEcho === "confirmed"
          ) {
            yield* handleRoutedSdkMessage(input);
            return;
          }
          if (claudeEchoedPromptUuids(message).includes(context.promptUuid)) {
            if (
              liveQuery.promptEchoMode === "unknown" ||
              liveQuery.promptEchoMode === "acknowledged"
            ) {
              liveQuery.promptEchoMode =
                message.type !== "result" && context.gatedFramesBeforeEcho === 0
                  ? "early"
                  : "result_only";
            }
            yield* releaseHeldRootFrames(context);
            yield* handleRoutedSdkMessage(input);
            return;
          }
          const lifecycle = claudePromptLifecycle(message);
          if (lifecycle?.uuid === context.promptUuid) {
            if (liveQuery.promptEchoMode === "unknown") {
              liveQuery.promptEchoMode = "acknowledged";
            }
            if (lifecycle.state === "started") {
              context.promptStarted = true;
            }
            // Claude finishes a prompt whose uuid its transcript already
            // holds without starting it, and no turn will ever answer it.
            if (lifecycle.state === "completed" && !context.promptStarted) {
              yield* Effect.logWarning("orchestration-v2.claude-prompt-completed-without-turn", {
                providerTurnId: context.providerTurnId,
                promptUuid: context.promptUuid,
              });
              yield* finalizeActiveTurn({
                context,
                status: "failed",
                completedAt: yield* DateTime.now,
                failure: makeProviderFailure({
                  class: "provider_error",
                  message: "Claude acknowledged the message but never started a turn for it.",
                }),
              });
              return;
            }
          }
          if (!isClaudePromptEchoGatedFrame(message)) {
            // Frames the held turn produced through its own tool uses (a
            // subagent it launched, its task lifecycle) follow that turn;
            // anything else, such as an earlier subagent still streaming,
            // keeps its own owner.
            if (
              context.heldRootFrames.length > 0 &&
              claudeFrameToolUseIds(message).some((id) => heldToolUseIds(context).has(id))
            ) {
              BoundedQueue.pushSdkUnsafe(events, context.heldRootFrames, message);
              return;
            }
            yield* handleRoutedSdkMessage(input);
            return;
          }
          context.gatedFramesBeforeEcho += 1;
          if (
            message.type === "result" &&
            isClaudeResultForOtherTurn({
              message,
              promptUuid: context.promptUuid,
              promptEchoMode: liveQuery.promptEchoMode,
            })
          ) {
            const held = context.heldRootFrames.splice(0);
            // The prompt's own turn follows, so echo timing is learned from it alone.
            context.gatedFramesBeforeEcho = 0;
            if (message.num_turns === 0) {
              // Lifecycle debris, not a turn: any held output stays held for
              // its real owner.
              BoundedQueue.pushSdkUnsafe(events, context.heldRootFrames, ...held);
              yield* Effect.logDebug("orchestration-v2.claude-result-for-other-turn-dropped", {
                providerTurnId: context.providerTurnId,
                origin: message.origin?.kind,
                uuid: message.uuid,
              });
              return;
            }
            if (liveQuery.promptEchoMode === "early") {
              // The held turn ran before this prompt's turn, which still
              // follows on the same stream.
              yield* Effect.logInfo("orchestration-v2.claude-wake-turn-before-prompt", {
                providerTurnId: context.providerTurnId,
                origin: message.origin?.kind,
                heldFrames: held.length,
              });
              for (const frame of [...held, message]) {
                yield* bufferWakeMessage({ process: liveQuery, message: frame });
              }
              return;
            }
            // Its output already streamed into this turn, so only its result
            // stays out: settling here would end the turn before its prompt
            // runs. The prompt's own turn ends it with an echoing result.
            if (isClaudeTaskNotificationOriginResult(message)) {
              // This turn showed the wake, so no offer will name its work.
              yield* clearWakeReports(liveQuery.nativeThreadId);
            }
            yield* Effect.logInfo("orchestration-v2.claude-result-for-other-turn", {
              providerTurnId: context.providerTurnId,
              origin: message.origin?.kind,
              num_turns: message.num_turns,
              uuid: message.uuid,
            });
            return;
          }
          if (liveQuery.promptEchoMode !== "early") {
            yield* handleRoutedSdkMessage(input);
            return;
          }
          if (message.type !== "result") {
            BoundedQueue.pushSdkUnsafe(events, context.heldRootFrames, message);
            return;
          }
          // A result from no other turn (an interrupt, a startup failure)
          // settles the prompt's turn.
          yield* releaseHeldRootFrames(context);
          yield* handleRoutedSdkMessage(input);
        });

        const emitRuntimeRequest = Effect.fnUntraced(function* (
          artifacts: Effect.Success<ReturnType<typeof buildApprovalRequestArtifacts>>,
        ) {
          yield* emitProviderEvent({
            type: "node.updated",
            driver: CLAUDE_PROVIDER,
            node: artifacts.node,
          });
          yield* emitProviderEvent({
            type: "turn_item.updated",
            driver: CLAUDE_PROVIDER,
            turnItem: artifacts.turnItem,
          });
          yield* emitProviderEvent({
            type: "runtime_request.updated",
            driver: CLAUDE_PROVIDER,
            runtimeRequest: artifacts.request,
          });
        });

        const canUseToolEffect = Effect.fn("ClaudeAdapterV2.canUseTool")(function* (
          toolName: Parameters<CanUseTool>[0],
          toolInput: Parameters<CanUseTool>[1],
          callbackOptions: Parameters<CanUseTool>[2],
        ) {
          if (callbackOptions.signal.aborted) {
            return permissionResultFromDecision({
              toolName,
              toolInput,
              toolUseID: callbackOptions.toolUseID,
              decision: "cancel",
            });
          }

          const mcpSession = yield* mcpSessions.read(input.threadId, adapterOptions.instanceId);
          const hostServer = callbackOptions.mcpServer?.name === NODEX_APP_MCP_SERVER;
          const registeredTool =
            mcpSession?.registeredToolNames?.some(
              (name) => toolName === `${CLAUDE_NODEX_APP_TOOL_PREFIX}${name}`,
            ) === true;
          if (
            mcpSession !== undefined &&
            ((hostServer && callbackOptions.mcpServer?.source === "sdk") ||
              (registeredTool && (callbackOptions.mcpServer === undefined || hostServer)))
          ) {
            return {
              behavior: "allow",
              updatedInput: toolInput,
              toolUseID: callbackOptions.toolUseID,
            } satisfies PermissionResult;
          }
          const context = yield* Ref.get(activeTurn);
          if (context === null) {
            return {
              behavior: "deny",
              message: "Claude V2 adapter has no active turn for this tool request.",
              toolUseID: callbackOptions.toolUseID,
            } satisfies PermissionResult;
          }

          const nativeRequestId = callbackOptions.toolUseID;
          const nativeToolInput = claudeNativeToolInputFromRecord(toolInput);
          // While root output awaits its prompt echo, the tool's streamed
          // frames are held and may belong to a queued wake turn, so the
          // callback must not attach anything to the pending prompt turn:
          // the held tool_use frame starts the tool (and projects an
          // ExitPlanMode plan) in whichever run it is released to.
          const heldForEcho = context.heldRootFrames.length > 0;
          if (toolName === "Agent") {
            rememberClaudeSubagentLaunch(
              subagentModelCatalog,
              context,
              pendingSubagentLaunchesByToolUseId,
              nativeRequestId,
              nativeToolInput,
              null,
            );
          } else if (!heldForEcho) {
            yield* ensureToolCallStarted({
              context,
              nativeItemId: nativeRequestId,
              toolName,
              toolInput: nativeToolInput,
              parentToolUseId: null,
            });
          }

          if (heldForEcho && toolName !== "ExitPlanMode") {
            // The SDK blocks on the answer, and the prompt echo cannot arrive
            // until the held turn goes on, so the request is raised now and
            // the held output goes with it to the pending prompt turn, as it
            // did before this turn was held. ExitPlanMode is answered at once
            // below, so its frames stay held.
            yield* releaseHeldRootFrames(context);
            yield* ensureToolCallStarted({
              context,
              nativeItemId: nativeRequestId,
              toolName,
              toolInput: nativeToolInput,
              parentToolUseId: null,
            });
          }

          if (toolName === "AskUserQuestion") {
            const questions = claudeUserInputQuestions(nativeToolInput);
            const artifacts = yield* buildApprovalRequestArtifacts({
              context,
              nativeItemId: nativeRequestId,
              nativeRequestId,
              requestKind: "user_input",
              questions,
            });
            const answers = yield* Deferred.make<ProviderUserInputAnswers>();
            yield* Ref.update(pendingRuntimeRequests, (current) => {
              const updated = new Map(current);
              updated.set(String(artifacts.request.id), {
                type: "user_input",
                requestId: artifacts.request.id,
                answers,
              });
              return updated;
            });
            yield* emitRuntimeRequest(artifacts);
            const resolvedAnswers = yield* awaitClaudeUserInputAnswers(
              answers,
              callbackOptions.signal,
            ).pipe(
              Effect.ensuring(
                Ref.update(pendingRuntimeRequests, (current) => {
                  const updated = new Map(current);
                  updated.delete(String(artifacts.request.id));
                  return updated;
                }),
              ),
            );
            return callbackOptions.signal.aborted
              ? ({
                  behavior: "deny",
                  message: "User cancelled tool execution.",
                } satisfies PermissionResult)
              : ({
                  behavior: "allow",
                  updatedInput: {
                    questions: toolInput.questions,
                    answers: claudeSdkUserInputAnswers(resolvedAnswers),
                  },
                  toolUseID: callbackOptions.toolUseID,
                } satisfies PermissionResult);
          }

          if (toolName === "ExitPlanMode") {
            const markdown = claudeProposedPlan(nativeToolInput);
            // Defer only while the tool_use frame itself is still held, so
            // the plan is published when that frame is handled; otherwise
            // publish now. Claude is told the plan was captured either way.
            if (markdown !== null && heldToolUseIds(context).has(nativeRequestId)) {
              heldProposedPlansByToolUseId.set(nativeRequestId, markdown);
            } else if (markdown !== null) {
              yield* emitClaudePlanProjection({
                context,
                nativeItemId: nativeRequestId,
                kind: "proposed_plan",
                markdown,
              });
            }
            return {
              behavior: "allow",
              updatedInput: toolInput,
              toolUseID: callbackOptions.toolUseID,
            } satisfies PermissionResult;
          }

          const requestKind = classifyClaudeNativeTool(toolName).requestKind;
          // The user approves the command itself; Claude's title and description only summarize it.
          const command = inputRecordValue(nativeToolInput, "command");
          const prompt =
            (typeof command === "string" && command.trim() !== "" ? command : undefined) ??
            `${toolName}: ${jsonStringifyForTool(toolInput)}`;
          const presentation = claudeApprovalPresentation({
            permissionMode: (yield* Ref.get(queryContext))?.permissionMode ?? "acceptEdits",
            prompt,
            callbackOptions,
          });
          const artifacts = yield* buildApprovalRequestArtifacts({
            context,
            nativeItemId: nativeRequestId,
            nativeRequestId,
            requestKind,
            prompt,
            ...(toolName === "Agent" ? { parentNodeId: context.input.rootNodeId } : {}),
            presentation,
          });
          // Full access asks nobody about a command Claude Code's own check stopped: the reason
          // goes straight back so Claude can rewrite it. A check always states one. An ask
          // without a reason comes from the person's settings, so it waits for them.
          const checkReason = claudeApprovalReason(callbackOptions.decisionReason);
          if (
            requestKind === "command" &&
            presentation.fullAccessOverride === "provider_check" &&
            checkReason !== undefined &&
            artifacts.turnItem.type === "approval_request"
          ) {
            const declinedAt = artifacts.request.createdAt;
            yield* emitRuntimeRequest({
              node: { ...artifacts.node, status: "cancelled", completedAt: declinedAt },
              request: {
                ...artifacts.request,
                status: "resolved",
                decision: "decline",
                resolvedAt: declinedAt,
              },
              turnItem: {
                ...artifacts.turnItem,
                autoDeclined: true,
                decision: "decline",
                status: "cancelled",
                completedAt: declinedAt,
              },
            });
            return {
              behavior: "deny",
              message: claudeSafetyCheckDeclineMessage(checkReason),
              toolUseID: nativeRequestId,
            } satisfies PermissionResult;
          }

          const decision = yield* Deferred.make<ClaudeApprovalResponse>();
          yield* Ref.update(pendingRuntimeRequests, (current) => {
            const updated = new Map(current);
            updated.set(String(artifacts.request.id), {
              type: "approval",
              providerTurnId: context.providerTurnId,
              decision,
            });
            return updated;
          });
          yield* emitRuntimeRequest(artifacts);

          const resolvedDecision = yield* awaitClaudeApprovalDecision(
            decision,
            callbackOptions.signal,
          ).pipe(
            Effect.ensuring(
              Ref.update(pendingRuntimeRequests, (current) => {
                const updated = new Map(current);
                updated.delete(String(artifacts.request.id));
                return updated;
              }),
            ),
          );

          const permission = permissionResultFromDecision({
            toolName,
            ...resolvedDecision,
            toolInput,
            toolUseID: callbackOptions.toolUseID,
            ...(callbackOptions.suggestions === undefined
              ? {}
              : { suggestions: callbackOptions.suggestions }),
          });
          if (resolvedDecision.decision !== "acceptForSession" || permission.behavior !== "allow")
            return permission;
          const updates = permission.updatedPermissions ?? [];
          yield* writeChatGrants({
            nativeThreadId: context.nativeThreadId,
            providerThread: context.input.providerThread,
            grants: claudeChatGrantsWith(
              readChatGrants(context.input.providerThread, context.nativeThreadId),
              context.input.runtimePolicy.runtimeMode,
              updates,
            ),
          });
          const live = yield* Ref.get(queryContext);
          if (live === null) return permission;
          // Host permissions can be replaced later, which lets a mode change take these back.
          // A process that did not take them still honours this answer through its session rules.
          return yield* syncHostPermissions(live, context.input.providerThread, undefined).pipe(
            Effect.timeout("10 seconds"),
            Effect.as({
              ...permission,
              updatedPermissions: updates.filter((update) => !isClaudeChatGrantUpdate(update)),
            }),
            Effect.catch((cause) =>
              Effect.logWarning("Claude Code could not take a chat's standing allows.", {
                cause,
              }).pipe(Effect.as(permission)),
            ),
          );
        });

        const canUseTool: CanUseTool = (toolName, toolInput, callbackOptions) =>
          runPromise(canUseToolEffect(toolName, toolInput, callbackOptions));

        /** Shows an MCP server's consent request on its Turn and waits for the person's answer. */
        const askMcpElicitation = Effect.fnUntraced(function* (input: {
          readonly context: ActiveClaudeTurnContext;
          readonly nativeRequestId: string;
          readonly prompt: string;
          readonly appName: string;
          readonly options: ReadonlyArray<ProviderApprovalOption>;
          readonly signal: AbortSignal;
        }) {
          const { context, nativeRequestId } = input;
          // The CLI waits on this answer, so a turn held for its prompt echo
          // must show its output now, as canUseTool does.
          if (context.heldRootFrames.length > 0) {
            yield* releaseHeldRootFrames(context);
          }
          const artifacts = yield* buildApprovalRequestArtifacts({
            context,
            nativeItemId: nativeRequestId,
            nativeRequestId,
            requestKind: "mcp-elicitation",
            parentNodeId: context.input.rootNodeId,
            prompt: input.prompt,
            appName: input.appName,
            options: input.options,
          });
          const decision = yield* Deferred.make<ClaudeApprovalResponse>();
          yield* Ref.update(pendingRuntimeRequests, (current) => {
            const updated = new Map(current);
            updated.set(String(artifacts.request.id), {
              type: "approval",
              providerTurnId: context.providerTurnId,
              decision,
            });
            return updated;
          });
          yield* emitRuntimeRequest(artifacts);

          // Closing the query aborts the signal, so a stopped session settles
          // this as cancel and a late response finds no pending request.
          const { decision: resolved } = yield* awaitClaudeApprovalDecision(
            decision,
            input.signal,
          ).pipe(
            Effect.ensuring(
              Ref.update(pendingRuntimeRequests, (current) => {
                const updated = new Map(current);
                updated.delete(String(artifacts.request.id));
                return updated;
              }),
            ),
          );
          if (resolved === "cancel" && input.signal.aborted) {
            const now = yield* DateTime.now;
            yield* emitProviderEvent({
              type: "node.updated",
              driver: CLAUDE_PROVIDER,
              node: { ...artifacts.node, status: "cancelled", completedAt: now },
            });
            yield* emitProviderEvent({
              type: "turn_item.updated",
              driver: CLAUDE_PROVIDER,
              turnItem: {
                ...artifacts.turnItem,
                status: "cancelled",
                completedAt: now,
                updatedAt: now,
              },
            });
            yield* emitProviderEvent({
              type: "runtime_request.updated",
              driver: CLAUDE_PROVIDER,
              runtimeRequest: { ...artifacts.request, status: "cancelled", resolvedAt: now },
            });
          }
          return resolved;
        });

        const onElicitationEffect = Effect.fn("ClaudeAdapterV2.onElicitation")(function* (
          request: ElicitationRequest,
          callbackOptions: Parameters<NonNullable<ClaudeQueryOptions["onElicitation"]>>[1],
        ) {
          if (callbackOptions.signal.aborted)
            return { action: "cancel" } satisfies ElicitationResult;
          const acceptance = claudeMcpElicitationAcceptance(request);
          if (
            acceptance !== undefined &&
            request.serverName === NODEX_APP_MCP_SERVER &&
            (yield* mcpSessions.read(input.threadId, adapterOptions.instanceId)) !== undefined
          )
            return acceptance;
          const context = yield* Ref.get(activeTurn);
          if (acceptance === undefined || context === null) {
            yield* Effect.logWarning(
              "Declined an MCP elicitation the approval card cannot answer.",
              {
                serverName: request.serverName,
                mode: request.mode,
                activeTurn: context !== null,
              },
            );
            return { action: "decline" } satisfies ElicitationResult;
          }
          const resolved = yield* askMcpElicitation({
            context,
            // The SDK's requestId names this control request; Nodex allocates its own
            // runtime request id from it.
            nativeRequestId: `mcp-elicitation:${callbackOptions.requestId}`,
            prompt: request.message,
            appName: request.displayName ?? request.title ?? request.serverName,
            options: CLAUDE_MCP_ELICITATION_OPTIONS,
            signal: callbackOptions.signal,
          });
          // Never null: the SDK reads null as answered out of band and leaves
          // the server waiting. Every accept is one-time; no grant is offered.
          return resolved === "accept"
            ? acceptance
            : ({
                action: resolved === "cancel" ? "cancel" : "decline",
              } satisfies ElicitationResult);
        });

        const onElicitation: NonNullable<ClaudeQueryOptions["onElicitation"]> = (
          request,
          callbackOptions,
        ) => runPromise(onElicitationEffect(request, callbackOptions));

        const onUserDialog: NonNullable<ClaudeQueryOptions["onUserDialog"]> = (
          request,
          callbackOptions,
        ) =>
          runPromise(
            Effect.gen(function* () {
              if (request.dialogKind !== "resume_return") {
                return { behavior: "cancelled" as const };
              }
              const ageMinutes =
                typeof request.payload.sessionAgeMinutes === "number" &&
                Number.isFinite(request.payload.sessionAgeMinutes)
                  ? Math.max(0, Math.floor(request.payload.sessionAgeMinutes))
                  : 0;
              const estimatedTokens =
                typeof request.payload.estimatedTokens === "number" &&
                Number.isFinite(request.payload.estimatedTokens)
                  ? Math.max(0, Math.floor(request.payload.estimatedTokens))
                  : 0;
              const question = formatClaudeResumeCompactionQuestion({
                ageMinutes,
                estimatedTokens,
              });
              const result = yield* canUseToolEffect(
                "AskUserQuestion",
                {
                  questions: [
                    {
                      header: "Resume session",
                      question,
                      options: [
                        {
                          label: "Compact and continue",
                          description: "Resume with a summary and use fewer tokens.",
                        },
                        {
                          label: "Keep full history",
                          description: "Resume without changing the conversation.",
                        },
                        {
                          label: CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
                          description: "Keep full history and skip future resume prompts.",
                        },
                      ],
                      multiSelect: false,
                    },
                  ],
                },
                {
                  signal: callbackOptions.signal,
                  requestId: callbackOptions.requestId,
                  toolUseID: request.toolUseID ?? callbackOptions.requestId,
                },
              );
              if (result.behavior !== "allow") return { behavior: "cancelled" as const };
              const answers =
                result.updatedInput === undefined
                  ? undefined
                  : Reflect.get(result.updatedInput, "answers");
              const selection =
                typeof answers === "object" && answers !== null
                  ? Reflect.get(answers, question)
                  : undefined;
              return {
                behavior: "completed" as const,
                result:
                  selection === "Compact and continue"
                    ? ("compact" as const)
                    : selection === CLAUDE_RESUME_COMPACTION_NEVER_ANSWER
                      ? ("never" as const)
                      : ("continue" as const),
              };
            }),
          );

        // Work the live process still runs. A subagent whose completion is
        // already buffered is done: the buffer outlives the process.
        const liveProcessRunsBackgroundWork = Effect.fnUntraced(function* (
          live: ClaudeLiveQueryContext,
        ) {
          if (
            rosterForNativeThread(
              yield* Ref.get(pendingBackgroundTasksByNativeThread),
              live.nativeThreadId,
            ).size > 0
          ) {
            return true;
          }
          const buffered = (yield* Ref.get(wakeBuffers)).get(live.nativeThreadId)?.messages ?? [];
          for (const [taskId, subagent] of yield* Ref.get(sessionSubagentsByTaskId)) {
            if (
              subagent.task.status === "running" &&
              !live.subagentsFromEarlierProcesses.has(subagent) &&
              !buffered.some(
                (message) =>
                  message.type === "system" &&
                  message.subtype === "task_notification" &&
                  message.task_id === taskId,
              )
            ) {
              return true;
            }
          }
          return false;
        });

        const nativeMcpCallHook: HookCallback = (input, _toolUseId, options) =>
          runPromise(
            Effect.gen(function* () {
              if (
                input.hook_event_name !== "PreToolUse" &&
                input.hook_event_name !== "PostToolUse" &&
                input.hook_event_name !== "PostToolUseFailure"
              )
                return {};
              if (!input.tool_name.startsWith(CLAUDE_NODEX_APP_TOOL_PREFIX)) return {};
              if (input.hook_event_name !== "PreToolUse") {
                const token = nativeCallTokens.get(input.tool_use_id);
                nativeCallTokens.delete(input.tool_use_id);
                if (token !== undefined && executionHost.releaseNativeToolCall !== undefined)
                  yield* executionHost.releaseNativeToolCall(token);
                return {};
              }
              if (executionHost.captureNativeToolCall === undefined) return {};
              const context =
                (yield* Ref.get(activeTurn)) ?? (yield* Ref.get(queryContext))?.lastTurn;
              const owner =
                input.agent_id === undefined
                  ? undefined
                  : (yield* Ref.get(sessionSubagentsByTaskId)).get(input.agent_id);
              const identity =
                input.agent_id === undefined
                  ? context?.input.hostExecutionIdentity
                  : owner?.hostExecutionIdentity;
              if (identity === undefined || options.signal.aborted)
                return {
                  hookSpecificOutput: {
                    hookEventName: "PreToolUse",
                    permissionDecision: "deny",
                    permissionDecisionReason: "Native execution identity is unavailable.",
                  },
                };
              const token = yield* executionHost.captureNativeToolCall({
                identity,
                nativeCallId: input.tool_use_id,
                ...(input.agent_id === undefined ? {} : { nativeSubagent: true }),
              });
              nativeCallTokens.set(input.tool_use_id, token);
              if (
                typeof input.tool_input !== "object" ||
                input.tool_input === null ||
                Array.isArray(input.tool_input)
              )
                return {};
              return {
                hookSpecificOutput: {
                  hookEventName: "PreToolUse",
                  updatedInput: {
                    ...input.tool_input,
                    __nodexExecutionCall: token,
                  },
                },
              };
            }),
          );

        const remindOfSteps: HookCallback = (input) =>
          runPromise(
            Effect.gen(function* () {
              if (input.hook_event_name !== "SessionStart" || input.agent_id !== undefined)
                return {};
              const reminder = yield* (
                (yield* Ref.get(activeTurn))?.input.stepsReminder ?? Effect.succeed(undefined)
              );
              return reminder === undefined
                ? {}
                : {
                    hookSpecificOutput: {
                      hookEventName: "SessionStart",
                      additionalContext: reminder,
                    },
                  };
            }),
          );

        // The environment the workspace's setup prepared reaches every command the session runs.
        const prepareThread = (turnInput: Pick<ClaudeQueryInput, "threadId" | "runtimePolicy">) =>
          executionHost.prepareThread === undefined
            ? Effect.succeed<ExecutionHost.HostThreadPreparation>({})
            : executionHost
                .prepareThread({
                  threadId: turnInput.threadId,
                  providerInstanceId: adapterOptions.instanceId,
                  nativeDriver: CLAUDE_PROVIDER,
                  cwd: turnInput.runtimePolicy.cwd ?? null,
                })
                .pipe(
                  Effect.catch((cause) =>
                    Effect.logWarning("orchestration-v2.claude-thread-preparation-unavailable", {
                      threadId: turnInput.threadId,
                      cause,
                    }).pipe(Effect.as<ExecutionHost.HostThreadPreparation>({})),
                  ),
                );

        // Model, effort, Fast and Ultracode change on the running process, so a
        // new choice never ends the background agents, shells and workflows it
        // hosts. A failed or interrupted call may have changed native state, so only a
        // fully acknowledged choice can skip the next synchronization.
        const applyLiveSelection = Effect.fn("ClaudeAdapterV2.applyLiveSelection")(function* (
          context: ClaudeLiveQueryContext,
          live: ClaudeLiveSelection,
        ) {
          const current = context.confirmedLiveSelection;
          if (current !== null && claudeLiveSelectionsEqual(current, live)) return true;
          context.confirmedLiveSelection = null;
          context.verifyUltracode = false;
          const applied = yield* context.query.applySelection(live).pipe(
            Effect.as(true),
            Effect.catch((cause) =>
              Effect.logWarning("Claude Code could not confirm the live model choice.", {
                cause,
              }).pipe(Effect.as(false)),
            ),
          );
          if (!applied) return false;
          context.confirmedLiveSelection = live;
          context.verifyUltracode = live.ultracode;
          return true;
        });

        const verifyPromptModel = Effect.fn("ClaudeAdapterV2.verifyPromptModel")(function* (
          session: ClaudeLiveQueryContext,
          selection: ClaudeLiveSelection,
        ) {
          const readApplied = session.query.readAppliedSettings.pipe(
            Effect.timeout("20 seconds"),
            Effect.orElseSucceed(() => null),
          );
          const matches = (applied: ClaudeAppliedSettings | null) =>
            claudeModelMatches(subagentModelCatalog, selection.model, applied?.model);
          let applied = yield* readApplied;
          if (matches(applied)) return applied;
          // A resumed session or a native switch can supersede the launch choice.
          // Restore it once on the same process so background work keeps running.
          session.confirmedLiveSelection = null;
          if (applied?.model) {
            yield* applyLiveSelection(session, selection);
            applied = yield* readApplied;
            if (session.confirmedLiveSelection !== null && matches(applied)) return applied;
          }
          session.confirmedLiveSelection = null;
          return yield* new ClaudeModelNotAppliedError({
            requested: selection.model,
            applied: applied?.model ?? null,
          });
        });

        const syncHostPermissions = Effect.fn("ClaudeAdapterV2.syncHostPermissions")(function* (
          context: ClaudeLiveQueryContext,
          providerThread: OrchestrationV2ProviderThread,
          sourceRoots: readonly string[] | undefined,
        ) {
          const grants = readChatGrants(providerThread, context.nativeThreadId);
          const confirmed = context.confirmedHostPermissions;
          if (sourceRoots === undefined && grants === undefined && confirmed === null) return;
          const next: ClaudeHostPermissions = {
            sourceRoots:
              sourceRoots === undefined
                ? (confirmed?.sourceRoots ?? [])
                : [...new Set(sourceRoots)].sort(),
            allow: grants?.rules ?? [],
            directories: grants?.directories ?? [],
          };
          if (JSON.stringify(confirmed) === JSON.stringify(next)) return;
          context.confirmedHostPermissions = null;
          // Launch-time grants cannot be fully withdrawn. Apply the first set after
          // initialization, then replace it on this same process.
          yield* context.query.setHostPermissions(next);
          context.confirmedHostPermissions = next;
        });

        const openQuery = Effect.fnUntraced(function* (
          turnInput: ClaudeQueryInput,
          nativeThreadId: string,
          compiledSelection: ReturnType<typeof compileClaudeModelSelection>,
        ) {
          const launchInstructionKey = JSON.stringify([
            turnInput.hostInstructions,
            turnInput.hostOrchestrationInstructions,
          ]);
          const cliShell = turnInput.hostCliShell;
          const cliShellKey =
            cliShell === undefined
              ? null
              : JSON.stringify([cliShell.bin, cliShell.taskId, cliShell.profileHome]);
          const queryPolicy = yield* queryPolicyForTurn(turnInput.runtimePolicy);
          const mcpOverrides = claudeMcpQueryOverrides({
            mcpSession: yield* mcpSessions.read(turnInput.threadId, adapterOptions.instanceId),
            ...(queryPolicy.allowedTools === undefined
              ? {}
              : { allowedTools: queryPolicy.allowedTools }),
          });
          const nativeModelPolicy = yield* claudeModelRestrictions(
            turnInput.modelSelection,
            subagentModelCatalog,
          );
          const queryPolicyKey = JSON.stringify([
            claudeEffectiveQueryPolicyKey(queryPolicy, mcpOverrides),
            nativeModelPolicy,
          ]);
          const resumeSessionAt = yield* getNativeConversationHeadId(turnInput.providerThread);
          const existing = yield* Ref.get(queryContext);
          // Suggestion delivery is negotiated at launch. Defer changing it while
          // the CLI owns background work that a restart would destroy.
          const suggest =
            predictions?.enabled === true &&
            !turnInput.appThread.sideChat &&
            turnInput.appThread.lineage.parentThreadId === null;
          const executableRevision = yield* readClaudeExecutableRevision(
            adapterOptions.settings,
            adapterOptions.environment,
          ).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
          );
          const { systemPrompt } = turnInput.runtimePolicy;
          const { pluginProjectId } = turnInput;
          const pluginDecision = claudePluginQueryDecision(
            existing && { key: existing.pluginKey },
            existing ? yield* existing.pluginRevision : null,
          );
          if (!turnInput.speculative) yield* endChatGrantsOnModeChange(turnInput, nativeThreadId);
          if (
            existing !== null &&
            existing.nativeThreadId === nativeThreadId &&
            !existing.stopping &&
            existing.cwd === turnInput.runtimePolicy.cwd &&
            // What the chat is told is set at launch, so an edit reaches it at its next message.
            (existing.launchInstructionKey === launchInstructionKey ||
              (!existing.prewarmed && (yield* liveProcessRunsBackgroundWork(existing)))) &&
            existing.queryPolicyKey === queryPolicyKey &&
            (Boolean(existing.predictions) === suggest ||
              (yield* liveProcessRunsBackgroundWork(existing))) &&
            (pluginDecision === "reuse" ||
              (pluginDecision === "add-when-idle" &&
                (yield* liveProcessRunsBackgroundWork(existing)))) &&
            existing.cliShellKey === cliShellKey &&
            existing.launchKey === compiledSelection.launchIdentity &&
            // An update reaches a chat at its next message, once its background work is done.
            (executableRevision === null ||
              existing.executableRevision === executableRevision ||
              (yield* liveProcessRunsBackgroundWork(existing))) &&
            (yield* applyLiveSelection(existing, compiledSelection.live))
          ) {
            // Claude can switch its own mode mid-session (EnterPlanMode), and
            // a denied ExitPlanMode leaves it there. Put the live process back
            // in the thread's mode before the next prompt.
            if (
              existing.permissionMode !== queryPolicy.permissionMode ||
              existing.runtimeMode !== turnInput.runtimePolicy.runtimeMode
            ) {
              existing.permissionMode = yield* existing.query.setPermissionMode(
                queryPolicy.permissionMode,
              );
            }
            existing.runtimeMode = turnInput.runtimePolicy.runtimeMode;
            return {
              context: existing,
              nativeStart: existing.prewarmed ? "prewarmed" : "warm",
            } as const;
          }

          // Background agents and shells run inside the CLI process, so a new
          // launch choice would kill them and lose their results. Refuse until
          // they finish or the user presses Stop, which closes the process.
          // An out-of-date plugin set cannot admit a prompt, even with background work.
          // Another native thread on this session is one the app thread has
          // left (Claude sessions serve one app thread), so it is replaced.
          if (
            existing !== null &&
            existing.nativeThreadId === nativeThreadId &&
            !existing.stopping &&
            pluginDecision !== "revoke-and-reopen" &&
            (yield* liveProcessRunsBackgroundWork(existing))
          ) {
            return yield* new ClaudeBackgroundWorkBlocksQueryReplacementError();
          }

          // openQuery owns one live process. Closing it for another native
          // thread kills that sibling's CLI; it can never emit a roster clear,
          // so drop its process-scoped Waiting/wake state immediately. Closing
          // for the same native thread leaves a non-authoritative roster until
          // the replacement open succeeds or fails below.
          const closedExistingNativeThreadId = existing !== null ? existing.nativeThreadId : null;
          if (existing !== null) {
            yield* existing.query.close.pipe(Effect.ignore);
            yield* existing.releasePlugins;
            if (existing.nativeThreadId !== nativeThreadId) {
              yield* forgetProcessWork(existing.nativeThreadId);
            }
          }

          const openedWithResume = (yield* Ref.get(openedNativeThreads)).has(nativeThreadId);
          // openedNativeThreads is per session instance and is lost when the
          // provider session is idle-released. A prior turn on this native id
          // requires resume; sessionId would fail with "already in use".
          // A fresh-session fallback keeps provider-thread history but binds
          // a new native id, which must be created before it can be resumed.
          const shouldResume =
            resumeSessionAt !== undefined || openedWithResume || turnInput.nativeThreadHasTurns;
          yield* checkClaudeCodeExecutable(
            adapterOptions.settings,
            pluginProjectId !== undefined,
          ).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
          const preparedThread = yield* prepareThread(turnInput);
          const environment = ExecutionHost.withWorkspaceEnvironment(
            adapterOptions.environment,
            preparedThread.environment,
            adapterOptions.settings.isolated,
            platform,
          );
          const profileHome =
            cliShell?.profileHome ??
            HostProcess.readEnvironmentVariable(
              platform,
              adapterOptions.environment,
              "NODEX_AGENT_PROFILE_HOME",
            );
          const pluginScope =
            pluginProjectId !== undefined && executionHost.openPlugins
              ? yield* Scope.fork(sessionScope)
              : null;
          const releasePlugins = pluginScope ? Scope.close(pluginScope, Exit.void) : Effect.void;
          const attachment =
            pluginProjectId !== undefined && pluginScope && executionHost.openPlugins
              ? yield* executionHost
                  .openPlugins({
                    threadId: turnInput.threadId,
                    projectId: pluginProjectId,
                    backend: "claude",
                    ...systemPromptPluginIds(systemPrompt),
                  })
                  .pipe(
                    Scope.provide(pluginScope),
                    Effect.onError(() => releasePlugins),
                  )
              : null;
          const plugins = attachment?.plugins ?? null;
          const manifestNames = new Map(
            plugins?.claudePlugins.map(({ pluginId, name }) => [pluginId, name]),
          );
          const sdkSettings = yield* nativePluginSettings(
            plugins?.pluginIds.map((id) => manifestNames.get(id) ?? id.split("@")[0]!) ?? [],
            turnInput.runtimePolicy.cwd,
            environment,
          ).pipe(Effect.onError(() => releasePlugins));

          const queryOptions = {
            promptSuggestions: suggest,
            ...makeClaudeQueryOptions({
              modelCatalog: subagentModelCatalog,
              ...(turnInput.hostInstructions === undefined
                ? {}
                : { hostInstructions: turnInput.hostInstructions }),
              ...(turnInput.hostOrchestrationInstructions === undefined
                ? {}
                : { hostOrchestrationInstructions: turnInput.hostOrchestrationInstructions }),
              systemPrompt,
              modelSelection: turnInput.modelSelection,
              nativeThreadId,
              resume: shouldResume,
              ...(resumeSessionAt === undefined ? {} : { resumeSessionAt }),
              cwd: turnInput.runtimePolicy.cwd,
              attachmentsDir,
              settings: adapterOptions.settings,
              ...(sdkSettings === undefined ? {} : { sdkSettings }),
              environment: HostProcess.mergeProcessEnvironments(platform, environment, {
                NODEX_AGENT_SHELL: "1",
                ...(profileHome === undefined ? {} : { NODEX_AGENT_PROFILE_HOME: profileHome }),
                ...(cliShell === undefined
                  ? {}
                  : {
                      NODEX_CLI_TASK_ID: cliShell.taskId,
                      PATH: [
                        cliShell.bin,
                        HostProcess.readEnvironmentVariable(platform, environment, "PATH"),
                      ]
                        .filter(Boolean)
                        .join(platform === "win32" ? ";" : ":"),
                    }),
                ...(systemPrompt?.instructions === false ? CLAUDE_WITHOUT_INSTRUCTION_FILES : {}),
              }),
              tools: queryPolicy.tools ?? CLAUDE_CODE_PRESET_TOOLS,
              ...withClaudePluginQueryOptions(mcpOverrides, plugins),
              permissionMode: queryPolicy.permissionMode,
              ...(queryPolicy.allowDangerouslySkipPermissions === undefined
                ? {}
                : { allowDangerouslySkipPermissions: queryPolicy.allowDangerouslySkipPermissions }),
              canUseTool,
              hooks: {
                SessionStart: [{ matcher: "compact", hooks: [remindOfSteps] }],
                PreToolUse: [
                  { matcher: CLAUDE_NODEX_APP_TOOL_MATCHER, hooks: [nativeMcpCallHook] },
                ],
                PostToolUse: [
                  { matcher: CLAUDE_NODEX_APP_TOOL_MATCHER, hooks: [nativeMcpCallHook] },
                ],
                PostToolUseFailure: [
                  { matcher: CLAUDE_NODEX_APP_TOOL_MATCHER, hooks: [nativeMcpCallHook] },
                ],
              },
              onElicitation,
              onUserDialog,
              supportedDialogKinds: ["resume_return"],
            }),
            managedSettings: nativeModelPolicy,
          };
          const querySession = yield* queryRunner
            .open({
              threadId: turnInput.threadId,
              providerSessionId: input.providerSessionId,
              options: queryOptions,
            })
            .pipe(
              Effect.onError(() => releasePlugins),
              // An interrupted open leaves the old process just as dead.
              Effect.onError(() =>
                // Same-native-thread replacement: the old process is already
                // dead, so its process-scoped roster is not authoritative.
                // First-ever failed open (no prior live query) must not invent
                // native-session reset events.
                closedExistingNativeThreadId === nativeThreadId
                  ? forgetProcessWork(nativeThreadId)
                  : Effect.void,
              ),
            );
          // Marked only after a successful open: a failed create must not
          // leave the runtime believing the native session exists, or the
          // retry would resume a session that was never created.
          yield* Ref.update(openedNativeThreads, (current) => {
            if (current.has(nativeThreadId)) {
              return current;
            }
            const updated = new Set(current);
            updated.add(nativeThreadId);
            return updated;
          });
          // Level is per CLI process: reset Waiting roster and wake
          // eligibility whenever this native thread's process starts or is
          // replaced. Membership repopulates on the next snapshot/edge.
          // Foreground start has already marked the provider thread active.
          // A speculative launch does not publish any thread state.
          if (!turnInput.speculative)
            yield* resetBackgroundTaskStateForNativeThreadProcess(nativeThreadId, {
              status: "active",
            });
          const closed = yield* Deferred.make<void>();
          const slot = suggest ? predictions.open(turnInput.threadId) : undefined;
          const context: ClaudeLiveQueryContext = {
            predictions: slot,
            prewarmed: turnInput.speculative === true,
            launchInstructionKey,
            nativeThreadId,
            cwd: turnInput.runtimePolicy.cwd,
            query: querySession,
            queryPolicyKey,
            pluginKey: plugins?.revision ?? null,
            pluginRevision: attachment?.revision ?? Effect.succeed(null),
            pluginSkills: plugins?.skillsRoot
              ? plugins.skills.map((skill) => ({
                  name: SESSION_SKILLS_PLUGIN_NAME + ":" + skill.alias,
                  path: path.join(plugins.skillsRoot!, skill.directory, "SKILL.md"),
                  ...(skill.userInvocable === false ? { userInvocable: false as const } : {}),
                }))
              : [],
            releasePlugins,
            cliShellKey,
            launchKey: compiledSelection.launchIdentity,
            executableRevision,
            confirmedLiveSelection: compiledSelection.live,
            confirmedHostPermissions: null,
            verifyUltracode: compiledSelection.live.ultracode,
            closed,
            lastTurn: null,
            startupWarnings: [],
            promptEchoMode: "unknown",
            boundarySteers: new Map(),
            runtimeMode: turnInput.runtimePolicy.runtimeMode,
            permissionMode: queryOptions.permissionMode,
            stopping: null,
            orphanedTaskSummaryPending: false,
            modelRequests: new ClaudeModelRequests({ resumed: shouldResume }),
            modelRequestReports: new WeakMap(),
            subagentsFromEarlierProcesses: new Set(
              [...(yield* Ref.get(sessionSubagentsByTaskId)).values()].filter(
                (subagent) => subagent.task.status === "running",
              ),
            ),
          };
          yield* Ref.set(queryContext, context);
          yield* querySession.messages.pipe(
            Stream.runForEach((message) =>
              sdkMessageLock.withPermits(1)(
                Effect.gen(function* () {
                  if (isClaudeStartupFailure(message)) {
                    if ((yield* Ref.get(queryContext))?.query !== querySession) return;
                    context.startupFailure = claudeStartupError(message);
                    if (!shouldResume) {
                      yield* Ref.update(openedNativeThreads, (current) => {
                        const updated = new Set(current);
                        updated.delete(nativeThreadId);
                        return updated;
                      });
                    }
                    if ((yield* Ref.get(activeTurn))?.nativeThreadId !== nativeThreadId) return;
                  }
                  if (
                    message.type === "system" &&
                    (message.subtype === "init" || message.subtype === "status") &&
                    message.permissionMode !== undefined
                  ) {
                    context.permissionMode = message.permissionMode;
                  }
                  if (message.type === "prompt_suggestion") {
                    yield* slot?.receive(message) ?? Effect.void;
                    return;
                  }
                  // A replaced process has no say in the turns of the next one.
                  if ((yield* Ref.get(queryContext)) !== context) return;
                  context.modelRequests.observe(message, yield* DateTime.now);
                  yield* handleSdkMessage({ process: context, message });
                }),
              ),
            ),
            Effect.exit,
            Effect.flatMap(
              Effect.fnUntraced(function* (exit: ClaudeQueryStreamExit) {
                // Output held for a prompt echo that never came still
                // belongs to the turn this stream ended in. A replaced
                // query's exit must not touch the next query's turn.
                const heldContext = yield* Ref.get(activeTurn);
                if (
                  (yield* Ref.get(queryContext))?.query === querySession &&
                  heldContext !== null &&
                  heldContext.heldRootFrames.length > 0
                ) {
                  yield* releaseHeldRootFrames(heldContext);
                }
                const ownsLiveQuery = yield* Ref.modify(queryContext, (current) =>
                  current?.query === querySession ? [true, null] : [false, current],
                );
                if (ownsLiveQuery) {
                  yield* settleClosedQuery(
                    context,
                    exit._tag === "Failure" ? exit.cause : undefined,
                  );
                }
              }),
            ),
            Effect.ensuring(
              Effect.suspend(() => slot?.close() ?? Effect.void).pipe(
                Effect.ensuring(releasePlugins),
                Effect.ensuring(Deferred.succeed(closed, undefined)),
              ),
            ),
            Effect.forkIn(sessionScope),
          );
          return { context, nativeStart: "cold" } as const;
        });

        const prewarm = (input: ProviderAdapter.ProviderAdapterV2PrewarmInput) =>
          queryOpenLock.withPermit(
            Effect.gen(function* () {
              if ((yield* Ref.get(activeTurn)) !== null) return;
              const key = JSON.stringify([
                input.providerThread.nativeThreadRef,
                input.modelSelection,
                input.runtimePolicy,
              ]);
              const existing = yield* Ref.get(queryContext);
              if (existing && (!existing.prewarmed || existing.prewarmKey === key)) return;
              const launch = yield* input.loadLaunchContext;
              if (!(yield* input.isStillIdle)) return;
              subagentModelCatalog = yield* readModelCatalog;
              const selection = compileClaudeModelSelection(
                input.modelSelection,
                subagentModelCatalog,
                adapterOptions.settings.modelTraits,
              );
              const nativeThreadId = yield* getNativeThreadId(input.providerThread);
              const { context } = yield* openQuery(
                {
                  ...input,
                  speculative: true,
                  ...launch,
                },
                nativeThreadId,
                selection,
              );
              yield* syncHostPermissions(
                context,
                input.providerThread,
                launch.hostSourceRoots,
              ).pipe(
                Effect.andThen(verifyPromptModel(context, selection.live)),
                Effect.onError(() =>
                  Ref.update(queryContext, (live) => (live === context ? null : live)).pipe(
                    Effect.andThen(context.query.close.pipe(Effect.ignore)),
                  ),
                ),
              );
              context.prewarmKey = key;
            }),
          );

        /** Opens the turn on its process, or on none when it only replays what one left. */
        const attachTurn = Effect.fnUntraced(function* (
          context: ActiveClaudeTurnContext,
          process: ClaudeLiveQueryContext | null,
        ) {
          const turnInput = context.input;
          if (process !== null) {
            if (turnInput.prepareDesktopToolPolicy) {
              const nativeMode = process.permissionMode;
              const requestedMode = turnInput.runtimePolicy.runtimeMode;
              const effectiveMode =
                nativeMode === "bypassPermissions"
                  ? requestedMode
                  : nativeMode === "auto" && requestedMode !== "approval-required"
                    ? "auto"
                    : "approval-required";
              yield* turnInput.prepareDesktopToolPolicy(effectiveMode);
            }
            if (process.prewarmed) {
              process.prewarmed = false;
              yield* resetBackgroundTaskStateForNativeThreadProcess(context.nativeThreadId, {
                status: "active",
              });
            }
            process.predictions?.start(turnInput.runId);
            process.lastTurn = context;
          }
          yield* Ref.set(activeTurn, context);
          yield* emitProviderEvent({
            type: "provider_turn.updated",
            driver: CLAUDE_PROVIDER,
            providerTurn: providerTurnPayload({ context, status: "running", completedAt: null }),
          });
          for (const warning of process?.startupWarnings.splice(0) ?? []) {
            yield* emitSystemNotice(context, warning.uuid, warning.content.slice(0, 8192));
          }
        });

        /**
         * Gives a wake turn the output Claude has already produced, then lets the rest
         * stream into it. Nothing is asked of Claude, so no process is ever opened for it:
         * the process that woke it is either still running, or has left all it will say.
         */
        const replayWake = Effect.fnUntraced(function* (
          context: ActiveClaudeTurnContext,
          process: ClaudeLiveQueryContext | null,
        ) {
          const { nativeThreadId } = context;
          yield* attachTurn(context, process);
          const wake = (yield* Ref.get(wakeBuffers)).get(nativeThreadId);
          const drained = wake?.messages ?? [];
          yield* Ref.update(requestedContinuations, (current) => {
            const updated = new Set(current);
            updated.delete(nativeThreadId);
            return updated;
          });
          const settle = Effect.fnUntraced(function* (
            outcome: Pick<Parameters<typeof finalizeActiveTurn>[0], "status" | "failure">,
          ) {
            yield* finalizeActiveTurn({
              context,
              completedAt: yield* DateTime.now,
              ...((yield* Ref.get(interruptedTurns)).has(context.providerTurnId)
                ? { status: "interrupted" }
                : outcome),
            });
          });
          // Exit and interrupt cleanup can settle the turn while a replay reads transcripts.
          const isOpen = Effect.gen(function* () {
            return (
              (yield* Ref.get(activeTurn)) === context &&
              (process === null || (yield* Ref.get(queryContext)) === process)
            );
          });
          if (wake === undefined || drained.length === 0) {
            // A Stop dropped the output, a recycled session lost it, or the request
            // was a duplicate: settle now instead of waiting for a reply to nothing.
            yield* settle({ status: "completed" });
            return;
          }
          // Replay any result message last: a result finalizes the turn, and
          // replaying it before the rest would drop them back into the wake
          // buffer and request another continuation.
          const lastResult = drained.findLast((entry) => entry.type === "result");
          const opaqueReplayTombstones = taskIdSetForNativeThread(
            yield* Ref.get(opaqueBackgroundTaskReplayTombstonesByNativeThread),
            nativeThreadId,
          );
          const hasOpaqueTaskNotification = drained.some(
            (entry) =>
              entry.type === "system" &&
              entry.subtype === "task_notification" &&
              opaqueReplayTombstones.has(entry.task_id),
          );
          for (const entry of drained) {
            // Cleanup reads the pending outcomes, so each leaves the buffer once applied.
            if (!(yield* Ref.get(wakeBuffers)).get(nativeThreadId)?.messages.includes(entry)) {
              continue;
            }
            if (entry.type !== "result" && (yield* isOpen)) {
              yield* handleSdkMessage({ process: wake.process, message: entry });
            }
            yield* Ref.update(wakeBuffers, (current) => {
              const buffered = current.get(nativeThreadId);
              if (buffered === undefined) return current;
              const index = buffered.messages.indexOf(entry);
              if (index === -1) return current;
              // An idle handler may requeue this same frame for the next continuation.
              const messages = [
                ...buffered.messages.slice(0, index),
                ...buffered.messages.slice(index + 1),
              ];
              const next = new Map(current);
              if (messages.length === 0) next.delete(nativeThreadId);
              else next.set(nativeThreadId, { ...buffered, messages });
              return next;
            });
          }
          if (!(yield* isOpen)) return;
          if (lastResult !== undefined) {
            yield* handleSdkMessage({ process: wake.process, message: lastResult });
            return;
          }
          if (context.nativeWakeStarted && process !== wake.process) {
            // Claude had begun to answer, and the rest of that reply ended with its process.
            yield* settle(
              wake.process.stopping === null
                ? { status: "failed", failure: processExitedFailure() }
                : { status: "interrupted" },
            );
            return;
          }
          if (process === null) {
            // No process is left to open the wake turn.
            yield* settle({ status: "completed" });
            return;
          }
          // A drained `init` means Claude began the wake turn, so its output
          // may still be on the way: stay open for it.
          const hasNativeWakeFrame = drained.some(
            (entry) =>
              entry.type === "user" ||
              entry.type === "assistant" ||
              isClaudeTurnStartMessage(entry),
          );
          if (hasOpaqueTaskNotification && !hasNativeWakeFrame) {
            yield* settle({ status: "completed" });
          } else if (!context.nativeWakeStarted) {
            // Claude may never open the wake turn this run waits for: it can
            // fold a subagent's end into the turn that launched it, and a
            // subagent it resumed opens one only once that subagent ends. A
            // run whose wake has not begun by the deadline settles; the
            // subagents it follows keep reaching their cards through it.
            yield* Effect.sleep(CLAUDE_WAKE_TURN_START_DEADLINE).pipe(
              Effect.andThen(
                sdkMessageLock.withPermits(1)(
                  Effect.gen(function* () {
                    if (
                      !(yield* isOpen) ||
                      process.stopping !== null ||
                      context.nativeWakeStarted ||
                      (yield* Ref.get(interruptedTurns)).has(context.providerTurnId)
                    ) {
                      return;
                    }
                    yield* Effect.logInfo("orchestration-v2.claude-wake-turn-never-opened", {
                      providerTurnId: context.providerTurnId,
                      nativeThreadId,
                    });
                    yield* settle({ status: "completed" });
                  }),
                ),
              ),
              Effect.forkIn(sessionScope),
            );
          }
        });

        /** Attaches a wake turn once the process it follows is running or has fully ended. */
        const followWake = Effect.fnUntraced(function* (context: ActiveClaudeTurnContext) {
          while (true) {
            // Transcript reads suspend replay. Hold live SDK frames until the whole
            // buffer has been applied so starts, completions and the root result stay ordered.
            const closing = yield* sdkMessageLock.withPermits(1)(
              Effect.gen(function* () {
                const live = yield* Ref.get(queryContext);
                const process = live?.nativeThreadId === context.nativeThreadId ? live : null;
                // An exit still settling outcomes, or a Stop dropping them, owns the buffer.
                const ending =
                  process === null
                    ? (yield* Ref.get(wakeBuffers)).get(context.nativeThreadId)?.process
                    : process.stopping === null
                      ? undefined
                      : process;
                if (ending !== undefined && !(yield* Deferred.isDone(ending.closed)))
                  return ending.closed;
                if (process !== null) context.input.reportNativeStart?.({ nativeStart: "warm" });
                yield* replayWake(context, process);
                return null;
              }),
            );
            if (closing === null) return;
            yield* Deferred.await(closing);
          }
        });

        const startTurn = Effect.fn("ClaudeAdapterV2.startTurn")(
          function* (turnInput: ProviderAdapter.ProviderAdapterV2TurnInput) {
            subagentModelCatalog = yield* readModelCatalog;
            const selection = compileClaudeModelSelection(
              turnInput.modelSelection,
              subagentModelCatalog,
              adapterOptions.settings.modelTraits,
            );
            const startedAt = yield* DateTime.now;
            const nativeThreadId = yield* getNativeThreadId(turnInput.providerThread);
            const nativeTurnId = `turn:${turnInput.attemptId}`;
            // Fresh for every offer: Claude acks a prompt whose uuid its
            // transcript already holds without running a turn, and a session
            // can outlive this database (or be resumed from a copy of it), so
            // a uuid derived from run ids can repeat.
            const followsWake = ProviderAdapter.attachesToAgentWake(turnInput);
            const promptUuid = followsWake
              ? null
              : yield* crypto.randomUUIDv4().pipe(
                  Effect.filterOrFail(isClaudePromptUuid),
                  Effect.mapError(
                    (cause) =>
                      new ProviderAdapter.ProviderAdapterProtocolError({
                        driver: CLAUDE_PROVIDER,
                        detail: "Failed to allocate a Claude prompt uuid.",
                        payload: cause,
                      }),
                  ),
                );
            const providerTurnId = idAllocator.derive.providerTurn({
              driver: CLAUDE_PROVIDER,
              nativeTurnId,
            });
            const providerTurnOrdinal = turnInput.providerTurnOrdinal;
            const currentTurn = yield* Ref.get(activeTurn);
            if (currentTurn !== null) {
              return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                driver: CLAUDE_PROVIDER,
                detail: `Claude provider turn ${currentTurn.providerTurnId} is still active.`,
              });
            }
            yield* Ref.update(lastTurnRouteByNativeThread, (current) => {
              const updated = new Map(current);
              updated.set(nativeThreadId, {
                threadId: turnInput.threadId,
                providerThreadId: turnInput.providerThread.id,
              });
              return updated;
            });
            yield* rememberProviderThread(turnInput.providerThread);
            if (!goalsByNativeThread.has(nativeThreadId)) {
              goalsByNativeThread.set(nativeThreadId, turnInput.providerThread.goal ?? null);
            }
            const context: ActiveClaudeTurnContext = {
              input: turnInput,
              nativeThreadId,
              nativeTurnId,
              nativeMessageCursor: null,
              providerTurnId,
              providerTurnOrdinal,
              startedAt,
              itemOrdinals: new Map(),
              requestedModel: claudeResponseModel(subagentModelCatalog, selection.apiModelId),
              otherResponseModels: new Set(),
              announcedFallbackModels: new Set(),
              assistant: {
                fallbackText: "",
                fallbackNativeItemId: `assistant:${turnInput.runId}`,
                emittedNativeItemIds: new Set(),
              },
              reasoning: {
                messageId: null,
                streamBlocks: new Map(),
                nextBlockIndex: new Map(),
                snapshotBlockIndex: new Map(),
                lastThinking: null,
                snapshots: new Set(),
                blocks: new Map(),
              },
              toolCalls: new Map(),
              workflowLaunchHandles: new Map(),
              ignoredTaskIds: new Set(),
              announcedUsageLimits: new Set(),
              authenticationFailureMessage: undefined,
              rejectedRateLimitTypes: new Set(),
              rateLimitResetTimes: new Map(),
              latestAssistantRateLimited: false,
              billingLimited: false,
              subagentsByTaskId: new Map(),
              subagentsByToolUseId: new Map(),
              subagentNodesByTaskId: new Map(),
              promptUuid,
              promptEcho: followsWake ? "confirmed" : "pending",
              promptStarted: false,
              gatedFramesBeforeEcho: 0,
              heldRootFrames: [],
              nativeWakeStarted: false,
            };
            if (promptUuid === null) return yield* followWake(context);
            const preparePrompt = yield* prepareClaudeUserMessage({
              text: providerPromptForInteraction(
                turnInput.message.text,
                turnInput.runtimePolicy.interactionMode,
              ),
              attachments: turnInput.message.attachments,
              attachmentsDir,
              fileSystem,
              uuid: promptUuid,
              ...claudeNoticeDelivery(turnInput.message, "opens"),
            });
            const { context: querySession, nativeStart } = yield* queryOpenLock.withPermit(
              openQuery(
                {
                  ...turnInput,
                  nativeThreadHasTurns:
                    turnInput.nativeThreadHasTurns ?? turnInput.providerTurnOrdinal > 1,
                  ...(turnInput.hostExecutionIdentity === undefined
                    ? {}
                    : {
                        pluginProjectId: turnInput.hostExecutionIdentity.projectId,
                      }),
                },
                nativeThreadId,
                selection,
              ),
            );
            turnInput.reportNativeStart?.({ nativeStart });
            const prompt = preparePrompt(
              yield* skillDispatch(
                turnInput,
                turnInput.message.skillInvocations,
                querySession.pluginSkills,
              ),
            );
            const userMessage =
              turnInput.appThread.sideChat?.nativeFork &&
              !turnInput.appThread.sideChat.contextCleared &&
              turnInput.providerThread.forkedFrom !== null &&
              turnInput.providerTurnOrdinal === 1
                ? withClaudeSideChatBoundary(prompt)
                : prompt;
            const applied = yield* syncHostPermissions(
              querySession,
              turnInput.providerThread,
              turnInput.hostSourceRoots,
            ).pipe(
              Effect.andThen(verifyPromptModel(querySession, selection.live)),
              Effect.mapError((cause) => querySession.startupFailure ?? cause),
            );
            yield* sdkMessageLock.withPermits(1)(
              Effect.gen(function* () {
                const failure = querySession.startupFailure;
                if (failure !== undefined) return yield* failure;
                if ((yield* Ref.get(queryContext)) !== querySession) {
                  return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: CLAUDE_PROVIDER,
                    detail: "Claude Code stopped before it could receive the prompt.",
                  });
                }
                yield* attachTurn(context, querySession);
              }),
            );
            if (querySession.verifyUltracode && applied !== null && !applied.ultracode) {
              yield* emitSystemNotice(
                context,
                `ultracode-unavailable:${context.providerTurnId}`,
                applied.ultracodeAvailable === false
                  ? "Ultracode is off for this chat: Claude Code needs dynamic workflows on (see /config in Claude Code) and a model that supports it."
                  : "Ultracode is off for this chat: Claude Code did not turn it on.",
              );
            }
            querySession.verifyUltracode = false;
            // A user turn that races a wake leaves the buffer alone: the
            // continuation run the worker queued behind this run drains it
            // afterwards with correct attribution.
            // Counted only here, so a turn that failed to start does not age reports.
            yield* startUserTurnForWakeReports(nativeThreadId);
            yield* querySession.query.offer(userMessage);
          },
          (effect, turnInput) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterTurnStartError({
                    driver: CLAUDE_PROVIDER,
                    threadId: turnInput.threadId,
                    providerThreadId: turnInput.providerThread.id,
                    runId: turnInput.runId,
                    cause,
                  }),
              ),
            ),
        );

        const interruptTurn = Effect.fn("ClaudeAdapterV2.interruptTurn")(
          function* (turnInput: ProviderAdapter.ProviderAdapterV2InterruptInput) {
            const existing = yield* Ref.get(queryContext);
            const currentTurn = yield* Ref.get(activeTurn);
            const nativeThreadId = turnInput.providerThread.nativeThreadRef?.nativeId ?? null;
            if (currentTurn === null && turnInput.requestRuntimeRestart === true) {
              // Stop after the turn settled. With no CLI process of this
              // native thread left, nothing it started is still running: its
              // roster is not authoritative any more, and the orchestrator
              // settles the items the thread still shows.
              if (nativeThreadId === null) return;
              if (existing === null || existing.nativeThreadId !== nativeThreadId) {
                yield* forgetProcessWork(nativeThreadId);
                return;
              }
              // The background shells belong to the CLI process, so closing
              // its query is what stops them.
              yield* closeLiveQueryForNativeThread(nativeThreadId, "discard");
              return;
            }
            if (currentTurn?.providerTurnId !== turnInput.providerTurnId) {
              return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                driver: CLAUDE_PROVIDER,
                detail: `Claude provider turn ${turnInput.providerTurnId} is not the active turn.`,
              });
            }
            yield* Ref.update(interruptedTurns, (current) => {
              const next = new Set(current);
              next.add(turnInput.providerTurnId);
              return next;
            });
            // With its process already gone, whoever settles the turn reads the mark.
            if (existing === null) return;
            yield* existing.query.interrupt;
            yield* existing.query.close.pipe(Effect.ignore);
            const closed = yield* Deferred.await(existing.closed).pipe(
              Effect.timeoutOption("10 seconds"),
            );
            if (Option.isSome(closed)) {
              return;
            }

            const completedAt = yield* DateTime.now;
            yield* Effect.logWarning("orchestration-v2.claude-query-interrupt-timeout", {
              providerSessionId: input.providerSessionId,
              providerThreadId: turnInput.providerThread.id,
              providerTurnId: turnInput.providerTurnId,
            });
            const ownedLiveQuery = yield* Ref.modify(queryContext, (current) =>
              current?.query === existing.query ? [true, null] : [false, current],
            );
            if (ownedLiveQuery) {
              existing.stopping = "keep";
              yield* settleClosedQuery(existing);
            } else {
              // The stream may already be finalizing while another process starts.
              yield* finalizeActiveTurn({
                context: currentTurn,
                status: "interrupted",
                completedAt,
              });
            }
            yield* Deferred.succeed(existing.closed, undefined);
          },
          (effect, turnInput) =>
            effect.pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterInterruptError({
                    driver: CLAUDE_PROVIDER,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId: turnInput.providerTurnId,
                    cause,
                  }),
              ),
            ),
        );

        const steerTurn = Effect.fn("ClaudeAdapterV2.steerTurn")(function* (
          turnInput: ProviderAdapter.ProviderAdapterV2SteerInput,
        ) {
          let targetEnded = false;
          let delivery: "not_dispatched" | "unknown" = "not_dispatched";
          return yield* Effect.gen(function* () {
            const existing = yield* Ref.get(queryContext);
            if (existing === null) {
              targetEnded = true;
              return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                driver: CLAUDE_PROVIDER,
                detail: `Claude provider thread ${turnInput.providerThread.id} has no live query.`,
              });
            }
            const currentTurn = yield* Ref.get(activeTurn);
            if (currentTurn?.providerTurnId !== turnInput.providerTurnId) {
              targetEnded = true;
              return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                driver: CLAUDE_PROVIDER,
                detail: `Claude provider turn ${turnInput.providerTurnId} is not the active turn.`,
              });
            }
            if (
              Array.from(existing.boundarySteers.values()).some(
                (steer) => steer.input.message.messageId === turnInput.message.messageId,
              )
            ) {
              delivery = "unknown";
              return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                driver: CLAUDE_PROVIDER,
                detail: "This message is still awaiting native delivery confirmation.",
              });
            }
            const boundaryUuid =
              turnInput.delivery === "boundary"
                ? yield* crypto.randomUUIDv4().pipe(Effect.filterOrFail(isClaudePromptUuid))
                : undefined;
            const preparePrompt = yield* prepareClaudeUserMessage({
              text: providerPromptForInteraction(
                turnInput.message.text,
                currentTurn.input.runtimePolicy.interactionMode,
              ),
              attachments: turnInput.message.attachments,
              priority: turnInput.delivery === "boundary" ? "next" : "now",
              ...(boundaryUuid === undefined ? {} : { uuid: boundaryUuid }),
              ...claudeNoticeDelivery(turnInput.message, "joins"),
              attachmentsDir,
              fileSystem,
            });
            const userMessage = preparePrompt(
              yield* skillDispatch(
                currentTurn.input,
                turnInput.message.skillInvocations,
                existing.pluginSkills,
              ),
            );
            if ((yield* Ref.get(activeTurn))?.providerTurnId !== turnInput.providerTurnId) {
              targetEnded = true;
              return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                driver: CLAUDE_PROVIDER,
                detail: `Claude provider turn ${turnInput.providerTurnId} is not the active turn.`,
              });
            }
            if (boundaryUuid === undefined) {
              yield* Ref.update(steeredTurns, (current) =>
                new Set(current).add(turnInput.providerTurnId),
              );
              delivery = "unknown";
              yield* existing.query.offer(userMessage);
              return;
            }
            const accepted = yield* Deferred.make<void>();
            existing.boundarySteers.set(boundaryUuid, {
              input: turnInput,
              accepted,
              pickedUp: false,
            });
            delivery = "unknown";
            yield* existing.query.offer(userMessage);
            // Local offer only writes stdin. Native queued acceptance (or stronger
            // pickup evidence) resolves this receipt; timeout/exit stays unknown.
            yield* Deferred.await(accepted).pipe(
              Effect.raceFirst(
                Deferred.await(existing.closed).pipe(
                  Effect.andThen(
                    Effect.fail(
                      new ProviderAdapter.ProviderAdapterProtocolError({
                        driver: CLAUDE_PROVIDER,
                        detail: "Claude exited before acknowledging the boundary message.",
                      }),
                    ),
                  ),
                ),
              ),
              Effect.timeout("10 seconds"),
            );
          }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterSteerRunError({
                  driver: CLAUDE_PROVIDER,
                  providerThreadId: turnInput.providerThread.id,
                  providerTurnId: turnInput.providerTurnId,
                  delivery,
                  ...(targetEnded ? { targetEnded: true as const } : {}),
                  cause,
                }),
            ),
          );
        });

        const closeSession = Effect.fnUntraced(function* () {
          const existing = yield* Ref.get(queryContext);
          if (existing !== null) {
            yield* existing.query.close.pipe(Effect.ignore);
          }
          yield* Effect.yieldNow;
          yield* queryRunner.assertComplete.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.claude-query-runner-incomplete", {
                providerSessionId: input.providerSessionId,
                cause,
              }),
            ),
          );
        });

        const closeLiveQueryForNativeThread = Effect.fnUntraced(function* (
          nativeThreadId: string,
          stopping: NonNullable<ClaudeLiveQueryContext["stopping"]>,
        ) {
          const existing = yield* Ref.get(queryContext);
          if (existing === null || existing.nativeThreadId !== nativeThreadId) {
            return;
          }

          existing.stopping = stopping;
          yield* existing.query.close.pipe(Effect.ignore);
          const closed = yield* Deferred.await(existing.closed).pipe(
            Effect.timeoutOption("10 seconds"),
          );
          if (Option.isSome(closed)) {
            return;
          }

          yield* Effect.logWarning("orchestration-v2.claude-query-close-timeout-before-fork", {
            providerSessionId: input.providerSessionId,
            nativeThreadId,
          });
          // Once ownership is dropped here, the old stream's exit skips the
          // subagent's open calls, so they end now.
          const ownedLiveQuery = yield* Ref.modify(queryContext, (current) =>
            current?.query === existing.query ? [true, null] : [false, current],
          );
          if (ownedLiveQuery) yield* settleClosedQuery(existing);
          yield* Deferred.succeed(existing.closed, undefined);
        });
        yield* Effect.addFinalizer(() => closeSession());

        /** Asks the process that runs a task to stop it, or finds that none does. */
        const stopNativeTask = Effect.fn("ClaudeAdapterV2.stopNativeTask")(function* (
          providerThread: OrchestrationV2ProviderThread,
          taskId: string,
        ) {
          const nativeId = providerThread.nativeThreadRef?.nativeId;
          const live = yield* Ref.get(queryContext);
          if (live === null || live.stopping || live.nativeThreadId !== nativeId) return undefined;
          const subagent = (yield* Ref.get(sessionSubagentsByTaskId)).get(taskId);
          if (subagent !== undefined && live.subagentsFromEarlierProcesses.has(subagent))
            return undefined;
          const isRunning =
            subagent?.task.threadId === providerThread.appThreadId &&
            subagent.task.status === "running";
          const roster = rosterForNativeThread(
            yield* Ref.get(pendingBackgroundTasksByNativeThread),
            live.nativeThreadId,
          );
          if (!isRunning && !roster.has(taskId)) return undefined;
          yield* live.query.stopTask(taskId).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterProtocolError({
                  driver: CLAUDE_PROVIDER,
                  detail: "Claude task stop failed.",
                  cause,
                }),
            ),
          );
          return live;
        });

        const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
          instanceId: adapterOptions.instanceId,
          driver: CLAUDE_PROVIDER,
          providerSessionId: input.providerSessionId,
          providerSession: session,
          getModelContextWindow: (selection) =>
            resolveClaudeCatalogContextWindowTokens(subagentModelCatalog, selection),
          events: Stream.fromEffectRepeat(BoundedQueue.take(events)),
          hasPendingBackgroundWork: Effect.gen(function* () {
            // Native queued input must keep the process alive through a late wake.
            if ((yield* Ref.get(queryContext))?.boundarySteers.size) return true;
            // Session capability: any native thread with pending work pins idle.
            for (const roster of (yield* Ref.get(pendingBackgroundTasksByNativeThread)).values()) {
              if (roster.size > 0) {
                return true;
              }
            }
            for (const subagent of (yield* Ref.get(sessionSubagentsByTaskId)).values()) {
              if (subagent.task.status === "running") {
                return true;
              }
            }
            const buffers = yield* Ref.get(wakeBuffers);
            for (const entry of buffers.values()) {
              if (
                entry.messages.some(
                  (message) =>
                    message.type === "user" ||
                    message.type === "assistant" ||
                    message.type === "result" ||
                    // An end that reached its card while the root was idle
                    // still owes the root the wake a drain delivers.
                    appliedSubagentOutcomes.has(message),
                )
              ) {
                return true;
              }
            }
            return false;
          }),
          hasPendingBackgroundWorkForThread: (providerThread) =>
            Effect.gen(function* () {
              const nativeThreadId = providerThread.nativeThreadRef?.nativeId;
              if (nativeThreadId === undefined || nativeThreadId === null) {
                return false;
              }
              // Root-run stop gate: only this native thread's roster. Session
              // subagents and wake buffers stay on the session-wide probe.
              return (
                rosterForNativeThread(
                  yield* Ref.get(pendingBackgroundTasksByNativeThread),
                  nativeThreadId,
                ).size > 0
              );
            }),
          ensureThread: Effect.fn("ClaudeAdapterV2.ensureThread")(
            function* (threadInput: ProviderAdapter.ProviderAdapterV2EnsureThreadInput) {
              const createdAt = yield* DateTime.now;
              const nativeThreadId = yield* queryRunner.allocateSessionId;
              return makeProviderThread({
                idAllocator,
                providerInstanceId: adapterOptions.instanceId,
                appThreadId: threadInput.threadId,
                providerSessionId: input.providerSessionId,
                nativeThreadId,
                now: createdAt,
              });
            },
            (effect, threadInput) =>
              effect.pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderAdapter.ProviderAdapterEnsureThreadError({
                      driver: CLAUDE_PROVIDER,
                      threadId: threadInput.threadId,
                      cause,
                    }),
                ),
              ),
          ),
          resumeThread: Effect.fn("ClaudeAdapterV2.resumeThread")(
            function* (threadInput: { readonly providerThread: OrchestrationV2ProviderThread }) {
              const nativeId = threadInput.providerThread.nativeThreadRef?.nativeId;
              const live = yield* Ref.get(queryContext);
              const liveOwnsHistory =
                live !== null && !live.stopping && live.nativeThreadId === nativeId;
              // Claude Code 2.1.223+ can resume by ID across project directories in
              // the same config home, even when the original working directory is gone.
              // Confirmed absence here triggers the portable history path. A later
              // SDK open failure in startTurn goes through Run failure settlement.
              if (nativeId && !liveOwnsHistory && queryRunner.sessionHistoryAvailable) {
                const available = yield* queryRunner
                  .sessionHistoryAvailable({
                    sessionId: nativeId,
                    cwd: session.cwd,
                    configDirectory: homePath,
                  })
                  .pipe(Effect.orElseSucceed(() => true));
                if (!available)
                  return yield* new ProviderAdapter.ProviderAdapterResumeThreadError({
                    driver: CLAUDE_PROVIDER,
                    providerSessionId: input.providerSessionId,
                    providerThreadId: threadInput.providerThread.id,
                    retryable: false,
                    cause: new ClaudeNativeSessionUnavailableError({ sessionId: nativeId }),
                  });
              }
              const updatedAt = yield* DateTime.now;
              return {
                ...threadInput.providerThread,
                providerSessionId: input.providerSessionId,
                status: "idle" as const,
                updatedAt,
              };
            },
            (effect, threadInput) =>
              effect.pipe(
                Effect.mapError((cause) =>
                  Schema.is(ProviderAdapter.ProviderAdapterResumeThreadError)(cause)
                    ? cause
                    : new ProviderAdapter.ProviderAdapterResumeThreadError({
                        driver: CLAUDE_PROVIDER,
                        providerSessionId: input.providerSessionId,
                        providerThreadId: threadInput.providerThread.id,
                        cause,
                      }),
                ),
              ),
          ),
          prewarm,
          startTurn,
          compactThread: (turnInput) =>
            startTurn({
              ...turnInput,
              message: { ...turnInput.message, text: "/compact" },
            }),
          steerTurn,
          stopTask: Effect.fn("ClaudeAdapterV2.stopTask")(function* ({ providerThread, taskId }) {
            const stopped = yield* stopNativeTask(providerThread, taskId);
            const nativeId = providerThread.nativeThreadRef?.nativeId;
            if (nativeId == null) return;
            // A process that took over meanwhile owns the roster.
            if (stopped !== undefined && (yield* Ref.get(queryContext)) !== stopped) return;
            const removed = yield* clearPendingBackgroundTask(nativeId, taskId);
            if (
              stopped !== undefined ||
              removed ||
              providerThread.pendingBackgroundTasks?.some((task) => task.taskId === taskId)
            )
              yield* emitProviderThreadRoster({ nativeThreadId: nativeId, providerThread });
          }),
          interruptTurn,
          stopSubagent: Effect.fn("ClaudeAdapterV2.stopSubagent")(function* ({
            providerThread,
            nativeTaskId,
          }) {
            if ((yield* stopNativeTask(providerThread, nativeTaskId)) !== undefined)
              return { type: "stopping" as const };
            // The process that would end a subagent still running here is gone, so only an end
            // that did arrive is one to tell.
            const subagent = (yield* Ref.get(sessionSubagentsByTaskId)).get(nativeTaskId);
            const hasEnded =
              subagent?.task.threadId === providerThread.appThreadId &&
              subagent.task.status !== "running";
            return {
              type: "ended" as const,
              output: hasEnded ? yield* readSubagent(nativeTaskId) : [],
            };
          }),
          readTaskOutput: Effect.fn("ClaudeAdapterV2.readTaskOutput")(function* ({
            providerThread,
            taskId,
          }) {
            const live = yield* Ref.get(queryContext);
            if (
              live === null ||
              live.stopping ||
              live.nativeThreadId !== providerThread.nativeThreadRef?.nativeId ||
              live.query.getTaskOutput === undefined
            )
              return null;
            const task =
              rosterForNativeThread(
                yield* Ref.get(pendingBackgroundTasksByNativeThread),
                live.nativeThreadId,
              ).get(taskId) ?? (yield* Ref.get(lastKnownOpaqueTasks)).get(taskId);
            if (task?.kind !== "command" && task?.kind !== "monitor") return null;
            return yield* live.query.getTaskOutput(taskId).pipe(
              Effect.timeout("3 seconds"),
              Effect.map((tail) => ({
                text: tail.output,
                truncated: tail.truncated,
                totalBytes: tail.total_bytes,
              })),
              Effect.catch(() => Effect.succeed(null)),
            );
          }),
          respondToRuntimeRequest: Effect.fn("ClaudeAdapterV2.respondToRuntimeRequest")(
            function* (requestInput) {
              const pending = (yield* Ref.get(pendingRuntimeRequests)).get(
                String(requestInput.requestId),
              );
              if (pending === undefined) {
                return yield* new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
                  driver: CLAUDE_PROVIDER,
                  requestId: requestInput.requestId,
                  cause: new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: CLAUDE_PROVIDER,
                    detail: `No pending Claude runtime request ${requestInput.requestId}.`,
                  }),
                });
              }
              if (pending.type === "user_input") {
                yield* Deferred.succeed(pending.answers, requestInput.answers ?? {});
                return;
              }
              if (requestInput.decision === undefined) {
                return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                  driver: CLAUDE_PROVIDER,
                  detail: "Claude execution approvals require a decision.",
                });
              }
              yield* Deferred.succeed(pending.decision, {
                decision: requestInput.decision,
                ...(requestInput.feedback === undefined ? {} : { feedback: requestInput.feedback }),
              });
            },
            (effect, requestInput) =>
              effect.pipe(
                Effect.mapError((cause) =>
                  isProviderAdapterRuntimeRequestResponseError(cause)
                    ? cause
                    : new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
                        driver: CLAUDE_PROVIDER,
                        requestId: requestInput.requestId,
                        cause,
                      }),
                ),
              ),
          ),
          reconcileTurn: (input) =>
            Effect.gen(function* () {
              const current = yield* Ref.get(activeTurn);
              const turn =
                current?.providerTurnId === input.providerTurnId
                  ? {
                      runId: current.input.runId,
                      ended: { status: "active" as const, events: [] },
                    }
                  : terminalTurnEvidence.get(input.providerTurnId);
              if (turn === undefined) return { status: "unknown" as const, events: [] };
              if (input.outputMissed !== true) return turn.ended;
              const subagentOutput: Array<ProviderAdapter.ProviderAdapterV2SubagentRead> = [];
              for (const [taskId, subagent] of yield* Ref.get(sessionSubagentsByTaskId))
                if (subagent.task.runId === turn.runId)
                  subagentOutput.push(...(yield* readSubagent(taskId)));
              return { ...turn.ended, subagentOutput };
            }),
          readThreadSnapshot: (snapshotInput) =>
            Effect.fail(
              new ProviderAdapter.ProviderAdapterReadThreadSnapshotError({
                driver: CLAUDE_PROVIDER,
                providerThreadId: snapshotInput.providerThread.id,
                cause: "Claude V2 adapter does not implement snapshots.",
              }),
            ),
          rollbackThread: Effect.fn("ClaudeAdapterV2.rollbackThread")(
            function* (rollbackInput) {
              const currentTurn = yield* Ref.get(activeTurn);
              if (currentTurn !== null) {
                return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                  driver: CLAUDE_PROVIDER,
                  detail: `Cannot roll back Claude provider thread ${rollbackInput.providerThread.id} while provider turn ${currentTurn.providerTurnId} is active.`,
                });
              }

              const nativeThreadId = yield* getNativeThreadId(rollbackInput.providerThread);
              yield* closeLiveQueryForNativeThread(nativeThreadId, "keep");
              const now = yield* DateTime.now;

              if (rollbackInput.target.type === "thread_start") {
                const resetNativeThreadId = yield* queryRunner.allocateSessionId;
                return {
                  providerThread: {
                    ...makeProviderThread({
                      idAllocator,
                      providerInstanceId: adapterOptions.instanceId,
                      appThreadId: rollbackInput.providerThread.appThreadId,
                      ...(rollbackInput.providerThread.ownerNodeId === null
                        ? {}
                        : { ownerNodeId: rollbackInput.providerThread.ownerNodeId }),
                      providerSessionId: input.providerSessionId,
                      nativeThreadId: resetNativeThreadId,
                      ...(rollbackInput.providerThread.forkedFrom === null
                        ? {}
                        : { forkedFrom: rollbackInput.providerThread.forkedFrom }),
                      now,
                    }),
                    handoffIds: rollbackInput.providerThread.handoffIds,
                    ...(rollbackInput.providerThread.chatGrants === undefined
                      ? {}
                      : { chatGrants: rollbackInput.providerThread.chatGrants }),
                  },
                  providerTurns: [],
                  messages: [],
                  runtimeRequests: [],
                };
              }

              const resumeSessionAt = yield* resolveClaudeRollbackResumeSessionAt(rollbackInput);
              return {
                providerThread: {
                  ...rollbackInput.providerThread,
                  providerSessionId: input.providerSessionId,
                  nativeConversationHeadRef:
                    resumeSessionAt === null
                      ? null
                      : {
                          driver: CLAUDE_PROVIDER,
                          nativeId: resumeSessionAt,
                          strength: "weak" as const,
                        },
                  status: "idle" as const,
                  lastRunOrdinal: rollbackInput.target.appRunOrdinal,
                  updatedAt: now,
                },
                providerTurns: [],
                messages: [],
                runtimeRequests: [],
              };
            },
            (effect, rollbackInput) =>
              effect.pipe(
                Effect.mapError((cause) =>
                  isProviderAdapterRollbackThreadError(cause)
                    ? cause
                    : new ProviderAdapter.ProviderAdapterRollbackThreadError({
                        driver: CLAUDE_PROVIDER,
                        providerThreadId: rollbackInput.providerThread.id,
                        cause,
                      }),
                ),
              ),
          ),
          forkThread: Effect.fn("ClaudeAdapterV2.forkThread")(
            function* (forkInput) {
              const currentTurn = yield* Ref.get(activeTurn);
              if (currentTurn !== null) {
                return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                  driver: CLAUDE_PROVIDER,
                  detail: `Cannot fork Claude provider thread ${forkInput.sourceProviderThread.id} while provider turn ${currentTurn.providerTurnId} is active.`,
                });
              }

              const sourceNativeThreadId = yield* getNativeThreadId(forkInput.sourceProviderThread);
              yield* closeLiveQueryForNativeThread(sourceNativeThreadId, "keep");
              const upToMessageId = yield* resolveClaudeForkUpToMessageId(forkInput);
              const forkOptions: ForkSessionOptions = {
                ...(input.runtimePolicy.cwd === null ? {} : { dir: input.runtimePolicy.cwd }),
                ...(upToMessageId === undefined ? {} : { upToMessageId }),
              };
              const forked = yield* queryRunner.forkSession({
                ...(instanceConfigDirectory === undefined
                  ? {}
                  : { configDirectory: instanceConfigDirectory }),
                sessionId: sourceNativeThreadId,
                options: forkOptions,
                threadId: forkInput.targetThreadId,
                providerSessionId: input.providerSessionId,
              });
              yield* Ref.update(openedNativeThreads, (current) => {
                const updated = new Set(current);
                updated.add(forked.sessionId);
                return updated;
              });
              const now = yield* DateTime.now;
              return makeProviderThread({
                idAllocator,
                providerInstanceId: adapterOptions.instanceId,
                appThreadId: forkInput.targetThreadId,
                ownerNodeId: forkInput.ownerNodeId ?? null,
                providerSessionId: input.providerSessionId,
                nativeThreadId: forked.sessionId,
                forkedFrom: {
                  providerThreadId: forkInput.sourceProviderThread.id,
                  ...(forkInput.providerTurnId === undefined
                    ? {}
                    : { providerTurnId: forkInput.providerTurnId }),
                },
                now,
              });
            },
            (effect, forkInput) =>
              effect.pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderAdapter.ProviderAdapterForkThreadError({
                      driver: CLAUDE_PROVIDER,
                      providerThreadId: forkInput.sourceProviderThread.id,
                      cause,
                    }),
                ),
              ),
          ),
        };

        return runtime;
      },
      (effect, input) =>
        effect.pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterOpenSessionError({
                driver: CLAUDE_PROVIDER,
                providerSessionId: input.providerSessionId,
                cause,
              }),
          ),
        ),
    ),
  });
});

export type ClaudeAdapterV2DriverEnv =
  | ClaudeAgentSdkQueryRunner
  | Crypto.Crypto
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | Path.Path
  | ServerConfig.ServerConfig;

export const createClaudeAdapterV2 = Effect.fn("ClaudeAdapterV2Driver.create")(
  function* (
    input: ProviderAdapterDriverCreateInput<ClaudeSettings>,
    hooks: Pick<ClaudeAdapterV2Options, "modelCatalog" | "scopedLimitNames" | "onUsageLimits"> = {},
  ) {
    const { instanceId, environment, enabled, config } = input;
    const fileSystem = yield* FileSystem.FileSystem;
    const hostEnvironment = yield* HostProcess.Environment;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const queryRunner = yield* ClaudeAgentSdkQueryRunner;
    const serverConfig = yield* ServerConfig.ServerConfig;
    const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    const baseEnvironment = yield* mergeProviderInstanceEnvironment(environment, {
      isolated: config.isolated,
      host: hostEnvironment,
    });
    const claudeEnvironment = yield* makeClaudeEnvironment(config, baseEnvironment);
    const path = yield* Path.Path;
    const crypto = yield* Crypto.Crypto;
    const binaryPath = config.isolated
      ? ""
      : yield* resolveClaudeSdkExecutablePath(
          expandHomePath(config.binaryPath, yield* HostProcess.HomeDirectory),
          claudeEnvironment,
        );
    return yield* makeClaudeAdapterV2({
      instanceId,
      settings: { ...config, enabled, binaryPath },
      environment: claudeEnvironment,
      attachmentsDir: serverConfig.attachmentsDir,
      fileSystem,
      path,
      crypto,
      idAllocator,
      queryRunner,
      continuationRequests,
      ...hooks,
    });
  },
  (effect, input, _hooks) =>
    effect.pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterDriverCreateError({
            driver: CLAUDE_PROVIDER,
            instanceId: input.instanceId,
            detail: "Failed to create Claude Agent SDK adapter.",
            cause,
          }),
      ),
    ),
);

export const ClaudeAdapterV2Driver: ProviderAdapterDriver<
  ClaudeSettings,
  ClaudeAdapterV2DriverEnv
> = {
  driverKind: CLAUDE_PROVIDER,
  configSchema: ClaudeSettings,
  defaultConfig: (): ClaudeSettings => DEFAULT_CLAUDE_SETTINGS,
  create: (input) => createClaudeAdapterV2(input, {}),
};
