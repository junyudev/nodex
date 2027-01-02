import { systemPromptPluginIds } from "../../../../../src/shared/agent-plugins/session-plugins.ts";
import { makeCodexDesktopToolAttachments } from "../../../../../src/shared/desktop-tool-attachment.ts";
import {
  extractCodexAppServerVersion,
  isCodexAppServerVersionAtLeast,
} from "../../../../../src/shared/codex-app-server-version.ts";
import { codexDesktopToolItemActivity } from "@nodex/provider-core/server/desktopToolActivity";
import type { DesktopTurnObservation } from "@nodex/provider-core/server/ExecutionHost";
import { makeProviderEventBuffer } from "../ProviderEventBuffer.ts";
import type { CodexErrorInfo } from "../../../../codex-app-server-protocol/src/v2/CodexErrorInfo.ts";
import * as PubSub from "effect/PubSub";
import { revertCodexThread, revertCodexThreadTurns } from "../../provider/CodexThreadRevert.ts";
import { historyResponseItems } from "@nodex/provider-core/server/handoffBudget";
import {
  makeProviderTextDeltaCoalescer,
  type ProviderTextDeltaUpdate,
} from "./ProviderTextDeltaCoalescer.ts";
import { NativeThreadTables } from "./NativeThreadTables.ts";
import { UnrecordedReports, type UnrecordedItem } from "./UnrecordedReports.ts";
import {
  mcpToolPresentation,
  type McpToolPresentation,
} from "../../provider/CodexToolPresentation.ts";
import {
  CodexRequestClock,
  codexRequestTokens,
  codexSpeed,
} from "../../provider/CodexModelRequests.ts";
import {
  makeCodexTurnTokenUsageState,
  getCodexTurnAccumulator,
  accumulateCodexTurnTokenUsage,
  completeCodexTurnTokenUsage,
  type CodexTurnTokenUsageState,
} from "../../provider/CodexTurnTokenUsage.ts";
import type { ManagedServerProvider } from "@nodex/provider-core/server/snapshot";
import type { CodexEffectiveRuntime } from "../../provider/CodexManagedRuntime.ts";
import * as ExecutionHost from "@nodex/provider-core/server/ExecutionHost";
import {
  withCodexAppServerClient,
  buildCodexInitializeParams,
  codexAppServerEnvironment,
} from "../../provider/CodexProvider.ts";
import {
  codexRateLimitsToUpdate,
  mergeCodexRateLimits,
  codexUsageLimitResetAt,
  type CodexRateLimitSnapshot,
} from "../../provider/codexUsageLimits.ts";
import {
  CodexSettings,
  defaultInstanceIdForDriver,
  isOrchestrationV2WorkActive,
  OrchestrationV2ProviderGoal,
  ProviderDriverKind,
  type ProviderSetupError,
} from "@nodex/runtime-contracts";
import { SKILL_MENTION_PATTERN } from "@nodex/runtime-shared/composerInlineTokens";
import { AgentScope } from "@nodex/runtime-shared/AgentScope";
import * as KeyedLock from "@nodex/runtime-shared/KeyedLock";
import * as HostProcess from "@nodex/runtime-shared/HostProcess";
import {
  makeCodexWindowsSandbox,
  requireCodexWindowsSandbox,
  type CodexWindowsSandbox,
} from "../../provider/CodexWindowsSandbox.ts";
import { dynamicToolTitle } from "@nodex/runtime-shared/toolActivity";
import { fileChangeDetail, fileChangeItemFields } from "@nodex/runtime-shared/fileChanges";
import {
  getModelSelectionStringOptionValue,
  modelSelectionsEqual,
} from "@nodex/runtime-shared/model";
import { resolveSpawnCommand } from "@nodex/runtime-shared/shell";
import type {
  ChatAttachment,
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ExecutionNode,
  OrchestrationV2AnswerModeration,
  OrchestrationV2MemoryCitation,
  OrchestrationV2CommandAction,
  ModelSelection,
  MessageId,
  OrchestrationV2PlanArtifact,
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderFailure,
  OrchestrationV2ProviderRetry,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2PlanStep,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
  ProviderApprovalDecision,
  ProviderApprovalOption,
  ProviderRequestKind,
  RuntimeMode,
  ProviderUserInputAnswers,
  ProviderTurnId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
} from "@nodex/runtime-contracts";
import { CODEX_RESPONSE_TOO_LARGE } from "@nodex/provider-core/server/nativeInteraction";
import * as CodexClient from "effect-codex-app-server/client";
import * as CodexErrors from "effect-codex-app-server/errors";
import * as CodexSchema from "effect-codex-app-server/schema";
import { codexWebSearchFields, type CodexWebSearchItem } from "./CodexWebSearch.ts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Queue from "effect/Queue";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { ThreadTurnsListParams } from "@nodex/codex-app-server-protocol/v2/ThreadTurnsListParams";
import type { ThreadBackgroundTerminal } from "@nodex/codex-app-server-protocol/v2/ThreadBackgroundTerminal";
import type { ThreadBackgroundTerminalsListResponse } from "@nodex/codex-app-server-protocol/v2/ThreadBackgroundTerminalsListResponse";
import type { ThreadBackgroundTerminalsTerminateResponse } from "@nodex/codex-app-server-protocol/v2/ThreadBackgroundTerminalsTerminateResponse";

import { fileURLToPath } from "node:url";
import {
  resolveAttachmentPath,
  resolveAttachmentPathById,
  resolveOriginalAttachmentPath,
} from "../../attachmentStore.ts";
import { parseBase64DataUrl } from "../../imageMime.ts";
import { keepViewedImage, type ViewedPictureSource } from "../viewedImageCopy.ts";
import { getCodexServiceTierOptionValue } from "../../codexModelOptions.ts";
import { ServerConfig } from "../../config.ts";
import { expandHomePath } from "@nodex/provider-core/server/pathExpansion";
import {
  buildCodexAdditionalContext,
  buildCodexDeveloperInstructions,
} from "../../provider/CodexDeveloperInstructions.ts";
import {
  codexMcpElicitationQuestions,
  codexMcpElicitationResponse,
  codexMcpApprovalOptions,
  codexMcpApprovalResponse,
  isCodexMcpPermissionRequest,
} from "../../provider/CodexMcpElicitation.ts";
import {
  materializeCodexShadowHome,
  resolveCodexHomeLayout,
} from "../../provider/Drivers/CodexHomeLayout.ts";
import {
  boundProviderEventForLogging,
  shouldPersistProviderEvent,
} from "../../provider/EventNdjsonLogger.ts";
import * as ProviderEventLoggers from "@nodex/provider-core/server/ProviderEventLoggers";
import { codexAppServerArgs, resolveCodexLaunchArgs } from "../../provider/codexLaunchArgs.ts";
import { mergeProviderInstanceEnvironment } from "@nodex/provider-core/server/instanceEnvironment";
import * as McpProviderSession from "@nodex/provider-core/server/mcpSession";
import * as McpProviderSessions from "@nodex/provider-core/server/McpProviderSessions";
import {
  MCP_APP_EXTENSION_ID,
  MCP_APP_MIME_TYPE,
  MCP_APP_OUTPUT_KEY,
  MCP_APP_RESOURCE_SCHEME,
} from "@nodex/runtime-shared/mcpApp";
import { snapshotMcpApp } from "../../mcpApps/McpAppSnapshot.ts";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@nodex/provider-core/server/adapterDriver";
import * as ProviderContinuationRequests from "@nodex/provider-core/server/ProviderContinuationRequests";
import { backgroundWorkNotification } from "@nodex/provider-core/server/notification";
import {
  makeProviderFailure,
  makeProviderFailureTurnItem,
  makeProviderRetryTurnItem,
} from "@nodex/provider-core/server/failure";
import { turnScopedSelectionTransition } from "@nodex/provider-core/server/selectionTransition";
import {
  isAudioInputAttachment,
  isProviderNativeImageAttachment,
  providerMessageTextWithAttachmentPaths,
} from "@nodex/provider-core/server/attachmentPrompt";
import {
  makeSubagentChildThread,
  makeSubagentConversationArtifacts,
  subagentThreadTitle,
} from "@nodex/provider-core/server/subagentProjection";
import * as IdAllocator from "@nodex/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@nodex/provider-core/server/ProviderAdapter";
import { NODEX_APP_MCP_SERVER } from "../../mcp/NodexAppMcpServer.ts";
import { APP_TOOLS_PROVIDER_TIMEOUT_MS } from "@nodex/runtime-shared/nodexAppMcp";
import { AGENT_RUNTIME_CODEX_THREAD_SOURCE } from "../../nodex/CodexThreadSource.ts";
import { SIDE_CHAT_BOUNDARY_TEXT } from "../../nodex/SideChat.ts";
import {
  codexAsyncQuestionId,
  isCodexSteerTargetEnded,
  parseSteerTurnMismatchActualTurnId,
} from "../../nodex/CodexConventions.ts";

const CODEX_PROVIDER = ProviderDriverKind.make("codex");
export const CODEX_DRIVER_KIND = CODEX_PROVIDER;
export const CODEX_DEFAULT_INSTANCE_ID = defaultInstanceIdForDriver(CODEX_DRIVER_KIND);

type CodexFileChangeKinds = Readonly<
  Record<string, CodexSchema.V2ItemStartedNotification__PatchChangeKind>
>;

/** Describe proposed paths and operations without retaining patch bodies. */
export function codexFileChangeApprovalPrompt(input: {
  readonly reason?: string | null | undefined;
  readonly grantRoot?: string | null | undefined;
  readonly fileChanges?: CodexFileChangeKinds | undefined;
}): string | undefined {
  const entries = Object.entries(input.fileChanges ?? {}).toSorted(([left], [right]) =>
    left.localeCompare(right),
  );
  if (entries.length > 0) {
    const described = entries.slice(0, 20).map(([path, change]) => {
      const movePath = change.type === "update" ? change.move_path : undefined;
      return movePath ? `${change.type} ${path} -> ${movePath}` : `${change.type} ${path}`;
    });
    const remaining = entries.length - described.length;
    return remaining > 0 ? `${described.join("\n")}\n+${remaining} more` : described.join("\n");
  }
  return input.grantRoot?.trim() || input.reason?.trim() || undefined;
}

type CodexFileUpdateChange = Extract<
  CodexSchema.V2ItemCompletedNotification__ThreadItem,
  { type: "fileChange" }
>["changes"][number];

/** One Codex file update as a recorded file change; a moved file keeps its source path. */
export function codexFileChangeDetail(change: CodexFileUpdateChange) {
  const { kind, path, diff } = change;
  const detail =
    kind.type === "update" && kind.move_path
      ? fileChangeDetail({ operation: "move", path: kind.move_path, oldPath: path, diff })
      : fileChangeDetail({
          operation: kind.type === "update" ? "modify" : kind.type,
          path,
          diff,
        });
  return detail === null ? [] : [detail];
}

// Reasoning effort changes future generation, not the existing context's tokenizer
// or model window. All other option changes remain untrusted until new telemetry.
export function canReuseCodexContextUsage(previous: ModelSelection, next: ModelSelection): boolean {
  return modelSelectionsEqual(
    {
      ...previous,
      options: (previous.options ?? []).filter((option) => option.id !== "reasoningEffort"),
    },
    { ...next, options: (next.options ?? []).filter((option) => option.id !== "reasoningEffort") },
  );
}

export function codexProviderTurnTokenUsage(
  tokenUsage: CodexSchema.V2ThreadTokenUsageUpdatedNotification["tokenUsage"],
  updatedAt: string,
) {
  return {
    usedTokens: Math.max(0, tokenUsage.last.totalTokens),
    maxTokens: tokenUsage.modelContextWindow ?? null,
    inputTokens: Math.max(0, tokenUsage.last.inputTokens),
    cachedInputTokens: Math.max(0, tokenUsage.last.cachedInputTokens),
    outputTokens: Math.max(0, tokenUsage.last.outputTokens),
    reasoningOutputTokens: Math.max(0, tokenUsage.last.reasoningOutputTokens),
    updatedAt,
  };
}
const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});
const CODEX_ASSISTANT_DELTA_FLUSH_INTERVAL_MS = 50;

// Only the item carries the growing text. Emit the node on first sight for routing and
// on settlement, including completions with no previous delta.
const textNodeChanged = ({ completed, textAppend }: ProviderTextDeltaUpdate) =>
  completed || textAppend?.offset === 0;

const CODEX_COMMAND_OUTPUT_TAIL_BYTES = 8 * 1024;

/**
 * Whether a finished hook has anything to show. Most run on every tool call and succeed silently,
 * and context a hook injected is for the model alone, so those leave no record. A status message
 * does not count: it is the hook's configured label, the same on every run.
 */
const codexHookRunHasOutcome = (run: {
  readonly status: string;
  readonly entries: ReadonlyArray<{ readonly kind: string }>;
}): boolean =>
  run.status !== "running" &&
  (run.status !== "completed" || run.entries.some((entry) => entry.kind !== "context"));

export interface CodexCommandOutputTail {
  readonly bytes: Buffer;
  readonly totalBytes: number;
}

/** Retains a UTF-8 suffix without allocating an unbounded encoded chunk or accumulator. */
export function appendCodexCommandOutput(
  previous: CodexCommandOutputTail | undefined,
  delta: string,
): CodexCommandOutputTail {
  const deltaBytes = Buffer.byteLength(delta, "utf8");
  const totalBytes = (previous?.totalBytes ?? 0) + deltaBytes;
  let start = 0;
  if (deltaBytes > CODEX_COMMAND_OUTPUT_TAIL_BYTES) {
    start = delta.length;
    let retainedBytes = 0;
    while (start > 0) {
      let next = start - 1;
      const code = delta.charCodeAt(next);
      let width = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : 3;
      const lead = delta.charCodeAt(next - 1);
      if (code >= 0xdc00 && code <= 0xdfff && lead >= 0xd800 && lead <= 0xdbff) {
        next -= 1;
        width = 4;
      }
      if (retainedBytes + width > CODEX_COMMAND_OUTPUT_TAIL_BYTES) break;
      retainedBytes += width;
      start = next;
    }
  }
  const chunk = Buffer.from(delta.slice(start), "utf8");
  if (previous === undefined || deltaBytes >= CODEX_COMMAND_OUTPUT_TAIL_BYTES)
    return { bytes: chunk, totalBytes };
  let prefixStart = Math.max(
    0,
    previous.bytes.length + chunk.length - CODEX_COMMAND_OUTPUT_TAIL_BYTES,
  );
  while (prefixStart < previous.bytes.length && (previous.bytes[prefixStart]! & 0xc0) === 0x80)
    prefixStart += 1;
  return { bytes: Buffer.concat([previous.bytes.subarray(prefixStart), chunk]), totalBytes };
}

const CodexBackgroundTerminalTerminateResponse = Schema.Struct({
  terminated: Schema.Boolean,
}) satisfies Schema.Codec<ThreadBackgroundTerminalsTerminateResponse>;
const CodexBackgroundTerminalsListResponse = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      processId: Schema.String,
      itemId: Schema.String,
      command: Schema.String,
    }),
  ),
  nextCursor: Schema.NullOr(Schema.String),
}) satisfies Schema.Codec<
  Omit<ThreadBackgroundTerminalsListResponse, "data"> & {
    readonly data: ReadonlyArray<CodexBackgroundTerminal>;
  }
>;
type CodexBackgroundTerminalsListPage = typeof CodexBackgroundTerminalsListResponse.Type;
type CodexBackgroundTerminal = Pick<ThreadBackgroundTerminal, "processId" | "itemId" | "command">;
const decodeCodexBackgroundTerminalTerminateResponse = Schema.decodeUnknownEffect(
  CodexBackgroundTerminalTerminateResponse,
);
const decodeCodexBackgroundTerminalsListResponse = Schema.decodeUnknownEffect(
  CodexBackgroundTerminalsListResponse,
);
const CODEX_CLIENT_CAPABILITIES = {
  experimentalApi: true,
  optOutNotificationMethods: ["turn/diff/updated"],
  // Declares MCP Apps support (SEP-1724 extension negotiation), so servers
  // attach their UI resources and Codex reports them on tool call items.
  extensions: { [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] } },
} as const;

export const CodexProviderCapabilitiesV2 = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: true,
    supportsModelSwitchInSession: true,
    supportsRuntimeModeSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,

    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: true,
    canRollbackThread: true,
    canForkThread: true,
    canForkFromTurn: true,
    canForkFromSubagentThread: true,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: true,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsActiveSteering: true,
    supportsBoundarySteering: true,
    supportsSteeringByInterruptRestart: true,
    supportsQueuedMessages: true,
    supportsEmptyContinuation: true,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: true,
    streamsToolOutput: true,
    streamsPlanText: true,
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
    supportsApplyPatchApproval: true,
    approvalsHaveNativeRequestIds: true,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: true,
  },
  planning: {
    emitsPlanUpdated: true,
    // Codex keeps `update_plan` off unless asked, and that list can neither state a goal nor follow a
    // delegated task, so Nodex gives the Agent `update_steps`.
    emitsTodoList: false,
    emitsProposedPlan: true,
    supportsStructuredQuestions: true,
    planDeltasHaveItemIds: true,
  },
  subagents: {
    supportsSubagents: true,
    exposesSubagentThreadIds: true,
    emitsSubagentLifecycle: true,
    canWaitForSubagents: true,
    canForkSubagentThread: true,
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
    providerCanReadConversationSnapshot: true,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "strong",
    nativeItemIds: "strong",
    nativeRequestIds: "strong",
  },
  runtimePolicy: {
    enforcement: "native",
  },
} satisfies OrchestrationV2ProviderCapabilities;

function toProtocolError(
  detail: string,
  payload?: unknown,
): ProviderAdapter.ProviderAdapterProtocolError {
  return new ProviderAdapter.ProviderAdapterProtocolError({
    driver: CODEX_PROVIDER,
    detail,
    ...(payload === undefined ? {} : { payload }),
  });
}

function normalizeCodexCause(error: unknown): unknown {
  return error;
}

function codexTimestamp(seconds: number | null | undefined): DateTime.Utc {
  return seconds === null || seconds === undefined
    ? DateTime.nowUnsafe()
    : DateTime.makeUnsafe(seconds * 1000);
}

function codexUserMessageText(
  content: ReadonlyArray<CodexSchema.V2ItemCompletedNotification__UserInput>,
): string {
  return content
    .flatMap((item) => (item.type === "text" ? [item.text] : []))
    .join("\n")
    .trim();
}

function mapCodexTurnStatus(
  status: CodexSchema.V2TurnCompletedNotification__TurnStatus,
): OrchestrationV2ProviderTurn["status"] {
  switch (status) {
    case "completed":
      return "completed";
    case "interrupted":
      return "interrupted";
    case "failed":
      return "failed";
    case "inProgress":
      return "running";
  }
}

function providerTurnStatusToTerminal(
  status: OrchestrationV2ProviderTurn["status"],
): Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "turn.terminal" }>["status"] {
  switch (status) {
    case "completed":
      return "completed";
    case "interrupted":
      return "interrupted";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "pending":
    case "running":
      return "failed";
  }
}

function codexItemStatus(status: "inProgress" | "completed" | "failed" | "declined"): {
  readonly node: OrchestrationV2ExecutionNode["status"];
  readonly turnItem: OrchestrationV2TurnItem["status"];
  readonly completed: boolean;
} {
  switch (status) {
    case "inProgress":
      return { node: "running", turnItem: "running", completed: false };
    case "completed":
      return {
        node: "completed",
        turnItem: "completed",
        completed: true,
      };
    case "failed":
      return { node: "failed", turnItem: "failed", completed: true };
    case "declined":
      return {
        node: "cancelled",
        turnItem: "cancelled",
        completed: true,
      };
  }
}

/**
 * The composers let a skill be typed with any currency sigil (`€review`), but
 * Codex only parses `$name` as a skill mention. Rewrite the sigil so the skill
 * runs; currency amounts like `€20` do not match and stay prose.
 */
export function codexSkillMentionText(text: string): string {
  return text.replace(SKILL_MENTION_PATTERN, "$1$$$2");
}

const BACKGROUND_COMMAND_DETAIL_COMMAND_MAX_LENGTH = 200;
const BACKGROUND_COMMAND_DETAIL_OUTPUT_TAIL_MAX_LENGTH = 1_000;

export function codexBackgroundCommandDetail(item: {
  readonly command: string;
  readonly exitCode?: number | null | undefined;
  readonly aggregatedOutput?: string | null | undefined;
}): string {
  const command =
    item.command.length > BACKGROUND_COMMAND_DETAIL_COMMAND_MAX_LENGTH
      ? `${item.command.slice(0, BACKGROUND_COMMAND_DETAIL_COMMAND_MAX_LENGTH)}...`
      : item.command;
  const exit =
    item.exitCode === null || item.exitCode === undefined ? "" : ` (exit ${item.exitCode})`;
  const output = (item.aggregatedOutput ?? "").trimEnd();
  const outputTail =
    output.length > BACKGROUND_COMMAND_DETAIL_OUTPUT_TAIL_MAX_LENGTH
      ? `...${output.slice(-BACKGROUND_COMMAND_DETAIL_OUTPUT_TAIL_MAX_LENGTH)}`
      : output;
  const header = `Background command completed${exit}: ${command}`;
  return outputTail.length === 0 ? header : `${header}\n\nOutput tail:\n${outputTail}`;
}

export interface CodexDynamicToolProjection extends McpToolPresentation {
  readonly mcpToolCall?: Extract<CodexDynamicToolItem, { readonly type: "mcpToolCall" }>;
  readonly toolName: string;
  readonly title?: string;
  readonly input: unknown;
  readonly output?: unknown;
  readonly status: OrchestrationV2TurnItem["status"];
}

function codexMcpToolOutput(
  item: Extract<CodexDynamicToolItem, { readonly type: "mcpToolCall" }>,
): unknown | undefined {
  const resultOutput =
    item.result === null || item.result === undefined
      ? undefined
      : item.result.structuredContent !== null && item.result.structuredContent !== undefined
        ? item.result.structuredContent
        : item.result.content;

  if (item.error === null || item.error === undefined) {
    return resultOutput;
  }
  return resultOutput === undefined
    ? { error: item.error.message }
    : { error: item.error.message, result: resultOutput };
}

// Reading an app's resource is one MCP round trip; a server that hangs must not
// hold the item (and the run's ingestion) open.
const MCP_APP_CAPTURE_TIMEOUT = "20 seconds";

/** The UI resource a completed Codex MCP tool call names, under any field Codex reports it in. */
function codexMcpAppResourceUri(item: CodexDynamicToolItem): string | undefined {
  if (item.type !== "mcpToolCall") return undefined;
  const uri = item.mcpAppUi?.resourceUri ?? item.mcpAppResourceUri ?? item.appContext?.resourceUri;
  return typeof uri === "string" && uri.startsWith(MCP_APP_RESOURCE_SCHEME) ? uri : undefined;
}

function codexDynamicToolOutput(
  item: Extract<CodexDynamicToolItem, { readonly type: "dynamicToolCall" }>,
): unknown | undefined {
  if (item.contentItems !== null && item.contentItems !== undefined) {
    return item.contentItems;
  }
  return item.success === false ? { success: false } : undefined;
}

export const projectCodexDynamicToolItem = Effect.fn("CodexAdapterV2.projectDynamicToolItem")(
  function* (
    item: CodexDynamicToolItem,
  ): Effect.fn.Return<CodexDynamicToolProjection, never, Crypto.Crypto> {
    const output =
      item.type === "mcpToolCall"
        ? item.server === "nodex_app"
          ? codexMcpToolOutput(item)
          : undefined
        : codexDynamicToolOutput(item);
    const toolName =
      item.type === "mcpToolCall"
        ? `${item.server}.${item.tool}`
        : [trimText(item.namespace), item.tool].filter(Boolean).join(".");
    const presentation: McpToolPresentation =
      item.type === "mcpToolCall" ? yield* mcpToolPresentation(item) : {};
    const title = dynamicToolTitle(toolName, item.arguments) ?? presentation.title;
    const projection: CodexDynamicToolProjection = {
      ...presentation,
      ...(item.type === "mcpToolCall" ? { mcpToolCall: item } : {}),
      toolName,
      ...(title ? { title } : {}),
      input: item.arguments,
      status: codexItemStatus(item.status).turnItem,
    };
    return output === undefined ? projection : { ...projection, output };
  },
);

export type CodexPictureItem = Extract<
  | CodexSchema.V2ItemStartedNotification__ThreadItem
  | CodexSchema.V2ItemCompletedNotification__ThreadItem,
  { readonly type: "imageView" | "imageGeneration" }
>;

type CodexGeneratedPicture = Extract<CodexPictureItem, { type: "imageGeneration" }>;
type CodexPictureProjectionInput =
  | Pick<Extract<CodexPictureItem, { type: "imageView" }>, "type" | "id" | "path">
  | (Pick<
      CodexGeneratedPicture,
      "type" | "id" | "status" | "failure" | "savedPath" | "revisedPrompt" | "generationId"
    > &
      (
        | Pick<Extract<CodexGeneratedPicture, { fileId: string }>, "fileId">
        | Pick<Extract<CodexGeneratedPicture, { result: string }>, "result">
      ));

/** A file the app-server named, in either of its path spellings; never a picture's inline bytes. */
function codexPicturePath(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.startsWith("data:")) return undefined;
  let path = trimmed;
  if (trimmed.startsWith("file:")) {
    try {
      path = fileURLToPath(trimmed);
    } catch {
      return undefined;
    }
  }
  return path.length <= 4096 && !/[\r\n]/u.test(path) ? path : undefined;
}

/**
 * A picture Codex viewed or generated is a tool step whose own attachment keeps the picture, as a
 * file read does on other Agents: its preview names the file, and its source says where the
 * picture's bytes are, inline in the item or in that file.
 */
export function projectCodexPictureItem(item: CodexPictureProjectionInput): {
  readonly projection: Pick<
    Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>,
    "toolName" | "title" | "input" | "output" | "viewedImagePath"
  > & { readonly status: "running" | "completed" | "failed" };
  readonly source: ViewedPictureSource | undefined;
} {
  if (item.type === "imageView") {
    const path = codexPicturePath(item.path);
    const inline = path === undefined ? parseBase64DataUrl(item.path) : null;
    return {
      projection: {
        toolName: "imageView",
        title: "View image",
        input: path === undefined ? {} : { path },
        status: "completed",
        ...(path === undefined ? {} : { viewedImagePath: path }),
      },
      source:
        inline !== null
          ? { type: "data", name: "Image", mimeType: inline.mimeType, base64: inline.base64 }
          : path === undefined
            ? undefined
            : { type: "file", path },
    };
  }
  const status =
    item.status === "completed" && item.failure == null
      ? "completed"
      : item.status === "failed" || item.failure != null
        ? "failed"
        : "running";
  const savedPath = status === "completed" ? codexPicturePath(item.savedPath) : undefined;
  const result =
    "result" in item && typeof item.result === "string" && item.result.length > 0
      ? item.result
      : undefined;
  const prompt = trimText(item.revisedPrompt);
  const locator = `codex-image:${"fileId" in item ? item.fileId : (item.generationId ?? item.id)}`;
  return {
    projection: {
      toolName: "imageGeneration",
      title: "Generate image",
      input: prompt === undefined ? {} : { prompt },
      ...(item.failure?.type === "usageLimitExceeded"
        ? { output: "Image generation reached its usage limit." }
        : {}),
      status,
    },
    source:
      status !== "completed"
        ? undefined
        : result !== undefined
          ? {
              type: "data",
              name: savedPath?.split(/[\\/]/u).at(-1) || "Generated image.png",
              mimeType: "image/png",
              base64: result,
              locator,
              ...(savedPath === undefined ? {} : { fallbackPath: savedPath }),
            }
          : savedPath === undefined
            ? {
                type: "unavailable",
                name: "Generated image.png",
                locator: `codex-image:${"fileId" in item ? item.fileId : (item.generationId ?? item.id)}`,
              }
            : { type: "file", path: savedPath },
  };
}

function codexNativeItemRef(nativeItemId: string) {
  return {
    driver: CODEX_PROVIDER,
    nativeId: nativeItemId,
    strength: "strong" as const,
  };
}

function trimText(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function nonEmptyText(value: string | null | undefined, fallback: string): string {
  return trimText(value) ?? fallback;
}

function codexPlanStepStatus(
  status: CodexSchema.V2TurnPlanUpdatedNotification__TurnPlanStepStatus,
): OrchestrationV2PlanStep["status"] {
  switch (status) {
    case "completed":
      return "completed";
    case "inProgress":
      return "running";
    case "pending":
      return "pending";
  }
}

function answerValueToStrings(value: unknown): ReadonlyArray<string> {
  if (Array.isArray(value)) {
    return value.map((item) => String(item));
  }
  if (typeof value === "string") {
    return [value];
  }
  if (value === null || value === undefined) {
    return [];
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return [String(value)];
  }
  return [JSON.stringify(value)];
}

function toCodexUserInputAnswers(
  answers: ProviderUserInputAnswers,
  allowedQuestionIds: ReadonlySet<string>,
): CodexSchema.ToolRequestUserInputResponse["answers"] {
  return Object.fromEntries(
    Object.entries(answers).flatMap(([questionId, value]) =>
      allowedQuestionIds.has(questionId)
        ? [[questionId, { answers: [...answerValueToStrings(value)] }]]
        : [],
    ),
  );
}

function compactStrings(values: ReadonlyArray<string | null | undefined>): ReadonlyArray<string> {
  return values.flatMap((value) => {
    const trimmed = trimText(value);
    return trimmed === undefined ? [] : [trimmed];
  });
}

const decodeTurnReasoningEffort = Schema.decodeUnknownEffect(
  Schema.Union([CodexSchema.V2TurnStartParams__ReasoningEffort, Schema.Null]),
);

type CodexTurnStartParams = CodexSchema.V2TurnStartParams;
const decodeCodexTurnStartParams = Schema.decodeUnknownEffect(CodexSchema.V2TurnStartParams);
const isProviderAdapterRuntimeRequestResponseError = Schema.is(
  ProviderAdapter.ProviderAdapterRuntimeRequestResponseError,
);

/** The workspace boundary covers the execution directory, Project Sources and attachments. */
function codexExecutionPolicy(
  policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
  attachmentsDir?: string,
  sourceRoots: readonly string[] = [],
): Pick<CodexTurnStartParams, "approvalPolicy" | "approvalsReviewer" | "sandboxPolicy"> {
  if (policy.runtimeMode === "full-access") {
    return {
      approvalPolicy: "never",
      approvalsReviewer: "user",
      sandboxPolicy: { type: "dangerFullAccess" },
    };
  }
  return {
    approvalPolicy: "on-request",
    approvalsReviewer: policy.runtimeMode === "auto" ? "auto_review" : "user",
    sandboxPolicy: {
      type: "workspaceWrite",
      writableRoots: [...new Set(compactStrings([policy.cwd, ...sourceRoots, attachmentsDir]))],
      networkAccess: false,
      // Keep Codex's default :tmpdir grant. The Desktop Tool REPL resolves it against the
      // separate TMPDIR its own launcher supplies.
    },
  };
}

export function buildCodexTurnStartParams(input: {
  readonly nativeThreadId: string;
  readonly codexInput: ReadonlyArray<CodexSchema.V2TurnStartParams__UserInput>;
  /** A notice the turn opens with, in place of user input. */
  readonly toolOutput?: CodexSchema.V2TurnStartParams__TurnToolOutput;
  readonly runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
  readonly modelSelection: ModelSelection;
  readonly hasAppTools?: boolean;
  readonly attachmentsDir?: string;
  readonly sourceRoots?: readonly string[];
  readonly hostInstructions?: string;
  readonly hostOrchestrationInstructions?: string;
  /** ChatGPT token sharing does not accept service tiers. */
  readonly omitServiceTier?: boolean;
  /** What the thread's MCP Apps want the agent to know (`ui/update-model-context`). */
  readonly appContext?: ProviderAdapter.ProviderAdapterV2TurnInput["appContext"];
}) {
  return Effect.gen(function* () {
    const runtimeModeDefaults = codexExecutionPolicy(
      input.runtimePolicy,
      input.attachmentsDir,
      input.sourceRoots,
    );
    const { approvalPolicy, sandboxPolicy } = runtimeModeDefaults;
    const selectedEffort = getModelSelectionStringOptionValue(
      input.modelSelection,
      "reasoningEffort",
    );
    const effort =
      selectedEffort === undefined ? undefined : yield* decodeTurnReasoningEffort(selectedEffort);
    const serviceTier =
      input.omitServiceTier === true
        ? undefined
        : getCodexServiceTierOptionValue(input.modelSelection);
    const { interactionMode, systemPrompt } = input.runtimePolicy;
    // Codex keeps a chat's last mode, so a chat without Nodex's guidance still says when Plan ends,
    // with no words of its own; Plan then has the ones Codex ships.
    const developerInstructions =
      input.hasAppTools === true
        ? buildCodexDeveloperInstructions(interactionMode)
        : systemPrompt?.nodex === false && interactionMode !== "plan"
          ? ""
          : undefined;
    // An app's context is text an MCP server wrote, so it goes in as untrusted
    // context: Codex renders it as quoted user-side input, never as developer
    // instructions. Codex resends it only when it changes.
    const appContext = Object.fromEntries(
      (input.appContext ?? []).map((entry) => [
        entry.key,
        { kind: "untrusted" as const, value: entry.text },
      ]),
    );
    const orchestrationContext =
      input.hasAppTools === true
        ? buildCodexAdditionalContext(
            { model: input.modelSelection.model, reasoningEffort: effort ?? undefined },
            input.hostOrchestrationInstructions,
          )
        : undefined;
    const hostContext =
      input.hostInstructions === undefined
        ? {}
        : {
            nodex_host: { kind: "application" as const, value: input.hostInstructions },
          };
    const additionalContext =
      orchestrationContext === undefined &&
      Object.keys(appContext).length === 0 &&
      Object.keys(hostContext).length === 0
        ? undefined
        : { ...orchestrationContext, ...appContext, ...hostContext };
    const collaborationMode: CodexSchema.ClientRequest__CollaborationMode | undefined =
      interactionMode !== "plan" && developerInstructions === undefined
        ? undefined
        : {
            mode: interactionMode === "plan" ? "plan" : "default",
            settings: {
              model: input.modelSelection.model,
              reasoning_effort: effort ?? null,
              ...(developerInstructions === undefined
                ? {}
                : { developer_instructions: developerInstructions }),
            },
          };

    return yield* decodeCodexTurnStartParams({
      threadId: input.nativeThreadId,
      input: input.codexInput,
      ...(input.toolOutput === undefined ? {} : { toolOutput: input.toolOutput }),
      ...(additionalContext ? { additionalContext } : {}),
      cwd: input.runtimePolicy.cwd,
      model: input.modelSelection.model,
      // Model catalogues can default summaries to "none". Request them on every
      // turn, including resumed threads, for Nodex's reasoning timeline.
      summary: "detailed",
      // Always explicit: omitting this on resume leaves Codex's previous
      // reviewer sticky after switching away from Auto mode.
      approvalsReviewer: runtimeModeDefaults.approvalsReviewer,
      ...(approvalPolicy === undefined ? {} : { approvalPolicy }),
      ...(sandboxPolicy === undefined ? {} : { sandboxPolicy }),
      ...(effort === undefined ? {} : { effort }),
      ...(serviceTier === undefined ? {} : { serviceTier }),
      ...(collaborationMode === undefined ? {} : { collaborationMode }),
    });
  });
}

function providerSession(input: {
  readonly providerSessionId: OrchestrationV2ProviderSession["id"];
  readonly providerInstanceId: ProviderInstanceId;
  readonly cwd: string | null;
  readonly model: string;
  readonly now: DateTime.Utc;
  readonly capabilities: OrchestrationV2ProviderSession["capabilities"];
}): OrchestrationV2ProviderSession {
  return {
    id: input.providerSessionId,
    driver: CODEX_PROVIDER,
    providerInstanceId: input.providerInstanceId,
    status: "ready",
    cwd: input.cwd ?? process.cwd(),
    model: input.model,
    capabilities: input.capabilities,
    createdAt: input.now,
    updatedAt: input.now,
    lastError: null,
  };
}

function getNativeThreadId(providerThread: OrchestrationV2ProviderThread) {
  return Effect.gen(function* () {
    const nativeThreadId = providerThread.nativeThreadRef?.nativeId;
    if (nativeThreadId === undefined || nativeThreadId === null) {
      return yield* toProtocolError(
        `Provider thread ${providerThread.id} is missing a native Codex thread id.`,
      );
    }
    return nativeThreadId;
  });
}

function providerThreadFromCodexThread(input: {
  readonly appThreadId: ThreadId | null;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly ownerNodeId: OrchestrationV2ProviderThread["ownerNodeId"];
  readonly providerSessionId: OrchestrationV2ProviderThread["providerSessionId"];
  readonly providerInstanceId: ProviderInstanceId;
  readonly thread: {
    readonly createdAt: number;
    readonly forkedFromId?: string | null;
    readonly id: string;
    readonly updatedAt: number;
  };
  readonly forkedFrom?: OrchestrationV2ProviderThread["forkedFrom"];
}): OrchestrationV2ProviderThread {
  return {
    id: input.idAllocator.derive.providerThread({
      driver: CODEX_PROVIDER,
      nativeThreadId: input.thread.id,
    }),
    driver: CODEX_PROVIDER,
    providerInstanceId: input.providerInstanceId,
    providerSessionId: input.providerSessionId,
    appThreadId: input.appThreadId,
    ownerNodeId: input.ownerNodeId,
    nativeThreadRef: {
      driver: CODEX_PROVIDER,
      nativeId: input.thread.id,
      strength: "strong" as const,
    },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: input.forkedFrom ?? null,
    createdAt: codexTimestamp(input.thread.createdAt),
    updatedAt: codexTimestamp(input.thread.updatedAt),
  };
}

// Counts toward native rollback. `/goal` control turns never reach Codex and
// carry no native ref, so they must not consume a native turn on revert.
const isTerminalProviderTurn = (turn: OrchestrationV2ProviderTurn): boolean =>
  turn.nativeTurnRef !== null &&
  (turn.status === "completed" ||
    turn.status === "interrupted" ||
    turn.status === "failed" ||
    turn.status === "cancelled");

export type CodexGoalCommand =
  | { readonly type: "show" }
  | { readonly type: "clear" }
  | { readonly type: "pause" }
  | { readonly type: "resume" }
  | { readonly type: "set"; readonly objective: string };

/**
 * Parses a `/goal` message the way the Codex TUI does: `clear`, `pause` and
 * `resume` control the current goal, a bare `/goal` shows it, and any other
 * text becomes the new objective. Returns null for every other message.
 */
export function parseCodexGoalCommand(text: string): CodexGoalCommand | null {
  const match = /^\/goal(?:\s+([\s\S]*))?$/u.exec(text.trim());
  if (match === null) return null;
  const argument = (match[1] ?? "").trim();
  switch (argument.toLowerCase()) {
    case "":
    case "edit":
      return { type: "show" };
    case "clear":
      return { type: "clear" };
    case "pause":
      return { type: "pause" };
    case "resume":
      return { type: "resume" };
    default:
      return { type: "set", objective: argument };
  }
}

type CodexThreadGoal = CodexSchema.V2ThreadGoalUpdatedNotification["goal"];

const CODEX_GOAL_STATUSES = {
  active: "active",
  paused: "paused",
  blocked: "blocked",
  usageLimited: "usage_limited",
  budgetLimited: "budget_limited",
  complete: "complete",
} as const satisfies Record<CodexThreadGoal["status"], OrchestrationV2ProviderGoal["status"]>;

function providerGoalFromCodex(goal: CodexThreadGoal): OrchestrationV2ProviderGoal | null {
  const objective = goal.objective.trim();
  if (objective.length === 0) return null;
  return {
    objective,
    status: CODEX_GOAL_STATUSES[goal.status],
    updatedAt: codexTimestamp(goal.updatedAt),
    tokensUsed: Math.max(0, goal.tokensUsed),
    tokenBudget: goal.tokenBudget ?? null,
    timeUsedSeconds: Math.max(0, goal.timeUsedSeconds),
  };
}

const providerGoalsEqual = Schema.toEquivalence(Schema.NullOr(OrchestrationV2ProviderGoal));

function describeCodexGoal(goal: OrchestrationV2ProviderGoal): string {
  return `Goal ${goal.status.replace("_", " ")}: ${goal.objective}`;
}

// Codex starts the next goal turn milliseconds after the last one completes.
// A run waits this long for it before settling, in case Codex declines.
const CODEX_GOAL_CONTINUATION_GRACE = "5 seconds";
// Codex answers a notice and starts its turn at once. A held run waits this long for that
// turn, and once the run stops waiting, a turn Codex starts for the notice within as long
// again is stopped.
const CODEX_NOTICE_GRACE = "10 seconds";

/**
 * Codex can carry an active turn on under a new identity: `<id>-berry-display-<n>` continues
 * as `<id>`. The identity it continues as, for a turn tracked under a display identity.
 */
const codexContinuedTurnId = (nativeTurnId: string) =>
  /^(.*)-berry-display-\d+$/.exec(nativeTurnId)?.[1];

/**
 * Whether Codex got a request that failed after it was sent: it never left (encoding failed),
 * Codex refused it, or anything else, which leaves open that Codex took it.
 */
const codexSentRequestDispatch = (cause: unknown): "not_dispatched" | "rejected" | "unknown" => {
  const operation =
    Predicate.isTagged(cause, "CodexAppServerRequestError") &&
    Predicate.hasProperty(cause, "operation")
      ? cause.operation
      : undefined;
  return operation === "encode-payload"
    ? "not_dispatched"
    : operation === "receive-response"
      ? "rejected"
      : "unknown";
};

/**
 * A notice reaches Codex as the output of a Nodex tool, never as the person's words: a
 * standalone `function_call_output` that Codex queues into the active turn before its next
 * model request, or starts a turn with when the thread is idle.
 */
const CODEX_NOTICE_NAMESPACE = "nodex";
const CODEX_NOTICE_TOOL_NAMES = {
  delegated_task: "delegate_task",
  wait: "wait_for",
  followed_thread: "followed_thread",
  command: "background_command",
} as const satisfies Record<ProviderAdapter.ProviderAdapterV2NoticeSource, string>;
const CODEX_STOPPED_AGENT_TOOL_NAME = "agent_stopped";

/** What the delivery of a notice is confirmed by: the tool output Codex records for it. */
interface CodexNoticeOutput {
  readonly name: string;
  readonly output: string;
}

/** The run a notice is for, and the message that carries it when the chat has one. */
interface CodexNoticeTarget {
  readonly runId: ProviderAdapter.ProviderAdapterV2TurnInput["runId"];
  readonly providerTurnId: ProviderTurnId;
  readonly message?: { readonly threadId: ThreadId; readonly messageId: MessageId };
}

/**
 * A notice whose turn Codex has not yet settled. Until it does, a root turn of its run that
 * completes holds the run open, for at most `CODEX_NOTICE_GRACE`: Codex starts a turn with
 * the notice when the turn it joined ended first.
 */
interface CodexNoticeDelivery {
  readonly runId: ProviderAdapter.ProviderAdapterV2TurnInput["runId"];
  /** Absent for a notice that the chat has no message for. */
  readonly messageId?: MessageId;
  /** The run's newest turn when the notice joined it. */
  readonly joinedTurnId: ProviderTurnId;
  /**
   * What Codex answered: nothing yet, a turn after the run's current one, or nothing it ever
   * will (the request ended without a usable answer, so Codex may have taken the notice).
   */
  answer:
    | { readonly type: "pending" }
    | { readonly type: "successor"; readonly nativeTurnId: string }
    | { readonly type: "unknown" };
  /**
   * The run no longer waits for the notice: it ended, or Codex did not start the notice's turn
   * within the grace. A turn Codex still starts for it is stopped, never run out of sight.
   */
  expired: boolean;
}

const providerTurnsForThread = (
  providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>,
  providerThread: OrchestrationV2ProviderThread,
): ReadonlyArray<OrchestrationV2ProviderTurn> =>
  providerTurns.filter((turn) => turn.providerThreadId === providerThread.id);

const countTerminalTurnsAfterBoundary = (
  providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>,
  providerTurnId: ProviderTurnId,
): number | null => {
  const boundaryTurn = providerTurns.find((turn) => turn.id === providerTurnId);
  if (boundaryTurn === undefined) {
    return null;
  }

  return providerTurns.filter(
    (turn) => turn.ordinal > boundaryTurn.ordinal && isTerminalProviderTurn(turn),
  ).length;
};

const resolveCodexForkRollbackTurnCount = Effect.fn("CodexAdapterV2.resolveForkRollbackTurnCount")(
  function* (input: ProviderAdapter.ProviderAdapterV2ForkThreadInput) {
    if (input.sourceRollbackTurnCount !== undefined) return input.sourceRollbackTurnCount;
    if (input.providerTurnId === undefined || input.sourceProviderTurns === undefined) {
      return 0;
    }

    const rollbackTurnCount = countTerminalTurnsAfterBoundary(
      providerTurnsForThread(input.sourceProviderTurns, input.sourceProviderThread),
      input.providerTurnId,
    );
    if (rollbackTurnCount === null) {
      return yield* new ProviderAdapter.ProviderAdapterForkThreadError({
        driver: CODEX_PROVIDER,
        providerThreadId: input.sourceProviderThread.id,
        cause: `Cannot fork Codex thread from provider turn ${input.providerTurnId}: source turn was not found in provider thread ${input.sourceProviderThread.id}.`,
      });
    }

    return rollbackTurnCount;
  },
);

/**
 * Prefer a native `thread/fork` turn boundary over the fork-then-rollback
 * fallback. `lastTurnId` is inclusive on the Codex side, so a fork requested at
 * the selected turn omits every later turn atomically. That matters for
 * paginated threads. The count fallback resolves a `thread/revert` boundary
 * only for source turns that predate native turn references.
 */
export const resolveCodexForkBoundary = Effect.fn("CodexAdapterV2.resolveForkBoundary")(function* (
  input: ProviderAdapter.ProviderAdapterV2ForkThreadInput,
) {
  const rollbackTurnCount = yield* resolveCodexForkRollbackTurnCount(input);
  if (input.providerTurnId === undefined || input.sourceProviderTurns === undefined) {
    return { lastTurnId: undefined, rollbackTurnCount };
  }

  const boundaryTurn = providerTurnsForThread(
    input.sourceProviderTurns,
    input.sourceProviderThread,
  ).find((turn) => turn.id === input.providerTurnId);
  const nativeTurnId = boundaryTurn?.nativeTurnRef?.nativeId;
  if (nativeTurnId === null || nativeTurnId === undefined) {
    return { lastTurnId: undefined, rollbackTurnCount };
  }

  return { lastTurnId: nativeTurnId, rollbackTurnCount: 0 };
});

/**
 * The generated `thread/read` response schema does not surface `historyMode`,
 * so the probe goes through the raw request channel with a permissive decode.
 */
const CodexThreadHistoryMetadata = Schema.Struct({
  thread: Schema.Struct({
    historyMode: Schema.optionalKey(Schema.Literals(["legacy", "paginated"])),
    status: Schema.optionalKey(Schema.Struct({ type: Schema.String })),
  }),
});
const decodeCodexThreadHistoryMetadata = Schema.decodeUnknownEffect(CodexThreadHistoryMetadata);

const readCodexThreadHistoryMetadata = Effect.fn("CodexAdapterV2.readThreadHistoryMetadata")(
  function* (
    raw: Pick<CodexClient.CodexAppServerClient["Service"]["raw"], "request">,
    threadId: string,
  ) {
    const response = yield* raw.request("thread/read", { threadId, includeTurns: false });
    const metadata = yield* decodeCodexThreadHistoryMetadata(response).pipe(
      Effect.mapError((error) =>
        CodexErrors.CodexAppServerRequestError.invalidPayload(
          "thread/read",
          "decode-payload",
          error,
        ),
      ),
    );
    return {
      historyMode: metadata.thread.historyMode,
      loaded: metadata.thread.status?.type !== "notLoaded",
      active: metadata.thread.status?.type === "active",
    };
  },
);

export const resolveCodexRollbackTurnCount = Effect.fn("CodexAdapterV2.resolveRollbackTurnCount")(
  function* (input: ProviderAdapter.ProviderAdapterV2RollbackThreadInput) {
    const providerTurns = input.providerThreadTurns;
    switch (input.target.type) {
      case "thread_start":
        return providerTurns.filter(isTerminalProviderTurn).length;
      case "provider_turn": {
        if (input.target.providerTurn.providerThreadId !== input.providerThread.id) {
          return yield* new ProviderAdapter.ProviderAdapterRollbackThreadError({
            driver: CODEX_PROVIDER,
            providerThreadId: input.providerThread.id,
            cause: `Cannot roll back Codex thread ${input.providerThread.id} to provider turn ${input.target.providerTurn.id}: target turn belongs to provider thread ${input.target.providerTurn.providerThreadId}.`,
          });
        }

        const rollbackTurnCount = countTerminalTurnsAfterBoundary(
          providerTurns,
          input.target.providerTurn.id,
        );
        if (rollbackTurnCount === null) {
          return yield* new ProviderAdapter.ProviderAdapterRollbackThreadError({
            driver: CODEX_PROVIDER,
            providerThreadId: input.providerThread.id,
            cause: `Cannot roll back Codex thread ${input.providerThread.id} to provider turn ${input.target.providerTurn.id}: target turn was not found in durable provider turn history.`,
          });
        }

        return rollbackTurnCount;
      }
    }
  },
);

function parseCodexRetryProgress(
  message: string,
): Pick<OrchestrationV2ProviderRetry, "attempt" | "maxAttempts"> | null {
  const match = /\b(\d+)\s*\/\s*(\d+)\b/u.exec(message);
  if (match?.[1] === undefined || match[2] === undefined) {
    return null;
  }
  const attempt = Number.parseInt(match[1], 10);
  const maxAttempts = Number.parseInt(match[2], 10);
  if (attempt < 1 || maxAttempts < 1) {
    return null;
  }
  return { attempt, maxAttempts };
}

function codexErrorInfoCode(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value !== "object" || value === null) {
    return null;
  }
  return Object.keys(value)[0] ?? null;
}

/** Keep the native error evidence identical for notifications, completion and reconciliation. */
export function codexProviderFailure(input: {
  readonly message?: string | undefined;
  readonly codexErrorInfo?: CodexErrorInfo | null | undefined;
  readonly additionalDetails?: string | null | undefined;
  readonly retryable?: boolean | null;
  readonly resetAt?: string | null;
}): OrchestrationV2ProviderFailure {
  const code = codexErrorInfoCode(input.codexErrorInfo);
  const variant: unknown =
    typeof input.codexErrorInfo === "object" && input.codexErrorInfo !== null && code !== null
      ? Object.values(input.codexErrorInfo)[0]
      : null;
  const status =
    typeof variant === "object" &&
    variant !== null &&
    "httpStatusCode" in variant &&
    typeof variant.httpStatusCode === "number"
      ? variant.httpStatusCode
      : null;
  return makeProviderFailure({
    message: input.message,
    cause: input.additionalDetails,
    code,
    class: code === "usageLimitExceeded" ? "usage_limit" : "provider_error",
    httpStatusCode: status,
    retryable: input.retryable,
    resetAt:
      code === "usageLimitExceeded" || code === "rateLimitExceeded" || status === 429
        ? input.resetAt
        : null,
  });
}

interface ActiveCodexTurnContext {
  latestProviderFailure?: {
    readonly nativeMessage: string;
    readonly failure: OrchestrationV2ProviderFailure;
  };
  /** How the turn ended, and with it the run once the run settles. */
  completedTurn?: OrchestrationV2ProviderTurn;
  /** The turn was interrupted or failed, so whatever it was at remains unfinished. */
  cutShort?: true;
  terminal?: CodexRootTerminalEvent;
  /** The attempt that took this turn over from an earlier attempt of its run. */
  takenOverBy?: ProviderAdapter.ProviderAdapterV2TurnInput["attemptId"];
  nativeStartReady?: Deferred.Deferred<void>;
  // A later attempt of the run takes its turns over in place, because subagents, approvals and
  // commands keep referring to the context they started in.
  input: ProviderAdapter.ProviderAdapterV2TurnInput;
  hostExecutionIdentity: ExecutionHost.HostTurnIdentity | undefined;
  projectionAppThread: OrchestrationV2AppThread;
  readonly projectionThreadId: ThreadId;
  readonly projectionRunId: ProviderAdapter.ProviderAdapterV2TurnInput["runId"] | null;
  readonly nativeTurnId: string;
  providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnId: ProviderTurnId;
  readonly providerTurnOrdinal: number;
  providerNodeId: OrchestrationV2ExecutionNode["id"];
  readonly providerNodeKind: OrchestrationV2ExecutionNode["kind"];
  readonly providerNodeStartedAt: DateTime.Utc | null;
  itemParentNodeId: OrchestrationV2ExecutionNode["id"];
  rootNodeId: OrchestrationV2ExecutionNode["id"];
  readonly subagent: CodexSubagentThreadContext | null;
  /** The turn that put this one's subagent to work; a reply's own turns have none. */
  readonly parentTurn: ActiveCodexTurnContext | null;
  readonly startedAt: DateTime.Utc;
  // Item positions allocated in this turn. Later turns never look items up
  // here: late background items resolve their settled turn's context, and a
  // Root Run identity remains stable while native child Turns continue.
  readonly fileChangeKindsByItem: Map<string, CodexFileChangeKinds>;
  readonly itemPositions: Map<
    string,
    { readonly ordinal: number; readonly startedAt: DateTime.Utc }
  >;
  /** When Codex says items started and ended, which it can report long after the fact. */
  readonly itemTimes: Map<
    string,
    {
      readonly startedAt?: DateTime.Utc | undefined;
      readonly completedAt?: DateTime.Utc | undefined;
    }
  >;
  /** Final answers Codex repeated under another id, which the chat shows once. */
  readonly repeatedAnswers: Set<string>;
}

/** Fiber-local: collects output for the one observer that asked, off sibling Run subscriptions. */
class CodexCapture extends Context.Reference<{
  readonly events: ProviderAdapter.ProviderAdapterV2Event[];
  /** The turn whose finished items are read back from Codex. */
  readonly replayed?: ActiveCodexTurnContext;
} | null>("nodex/CodexCapture", { defaultValue: () => null }) {}
const replayedCodexTurn = Effect.map(CodexCapture, (capture) => capture?.replayed);

const codexItemTime = (atMs: number | null | undefined) =>
  atMs ? DateTime.makeUnsafe(atMs) : undefined;

/**
 * Codex can list work that is still going on, such as half of a message, without its end. The
 * adapter follows such work itself.
 */
const isFinishedCodexItem = (item: CodexSchema.V2ItemCompletedNotification["item"]): boolean =>
  !("status" in item && item.status === "inProgress") &&
  (item.startedAtMs == null || item.completedAtMs != null);

interface ActiveCodexProviderRetry {
  readonly nativeMessage: string;
  readonly retry: OrchestrationV2ProviderRetry;
  readonly failure: OrchestrationV2ProviderFailure;
  readonly startedAt: DateTime.Utc;
  readonly itemOrdinal: number;
}

/** Snapshot of a still-running commandExecution item for interrupt/fail terminalization. */
interface TrackedRunningCommandItem {
  readonly id: string;
  readonly command: string;
  readonly aggregatedOutput?: string;
  readonly processId?: string;
}

function isPersistentCodexDynamicTool(item: CodexDynamicToolItem): boolean {
  const input = item.arguments;
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return false;
  }
  return Reflect.get(input, "persistent") === true;
}

type CodexRootTerminalEvent = Extract<
  ProviderAdapter.ProviderAdapterV2Event,
  { readonly type: "turn.terminal" }
>;

/**
 * A completed root turn whose run stays open for the turn Codex starts next: the next turn of an
 * active goal, or the turn a notice in flight starts. Its completion is sent when the hold
 * resolves, so until then Stop still targets this turn.
 */
interface CodexRunHold {
  readonly context: ActiveCodexTurnContext;
  readonly event: Extract<CodexRootTerminalEvent, { readonly failure: null }>;
}

interface DeferredCodexRootTerminal {
  readonly context: ActiveCodexTurnContext;
  readonly event: CodexRootTerminalEvent;
}

interface CodexSubagentThreadContext {
  parentContext: ActiveCodexTurnContext;
  pendingParentContext: {
    readonly callKey: string;
    readonly context: ActiveCodexTurnContext;
  } | null;
  lastInputCallKey: string | null;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly childThread: OrchestrationV2AppThread;
  readonly childRootNodeId: OrchestrationV2ExecutionNode["id"];
  readonly childThreadId: ThreadId;
  readonly nativeTurnIds: Set<string>;
  /** Its turns for the reply it works on now, oldest first. */
  turns: ReadonlyArray<ActiveCodexTurnContext>;
  /** The number of its last turn, counting the ones from before this session knew it. */
  lastTurnOrdinal: number;
  readonly turnItemId: OrchestrationV2TurnItem["id"];
  readonly turnItemOrdinal: number;
  task: OrchestrationV2Subagent;
}

/** A turn and the ones that put it to work, up to the reply's own. */
const codexTurnChain = (turn: ActiveCodexTurnContext): ReadonlyArray<ActiveCodexTurnContext> =>
  turn.parentTurn === null ? [turn] : [turn, ...codexTurnChain(turn.parentTurn)];

const isDescendantCodexTurn = (
  candidate: ActiveCodexTurnContext,
  ancestor: ActiveCodexTurnContext,
): boolean => candidate !== ancestor && codexTurnChain(candidate).includes(ancestor);

/** Whether a turn is one of this conversation or of a subagent it started, however far down. */
const isCodexTurnOf = (
  turn: ActiveCodexTurnContext,
  conversation: Pick<OrchestrationV2ProviderThread, "id">,
): boolean =>
  codexTurnChain(turn).some(({ providerThread }) => providerThread.id === conversation.id);

interface PendingCodexSubagentTurnStarted {
  readonly nativeTurnId: string;
  readonly nativeRootTurnId?: string;
  readonly startedAt: DateTime.Utc;
}

type CodexApprovalArtifacts = {
  readonly node: OrchestrationV2ExecutionNode;
  readonly request: OrchestrationV2RuntimeRequest;
  readonly turnItem: Extract<OrchestrationV2TurnItem, { type: "approval_request" }>;
};

type PendingCodexRuntimeRequest =
  | {
      readonly type: "approval";
      readonly requestId: RuntimeRequestId;
      readonly context: ActiveCodexTurnContext;
      readonly artifacts: CodexApprovalArtifacts;
      readonly decision: Deferred.Deferred<
        ProviderApprovalDecision,
        ProviderAdapter.ProviderAdapterRuntimeRequestResponseError
      >;
    }
  | {
      readonly type: "user_input";
      readonly requestId: RuntimeRequestId;
      readonly answers: Deferred.Deferred<
        ProviderUserInputAnswers,
        ProviderAdapter.ProviderAdapterRuntimeRequestResponseError
      >;
    };

/** The reply's turn that a turn works for, and the subagent of it that leads there. */
const requestOwnerCodexTurn = (context: ActiveCodexTurnContext) => {
  const chain = codexTurnChain(context);
  return { owner: chain.at(-1)!, subagent: chain.at(-2)?.subagent ?? null };
};

const codexApprovalOptions: ReadonlyArray<ProviderApprovalOption> = [
  { decision: "accept", label: "Approve once" },
  { decision: "acceptForSession", label: "Allow for this chat" },
  { decision: "decline", label: "Decline" },
  { decision: "cancel", label: "Cancel" },
];

function commandApprovalOptions(
  decisions: CodexSchema.CommandExecutionRequestApprovalParams["availableDecisions"],
): ReadonlyArray<ProviderApprovalOption> {
  const options = codexApprovalOptions;
  if (decisions == null) return options;
  return decisions.flatMap((decision) => options.filter((option) => option.decision === decision));
}

function approvalDecisionToLegacyReviewDecision(
  decision: ProviderApprovalDecision,
): CodexSchema.ExecCommandApprovalResponse__ReviewDecision {
  switch (decision) {
    case "accept":
      return "approved";
    case "acceptForSession":
      return "approved_for_session";
    case "decline":
      return { denied: { rejection: "User declined the request." } };
    case "cancel":
      return "abort";
  }
}

function providerRequestKindFromPermissions(
  permissions: CodexSchema.PermissionsRequestApprovalParams["permissions"],
): ProviderRequestKind {
  const requests = (access: "read" | "write") =>
    (permissions.fileSystem?.[access]?.length ?? 0) > 0 ||
    permissions.fileSystem?.entries?.some((entry) => entry.access === access);
  if (requests("write")) return "file-change";
  if (requests("read")) return "file-read";
  return "command";
}

function codexPermissionPath(
  path: CodexSchema.PermissionsRequestApprovalParams__FileSystemPath,
): string {
  if (path.type === "path") return path.path;
  if (path.type === "glob_pattern") return path.pattern;
  const special = path.value;
  switch (special.kind) {
    case "root":
      return "/";
    case "minimal":
      return "runtime files";
    case "project_roots":
      return special.subpath ? `Project files/${special.subpath}` : "Project files";
    case "tmpdir":
      return "temporary directory";
    case "slash_tmp":
      return "/tmp";
    case "unknown":
      return special.subpath ? `${special.path}/${special.subpath}` : special.path;
  }
}

function codexPermissionsApprovalPrompt(
  permissions: CodexSchema.PermissionsRequestApprovalParams["permissions"],
): string {
  const fileSystem = permissions.fileSystem;
  const actions = new Set([
    ...(fileSystem?.entries ?? []).map(
      (entry) => `${entry.access} ${codexPermissionPath(entry.path)}`,
    ),
    ...(fileSystem?.read ?? []).map((path) => `read ${path}`),
    ...(fileSystem?.write ?? []).map((path) => `write ${path}`),
    ...(permissions.network?.enabled ? ["Network access"] : []),
  ]);
  return [...actions].join("\n") || "Request additional permissions";
}

export type CodexDynamicToolItem = Extract<
  | CodexSchema.V2ItemStartedNotification__ThreadItem
  | CodexSchema.V2ItemCompletedNotification__ThreadItem,
  { readonly type: "mcpToolCall" | "dynamicToolCall" }
>;

type CodexCollabAgentToolCallItem = Extract<
  CodexSchema.V2ItemCompletedNotification__ThreadItem,
  { readonly type: "collabAgentToolCall" }
>;

type CodexSubAgentActivityItem = Extract<
  | CodexSchema.V2ItemStartedNotification__ThreadItem
  | CodexSchema.V2ItemCompletedNotification__ThreadItem,
  { readonly type: "subAgentActivity" }
>;

export interface CodexAppServerClientFactoryShape {
  readonly windowsSandbox?: CodexWindowsSandbox;
  readonly open: (input: {
    readonly instanceId: ProviderInstanceId;
    readonly threadId: ThreadId;
    readonly providerSessionId: OrchestrationV2ProviderSession["id"];
    readonly runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
    readonly settings: CodexSettings;
    readonly environment: NodeJS.ProcessEnv;
  }) => Effect.Effect<
    CodexClient.CodexAppServerClient["Service"],
    ProviderAdapter.ProviderAdapterOpenSessionError,
    Scope.Scope
  >;
}

export class CodexAppServerClientFactory extends Context.Service<
  CodexAppServerClientFactory,
  CodexAppServerClientFactoryShape
>()("nodex/runtime/orchestration-v2/Adapters/CodexAdapterV2/CodexAppServerClientFactory") {}

/**
 * Config overrides for threads that have Nodex's tools.
 * Codex Agents list their steps with `update_steps`; the `update_plan` checklist stays off even
 * where a `config.toml` turns it on, so one Turn has one list. Codex layers these above the
 * user's and project's `config.toml`.
 */
export const CODEX_THREAD_CONFIG = { "tools.update_plan.enabled": false } as const;

/**
 * Keeps a project's AGENTS.md files out of a thread. Codex reads the account's own AGENTS.md from
 * its home for every thread and has no setting that leaves it out.
 */
const CODEX_WITHOUT_PROJECT_INSTRUCTIONS = { project_doc_max_bytes: 0 } as const;

const PLUGIN_ENABLED_KEY = /^plugins\.(.+)\.enabled$/u;

/**
 * Turns plugins off for one thread, beside those the host turns on or off. Codex applies config
 * keys in no fixed order, and a `plugins` key replaces what `plugins.<id>.enabled` set before it,
 * so every plugin goes in the one `plugins` key, where an id can also contain a dot.
 */
function withDisabledPlugins(
  hostConfig: Readonly<Record<string, Schema.Json>> | undefined,
  disabled: readonly string[],
): Readonly<Record<string, Schema.Json>> {
  const config: Record<string, Schema.Json> = {};
  const plugins: Record<string, Schema.Json> = {};
  for (const [key, value] of Object.entries(hostConfig ?? {})) {
    const pluginId = PLUGIN_ENABLED_KEY.exec(key)?.[1];
    if (pluginId === undefined) config[key] = value;
    else plugins[pluginId] = { enabled: value };
  }
  for (const pluginId of disabled) plugins[pluginId] = { enabled: false };
  return { ...config, plugins };
}

/**
 * Params sent with every `thread/start`, `thread/resume` and `thread/fork`. Codex compares
 * `baseInstructions` with what the thread recorded and appends a replacement notice when they
 * differ, or when they are left out, so a chat's own prompt goes with every one of them.
 */
export function codexThreadRuntimeParams(input: {
  readonly mcpSession: McpProviderSession.McpProviderSessionConfig | undefined;
  readonly modelSelection?: { readonly model: string };
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
  /** Config the execution host contributes, such as its desktop tools. */
  readonly hostConfig?: Readonly<Record<string, Schema.Json>>;
}): {
  readonly cwd?: string;
  readonly model?: string;
  readonly baseInstructions?: string;
  readonly config: Readonly<Record<string, Schema.Json>>;
} {
  const { mcpSession } = input;
  const systemPrompt = input.runtimePolicy?.systemPrompt;
  return {
    ...(input.runtimePolicy?.cwd == null ? {} : { cwd: input.runtimePolicy.cwd }),
    ...(input.modelSelection === undefined ? {} : { model: input.modelSelection.model }),
    ...(systemPrompt?.text == null ? {} : { baseInstructions: systemPrompt.text }),
    // Keys are config paths, so a server added here leaves the user's own servers in place.
    config: {
      ...input.hostConfig,
      ...(systemPrompt?.nodex === false ? {} : CODEX_THREAD_CONFIG),
      ...(systemPrompt?.instructions === false ? CODEX_WITHOUT_PROJECT_INSTRUCTIONS : {}),
      ...(mcpSession === undefined
        ? {}
        : {
            [`mcp_servers.${NODEX_APP_MCP_SERVER}`]: {
              url: mcpSession.endpoint,
              tool_timeout_sec: APP_TOOLS_PROVIDER_TIMEOUT_MS / 1000,
              http_headers: {
                Authorization: mcpSession.authorizationHeader,
              },
            },
          }),
    },
  };
}

/** A provider-neutral reading of what one Codex shell command did. */
function codexCommandAction(
  action:
    | CodexSchema.V2ItemStartedNotification__CommandAction
    | CodexSchema.V2ItemCompletedNotification__CommandAction,
): OrchestrationV2CommandAction {
  switch (action.type) {
    case "read":
      return { type: "read", command: action.command, name: action.name, path: action.path };
    case "listFiles":
      return { type: "listFiles", command: action.command, path: action.path ?? null };
    case "search":
      return {
        type: "search",
        command: action.command,
        query: action.query ?? null,
        path: action.path ?? null,
      };
    default:
      return { type: "unknown", command: action.command };
  }
}

const quoteArgument = (argument: string) =>
  /^[\w./-]+$/u.test(argument) ? argument : `'${argument.replaceAll("'", "'\\''")}'`;

/** What an automatic reviewer looked at, as one line a person can read. */
function reviewedAction(
  action: CodexSchema.V2ItemGuardianApprovalReviewCompletedNotification["action"],
): Pick<
  Extract<OrchestrationV2TurnItem, { type: "approval_review" }>,
  "actionKind" | "actionSummary"
> {
  switch (action.type) {
    case "command":
      return { actionKind: "command", actionSummary: action.command };
    case "execve":
      return {
        actionKind: "command",
        actionSummary: [action.program, ...action.argv].map(quoteArgument).join(" "),
      };
    case "writeStdin":
      return { actionKind: "stdin", actionSummary: action.stdin };
    case "applyPatch":
      return { actionKind: "patch", actionSummary: action.files.join(", ") };
    case "networkAccess":
      return { actionKind: "network", actionSummary: action.target };
    case "mcpToolCall":
      return {
        actionKind: "tool",
        actionSummary: action.toolTitle ?? `${action.server}.${action.toolName}`,
      };
    case "requestPermissions":
      return { actionKind: "permissions", actionSummary: action.reason ?? "Permission request" };
  }
}

const decodeCodexResumeMetadata = Schema.decodeUnknownEffect(
  Schema.Struct({ thread: Schema.Struct({ id: Schema.String, updatedAt: Schema.Number }) }),
);

const decodeCodexChildSelection = Schema.decodeUnknownEffect(
  Schema.Struct({
    thread: Schema.Struct({ id: Schema.String }),
    model: Schema.String,
    reasoningEffort: Schema.NullOr(Schema.String),
    serviceTier: Schema.NullOr(Schema.String),
  }),
);

export const makeCodexAppServerSpawnCommand = Effect.fn(
  "CodexAdapterV2.makeCodexAppServerSpawnCommand",
)(function* (input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly extendEnv?: boolean | undefined;
  readonly threadId?: string | undefined;
}) {
  const launch = yield* (yield* AgentScope).wrap({
    command: input.command,
    args: input.args,
    name: "codex",
    threadId: input.threadId,
    env: input.env,
  });
  const spawnCommand = yield* resolveSpawnCommand(launch.command, launch.args, {
    ...(input.env === undefined ? {} : { env: input.env }),
    ...(input.extendEnv === undefined ? {} : { extendEnv: input.extendEnv }),
  });
  return ChildProcess.make(spawnCommand.command, spawnCommand.args, {
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    ...(input.env === undefined ? {} : { env: input.env }),
    ...(input.extendEnv === undefined ? {} : { extendEnv: input.extendEnv }),
    shell: spawnCommand.shell,
  });
});

export function makeCodexAppServerProtocolLogger(input: {
  readonly nativeEventLogger: ProviderEventLoggers.EventNdjsonLogger | undefined;
  readonly threadId: ThreadId;
  readonly providerSessionId: OrchestrationV2ProviderSession["id"];
}): CodexClient.CodexAppServerClientOptions["logger"] | undefined {
  const { nativeEventLogger } = input;
  if (nativeEventLogger === undefined) {
    return undefined;
  }

  return (event) => {
    if (!shouldPersistProviderEvent("native", event)) return Effect.void;
    return nativeEventLogger
      .write(
        {
          provider: CODEX_PROVIDER,
          protocol: "codex.app-server",
          kind: "protocol",
          providerSessionId: input.providerSessionId,
          event: redactCodexProtocolValue(boundProviderEventForLogging(event)),
        },
        input.threadId,
      )
      .pipe(Effect.ignore);
  };
}

function redactCodexProtocolValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactCodexProtocolValue);
  }
  if (value === null || typeof value !== "object") {
    if (typeof value !== "string") {
      return value;
    }
    if (/^Bearer\s+/i.test(value)) {
      return "[REDACTED]";
    }
    const trimmed = value.trim();
    if (!(
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    )) {
      return value;
    }
    try {
      return JSON.stringify(
        redactCodexProtocolValue(boundProviderEventForLogging(JSON.parse(trimmed) as unknown)),
      );
    } catch {
      return value;
    }
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key,
      isSensitiveCodexProtocolKey(key) ? "[REDACTED]" : redactCodexProtocolValue(nested),
    ]),
  );
}

function isSensitiveCodexProtocolKey(key: string): boolean {
  const normalized = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
  return (
    normalized.endsWith("authorization") ||
    normalized.endsWith("apikey") ||
    normalized.endsWith("token") ||
    normalized.endsWith("password") ||
    normalized.endsWith("secret")
  );
}

export const layerAppServerClientFactory: Layer.Layer<
  CodexAppServerClientFactory,
  never,
  ChildProcessSpawner.ChildProcessSpawner | ProviderEventLoggers.ProviderEventLoggers
> = Layer.effect(
  CodexAppServerClientFactory,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const { native: nativeEventLogger } = yield* ProviderEventLoggers.ProviderEventLoggers;
    const agentScope = yield* AgentScope;
    const platform = yield* HostProcess.Platform;
    const windowsSandbox = yield* makeCodexWindowsSandbox(platform);

    return CodexAppServerClientFactory.of({
      windowsSandbox,
      open: (input) =>
        Effect.gen(function* () {
          const scope = yield* Scope.Scope;
          const environment = codexAppServerEnvironment(
            platform,
            input.environment,
            input.settings.homePath,
          );
          const command = yield* makeCodexAppServerSpawnCommand({
            command: input.settings.binaryPath || "codex",
            args: codexAppServerArgs(
              resolveCodexLaunchArgs(input.settings.launchArgs, input.environment, platform),
            ),
            env: environment,
            extendEnv: false,
            threadId: input.threadId,
          }).pipe(Effect.provideService(AgentScope, agentScope));
          const handle = yield* spawner.spawn(command).pipe(
            Effect.provideService(Scope.Scope, scope),
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterOpenSessionError({
                  driver: CODEX_PROVIDER,
                  providerSessionId: input.providerSessionId,
                  cause,
                }),
            ),
          );
          const protocolLogger = makeCodexAppServerProtocolLogger({
            nativeEventLogger,
            threadId: input.threadId,
            providerSessionId: input.providerSessionId,
          });
          const clientOptions: CodexClient.CodexAppServerClientOptions =
            protocolLogger === undefined
              ? {}
              : {
                  logIncoming: true,
                  logOutgoing: true,
                  logger: protocolLogger,
                };
          const context = yield* Layer.build(CodexClient.layerChildProcess(handle, clientOptions));
          return yield* Effect.service(CodexClient.CodexAppServerClient).pipe(
            Effect.provide(context),
          );
        }),
    });
  }),
);

export type CodexAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | CodexAppServerClientFactory
  | Crypto.Crypto
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | Path.Path
  | ServerConfig;

export const createCodexAdapterV2 = (
  { instanceId, environment, enabled, config }: ProviderAdapterDriverCreateInput<CodexSettings>,
  hooks: Pick<
    CodexAdapterV2Options,
    "audioModels" | "onUsageLimits" | "resolveRuntime" | "resolveSandboxRuntime"
  > = {},
) =>
  Effect.gen(function* () {
    const clientFactory = yield* CodexAppServerClientFactory;
    const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    const crypto = yield* Crypto.Crypto;
    const fileSystem = yield* FileSystem.FileSystem;
    const hostEnvironment = yield* HostProcess.Environment;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const serverConfig = yield* ServerConfig;
    const homeLayout = yield* resolveCodexHomeLayout(config);

    yield* materializeCodexShadowHome(homeLayout).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapterDriverCreateError({
            driver: CODEX_DRIVER_KIND,
            instanceId,
            detail: "Failed to materialize the Codex shadow home.",
            cause,
          }),
      ),
    );

    const settings = {
      ...config,
      enabled,
      binaryPath: expandHomePath(config.binaryPath, yield* HostProcess.HomeDirectory),
      homePath: homeLayout.effectiveHomePath ?? "",
    } satisfies CodexSettings;
    const processEnvironment = yield* mergeProviderInstanceEnvironment(environment, {
      isolated: config.isolated,
      host: hostEnvironment,
    });
    if (clientFactory.windowsSandbox) {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      yield* clientFactory.windowsSandbox.register(
        instanceId,
        Effect.gen(function* () {
          const runtime =
            hooks.resolveSandboxRuntime === undefined
              ? { config: settings, environment: processEnvironment }
              : yield* hooks.resolveSandboxRuntime;
          const { client } = yield* withCodexAppServerClient({
            binaryPath: runtime.config.binaryPath,
            homePath: runtime.config.homePath,
            launchArgs: resolveCodexLaunchArgs(
              runtime.config.launchArgs,
              runtime.environment,
              yield* HostProcess.Platform,
            ),
            cwd: process.cwd(),
            environment: runtime.environment,
          }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
          return client;
        }),
      );
    }

    return yield* makeCodexAdapterV2({
      instanceId,
      settings,
      environment: processEnvironment,
      clientFactory,
      crypto,
      fileSystem,
      idAllocator,
      serverConfig,
      continuationRequests,
      ...hooks,
    });
  });

export const CodexAdapterV2Driver: ProviderAdapterDriver<CodexSettings, CodexAdapterV2DriverEnv> = {
  driverKind: CODEX_DRIVER_KIND,
  configSchema: CodexSettings,
  defaultConfig: (): CodexSettings => DEFAULT_CODEX_SETTINGS,
  create: createCodexAdapterV2,
};

export interface CodexAdapterV2Options {
  readonly instanceId: ProviderInstanceId;
  readonly settings: CodexSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly clientFactory: CodexAppServerClientFactoryShape;
  readonly onUsageLimits?: ManagedServerProvider["applyUsageLimits"];
  /** This instance's models that hear audio, for the host tools that can record it. */
  readonly audioModels?: Effect.Effect<readonly string[]>;
  /**
   * Resolves launch settings when each session opens, replacing `settings` and
   * `environment`. Managed ChatGPT sign-in uses it to launch the Nodex-installed
   * Codex with a current access token.
   */
  readonly resolveRuntime?: Effect.Effect<CodexEffectiveRuntime, ProviderSetupError, Scope.Scope>;
  readonly resolveSandboxRuntime?: Effect.Effect<
    CodexEffectiveRuntime,
    ProviderSetupError,
    Scope.Scope
  >;
  readonly crypto: Crypto.Crypto;
  readonly fileSystem: FileSystem.FileSystem;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly serverConfig: ServerConfig["Service"];
  /**
   * Sink for post-settle background command completions so the orchestrator
   * can start a continuation run. Optional: adapters that omit it keep
   * projection-only handling for late item completions.
   */
  readonly continuationRequests?: {
    readonly offer: (
      request: ProviderContinuationRequests.ProviderContinuationRequest,
    ) => Effect.Effect<void, ProviderContinuationRequests.ProviderContinuationQueueFull>;
  };
}

export const makeCodexAdapterV2 = Effect.fn("makeCodexAdapterV2")(function* (
  adapterOptions: CodexAdapterV2Options,
) {
  const windowsSandbox = (yield* HostProcess.Platform) === "win32";
  const capabilities = windowsSandbox
    ? {
        ...CodexProviderCapabilitiesV2,
        sessions: {
          ...CodexProviderCapabilitiesV2.sessions,
          supportsRuntimeModeSwitchInSession: false,
        },
      }
    : CodexProviderCapabilitiesV2;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const executionHost = yield* ExecutionHost.ExecutionHost;
  const readMcpSession = (threadId: ThreadId | null) =>
    threadId === null
      ? Effect.succeed(undefined)
      : mcpSessions.read(threadId, adapterOptions.instanceId);
  // A host that cannot contribute its tools leaves the thread usable without them.
  const readHostThreadConfig = (
    threadId: ThreadId | null,
    policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy | undefined,
  ) =>
    threadId === null || executionHost.prepareThread === undefined
      ? Effect.succeed(undefined)
      : (adapterOptions.audioModels ?? Effect.succeed([])).pipe(
          Effect.flatMap((audioModels) =>
            executionHost.prepareThread!({
              threadId,
              providerInstanceId: adapterOptions.instanceId,
              nativeDriver: CODEX_PROVIDER,
              cwd: policy?.cwd ?? null,
              ...(policy?.systemPrompt?.nodex === false ? { nodexTools: false as const } : {}),
              ...(audioModels.length ? { audioModels } : {}),
            }),
          ),
          Effect.map((prepared) => prepared.config as Readonly<Record<string, Schema.Json>>),
          Effect.catch((cause) =>
            Effect.logWarning("orchestration-v2.codex-host-thread-config-unavailable", {
              threadId,
              cause,
            }).pipe(Effect.as(undefined)),
          ),
        );
  const disabledPlugins = (
    threadId: ThreadId | null,
    policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy | undefined,
    sourceThreadId?: ThreadId,
  ) =>
    threadId === null || !executionHost.openPlugins
      ? Effect.succeed([])
      : executionHost
          .openPlugins({
            threadId,
            projectId: null,
            backend: "codex",
            ...(sourceThreadId ? { sourceThreadId } : {}),
            ...systemPromptPluginIds(policy?.systemPrompt),
          })
          .pipe(
            Effect.map(({ plugins }) => plugins?.codexDisabledPluginIds ?? []),
            Effect.scoped,
          );
  const threadRuntimeParams = (
    threadId: ThreadId | null,
    options: {
      readonly modelSelection?: { readonly model: string } | undefined;
      readonly runtimePolicy?: ProviderAdapter.ProviderAdapterV2RuntimePolicy | undefined;
    },
    sourceThreadId?: ThreadId,
  ) =>
    Effect.all([
      readMcpSession(threadId),
      readHostThreadConfig(threadId, options.runtimePolicy),
      disabledPlugins(threadId, options.runtimePolicy, sourceThreadId),
    ]).pipe(
      Effect.map(([mcpSession, hostConfig, disabled]) =>
        codexThreadRuntimeParams({
          mcpSession,
          ...(options.modelSelection === undefined
            ? {}
            : { modelSelection: options.modelSelection }),
          ...(options.runtimePolicy === undefined ? {} : { runtimePolicy: options.runtimePolicy }),
          ...(disabled.length === 0
            ? hostConfig === undefined
              ? {}
              : { hostConfig }
            : { hostConfig: withDisabledPlugins(hostConfig, disabled) }),
        }),
      ),
    );
  const { clientFactory, crypto, fileSystem, idAllocator, serverConfig } = adapterOptions;
  const keepPictureCopy = keepViewedImage({
    attachmentsDir: serverConfig.attachmentsDir,
    fileSystem,
    path: yield* Path.Path,
  });
  const continuationRequests = adapterOptions.continuationRequests;

  return ProviderAdapter.ProviderAdapterV2.of({
    instanceId: adapterOptions.instanceId,
    driver: CODEX_PROVIDER,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
    discardThread: Effect.fn("CodexAdapterV2.discardThread")(
      function* ({ providerThread, runtimePolicy }) {
        const threadId = providerThread.appThreadId;
        const nativeThreadId = providerThread.nativeThreadRef?.nativeId;
        if (!threadId || !nativeThreadId)
          return yield* Effect.fail(new Error("The chat names no Codex thread"));
        const resolvedRuntime =
          adapterOptions.resolveRuntime === undefined
            ? undefined
            : yield* adapterOptions.resolveRuntime;
        const client = yield* clientFactory.open({
          instanceId: adapterOptions.instanceId,
          threadId,
          providerSessionId: idAllocator.derive.providerSession({
            providerInstanceId: adapterOptions.instanceId,
          }),
          runtimePolicy,
          settings: resolvedRuntime?.config ?? adapterOptions.settings,
          environment: resolvedRuntime?.environment ?? adapterOptions.environment,
        });
        yield* client.request("initialize", {
          clientInfo: buildCodexInitializeParams().clientInfo,
          capabilities: CODEX_CLIENT_CAPABILITIES,
        });
        yield* client.notify("initialized", undefined);
        yield* client.raw.request("thread/delete", { threadId: nativeThreadId }).pipe(
          Effect.catchTag("CodexAppServerRequestError", (error) =>
            // Codex reports a thread that never ran, or is already gone, the same way.
            error.errorMessage.startsWith("no rollout found") ? Effect.void : Effect.fail(error),
          ),
        );
      },
      Effect.scoped,
      Effect.mapError(
        (cause) =>
          new ProviderAdapter.ProviderAdapterProtocolError({
            driver: CODEX_PROVIDER,
            detail: "Failed to delete the Codex conversation",
            cause: normalizeCodexCause(cause),
          }),
      ),
    ),
    openSession: (input) =>
      Effect.gen(function* () {
        const scope = yield* Scope.Scope;
        const resolvedRuntime =
          adapterOptions.resolveRuntime === undefined
            ? undefined
            : yield* adapterOptions.resolveRuntime.pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderAdapter.ProviderAdapterOpenSessionError({
                      driver: CODEX_PROVIDER,
                      providerSessionId: input.providerSessionId,
                      cause,
                    }),
                ),
              );
        const physicalClient = yield* clientFactory.open({
          instanceId: adapterOptions.instanceId,
          threadId: input.threadId,
          providerSessionId: input.providerSessionId,
          runtimePolicy: input.runtimePolicy,
          settings: resolvedRuntime?.config ?? adapterOptions.settings,
          environment: resolvedRuntime?.environment ?? adapterOptions.environment,
        });
        const desktopAttachments = makeCodexDesktopToolAttachments();
        const recordDesktopAttachment = (method: string, params: unknown) => (response: unknown) =>
          Effect.sync(() => desktopAttachments.record(method, params, response));
        const client: CodexClient.CodexAppServerClient["Service"] = {
          ...physicalClient,
          request: (method, params) =>
            physicalClient
              .request(method, params)
              .pipe(Effect.tap(recordDesktopAttachment(method, params))),
          raw: {
            ...physicalClient.raw,
            request: (method, params) =>
              physicalClient.raw
                .request(method, params)
                .pipe(Effect.tap(recordDesktopAttachment(method, params))),
          },
        };
        const threadTables = new NativeThreadTables();
        const additionalContextByThread =
          threadTables.map<NonNullable<CodexTurnStartParams["additionalContext"]>>();
        // Codex drops client developer messages during compaction, and an older one
        // also drops additionalContext and only resends it when it changes. Restore
        // those entries, and remind the Agent of the steps its Turn keeps.
        const restoreContext = (threadId: string, turnId: string) =>
          Effect.gen(function* () {
            const context = additionalContextByThread.get(threadId) ?? {};
            const turn = (yield* Ref.get(activeTurns)).get(turnId);
            const reminder =
              turn?.subagent === null && turn.input.stepsReminder !== undefined
                ? yield* turn.input.stepsReminder
                : undefined;
            const developerMessage = (text: string) => ({
              type: "message",
              role: "developer",
              content: [{ type: "input_text", text }],
            });
            // Restored as Codex sent them: application context as developer
            // input, untrusted context as quoted user-side input.
            const items = [
              ...Object.entries(context).map(([key, entry]) =>
                entry.kind === "untrusted"
                  ? {
                      type: "message",
                      role: "user",
                      content: [
                        {
                          type: "input_text",
                          text: `<external_${key}>${entry.value}</external_${key}>`,
                        },
                      ],
                    }
                  : developerMessage(`<${key}>${entry.value}</${key}>`),
              ),
              ...(reminder === undefined ? [] : [developerMessage(reminder)]),
            ];
            if (items.length > 0) yield* client.request("thread/inject_items", { threadId, items });
          }).pipe(
            Effect.timeout("10 seconds"),
            Effect.catch((cause) =>
              Effect.logWarning("Failed to restore Codex context after compaction.", {
                cause,
              }),
            ),
          );
        const initialized = yield* Ref.make(false);
        let nativeUserAgent = "";
        /** Until 0.175, a compaction dropped additionalContext, which Codex resends only once it changes. */
        const losesAdditionalContext = () => {
          const version = extractCodexAppServerVersion(nativeUserAgent);
          return version !== null && !isCodexAppServerVersionAtLeast(version, "0.175.0");
        };
        const retainedNativeThreads = new Map<string, number>();
        const hiddenNativeHelpers = new Set<string>();
        const voiceNativeThreads = threadTables.set();
        const nativeInputs = yield* PubSub.dropping<{
          nativeThreadId: string;
          nativeTurnId: string;
          text: string;
        }>(64);
        yield* Scope.addFinalizer(scope, PubSub.shutdown(nativeInputs));
        const pendingVoiceTurns = new Map<
          string,
          {
            frames: Array<Effect.Effect<void, unknown>>;
            bytes: number;
            startedAt: DateTime.Utc;
            overflowed: boolean;
            cancelled: boolean;
            terminal: boolean;
          }
        >();
        /**
         * Codex can carry an active Turn on under a new identity, which it names when it refuses
         * a steer. The adapter keeps tracking that Turn under the identity it started with and
         * addresses Codex with the current one.
         */
        const currentNativeTurnIds = new Map<string, string>();
        const codexTurnId = (trackedNativeTurnId: string) =>
          currentNativeTurnIds.get(trackedNativeTurnId) ?? trackedNativeTurnId;
        const trackedNativeTurnId = (codexNativeTurnId: string) => {
          for (const [tracked, current] of currentNativeTurnIds)
            if (current === codexNativeTurnId) return tracked;
          return codexNativeTurnId;
        };
        const trackedFrame = (payload: unknown): unknown => {
          const frame = payload as { turnId?: unknown; turn?: { id?: unknown } };
          if (typeof frame.turnId === "string") {
            const turnId = trackedNativeTurnId(frame.turnId);
            if (turnId !== frame.turnId) return { ...frame, turnId };
          }
          if (typeof frame.turn?.id === "string") {
            const id = trackedNativeTurnId(frame.turn.id);
            if (id !== frame.turn.id) return { ...frame, turn: { ...frame.turn, id } };
          }
          return payload;
        };
        const requestClock = new CodexRequestClock();
        const registerNotification: typeof client.handleServerNotification = (method, handler) =>
          client.handleServerNotification(
            method,
            (codexPayload) =>
              Effect.gen(function* () {
                const payload = trackedFrame(codexPayload) as typeof codexPayload;
                const frame = payload as {
                  threadId?: string;
                  turnId?: string;
                  turn?: { id: string; startedAt?: number };
                  item?: { type?: string; content?: readonly { type?: string; text?: string }[] };
                };
                requestClock.observe(method, frame, yield* DateTime.now);
                const turnId = frame.turnId ?? frame.turn?.id;
                if (
                  !frame.threadId ||
                  !turnId ||
                  !voiceNativeThreads.has(frame.threadId) ||
                  hiddenNativeHelpers.has(frame.threadId) ||
                  (yield* Ref.get(pendingRootTurns)).has(frame.threadId) ||
                  runHolds.has(frame.threadId) ||
                  noticeDeliveries.has(frame.threadId) ||
                  goalStops.has(frame.threadId) ||
                  goalsByNativeThread.get(frame.threadId)?.status === "active" ||
                  (yield* Ref.get(activeTurns)).has(turnId) ||
                  (yield* Ref.get(settledTurns)).has(turnId)
                )
                  return yield* handler(payload);
                const key = JSON.stringify([frame.threadId, turnId]);
                if (!pendingVoiceTurns.has(key) && pendingVoiceTurns.size >= 64) {
                  return yield* client
                    .request("turn/interrupt", { threadId: frame.threadId, turnId })
                    .pipe(Effect.ignore, Effect.forkIn(scope), Effect.asVoid);
                }
                const existing = pendingVoiceTurns.get(key);
                if (
                  !existing &&
                  method !== "turn/started" &&
                  !(method === "item/started" && frame.item?.type === "userMessage")
                )
                  return;
                const pending = existing ?? {
                  frames: [],
                  bytes: 0,
                  startedAt: yield* DateTime.now,
                  overflowed: false,
                  cancelled: false,
                  terminal: false,
                };
                if (method === "turn/completed") pending.terminal = true;
                if (pending.overflowed || pending.cancelled) {
                  if (method === "turn/completed") pendingVoiceTurns.delete(key);
                  return;
                }
                if (
                  pending.frames.length >= 256 ||
                  pending.bytes + Buffer.byteLength(JSON.stringify(payload)) > 256 * 1024
                ) {
                  pending.overflowed = true;
                  pending.frames.length = 0;
                  pending.bytes = 0;
                  if (!pending.terminal)
                    yield* client
                      .request("turn/interrupt", { threadId: frame.threadId, turnId })
                      .pipe(Effect.ignore, Effect.forkIn(scope));
                } else {
                  pending.frames.push(handler(payload));
                  pending.bytes += Buffer.byteLength(JSON.stringify(payload));
                }
                if (pending.terminal && (pending.overflowed || pending.cancelled))
                  pendingVoiceTurns.delete(key);
                else pendingVoiceTurns.set(key, pending);
                if (
                  !pending.overflowed &&
                  method === "item/started" &&
                  frame.item?.type === "userMessage"
                ) {
                  const accepted = yield* PubSub.publish(nativeInputs, {
                    nativeThreadId: frame.threadId,
                    nativeTurnId: turnId,
                    text:
                      frame.item.content
                        ?.filter((part) => part.type === "text")
                        .map((part) => part.text ?? "")
                        .join("\n") ?? "",
                  });
                  if (!accepted) {
                    pending.cancelled = true;
                    pending.frames.length = 0;
                    pending.bytes = 0;
                    yield* client
                      .request("turn/interrupt", { threadId: frame.threadId, turnId })
                      .pipe(Effect.ignore, Effect.forkIn(scope));
                  }
                }
              }) as never,
          );
        // Threads share this app-server, and Codex rejects a second
        // `initialize`. Callers wait for an in-flight handshake instead of
        // starting their own; a failed handshake leaves the flag unset so the
        // next caller retries.
        const initializePermit = yield* Semaphore.make(1);
        const ensureInitialized = initializePermit.withPermit(
          Effect.gen(function* () {
            const alreadyInitialized = yield* Ref.get(initialized);
            if (alreadyInitialized) {
              return;
            }

            yield* client
              .request("initialize", {
                // Codex uses the client name as the request originator, so sessions
                // identify themselves exactly like the provider probe.
                clientInfo: buildCodexInitializeParams().clientInfo,
                capabilities: CODEX_CLIENT_CAPABILITIES,
              })
              .pipe(
                Effect.tap((response) =>
                  Effect.sync(() => {
                    nativeUserAgent = response.userAgent;
                  }),
                ),
                Effect.catchTags({
                  // A caller interrupted after its `initialize` reached Codex
                  // leaves the app-server initialized but the flag unset.
                  CodexAppServerRequestError: (error) =>
                    error.code === -32600 && error.errorMessage === "Already initialized"
                      ? Effect.void
                      : Effect.fail(error),
                }),
              );
            yield* client.notify("initialized", undefined);
            yield* Ref.set(initialized, true);
          }),
        );
        const now = yield* DateTime.now;
        if (windowsSandbox && input.runtimePolicy.runtimeMode !== "full-access") {
          yield* ensureInitialized;
          yield* requireCodexWindowsSandbox(client).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterOpenSessionError({
                  driver: CODEX_PROVIDER,
                  providerSessionId: input.providerSessionId,
                  cause,
                }),
            ),
          );
        }
        const session = providerSession({
          providerSessionId: input.providerSessionId,
          providerInstanceId: adapterOptions.instanceId,
          cwd: input.runtimePolicy.cwd,
          model: input.modelSelection.model,
          now,
          capabilities,
        });
        const events = yield* makeProviderEventBuffer({
          mapOverflow: (cause) =>
            new ProviderAdapter.ProviderAdapterEventStreamError({
              driver: CODEX_PROVIDER,
              providerSessionId: input.providerSessionId,
              cause,
            }),
        });
        const nativeSessionRetired = yield* Ref.make(false);
        const rateLimitSnapshot = yield* Ref.make<CodexRateLimitSnapshot | undefined>(undefined);
        /** The usage limit each chat's latest reply stopped at. */
        const limitedTurnItems =
          threadTables.map<Extract<OrchestrationV2TurnItem, { type: "error" }>>();
        const nativeMcpCalls = new Map<
          string,
          { readonly token: string; readonly nativeTurnId: string }
        >();
        const releaseNativeMcpCall = Effect.fnUntraced(function* (key: string) {
          const call = nativeMcpCalls.get(key);
          if (call === undefined) return;
          nativeMcpCalls.delete(key);
          if (executionHost.releaseNativeToolCall !== undefined)
            yield* executionHost.releaseNativeToolCall(call.token);
        });
        const releaseNativeMcpTurn = Effect.fnUntraced(function* (nativeTurnId: string) {
          for (const [key, call] of nativeMcpCalls) {
            if (call.nativeTurnId === nativeTurnId) yield* releaseNativeMcpCall(key);
          }
        });
        yield* Effect.addFinalizer(() =>
          Effect.forEach([...nativeMcpCalls.keys()], releaseNativeMcpCall, { discard: true }),
        );

        const activeTurns = yield* Ref.make(new Map<string, ActiveCodexTurnContext>());
        const turnTokenUsageByThread = threadTables.map<CodexTurnTokenUsageState>();
        const usageStateForThread = (nativeThreadId: string) => {
          let state = turnTokenUsageByThread.get(nativeThreadId);
          if (!state) {
            state = makeCodexTurnTokenUsageState();
            turnTokenUsageByThread.set(nativeThreadId, state);
          }
          return state;
        };
        const beginTurnTokenUsage = (context: ActiveCodexTurnContext) => {
          const nativeThreadId = context.providerThread.nativeThreadRef?.nativeId;
          if (!nativeThreadId) return;
          const state = usageStateForThread(nativeThreadId);
          if (state.activeTurnId !== context.nativeTurnId) {
            state.byTurnId.clear();
            state.activeTurnId = context.nativeTurnId;
            getCodexTurnAccumulator(state, context.nativeTurnId);
          }
        };
        const markSubagentUsage = (context: ActiveCodexTurnContext) => {
          const nativeThreadId = context.providerThread.nativeThreadRef?.nativeId;
          if (!nativeThreadId) return;
          getCodexTurnAccumulator(
            usageStateForThread(nativeThreadId),
            context.nativeTurnId,
          ).hasSubagents = true;
        };
        const pendingRootTurns = yield* Ref.make(
          new Map<string, ProviderAdapter.ProviderAdapterV2TurnInput>(),
        );
        const turnWaiters = yield* Ref.make(new Map<string, Deferred.Deferred<void>>());
        /** Lets every Stop go on that waits for the end of this turn. */
        const resolveTurnWaiter = Effect.fnUntraced(function* (nativeTurnId: string) {
          const waiter = yield* Ref.modify(turnWaiters, (current) => {
            const updated = new Map(current);
            updated.delete(nativeTurnId);
            return [current.get(nativeTurnId), updated] as const;
          });
          if (waiter !== undefined) yield* Deferred.succeed(waiter, undefined);
        });
        const subagentThreads = threadTables.map<CodexSubagentThreadContext>();
        const subagentSelections = threadTables.map<Omit<ModelSelection, "instanceId">>();
        /** The name Codex gives each agent it spawns, which may arrive before or after the spawn. */
        const subagentNicknames = threadTables.map<string>();
        /** What an Agent calls each of its subagents. */
        const subagentPaths = threadTables.map<string>();
        const pendingSubagentTurns =
          threadTables.map<ReadonlyArray<PendingCodexSubagentTurnStarted>>();
        const providerRetries = yield* Ref.make(
          new Map<ProviderTurnId, ActiveCodexProviderRetry>(),
        );
        const planIds = yield* Ref.make(new Map<string, OrchestrationV2PlanArtifact["id"]>());
        let nextMcpElicitationOrdinal = 1;
        const pendingRuntimeRequests = yield* Ref.make(
          new Map<string, PendingCodexRuntimeRequest>(),
        );
        const sessionApprovals = threadTables.map<{
          readonly runtimeMode: RuntimeMode;
          readonly kinds: Set<ProviderRequestKind>;
        }>();
        const sessionAllowance = (nativeThreadId: string, context: ActiveCodexTurnContext) => {
          const runtimeMode = context.input.runtimePolicy.runtimeMode;
          const allowed = sessionApprovals.get(nativeThreadId);
          if (allowed?.runtimeMode === runtimeMode) return allowed.kinds;
          // A late answer must never grant permissions to a newer mode epoch.
          if (allowed !== undefined) return new Set<ProviderRequestKind>();
          const kinds = new Set<ProviderRequestKind>();
          sessionApprovals.set(nativeThreadId, { runtimeMode, kinds });
          return kinds;
        };
        const invalidateSessionApprovals = (context: ActiveCodexTurnContext) => {
          const nativeThreadId = context.providerThread.nativeThreadRef?.nativeId;
          if (nativeThreadId == null) return;
          if (
            sessionApprovals.get(nativeThreadId)?.runtimeMode ===
            context.input.runtimePolicy.runtimeMode
          )
            return;
          sessionApprovals.delete(nativeThreadId);
        };
        // A steered message is confirmed by the user message Codex echoes with its client id, a
        // steered notice by the tool output Codex records for it.
        const pendingMessageDeliveries = new Map<
          string,
          {
            readonly nativeThreadId: string;
            readonly threadId: ThreadId;
            readonly messageId: MessageId;
            readonly notice?: CodexNoticeOutput;
          }
        >();
        yield* Effect.addFinalizer(() => Effect.sync(() => pendingMessageDeliveries.clear()));
        /**
         * Turn contexts retained past turn/completed while background command
         * items started in that turn are still running, so late item events
         * keep projecting instead of being dropped.
         */
        const settledTurns = yield* Ref.make(new Map<string, ActiveCodexTurnContext>());
        const runningCommandItemsByTurn = yield* Ref.make(
          new Map<string, Map<string, TrackedRunningCommandItem>>(),
        );
        const runningDynamicToolsByTurn = yield* Ref.make(
          new Map<string, Map<string, CodexDynamicToolItem>>(),
        );
        const interruptingNativeTurns = yield* Ref.make(new Set<string>());
        // Keep the run event stream open until descendant provider state is
        // terminal, otherwise the root terminal can strand child projections.
        const deferredRootTerminals = yield* Ref.make(new Map<string, DeferredCodexRootTerminal>());
        const offeredContinuationItemsByTurn = yield* Ref.make(new Map<string, Set<string>>());
        const finalAnswerItemIdsByTurn = yield* Ref.make(new Map<string, Set<string>>());
        // Answer deduplication also covers unknown phases; semantic phase evidence stays separate.
        const responseKindsByTurn = new Map<string, Map<string, "commentary" | "final">>();
        const retainResponseKind = (
          turnId: string,
          item: Pick<
            Extract<
              CodexSchema.V2ItemCompletedNotification["item"],
              { readonly type: "agentMessage" }
            >,
            "id" | "phase"
          >,
        ) => {
          const kinds =
            responseKindsByTurn.get(turnId) ?? new Map<string, "commentary" | "final">();
          if (item.phase == null) kinds.delete(item.id);
          else kinds.set(item.id, item.phase === "commentary" ? "commentary" : "final");
          responseKindsByTurn.set(turnId, kinds);
        };
        const completedFinalAnswerTextsByTurn = yield* Ref.make(new Map<string, Set<string>>());
        // Native completion and the interrupt timeout share one finalization
        // path. Serialize the race so only one can publish terminal events.
        const turnTerminalizationPermit = yield* Semaphore.make(1);
        // Serialize native writes per thread. Notifications and turn completion must
        // keep flowing while an RPC is outstanding, so only take the terminalization
        // permit when applying the reply.
        const goalWrites = yield* KeyedLock.make<string>();
        // After a hold settles, a late native continuation still belongs to the
        // previous goal until a new root Turn starts.
        const endedGoalThreads = threadTables.set();
        // Native goals by Codex thread, and the root provider thread snapshot
        // each goal change is written onto.
        const goalsByNativeThread = threadTables.map<OrchestrationV2ProviderGoal | null>();
        const rootProviderThreads = threadTables.map<OrchestrationV2ProviderThread>();
        // A completed root turn whose goal is still active, or whose run has a
        // notice in flight. Its run stays open for the turn Codex starts next,
        // so goal phases do not read as Done and a notice joins its run.
        const runHolds = new Map<string, CodexRunHold>();
        // Notices by native thread, until Codex settles their turn or, once expired, the
        // grace ends.
        const noticeDeliveries = new Map<string, Set<CodexNoticeDelivery>>();
        const hasNoticeInFlight = (nativeThreadId: string, runId: CodexNoticeDelivery["runId"]) =>
          [...(noticeDeliveries.get(nativeThreadId) ?? [])].some(
            (delivery) => delivery.runId === runId && !delivery.expired,
          );
        const isNoticeTracked = (nativeThreadId: string, delivery: CodexNoticeDelivery) =>
          noticeDeliveries.get(nativeThreadId)?.has(delivery) === true;
        const dropNoticeDelivery = (nativeThreadId: string, delivery: CodexNoticeDelivery) => {
          const deliveries = noticeDeliveries.get(nativeThreadId);
          deliveries?.delete(delivery);
          if (deliveries?.size === 0) noticeDeliveries.delete(nativeThreadId);
        };
        // The root turns of each run Codex continued, keyed by each of its turns.
        // A Stop or steer that names an earlier turn reaches the newest one, and
        // Stop also reaches work an earlier turn left running. Dropped when the
        // run settles.
        const continuedRuns = new Map<ProviderTurnId, Array<ActiveCodexTurnContext>>();
        // `/goal` runs whose goal turns active after the first turn starts.
        const goalActivations = new Map<string, { stopped: boolean }>();
        // Stops in progress by native thread. Until a Stop resolves its target,
        // a held run must not settle as completed.
        const goalStops = new Map<string, number>();
        const latestRunTurnId = (providerTurnId: ProviderTurnId) =>
          continuedRuns.get(providerTurnId)?.at(-1)?.providerTurnId ?? providerTurnId;

        const backgroundThreads = threadTables.map<OrchestrationV2ProviderThread>();
        const unpublishedBackgroundThreads = threadTables.set();
        const backgroundTerminals = threadTables.map<ReadonlyArray<CodexBackgroundTerminal>>();
        const commandOutputTails = threadTables.map<Map<string, CodexCommandOutputTail>>();
        yield* Effect.addFinalizer(() => Effect.sync(() => commandOutputTails.clear()));
        const dropCommandOutput = (nativeThreadId: string, nativeItemId: string) => {
          const outputs = commandOutputTails.get(nativeThreadId);
          outputs?.delete(nativeItemId);
          if (outputs?.size === 0) commandOutputTails.delete(nativeThreadId);
        };
        const backgroundPermit = yield* Semaphore.make(1);
        const backgroundPublication = yield* Semaphore.make(1);
        const backgroundRevisions = threadTables.map<number>();
        type BackgroundRefresh = { readonly wake: Queue.Queue<void>; refresh: boolean };
        const backgroundRefreshes = new Map<string, BackgroundRefresh>();
        const unrecorded = new UnrecordedReports();
        const forgetRecordedItem = (nativeItemId: string) => {
          const item = { driver: CODEX_PROVIDER, nativeItemId };
          unrecorded.forgetItem({
            nodeId: idAllocator.derive.nodeFromProviderItem(item),
            turnItemId: idAllocator.derive.turnItemFromProviderItem(item),
            messageId: idAllocator.derive.messageFromProviderItem(item),
          });
        };
        const emitProviderEvent = (event: ProviderAdapter.ProviderAdapterV2Event) =>
          Effect.gen(function* () {
            const capture = yield* CodexCapture;
            if (capture?.replayed === undefined) unrecorded.keep(event);
            if (capture !== null) {
              capture.events.push(event);
              return;
            }
            yield* publishProviderEvent(event);
          });
        const publishProviderEvent = (event: ProviderAdapter.ProviderAdapterV2Event) =>
          Effect.sync(() => {
            if (event.type !== "provider_thread.updated") return;
            const nativeId = event.providerThread.nativeThreadRef?.nativeId;
            if (nativeId == null) return;
            const current = backgroundThreads.get(nativeId);
            const thread = {
              ...event.providerThread,
              pendingBackgroundTasks:
                current?.pendingBackgroundTasks ?? event.providerThread.pendingBackgroundTasks,
            };
            backgroundThreads.set(nativeId, thread);
            if (rootProviderThreads.has(nativeId)) rootProviderThreads.set(nativeId, thread);
          }).pipe(
            Effect.andThen(
              events.offer(
                event.type === "provider_thread.updated" &&
                  input.reportBackgroundTasks !== undefined
                  ? {
                      ...event,
                      providerThread: {
                        ...event.providerThread,
                        pendingBackgroundTasks: undefined,
                      },
                    }
                  : event,
              ),
            ),
            Effect.asVoid,
          );

        const publishBackgroundTerminals = Effect.fnUntraced(function* (
          nativeThreadId: string,
          terminals: ReadonlyArray<CodexBackgroundTerminal>,
          reconcile = false,
          expectedRevision?: number,
        ) {
          if (
            expectedRevision !== undefined &&
            expectedRevision !== (backgroundRevisions.get(nativeThreadId) ?? 0)
          )
            return;
          const thread = backgroundThreads.get(nativeThreadId);
          if (thread === undefined) return;
          const liveItemIds = new Set(terminals.map((terminal) => terminal.itemId));
          for (const previous of backgroundTerminals.get(nativeThreadId) ?? []) {
            if (!liveItemIds.has(previous.itemId))
              dropCommandOutput(nativeThreadId, previous.itemId);
          }
          backgroundTerminals.set(nativeThreadId, terminals);
          const now = yield* DateTime.now;
          const contexts = [
            ...(yield* Ref.get(activeTurns)).values(),
            ...(yield* Ref.get(settledTurns)).values(),
          ];
          const pendingBackgroundTasks = terminals.map((terminal) => {
            const turnItemId = idAllocator.derive.turnItemFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: terminal.itemId,
            });
            const previous = thread.pendingBackgroundTasks?.find(
              (task) => task.taskId === terminal.itemId,
            );
            const context = contexts.find(
              (context) =>
                context.providerThread.id === thread.id &&
                context.itemPositions.has(terminal.itemId),
            );
            return {
              taskId: terminal.itemId,
              kind: "command" as const,
              command: terminal.command.slice(0, 2_000),
              startedAt:
                context?.itemPositions.get(terminal.itemId)?.startedAt ??
                previous?.startedAt ??
                now,
              turnItemId,
            };
          });
          if (
            !reconcile &&
            !unpublishedBackgroundThreads.has(nativeThreadId) &&
            JSON.stringify(thread.pendingBackgroundTasks ?? []) ===
              JSON.stringify(pendingBackgroundTasks)
          ) {
            yield* requestBackgroundRefresh(nativeThreadId, false);
            return;
          }
          const updated = { ...thread, pendingBackgroundTasks, updatedAt: now };
          if (input.reportBackgroundTasks === undefined) {
            yield* publishProviderEvent({
              type: "provider_thread.updated",
              driver: CODEX_PROVIDER,
              providerThread: updated,
            });
          } else {
            const bound = yield* input.reportBackgroundTasks(updated);
            // A native child may report work before its provider thread is committed.
            if (bound || pendingBackgroundTasks.length === 0)
              unpublishedBackgroundThreads.delete(nativeThreadId);
            else unpublishedBackgroundThreads.add(nativeThreadId);
          }
          const current = {
            ...(backgroundThreads.get(nativeThreadId) ?? updated),
            pendingBackgroundTasks,
          };
          backgroundThreads.set(nativeThreadId, current);
          if (rootProviderThreads.has(nativeThreadId))
            rootProviderThreads.set(nativeThreadId, current);
          yield* requestBackgroundRefresh(nativeThreadId, false);
        }, backgroundPublication.withPermit);

        const listBackgroundTerminals = Effect.fnUntraced(function* (
          nativeThreadId: string,
          discovery = false,
        ) {
          const terminals = new Map<string, CodexBackgroundTerminal>();
          let cursor: string | null = null;
          const cursors = new Set<string>();
          while (true) {
            const response: unknown = yield* client.raw
              .request("thread/backgroundTerminals/list", {
                threadId: nativeThreadId,
                ...(discovery ? { limit: 100 } : {}),
                ...(cursor === null ? {} : { cursor }),
              })
              .pipe(
                Effect.catchTags({
                  CodexAppServerProcessExitedError: () =>
                    Effect.succeed({ data: [], nextCursor: null }),
                  CodexAppServerInputStreamEndedError: () =>
                    Effect.succeed({ data: [], nextCursor: null }),
                  CodexAppServerRequestError: (error) =>
                    error.code === -32600 && error.errorMessage.startsWith("thread not found:")
                      ? Effect.succeed({ data: [], nextCursor: null })
                      : Effect.fail(error),
                }),
              );
            const page: CodexBackgroundTerminalsListPage =
              yield* decodeCodexBackgroundTerminalsListResponse(response);
            for (const terminal of page.data) terminals.set(terminal.itemId, terminal);
            if (page.nextCursor === null) return [...terminals.values()];
            if (cursors.has(page.nextCursor))
              return yield* toProtocolError("Codex repeated a background terminal cursor.");
            cursors.add(page.nextCursor);
            cursor = page.nextCursor;
          }
        }, Effect.timeout("10 seconds"));

        const settleMissingBackgroundCommands = Effect.fnUntraced(function* (
          nativeThreadId: string,
          terminals: ReadonlyArray<CodexBackgroundTerminal>,
        ) {
          const liveItemIds = new Set(terminals.map((terminal) => terminal.itemId));
          for (const context of (yield* Ref.get(settledTurns)).values()) {
            if (context.providerThread.nativeThreadRef?.nativeId !== nativeThreadId) continue;
            const items = (yield* Ref.get(runningCommandItemsByTurn)).get(context.nativeTurnId);
            for (const item of items?.values() ?? []) {
              if (liveItemIds.has(item.id)) continue;
              // Native evidence proves it ended, but supplies no exit code.
              yield* terminalizeRunningCommandItems(
                context,
                context.nativeTurnId,
                "completed",
                yield* DateTime.now,
                item.id,
              );
              yield* clearRunningCommandItem(context.nativeTurnId, item.id);
            }
            yield* releaseSettledTurnIfIdle(context.nativeTurnId);
          }
        });

        const reconcileBackgroundTerminals = Effect.fnUntraced(function* (
          nativeThreadId: string,
          discovery: boolean,
          force = false,
        ) {
          while (true) {
            const revision = backgroundRevisions.get(nativeThreadId) ?? 0;
            const terminals = yield* listBackgroundTerminals(nativeThreadId, discovery);
            yield* publishBackgroundTerminals(nativeThreadId, terminals, force, revision);
            if ((backgroundRevisions.get(nativeThreadId) ?? 0) === revision) return terminals;
          }
        }, Effect.timeout("10 seconds"));

        const refreshBackgroundTerminals = (nativeThreadId: string) =>
          backgroundPermit.withPermit(
            Effect.gen(function* () {
              const revision = backgroundRevisions.get(nativeThreadId) ?? 0;
              const terminals = yield* listBackgroundTerminals(nativeThreadId, true);
              yield* publishBackgroundTerminals(nativeThreadId, terminals, false, revision);
              if ((backgroundRevisions.get(nativeThreadId) ?? 0) !== revision) return;
              yield* settleMissingBackgroundCommands(nativeThreadId, terminals);
            }),
          );
        const refreshBackgroundTerminalsSafely = (nativeThreadId: string) =>
          refreshBackgroundTerminals(nativeThreadId).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not refresh Codex background terminals", {
                nativeThreadId,
                cause,
              }),
            ),
          );
        // Item lifecycle events are authoritative. Poll only live rosters to recover lost events.
        const watchBackgroundTerminals = Effect.fnUntraced(function* (
          nativeThreadId: string,
          pending: BackgroundRefresh,
        ) {
          let delay = 2_000;
          let polling = false;
          while (true) {
            if (yield* Ref.get(nativeSessionRetired)) return;
            if (!pending.refresh && (backgroundTerminals.get(nativeThreadId)?.length ?? 0) === 0) {
              if (backgroundRefreshes.get(nativeThreadId) === pending)
                backgroundRefreshes.delete(nativeThreadId);
              return;
            }
            const refresh = pending.refresh;
            pending.refresh = false;
            yield* Queue.clear(pending.wake);
            if (refresh || polling) {
              const previous = backgroundThreads.get(nativeThreadId)?.pendingBackgroundTasks;
              yield* refreshBackgroundTerminalsSafely(nativeThreadId);
              const unchanged =
                previous === backgroundThreads.get(nativeThreadId)?.pendingBackgroundTasks;
              delay = polling && unchanged ? Math.min(delay * 2, 30_000) : 2_000;
            }
            if (pending.refresh) {
              polling = false;
              delay = 2_000;
              continue;
            }
            if ((backgroundTerminals.get(nativeThreadId)?.length ?? 0) === 0) {
              if (backgroundRefreshes.get(nativeThreadId) === pending)
                backgroundRefreshes.delete(nativeThreadId);
              return;
            }
            const signal = yield* Queue.take(pending.wake).pipe(Effect.timeoutOption(delay));
            polling = Option.isNone(signal);
            if (!polling) delay = 2_000;
          }
        });
        const requestBackgroundRefresh = Effect.fnUntraced(function* (
          nativeThreadId: string,
          refresh = true,
        ): Effect.fn.Return<void> {
          if (yield* Ref.get(nativeSessionRetired)) return;
          const existing = backgroundRefreshes.get(nativeThreadId);
          if (existing !== undefined) {
            if (refresh) {
              existing.refresh = true;
              yield* Queue.offer(existing.wake, undefined);
            }
            return;
          }
          if (!refresh && (backgroundTerminals.get(nativeThreadId)?.length ?? 0) === 0) return;
          const wake = yield* Queue.sliding<void>(1);
          const concurrent = backgroundRefreshes.get(nativeThreadId);
          if (concurrent !== undefined) {
            yield* Queue.shutdown(wake);
            if (refresh) {
              concurrent.refresh = true;
              yield* Queue.offer(concurrent.wake, undefined);
            }
            return;
          }
          const pending = { wake, refresh };
          backgroundRefreshes.set(nativeThreadId, pending);
          yield* watchBackgroundTerminals(nativeThreadId, pending).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (backgroundRefreshes.get(nativeThreadId) === pending)
                  backgroundRefreshes.delete(nativeThreadId);
              }).pipe(Effect.andThen(Queue.shutdown(wake))),
            ),
            Effect.forkIn(scope),
          );
        });
        const resetBackgroundTerminals = Effect.gen(function* () {
          commandOutputTails.clear();
          for (const nativeThreadId of backgroundThreads.keys()) {
            backgroundRevisions.set(
              nativeThreadId,
              (backgroundRevisions.get(nativeThreadId) ?? 0) + 1,
            );
            yield* publishBackgroundTerminals(nativeThreadId, []);
          }
          yield* Ref.set(runningCommandItemsByTurn, new Map());
          yield* Ref.set(settledTurns, new Map());
        });

        /** Writes the thread's current native goal onto its root provider thread. */
        const emitGoalUpdate = Effect.fnUntraced(function* (nativeThreadId: string) {
          const providerThread = rootProviderThreads.get(nativeThreadId);
          if (providerThread === undefined || !goalsByNativeThread.has(nativeThreadId)) return;
          const goal = goalsByNativeThread.get(nativeThreadId) ?? null;
          if (providerGoalsEqual(providerThread.goal ?? null, goal)) return;
          const updated = { ...providerThread, goal, updatedAt: yield* DateTime.now };
          rootProviderThreads.set(nativeThreadId, updated);
          yield* emitProviderEvent({
            type: "provider_thread.updated",
            driver: CODEX_PROVIDER,
            providerThread: updated,
          });
        });

        const rememberRootProviderThread = Effect.fnUntraced(function* (
          providerThread: OrchestrationV2ProviderThread,
        ) {
          const nativeThreadId = providerThread.nativeThreadRef?.nativeId;
          if (nativeThreadId == null) return;
          const remembered = backgroundThreads.get(nativeThreadId);
          const current = {
            ...providerThread,
            pendingBackgroundTasks: remembered?.pendingBackgroundTasks ?? [],
          };
          backgroundThreads.set(nativeThreadId, current);
          rootProviderThreads.set(nativeThreadId, current);
          yield* emitGoalUpdate(nativeThreadId);
        });

        if (client.raw.termination !== undefined) {
          yield* client.raw.termination.pipe(
            Effect.catch((cause) =>
              Ref.set(nativeSessionRetired, true).pipe(
                Effect.andThen(resetBackgroundTerminals),
                Effect.andThen(PubSub.shutdown(nativeInputs)),
                Effect.andThen(
                  events.fail(
                    new ProviderAdapter.ProviderAdapterEventStreamError({
                      driver: CODEX_PROVIDER,
                      providerSessionId: input.providerSessionId,
                      cause,
                    }),
                  ),
                ),
              ),
            ),
            Effect.forkIn(scope),
          );
        }

        // Call only for new model-output activity. A local item/completed can
        // arrive while the upstream response stream is still retrying.
        const completeProviderRetry = Effect.fnUntraced(function* (
          context: ActiveCodexTurnContext,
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
            driver: CODEX_PROVIDER,
            turnItem: makeProviderRetryTurnItem({
              driver: CODEX_PROVIDER,
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              nodeId: context.providerNodeId,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              itemOrdinal: providerRetry.itemOrdinal,
              failure: providerRetry.failure,
              retry: providerRetry.retry,
              status: "completed",
              startedAt: providerRetry.startedAt,
              updatedAt: yield* DateTime.now,
            }),
          });
        });

        /** Host tools that follow Codex Turns see the root Turns by their Codex identity. */
        const observeRootTurn = (
          context: ActiveCodexTurnContext,
          observation: DesktopTurnObservation,
        ) =>
          context.subagent !== null ||
          context.hostExecutionIdentity === undefined ||
          !context.providerThread.nativeThreadRef?.nativeId ||
          executionHost.observeNativeTurn === undefined
            ? Effect.void
            : executionHost.observeNativeTurn({
                identity: context.hostExecutionIdentity,
                nativeThreadId: context.providerThread.nativeThreadRef.nativeId,
                nativeTurnId: codexTurnId(context.nativeTurnId),
                turnKey: context.nativeTurnId,
                ...observation,
              });

        yield* Scope.addFinalizer(
          scope,
          Ref.get(activeTurns).pipe(
            Effect.flatMap((turns) =>
              Effect.forEach(
                turns.values(),
                (context) => observeRootTurn(context, { phase: "ended" }),
                { concurrency: 4, discard: true },
              ),
            ),
            Effect.timeout("2 seconds"),
            Effect.ignoreCause,
          ),
        );

        const recentRootTurns = new Map<ProviderTurnId, ActiveCodexTurnContext>();
        /** Gives a run's turns, and the work they started, to a later attempt of that run. */
        const takeOverRootTurn = Effect.fnUntraced(function* (
          turn: ActiveCodexTurnContext,
          turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
        ) {
          const contexts = [
            ...recentRootTurns.values(),
            ...(yield* Ref.get(activeTurns)).values(),
            ...(yield* Ref.get(settledTurns)).values(),
            turn,
          ];
          for (const context of contexts) {
            if (context.input.runId !== turnInput.runId) continue;
            context.input = turnInput;
            context.hostExecutionIdentity = turnInput.hostExecutionIdentity;
          }
          turn.takenOverBy = turnInput.attemptId;
          turn.projectionAppThread = turnInput.appThread;
          turn.providerThread = turnInput.providerThread;
          turn.providerNodeId = turnInput.rootNodeId;
          turn.itemParentNodeId = turnInput.rootNodeId;
          turn.rootNodeId = turnInput.rootNodeId;
        });
        /** The subagents at work for the reply a turn belongs to, parents before children. */
        const subagentsOfReply = (turn: ActiveCodexTurnContext) =>
          [...subagentThreads.values()].filter(
            ({ parentContext }) => parentContext.input.runId === turn.input.runId,
          );
        const threadsOfReply = (turn: ActiveCodexTurnContext) =>
          new Set([
            turn.projectionThreadId,
            ...subagentsOfReply(turn).map(({ childThreadId }) => childThreadId),
          ]);
        /** The subagents of a conversation, whichever of its replies started them. */
        const subagentsOf = (conversation: Pick<OrchestrationV2ProviderThread, "id">) =>
          [...subagentThreads.values()].filter(({ parentContext }) =>
            isCodexTurnOf(parentContext, conversation),
          );
        const registerRootTurnWithPermitHeld = (input: {
          readonly turnInput: ProviderAdapter.ProviderAdapterV2TurnInput;
          readonly nativeTurnId: string;
          readonly startedAt: DateTime.Utc;
          readonly waitForNativeStart?: boolean;
        }) =>
          Effect.gen(function* () {
            const existing = (yield* Ref.get(activeTurns)).get(input.nativeTurnId);
            if (existing?.input.attemptId === input.turnInput.attemptId) return existing;
            if (
              existing !== undefined &&
              existing.input.runId !== input.turnInput.runId &&
              !(yield* (
                input.turnInput.isRunTerminal?.(existing.input.runId) ?? Effect.succeed(false)
              ).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderAdapter.ProviderAdapterProtocolError({
                      driver: CODEX_PROVIDER,
                      detail: "Failed to check native turn ownership",
                      cause,
                    }),
                ),
              ))
            ) {
              return yield* new ProviderAdapter.ProviderTurnOwnershipConflictError({
                providerTurnId: existing.providerTurnId,
                ownerRunId: existing.input.runId,
                runId: input.turnInput.runId,
              });
            }
            const providerTurnId = idAllocator.derive.providerTurn({
              driver: CODEX_PROVIDER,
              nativeTurnId: input.nativeTurnId,
            });
            const known = existing ?? recentRootTurns.get(providerTurnId);
            let context: ActiveCodexTurnContext;
            if (known?.input.runId === input.turnInput.runId) {
              context = known;
              yield* takeOverRootTurn(context, input.turnInput);
            } else {
              context = {
                input: input.turnInput,
                hostExecutionIdentity: input.turnInput.hostExecutionIdentity,
                projectionAppThread: input.turnInput.appThread,
                projectionThreadId: input.turnInput.threadId,
                projectionRunId: input.turnInput.runId,
                nativeTurnId: input.nativeTurnId,
                providerThread: input.turnInput.providerThread,
                providerTurnId,
                providerTurnOrdinal: input.turnInput.providerTurnOrdinal,
                providerNodeId: input.turnInput.rootNodeId,
                providerNodeKind: "root_turn",
                providerNodeStartedAt: input.startedAt,
                itemParentNodeId: input.turnInput.rootNodeId,
                rootNodeId: input.turnInput.rootNodeId,
                subagent: null,
                parentTurn: null,
                startedAt: input.startedAt,
                itemPositions: known?.itemPositions ?? new Map(),
                fileChangeKindsByItem: known?.fileChangeKindsByItem ?? new Map(),
                itemTimes: known?.itemTimes ?? new Map(),
                repeatedAnswers: known?.repeatedAnswers ?? new Set(),
              };
            }
            if (input.waitForNativeStart) context.nativeStartReady = yield* Deferred.make<void>();
            const latest = [...recentRootTurns.values()].findLast(
              (turn) => turn.projectionThreadId === context.projectionThreadId,
            );
            // Nobody asks about a chat's latest reply anymore once the next one begins.
            if (latest !== undefined && latest.input.runId !== context.input.runId)
              unrecorded.forgetThreads(threadsOfReply(latest));
            recentRootTurns.delete(context.providerTurnId);
            recentRootTurns.set(context.providerTurnId, context);
            if (recentRootTurns.size > 256)
              recentRootTurns.delete(recentRootTurns.keys().next().value!);
            limitedTurnItems.delete(context.providerThread.nativeThreadRef?.nativeId ?? "");
            invalidateSessionApprovals(context);
            beginTurnTokenUsage(context);
            yield* Ref.update(activeTurns, (current) => {
              const updated = new Map(current);
              updated.set(input.nativeTurnId, context);
              return updated;
            });
            yield* observeRootTurn(context, { phase: "started" });
            yield* emitProviderEvent({
              type: "provider_turn.updated",
              driver: CODEX_PROVIDER,
              threadId: input.turnInput.threadId,
              providerTurn: {
                id: providerTurnId,
                providerThreadId: input.turnInput.providerThread.id,
                nodeId: input.turnInput.rootNodeId,
                runAttemptId: input.turnInput.attemptId,
                nativeTurnRef: {
                  driver: CODEX_PROVIDER,
                  nativeId: input.nativeTurnId,
                  strength: "strong",
                },
                ordinal: context.providerTurnOrdinal,
                status: "running",
                startedAt: context.startedAt,
                completedAt: null,
              },
            });
            yield* rememberRootProviderThread(input.turnInput.providerThread);
            return context;
          });
        const registerRootTurn = (input: Parameters<typeof registerRootTurnWithPermitHeld>[0]) =>
          registerRootTurnWithPermitHeld(input).pipe(turnTerminalizationPermit.withPermits(1));

        /** The root turns that match, oldest first, whether they still run or already ended. */
        const findRootTurns = (matches: (context: ActiveCodexTurnContext) => boolean) =>
          Ref.get(activeTurns).pipe(
            Effect.map((turns) =>
              [...new Set([...recentRootTurns.values(), ...turns.values()])].filter(
                (context) => context.subagent === null && matches(context),
              ),
            ),
          );
        /** A turn by the id Codex gives it, also once it has ended. */
        const findTurn = Effect.fnUntraced(function* (nativeTurnId: string) {
          return (
            (yield* Ref.get(activeTurns)).get(nativeTurnId) ??
            (yield* Ref.get(settledTurns)).get(nativeTurnId) ??
            recentRootTurns.get(
              idAllocator.derive.providerTurn({ driver: CODEX_PROVIDER, nativeTurnId }),
            ) ??
            [...subagentThreads.values()]
              .flatMap(({ turns }) => turns)
              .find((turn) => turn.nativeTurnId === nativeTurnId)
          );
        });
        /**
         * Codex names the first turn of a chain of work. What put a subagent to work is the turn
         * that the conversation which started it takes for the same reply, if it takes one.
         */
        const sourceTurnOf = (
          { providerThread }: CodexSubagentThreadContext,
          first: ActiveCodexTurnContext,
        ) =>
          [...subagentThreads.values()]
            .find(
              (starter) =>
                starter.providerThread.id === providerThread.forkedFrom?.providerThreadId,
            )
            ?.turns.findLast(({ input }) => input.runId === first.input.runId) ?? first;
        /**
         * Keeps nothing of a conversation that is unloaded, as after a restart, and answers which
         * subagents go with it. Call with the terminalization permit, so that none is taken up
         * meanwhile.
         */
        const forgetConversation = Effect.fnUntraced(function* (
          conversation: OrchestrationV2ProviderThread,
          nativeThreadId: string,
        ) {
          const subagents = subagentsOf(conversation);
          const subagentIds = subagents.flatMap(
            ({ providerThread }) => providerThread.nativeThreadRef?.nativeId ?? [],
          );
          const nativeThreadIds = [nativeThreadId, ...subagentIds];
          for (const id of nativeThreadIds) {
            // Nobody watches what runs there from now on.
            yield* publishBackgroundTerminals(id, []);
            yield* settleMissingBackgroundCommands(id, []);
          }
          const turns = [...recentRootTurns.values()].filter(
            ({ providerThread }) => providerThread.id === conversation.id,
          );
          unrecorded.forgetThreads(
            new Set([
              ...(conversation.appThreadId === null ? [] : [conversation.appThreadId]),
              ...turns.map(({ projectionThreadId }) => projectionThreadId),
              ...subagents.map(({ childThreadId }) => childThreadId),
            ]),
          );
          for (const { providerTurnId } of turns) recentRootTurns.delete(providerTurnId);
          // Unconfirmed ones are recorded, and the next resume takes them up again.
          for (const [messageId, delivery] of pendingMessageDeliveries)
            if (nativeThreadIds.includes(delivery.nativeThreadId))
              pendingMessageDeliveries.delete(messageId);
          for (const id of nativeThreadIds) threadTables.forget(id);
          return subagentIds;
        });
        const emitCompletedTurn = (context: ActiveCodexTurnContext, turn = context.completedTurn) =>
          turn === undefined
            ? Effect.void
            : emitProviderEvent({
                type: "provider_turn.updated",
                driver: CODEX_PROVIDER,
                threadId: context.projectionThreadId,
                providerTurn: {
                  ...turn,
                  nodeId: context.providerNodeId,
                  runAttemptId: context.subagent === null ? context.input.attemptId : null,
                },
              });

        const findActiveTurnByNativeThreadId = (nativeThreadId: string) =>
          Effect.gen(function* () {
            const turns = Array.from((yield* Ref.get(activeTurns)).values());
            return turns.find(
              (context) => context.providerThread.nativeThreadRef?.nativeId === nativeThreadId,
            );
          });

        const awaitActiveTurn = (
          nativeTurnId: string,
          attemptsRemaining = 1_000,
        ): Effect.Effect<ActiveCodexTurnContext | undefined> =>
          Effect.gen(function* () {
            const replayed = yield* replayedCodexTurn;
            if (replayed?.nativeTurnId === nativeTurnId) return replayed;
            const context = (yield* Ref.get(activeTurns)).get(nativeTurnId);
            if (context !== undefined || attemptsRemaining <= 0) {
              return context;
            }
            yield* Effect.yieldNow;
            return yield* awaitActiveTurn(nativeTurnId, attemptsRemaining - 1);
          });

        /**
         * Like awaitActiveTurn, but item lifecycle events for a turn that
         * already settled (background command completions) resolve the
         * retained settled context instead of dropping.
         */
        const resolveItemEventContext = (nativeTurnId: string) =>
          Effect.gen(function* () {
            const replayed = yield* replayedCodexTurn;
            if (replayed?.nativeTurnId === nativeTurnId)
              return { context: replayed, settled: false } as const;
            const settled = (yield* Ref.get(settledTurns)).get(nativeTurnId);
            if (settled !== undefined) {
              return { context: settled, settled: true } as const;
            }
            const context = yield* awaitActiveTurn(nativeTurnId);
            return context === undefined ? undefined : ({ context, settled: false } as const);
          });

        const trackRunningCommandItem = (nativeTurnId: string, item: TrackedRunningCommandItem) =>
          Ref.update(runningCommandItemsByTurn, (current) => {
            const updated = new Map(current);
            const items = new Map(updated.get(nativeTurnId) ?? []);
            items.set(item.id, item);
            updated.set(nativeTurnId, items);
            return updated;
          });

        /** Returns true when the turn has no running command items left. */
        const clearRunningCommandItem = (nativeTurnId: string, nativeItemId: string) =>
          Ref.modify(runningCommandItemsByTurn, (current) => {
            const items = current.get(nativeTurnId);
            if (items === undefined || !items.has(nativeItemId)) {
              return [items === undefined || items.size === 0, current] as const;
            }
            const remaining = new Map(items);
            remaining.delete(nativeItemId);
            const updated = new Map(current);
            if (remaining.size === 0) {
              updated.delete(nativeTurnId);
            } else {
              updated.set(nativeTurnId, remaining);
            }
            return [remaining.size === 0, updated] as const;
          });

        // MCP app captures still reading their resource, by native turn and
        // item. Each counts as retained background work, so the turn's context
        // and the run's ingestion stay open until its app lands on the item.
        // A turn that ends badly cancels its captures and settles their items
        // itself (terminalizeMcpAppCaptures).
        interface PendingMcpAppCapture {
          readonly item: Extract<CodexDynamicToolItem, { readonly type: "mcpToolCall" }>;
          readonly fiber: Fiber.Fiber<void>;
        }
        const pendingMcpAppCaptures = yield* Ref.make(
          new Map<string, ReadonlyMap<string, PendingMcpAppCapture>>(),
        );
        /** Removes a capture; true when this call removed it (each settles once). */
        const takePendingMcpAppCapture = (nativeTurnId: string, nativeItemId: string) =>
          Ref.modify(pendingMcpAppCaptures, (current) => {
            const captures = current.get(nativeTurnId);
            if (captures === undefined || !captures.has(nativeItemId)) {
              return [false, current] as const;
            }
            const remaining = new Map(captures);
            remaining.delete(nativeItemId);
            const updated = new Map(current);
            if (remaining.size === 0) updated.delete(nativeTurnId);
            else updated.set(nativeTurnId, remaining);
            return [true, updated] as const;
          });

        const trackRunningDynamicTool = (nativeTurnId: string, item: CodexDynamicToolItem) =>
          Ref.update(runningDynamicToolsByTurn, (current) => {
            const updated = new Map(current);
            const items = new Map(updated.get(nativeTurnId) ?? []);
            items.set(item.id, item);
            updated.set(nativeTurnId, items);
            return updated;
          });

        const clearRunningDynamicTool = (nativeTurnId: string, nativeItemId: string) =>
          Ref.update(runningDynamicToolsByTurn, (current) => {
            const items = current.get(nativeTurnId);
            if (items === undefined || !items.has(nativeItemId)) {
              return current;
            }
            const remaining = new Map(items);
            remaining.delete(nativeItemId);
            const updated = new Map(current);
            if (remaining.size === 0) {
              updated.delete(nativeTurnId);
            } else {
              updated.set(nativeTurnId, remaining);
            }
            return updated;
          });

        const turnHasRetainedBackgroundWork = (nativeTurnId: string) =>
          Effect.gen(function* () {
            const commands = (yield* Ref.get(runningCommandItemsByTurn)).get(nativeTurnId);
            if (commands !== undefined && commands.size > 0) {
              return true;
            }
            if ((yield* Ref.get(pendingMcpAppCaptures)).has(nativeTurnId)) {
              return true;
            }
            const tools = (yield* Ref.get(runningDynamicToolsByTurn)).get(nativeTurnId);
            if (tools === undefined) {
              return false;
            }
            for (const item of tools.values()) {
              if (isPersistentCodexDynamicTool(item)) {
                return true;
              }
            }
            return false;
          });

        const releaseSettledTurnIfIdle = (nativeTurnId: string) =>
          Effect.gen(function* () {
            if (yield* turnHasRetainedBackgroundWork(nativeTurnId)) {
              return;
            }
            yield* Ref.update(settledTurns, (current) => {
              if (!current.has(nativeTurnId)) {
                return current;
              }
              const updated = new Map(current);
              updated.delete(nativeTurnId);
              return updated;
            });
            yield* Ref.update(offeredContinuationItemsByTurn, (current) => {
              if (!current.has(nativeTurnId)) {
                return current;
              }
              const updated = new Map(current);
              updated.delete(nativeTurnId);
              return updated;
            });
            yield* Ref.update(completedFinalAnswerTextsByTurn, (current) => {
              if (!current.has(nativeTurnId)) {
                return current;
              }
              const updated = new Map(current);
              updated.delete(nativeTurnId);
              return updated;
            });
            responseKindsByTurn.delete(nativeTurnId);
            yield* Ref.update(finalAnswerItemIdsByTurn, (current) => {
              if (!current.has(nativeTurnId)) {
                return current;
              }
              const updated = new Map(current);
              updated.delete(nativeTurnId);
              return updated;
            });
          });

        /**
         * When a turn is interrupted or failed, Codex often leaves commandExecution
         * items mid-flight (no item/completed). Emit terminal turn items before
         * turn.terminal so the projection never keeps a forever-running command card.
         * Does not retain settled context: late completions must not wake the run.
         * Native terminal state independently determines the background roster.
         */
        const terminalizeRunningCommandItems = (
          context: ActiveCodexTurnContext,
          nativeTurnId: string,
          status: "completed" | "interrupted" | "failed",
          completedAt: DateTime.Utc,
          nativeItemId?: string,
        ) =>
          Effect.gen(function* () {
            const items = (yield* Ref.get(runningCommandItemsByTurn)).get(nativeTurnId);
            if (items === undefined || items.size === 0) {
              return;
            }
            const nativeThreadId = context.providerThread.nativeThreadRef?.nativeId ?? "";
            for (const tracked of items.values()) {
              if (nativeItemId !== undefined && tracked.id !== nativeItemId) continue;
              dropCommandOutput(nativeThreadId, tracked.id);
              const nodeId = idAllocator.derive.nodeFromProviderItem({
                driver: CODEX_PROVIDER,
                nativeItemId: tracked.id,
              });
              const turnItemId = idAllocator.derive.turnItemFromProviderItem({
                driver: CODEX_PROVIDER,
                nativeItemId: tracked.id,
              });
              const { ordinal, startedAt } = yield* resolveItemPosition(context, tracked.id);
              const node: OrchestrationV2ExecutionNode = {
                id: nodeId,
                threadId: context.projectionThreadId,
                runId: context.projectionRunId,
                parentNodeId: context.itemParentNodeId,
                rootNodeId: context.rootNodeId,
                kind: "tool_call",
                status,
                countsForRun: false,
                providerThreadId: context.providerThread.id,
                providerTurnId: context.providerTurnId,
                nativeItemRef: codexNativeItemRef(tracked.id),
                runtimeRequestId: null,
                checkpointScopeId: null,
                startedAt,
                completedAt,
              };
              const turnItem: OrchestrationV2TurnItem = {
                id: turnItemId,
                threadId: context.projectionThreadId,
                runId: context.projectionRunId,
                nodeId,
                providerThreadId: context.providerThread.id,
                providerTurnId: context.providerTurnId,
                nativeItemRef: codexNativeItemRef(tracked.id),
                parentItemId: null,
                ordinal,
                status,
                title: null,
                startedAt,
                completedAt,
                updatedAt: completedAt,
                type: "command_execution",
                input: tracked.command,
                ...(tracked.aggregatedOutput === undefined
                  ? {}
                  : { output: tracked.aggregatedOutput }),
              };
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem,
              });
            }
          });

        const terminateBackgroundTerminal = Effect.fn("CodexAdapterV2.terminateBackgroundTerminal")(
          function* (nativeThreadId: string, processId: string) {
            const response = yield* client.raw
              .request("thread/backgroundTerminals/terminate", {
                threadId: nativeThreadId,
                processId,
              })
              .pipe(
                // The app-server that ran the terminal is gone, and with it
                // the only handle to the terminal: nothing is left to stop.
                Effect.catchTags({
                  CodexAppServerProcessExitedError: () => Effect.succeed({ terminated: true }),
                  CodexAppServerInputStreamEndedError: () => Effect.succeed({ terminated: true }),
                  // The thread is unloaded, as Codex does a minute after a
                  // settle or archive unsubscribes it. Unloading kills the
                  // thread's terminals, so nothing is left to stop.
                  CodexAppServerRequestError: (error) =>
                    error.code === -32600 && error.errorMessage.startsWith("thread not found:")
                      ? Effect.succeed({ terminated: true })
                      : Effect.fail(error),
                }),
              );
            const result = yield* decodeCodexBackgroundTerminalTerminateResponse(response);
            if (!result.terminated) {
              const terminals = yield* listBackgroundTerminals(nativeThreadId);
              if (terminals.some((terminal) => terminal.processId === processId))
                return yield* toProtocolError(
                  `Codex background terminal ${processId} remained active after termination.`,
                );
            }
            backgroundRevisions.set(
              nativeThreadId,
              (backgroundRevisions.get(nativeThreadId) ?? 0) + 1,
            );
            yield* publishBackgroundTerminals(
              nativeThreadId,
              (backgroundTerminals.get(nativeThreadId) ?? []).filter(
                (terminal) => terminal.processId !== processId,
              ),
            );
          },
          Effect.timeout("10 seconds"),
        );

        /**
         * Yielded exec cells can start MCP / dynamic tools that never receive
         * item/completed when functions.wait terminates the cell. Terminalize
         * leftover nonpersistent tools before turn.terminal. Persistent tools
         * can outlive the root turn and must stay running.
         */
        const terminalizeRunningDynamicTools = (
          context: ActiveCodexTurnContext,
          nativeTurnId: string,
          status: "cancelled" | "interrupted" | "failed",
          completedAt: DateTime.Utc,
          includePersistent: boolean,
        ) =>
          Effect.gen(function* () {
            const items = (yield* Ref.get(runningDynamicToolsByTurn)).get(nativeTurnId);
            if (items === undefined || items.size === 0) {
              return;
            }
            for (const tracked of items.values()) {
              if (!includePersistent && isPersistentCodexDynamicTool(tracked)) {
                continue;
              }
              const artifacts = yield* buildDynamicToolArtifacts(context, tracked);
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node: {
                  ...artifacts.node,
                  status,
                  completedAt,
                },
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: {
                  ...artifacts.turnItem,
                  status,
                  completedAt,
                  updatedAt: completedAt,
                },
              });
            }
            yield* Ref.update(runningDynamicToolsByTurn, (current) => {
              if (!current.has(nativeTurnId)) {
                return current;
              }
              const remaining = new Map(current.get(nativeTurnId) ?? []);
              for (const tracked of remaining.values()) {
                if (includePersistent || !isPersistentCodexDynamicTool(tracked)) {
                  remaining.delete(tracked.id);
                }
              }
              const updated = new Map(current);
              if (remaining.size === 0) {
                updated.delete(nativeTurnId);
              } else {
                updated.set(nativeTurnId, remaining);
              }
              return updated;
            });
          });

        /**
         * Allocates an item's ordinal and start time on first sight. `item/started` seeds
         * Codex's own start time; items that stream without it start when first seen.
         */
        const resolveItemPosition = (
          context: ActiveCodexTurnContext,
          nativeItemId: string,
          startedAt?: DateTime.Utc,
        ) =>
          Effect.gen(function* () {
            // Read the clock first so the lookup and the insert run without yielding.
            const now = startedAt ?? (yield* DateTime.now);
            const existing = context.itemPositions.get(nativeItemId);
            if (existing !== undefined) {
              return existing;
            }
            const position = {
              ordinal: context.providerTurnOrdinal * 100 + context.itemPositions.size + 1,
              startedAt: now,
            };
            context.itemPositions.set(nativeItemId, position);
            return position;
          });

        /** An item's place in its turn and its times as of now. */
        const placeItem = Effect.fnUntraced(function* (
          context: ActiveCodexTurnContext,
          nativeItemId: string,
          ended: boolean,
        ) {
          const updatedAt = yield* DateTime.now;
          const times = context.itemTimes.get(nativeItemId);
          const position = yield* resolveItemPosition(
            context,
            nativeItemId,
            times?.startedAt ?? updatedAt,
          );
          return {
            ...position,
            completedAt: ended ? (times?.completedAt ?? updatedAt) : null,
            updatedAt,
          };
        });

        const resolveItemOrdinal = (context: ActiveCodexTurnContext, nativeItemId: string) =>
          resolveItemPosition(context, nativeItemId).pipe(
            Effect.map((position) => position.ordinal),
          );

        const emitSubagentTaskUpdate = (input: {
          readonly subagent: CodexSubagentThreadContext;
          readonly status: OrchestrationV2Subagent["status"];
          readonly result?: string | null;
          readonly completedAt?: DateTime.Utc | null;
          readonly startedAt?: DateTime.Utc;
          readonly reopen?: boolean;
        }) =>
          Effect.gen(function* () {
            const now = yield* DateTime.now;
            const prior = input.subagent.task;
            const settled = !isOrchestrationV2WorkActive(prior.status);
            // Snapshots can arrive after completion. Only an actual new turn
            // may reopen the reusable child identity.
            if (settled && isOrchestrationV2WorkActive(input.status) && !input.reopen) return;
            const status = settled && !input.reopen ? prior.status : input.status;
            const result = input.result === undefined ? prior.result : input.result;
            // Each wait an Agent makes lists every subagent again.
            if (
              status === prior.status &&
              result === prior.result &&
              input.startedAt === undefined &&
              !input.reopen
            )
              return;
            const completedAt = isOrchestrationV2WorkActive(status)
              ? null
              : (prior.completedAt ?? input.completedAt ?? now);
            const { parentContext } = input.subagent;
            const task = {
              ...prior,
              status,
              // Its row goes along with the reply only inside the conversation that lists it.
              ...(input.reopen && parentContext.projectionThreadId === prior.threadId
                ? {
                    runId: parentContext.projectionRunId,
                    parentNodeId: parentContext.itemParentNodeId,
                  }
                : {}),
              startedAt: input.startedAt ?? prior.startedAt,
              result,
              completedAt,
              updatedAt: now,
            } satisfies OrchestrationV2Subagent;
            input.subagent.task = task;
            yield* emitSubagentTask(input.subagent);
          });
        const subagentRecordEvent = (
          subagent: CodexSubagentThreadContext,
        ): ProviderAdapter.ProviderAdapterV2Event => ({
          type: "subagent.updated",
          driver: CODEX_PROVIDER,
          subagent: subagent.task,
          sourceRunId: subagent.parentContext.input.runId,
        });
        /** The turn a subagent's row stands in: one of the conversation that started it. */
        const subagentRowTurnId = ({
          parentContext,
          providerThread,
          task,
        }: CodexSubagentThreadContext) =>
          parentContext.projectionThreadId === task.threadId
            ? parentContext.providerTurnId
            : (providerThread.forkedFrom?.providerTurnId ?? null);
        const subagentRowEvent = (
          subagent: CodexSubagentThreadContext,
        ): ProviderAdapter.ProviderAdapterV2Event => {
          const { task } = subagent;
          return {
            type: "turn_item.updated",
            driver: CODEX_PROVIDER,
            sourceRunId: subagent.parentContext.input.runId,
            turnItem: {
              id: subagent.turnItemId,
              threadId: task.threadId,
              runId: task.runId,
              nodeId: task.id,
              providerThreadId: task.providerThreadId,
              providerTurnId: subagentRowTurnId(subagent),
              nativeItemRef: task.nativeTaskRef,
              parentItemId: null,
              ordinal: subagent.turnItemOrdinal,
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
              prompt: task.prompt,
              result: task.result,
            },
          };
        };
        const emitSubagentTask = (subagent: CodexSubagentThreadContext) =>
          emitProviderEvent(subagentRecordEvent(subagent)).pipe(
            Effect.andThen(Effect.suspend(() => emitProviderEvent(subagentRowEvent(subagent)))),
          );

        const emitSubagentProviderTurnStarted = (
          subagent: CodexSubagentThreadContext,
          turn: PendingCodexSubagentTurnStarted,
        ) =>
          Effect.gen(function* () {
            if (subagent.nativeTurnIds.has(turn.nativeTurnId)) return;
            subagent.nativeTurnIds.add(turn.nativeTurnId);
            // Explicit native source metadata wins. Older servers identify a
            // resumed child's source through the exact collab sendInput call.
            const first =
              turn.nativeRootTurnId === undefined
                ? undefined
                : yield* findTurn(turn.nativeRootTurnId);
            const source =
              first === undefined
                ? subagent.pendingParentContext?.context
                : sourceTurnOf(subagent, first);
            subagent.pendingParentContext = null;
            const parentContext = source ?? subagent.parentContext;
            if (codexTurnChain(parentContext).some(({ cutShort }) => cutShort === true)) {
              // This handles a notification, and only once it returns can the answer be read.
              yield* Effect.flatMap(getNativeThreadId(subagent.providerThread), (threadId) =>
                client.request("turn/interrupt", {
                  threadId,
                  turnId: codexTurnId(turn.nativeTurnId),
                }),
              ).pipe(
                Effect.timeout("10 seconds"),
                Effect.catch((cause) =>
                  Effect.logWarning("orchestration-v2.codex-late-subagent-interrupt-failed", {
                    threadId: subagent.childThreadId,
                    nativeTurnId: turn.nativeTurnId,
                    cause,
                  }),
                ),
                Effect.forkIn(scope),
              );
              return;
            }
            subagent.parentContext = parentContext;
            const providerTurnId = idAllocator.derive.providerTurn({
              driver: CODEX_PROVIDER,
              nativeTurnId: turn.nativeTurnId,
            });
            subagent.lastTurnOrdinal += 1;
            const providerTurnOrdinal = subagent.lastTurnOrdinal;
            const providerNodeId =
              providerTurnOrdinal === 1
                ? subagent.childRootNodeId
                : idAllocator.derive.nodeFromProviderItem({
                    driver: CODEX_PROVIDER,
                    nativeItemId: `${turn.nativeTurnId}:thread-root`,
                  });
            const activeContext: ActiveCodexTurnContext = {
              input: parentContext.input,
              hostExecutionIdentity: parentContext.hostExecutionIdentity,
              projectionAppThread: subagent.childThread,
              projectionThreadId: subagent.childThreadId,
              projectionRunId: null,
              nativeTurnId: turn.nativeTurnId,
              providerThread: subagent.providerThread,
              providerTurnId,
              providerTurnOrdinal,
              providerNodeId,
              providerNodeKind: "root_turn",
              providerNodeStartedAt: turn.startedAt,
              itemParentNodeId: providerNodeId,
              rootNodeId: providerNodeId,
              subagent,
              parentTurn: parentContext,
              startedAt: turn.startedAt,
              itemPositions: new Map(),
              fileChangeKindsByItem: new Map(),
              itemTimes: new Map(),
              repeatedAnswers: new Set(),
            };
            const { runId } = activeContext.input;
            subagent.turns = [
              ...subagent.turns.filter((turn) => turn.input.runId === runId),
              activeContext,
            ];
            invalidateSessionApprovals(activeContext);
            beginTurnTokenUsage(activeContext);
            yield* Ref.update(activeTurns, (current) => {
              const updated = new Map(current);
              updated.set(turn.nativeTurnId, activeContext);
              return updated;
            });
            yield* emitSubagentTaskUpdate({
              subagent,
              status: "running",
              startedAt: turn.startedAt,
              ...(providerTurnOrdinal > 1 ? { reopen: true, result: null } : {}),
            });
            const now = yield* DateTime.now;
            yield* emitProviderEvent({
              type: "provider_thread.updated",
              driver: CODEX_PROVIDER,
              providerThread: {
                ...subagent.providerThread,
                status: "active",
                updatedAt: now,
              },
            });
            yield* emitProviderEvent({
              type: "provider_turn.updated",
              driver: CODEX_PROVIDER,
              threadId: subagent.childThreadId,
              providerTurn: {
                id: providerTurnId,
                providerThreadId: subagent.providerThread.id,
                nodeId: providerNodeId,
                runAttemptId: null,
                nativeTurnRef: {
                  driver: CODEX_PROVIDER,
                  nativeId: turn.nativeTurnId,
                  strength: "strong",
                },
                ordinal: activeContext.providerTurnOrdinal,
                status: "running",
                startedAt: turn.startedAt,
                completedAt: null,
              },
            });
            yield* emitProviderEvent({
              type: "node.updated",
              driver: CODEX_PROVIDER,
              node: {
                id: providerNodeId,
                threadId: subagent.childThreadId,
                runId: null,
                parentNodeId: null,
                rootNodeId: providerNodeId,
                kind: "root_turn",
                status: "running",
                countsForRun: false,
                providerThreadId: subagent.providerThread.id,
                providerTurnId,
                nativeItemRef: subagent.task.nativeTaskRef,
                runtimeRequestId: null,
                checkpointScopeId: null,
                startedAt: turn.startedAt,
                completedAt: null,
              },
            });
          });

        const rememberSubagentTurnStarted = (input: {
          readonly nativeThreadId: string;
          readonly nativeTurnId: string;
          readonly nativeRootTurnId?: string;
          readonly startedAt: DateTime.Utc;
        }) =>
          Effect.gen(function* () {
            if (hiddenNativeHelpers.has(input.nativeThreadId)) return;
            const source =
              input.nativeRootTurnId === undefined
                ? undefined
                : yield* findTurn(input.nativeRootTurnId);
            const subagent =
              subagentThreads.get(input.nativeThreadId) ??
              (source === undefined
                ? undefined
                : yield* adoptRecordedSubagent(input.nativeThreadId, source));
            if (subagent !== undefined) {
              yield* emitSubagentProviderTurnStarted(subagent, input);
              return;
            }
            // Codex can start a subagent's turn before it reports the subagent.
            pendingSubagentTurns.set(input.nativeThreadId, [
              ...(pendingSubagentTurns.get(input.nativeThreadId) ?? []),
              {
                nativeTurnId: input.nativeTurnId,
                startedAt: input.startedAt,
                ...(input.nativeRootTurnId === undefined
                  ? {}
                  : { nativeRootTurnId: input.nativeRootTurnId }),
              },
            ]);
          });
        const publishPendingSubagentTurns = Effect.fnUntraced(function* (
          nativeThreadId: string,
          subagent: CodexSubagentThreadContext,
        ) {
          const pending = pendingSubagentTurns.get(nativeThreadId) ?? [];
          pendingSubagentTurns.delete(nativeThreadId);
          for (const turn of pending) yield* emitSubagentProviderTurnStarted(subagent, turn);
        });

        const updateSubagentSelection = Effect.fnUntraced(function* (
          nativeThreadId: string,
          value: string | null,
          effort?: string | null,
          tier?: string | null,
        ) {
          const model = value?.trim();
          if (!model) return;
          const previous = subagentSelections.get(nativeThreadId);
          const previousOptions = previous?.options;
          const options =
            effort === undefined && tier === undefined
              ? previousOptions
              : [
                  ...(previousOptions ?? []).filter(
                    ({ id }) =>
                      (id !== "reasoningEffort" || effort === undefined) &&
                      (id !== "serviceTier" || tier === undefined),
                  ),
                  ...(effort?.trim() ? [{ id: "reasoningEffort", value: effort.trim() }] : []),
                  ...(tier === undefined
                    ? []
                    : [{ id: "serviceTier", value: tier?.trim() || "default" }]),
                ];
          const selection = {
            model,
            ...(options === undefined ? {} : { options }),
          };
          subagentSelections.set(nativeThreadId, selection);
          const subagent = subagentThreads.get(nativeThreadId);
          if (subagent === undefined) return;
          const modelSelection = { instanceId: subagent.task.providerInstanceId, ...selection };
          if (
            subagent.task.modelSelection &&
            modelSelectionsEqual(subagent.task.modelSelection, modelSelection)
          )
            return;
          subagent.task = {
            ...subagent.task,
            model,
            modelSelection,
            updatedAt: yield* DateTime.now,
          };
          yield* emitProviderEvent(subagentRecordEvent(subagent));
        });

        const hydrateSubagentSelection = Effect.fn("CodexAdapterV2.hydrateSubagentSelection")(
          function* (nativeThreadId: string) {
            for (;;) {
              const selectionBeforeLookup = subagentSelections.get(nativeThreadId);
              if (selectionBeforeLookup?.options?.some(({ id }) => id === "serviceTier")) return;
              // Thread rows omit service tier; rejoin without configuration overrides.
              const response = yield* client.raw
                .request("thread/resume", { threadId: nativeThreadId, excludeTurns: true })
                .pipe(Effect.flatMap(decodeCodexChildSelection));
              // Asking again for one that was unloaded meanwhile would load it for good.
              if (response.thread.id !== nativeThreadId || !subagentThreads.has(nativeThreadId))
                return;
              // A partial reroute needs a fresh lookup; full settings end hydration on the next pass.
              if (subagentSelections.get(nativeThreadId) !== selectionBeforeLookup) continue;
              yield* updateSubagentSelection(
                nativeThreadId,
                response.model,
                response.reasoningEffort,
                response.serviceTier,
              );
              return;
            }
          },
          Effect.timeout("5 seconds"),
          Effect.catch(() => Effect.void),
        );

        const nameSubagent = Effect.fnUntraced(function* (
          nativeThreadId: string,
          nickname: string | null | undefined,
        ) {
          const name = nickname?.trim();
          if (!name) return;
          subagentNicknames.set(nativeThreadId, name);
          const subagent = subagentThreads.get(nativeThreadId);
          if (subagent === undefined || subagent.task.title === name) return;
          subagent.task = { ...subagent.task, title: name, updatedAt: yield* DateTime.now };
          yield* emitProviderEvent(subagentRecordEvent(subagent));
        });

        /** Starts to follow a subagent, whose ids derive from the item that started it. */
        const followSubagent = (
          nativeThreadId: string,
          nativeItemId: string,
          subagent: Pick<
            CodexSubagentThreadContext,
            | "parentContext"
            | "providerThread"
            | "childThread"
            | "lastTurnOrdinal"
            | "turnItemOrdinal"
            | "task"
          >,
        ) => {
          const context: CodexSubagentThreadContext = {
            ...subagent,
            pendingParentContext: null,
            lastInputCallKey: null,
            childRootNodeId: idAllocator.derive.nodeFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: `${nativeItemId}:thread-root`,
            }),
            childThreadId: subagent.childThread.id,
            nativeTurnIds: new Set(),
            turns: [],
            turnItemId: idAllocator.derive.turnItemFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId,
            }),
          };
          subagentThreads.set(nativeThreadId, context);
          return context;
        };

        /**
         * An Agent can go back to a subagent that it started before this session loaded its
         * conversation, after a restart or a long rest. Codex only says that the subagent works
         * again, so where it goes on comes from what Nodex recorded of it.
         */
        const adoptRecordedSubagent = Effect.fnUntraced(function* (
          nativeThreadId: string,
          parentContext: ActiveCodexTurnContext,
        ) {
          const recorded = yield* (
            input.recordedSubagent?.(
              idAllocator.derive.threadFromProviderThread({
                driver: CODEX_PROVIDER,
                nativeThreadId,
              }),
            ) ?? Effect.succeed(undefined)
          );
          const nativeItemId = recorded?.task.nativeTaskRef?.nativeId;
          if (
            recorded === undefined ||
            nativeItemId == null ||
            recorded.childThread.lineage.rootThreadId !==
              parentContext.projectionAppThread.lineage.rootThreadId
          )
            return undefined;
          const { task } = recorded;
          const reported = subagentSelections.get(nativeThreadId);
          if (reported === undefined && task.modelSelection !== undefined) {
            const { instanceId: _instanceId, ...selection } = task.modelSelection;
            subagentSelections.set(nativeThreadId, selection);
          }
          const subagent = followSubagent(nativeThreadId, nativeItemId, {
            parentContext,
            providerThread: {
              ...recorded.providerThread,
              providerInstanceId: parentContext.providerThread.providerInstanceId,
              providerSessionId: parentContext.providerThread.providerSessionId,
            },
            childThread: recorded.childThread,
            // The next turn is another one of the same subagent, never its first.
            lastTurnOrdinal: Math.max(recorded.lastTurnOrdinal, 1),
            turnItemOrdinal: recorded.turnItemOrdinal,
            // What Codex has said of it in this session is newer than the record.
            task: {
              ...task,
              stoppable: true,
              title: subagentNicknames.get(nativeThreadId) ?? task.title,
              ...(reported === undefined
                ? {}
                : {
                    model: reported.model,
                    modelSelection: { instanceId: task.providerInstanceId, ...reported },
                  }),
            },
          });
          yield* hydrateSubagentSelection(nativeThreadId).pipe(Effect.forkIn(scope));
          return subagent;
        });

        const registerSubagentThread = (input: {
          readonly context: ActiveCodexTurnContext;
          readonly nativeThreadId: string;
          readonly nativeItemId: string;
          readonly nativeToolCallId: string;
          readonly prompt: string;
          readonly title: string | null;
          readonly model: string | null;
          readonly reasoningEffort?: string | null | undefined;
          readonly ordinal: number;
          readonly emitInitialPrompt: boolean;
        }) =>
          Effect.gen(function* () {
            if (subagentThreads.has(input.nativeThreadId)) {
              return;
            }
            if (input.model && !subagentSelections.has(input.nativeThreadId)) {
              yield* updateSubagentSelection(
                input.nativeThreadId,
                input.model,
                input.reasoningEffort,
              );
            }

            const now = yield* DateTime.now;
            const subagentNodeId = idAllocator.derive.nodeFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: input.nativeItemId,
            });
            const childThreadId = idAllocator.derive.threadFromProviderThread({
              driver: CODEX_PROVIDER,
              nativeThreadId: input.nativeThreadId,
            });
            const turnItemOrdinal = yield* resolveItemOrdinal(input.context, input.nativeItemId);
            const providerThread = {
              id: idAllocator.derive.providerThread({
                driver: CODEX_PROVIDER,
                nativeThreadId: input.nativeThreadId,
              }),
              driver: CODEX_PROVIDER,
              providerInstanceId: input.context.input.modelSelection.instanceId,
              providerSessionId: input.context.providerThread.providerSessionId,
              appThreadId: childThreadId,
              ownerNodeId: null,
              nativeThreadRef: {
                driver: CODEX_PROVIDER,
                nativeId: input.nativeThreadId,
                strength: "strong" as const,
              },
              nativeConversationHeadRef: null,
              status: "idle" as const,
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: {
                providerThreadId: input.context.providerThread.id,
                providerTurnId: input.context.providerTurnId,
              },
              createdAt: now,
              updatedAt: now,
            } satisfies OrchestrationV2ProviderThread;
            const reportedSelection = subagentSelections.get(input.nativeThreadId);
            const task = {
              id: subagentNodeId,
              threadId: input.context.projectionThreadId,
              runId: input.context.projectionRunId,
              parentNodeId: input.context.itemParentNodeId,
              origin: "provider_native",
              stoppable: true,
              createdBy: "agent",
              driver: CODEX_PROVIDER,
              providerInstanceId: input.context.input.modelSelection.instanceId,
              providerThreadId: providerThread.id,
              childThreadId,
              nativeTaskRef: codexNativeItemRef(input.nativeItemId),
              prompt: input.prompt,
              title: subagentNicknames.get(input.nativeThreadId) ?? input.title,
              model: reportedSelection?.model ?? input.model,
              modelSelection: reportedSelection
                ? {
                    instanceId: input.context.input.modelSelection.instanceId,
                    ...reportedSelection,
                  }
                : undefined,
              status: "running",
              result: null,
              startedAt: now,
              completedAt: null,
              updatedAt: now,
            } satisfies OrchestrationV2Subagent;
            const childThread = makeSubagentChildThread({
              parentThread: input.context.projectionAppThread,
              childThreadId,
              parentNodeId: subagentNodeId,
              activeProviderThreadId: providerThread.id,
              providerInstanceId: input.context.input.modelSelection.instanceId,
              modelSelection: task.modelSelection ?? {
                instanceId: input.context.input.modelSelection.instanceId,
                model: task.model ?? input.context.input.modelSelection.model,
              },
              title: subagentThreadTitle({
                parentTitle: input.context.projectionAppThread.title,
                prompt: task.prompt,
                title: task.title,
                ordinal: input.ordinal,
              }),
              now,
              createdBy: "agent",
              creationSource: "provider",
            });
            const subagent = followSubagent(input.nativeThreadId, input.nativeItemId, {
              parentContext: input.context,
              providerThread,
              childThread,
              lastTurnOrdinal: 0,
              turnItemOrdinal,
              task,
            });
            const { childRootNodeId } = subagent;
            // A reply takes in a conversation forked from a subagent that it already carries.
            yield* emitProviderEvent({
              type: "node.updated",
              driver: CODEX_PROVIDER,
              sourceRunId: input.context.input.runId,
              node: {
                id: subagentNodeId,
                threadId: input.context.projectionThreadId,
                runId: input.context.projectionRunId,
                parentNodeId: input.context.itemParentNodeId,
                rootNodeId: input.context.rootNodeId,
                kind: "subagent",
                status: "running",
                countsForRun: false,
                providerThreadId: providerThread.id,
                providerTurnId: input.context.providerTurnId,
                nativeItemRef: codexNativeItemRef(input.nativeToolCallId),
                runtimeRequestId: null,
                checkpointScopeId: null,
                startedAt: now,
                completedAt: null,
              },
            });
            yield* emitProviderEvent({
              type: "app_thread.created",
              driver: CODEX_PROVIDER,
              appThread: childThread,
            });
            yield* emitProviderEvent({
              type: "node.updated",
              driver: CODEX_PROVIDER,
              node: {
                id: childRootNodeId,
                threadId: childThreadId,
                runId: null,
                parentNodeId: null,
                rootNodeId: childRootNodeId,
                kind: "root_turn",
                status: "running",
                countsForRun: false,
                providerThreadId: providerThread.id,
                providerTurnId: null,
                nativeItemRef: codexNativeItemRef(input.nativeItemId),
                runtimeRequestId: null,
                checkpointScopeId: null,
                startedAt: now,
                completedAt: null,
              },
            });
            yield* emitProviderEvent({
              type: "provider_thread.updated",
              driver: CODEX_PROVIDER,
              providerThread,
            });
            if (input.emitInitialPrompt && input.prompt.length > 0) {
              const promptNativeItemId = `${input.nativeItemId}:prompt`;
              const promptArtifacts = makeSubagentConversationArtifacts({
                senderThreadId: input.context.projectionThreadId,
                messageId: idAllocator.derive.messageFromProviderItem({
                  driver: CODEX_PROVIDER,
                  nativeItemId: promptNativeItemId,
                }),
                turnItemId: idAllocator.derive.turnItemFromProviderItem({
                  driver: CODEX_PROVIDER,
                  nativeItemId: promptNativeItemId,
                }),
                threadId: childThreadId,
                rootNodeId: childRootNodeId,
                providerThreadId: providerThread.id,
                providerTurnId: null,
                nativeItemRef: codexNativeItemRef(promptNativeItemId),
                role: "user",
                text: input.prompt,
                ordinal: 100,
                now,
              });
              yield* emitProviderEvent({
                type: "message.updated",
                driver: CODEX_PROVIDER,
                message: promptArtifacts.message,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: promptArtifacts.turnItem,
              });
            }
            yield* emitSubagentTask(subagent);

            yield* publishPendingSubagentTurns(input.nativeThreadId, subagent);
            yield* hydrateSubagentSelection(input.nativeThreadId).pipe(Effect.forkIn(scope));
          });

        const registerSubagentThreads = (input: {
          readonly context: ActiveCodexTurnContext;
          readonly item: CodexCollabAgentToolCallItem;
        }) =>
          Effect.gen(function* () {
            if (input.item.tool !== "spawnAgent" || input.item.receiverThreadIds.length === 0) {
              return;
            }

            for (const [index, nativeThreadId] of input.item.receiverThreadIds.entries()) {
              const model =
                typeof input.item.model === "string" && input.item.model.length > 0
                  ? input.item.model
                  : null;
              yield* registerSubagentThread({
                context: input.context,
                nativeThreadId,
                nativeItemId: `${input.item.id}:${nativeThreadId}`,
                nativeToolCallId: input.item.id,
                prompt: input.item.prompt ?? "",
                title: null,
                model,
                reasoningEffort: input.item.reasoningEffort,
                ordinal: index + 1,
                emitInitialPrompt: true,
              });
            }
          });

        /**
         * What a parent reports of its subagent. It may report the end of one turn once the next
         * has begun, and that one says itself how it ends.
         */
        const reportedSubagentStatus = (
          nativeThreadId: string,
          subagent: CodexSubagentThreadContext,
          status: OrchestrationV2Subagent["status"],
        ) =>
          status !== "completed"
            ? Effect.succeed(status)
            : findActiveTurnByNativeThreadId(nativeThreadId).pipe(
                Effect.map((turn) => (turn === undefined ? status : subagent.task.status)),
              );

        const registerSubagentActivity = (input: {
          readonly context?: ActiveCodexTurnContext;
          readonly item: CodexSubAgentActivityItem;
        }) =>
          Effect.gen(function* () {
            subagentPaths.set(input.item.agentThreadId, input.item.agentPath);
            if (input.item.kind === "started") {
              const context = input.context;
              if (context === undefined) return;
              const ordinal =
                Array.from(subagentThreads.values()).filter(
                  (subagent) => subagent.parentContext.rootNodeId === context.rootNodeId,
                ).length + 1;
              yield* registerSubagentThread({
                context,
                nativeThreadId: input.item.agentThreadId,
                nativeItemId: `${input.item.id}:${input.item.agentThreadId}`,
                nativeToolCallId: input.item.id,
                prompt: "",
                title: input.item.agentPath,
                model: null,
                ordinal,
                emitInitialPrompt: false,
              });
              return;
            }

            const subagent = subagentThreads.get(input.item.agentThreadId);
            if (subagent === undefined) {
              return;
            }

            if (input.item.kind === "interrupted" || input.item.kind === "completed") {
              yield* emitSubagentTaskUpdate({
                subagent,
                status: yield* reportedSubagentStatus(
                  input.item.agentThreadId,
                  subagent,
                  input.item.kind,
                ),
              });
            }
          });

        const rememberSubagentInputSource = (
          context: ActiveCodexTurnContext,
          item: CodexCollabAgentToolCallItem,
        ) =>
          Effect.gen(function* () {
            if (item.tool !== "sendInput") return;
            const callKey = JSON.stringify([context.nativeTurnId, item.id]);
            for (const nativeThreadId of item.receiverThreadIds) {
              if (item.status === "failed") {
                const subagent = subagentThreads.get(nativeThreadId);
                if (subagent?.pendingParentContext?.callKey === callKey)
                  subagent.pendingParentContext = null;
                continue;
              }
              const subagent =
                subagentThreads.get(nativeThreadId) ??
                (yield* adoptRecordedSubagent(nativeThreadId, context));
              if (subagent === undefined || subagent.lastInputCallKey === callKey) continue;
              subagent.lastInputCallKey = callKey;
              subagent.pendingParentContext = { callKey, context };
              yield* publishPendingSubagentTurns(nativeThreadId, subagent);
            }
          });

        const updateSubagentStates = (input: { readonly item: CodexCollabAgentToolCallItem }) =>
          Effect.gen(function* () {
            for (const [nativeThreadId, state] of Object.entries(input.item.agentsStates)) {
              const subagent = subagentThreads.get(nativeThreadId);
              if (subagent === undefined) {
                continue;
              }
              const statuses = {
                pendingInit: "pending",
                running: "running",
                interrupted: "interrupted",
                completed: "completed",
                errored: "failed",
                shutdown: "cancelled",
                notFound: "failed",
              } as const satisfies Record<
                CodexSchema.ServerNotification__CollabAgentStatus,
                OrchestrationV2Subagent["status"]
              >;
              yield* emitSubagentTaskUpdate({
                subagent,
                status: yield* reportedSubagentStatus(
                  nativeThreadId,
                  subagent,
                  statuses[state.status],
                ),
                ...(state.message === null ? {} : { result: state.message }),
              });
            }
          });

        const resolvePlanId = (context: ActiveCodexTurnContext, planKey: string) =>
          Effect.gen(function* () {
            const existing = (yield* Ref.get(planIds)).get(planKey);
            if (existing !== undefined) {
              return existing;
            }
            const planId = yield* idAllocator.allocate.plan({
              threadId: context.projectionThreadId,
              ...(context.projectionRunId === null ? {} : { runId: context.projectionRunId }),
              driver: CODEX_PROVIDER,
            });
            yield* Ref.update(planIds, (current) => {
              const updated = new Map(current);
              updated.set(planKey, planId);
              return updated;
            });
            return planId;
          });

        const resolveCodexAttachment = Effect.fnUntraced(function* (attachment: ChatAttachment) {
          const path = resolveOriginalAttachmentPath({
            attachmentsDir: serverConfig.attachmentsDir,
            attachment,
          });
          if (path === null) {
            return yield* toProtocolError(`Invalid attachment id '${attachment.id}'`);
          }
          const info = yield* fileSystem.stat(path).pipe(
            Effect.tap(() => fileSystem.access(path, { readable: true })),
            Effect.mapError((cause) =>
              toProtocolError(`Failed to read attachment '${attachment.id}'.`, cause),
            ),
          );
          if (info.type !== "File") {
            return yield* toProtocolError(`Failed to read attachment '${attachment.id}'.`);
          }
          return {
            type: isAudioInputAttachment(attachment) ? "localAudio" : "localImage",
            path,
          } satisfies CodexSchema.V2TurnStartParams__UserInput;
        });

        const toCodexInput = (
          turnInput: Pick<
            | ProviderAdapter.ProviderAdapterV2TurnInput
            | ProviderAdapter.ProviderAdapterV2SteerInput,
            "message"
          > &
            Partial<
              Pick<
                ProviderAdapter.ProviderAdapterV2TurnInput,
                "runtimePolicy" | "appThread" | "hostSourceRoots" | "reportUnavailableSkills"
              >
            >,
          model: string,
        ) =>
          Effect.gen(function* () {
            // A waiting message can move to another model after its clips were attached.
            const hearsAudio =
              adapterOptions.audioModels === undefined ||
              !turnInput.message.attachments.some(isAudioInputAttachment) ||
              (yield* adapterOptions.audioModels).includes(model);
            const inputItems: Array<CodexSchema.V2TurnStartParams__UserInput> = [];
            const requested = turnInput.message.skillInvocations ?? [];
            const cwd = turnInput.runtimePolicy?.cwd;
            const available =
              requested.length && cwd
                ? yield* client
                    .request("skills/list", {
                      cwds: [cwd],
                      forceReload: true,
                    })
                    .pipe(
                      Effect.map(
                        (response) =>
                          response.data.find((entry) => entry.cwd === cwd)?.skills ?? [],
                      ),
                      Effect.timeout("3 seconds"),
                      Effect.orElseSucceed(() => []),
                    )
                : [];
            const kept = requested.flatMap((skill) => {
              const match = available.find(
                (candidate) =>
                  candidate.enabled &&
                  ProviderAdapter.matchesSkillInvocation(
                    skill,
                    candidate,
                    adapterOptions.instanceId,
                    cwd,
                    turnInput,
                  ),
              );
              return match ? [{ name: match.name, path: match.path }] : [];
            });
            const omitted = requested
              .filter(({ name }) => !kept.some((skill) => skill.name === name))
              .map(({ name }) => name);
            if (omitted.length) yield* turnInput.reportUnavailableSkills?.(omitted) ?? Effect.void;
            const markers = kept.map(({ name }) => `$${name}`).join(" ");
            const text = providerMessageTextWithAttachmentPaths({
              text: [codexSkillMentionText(turnInput.message.text), markers]
                .filter(Boolean)
                .join("\n\n"),
              attachments: turnInput.message.attachments,
              imageDelivery: "local-image",
              nativeAudio: hearsAudio,
              resolveAttachmentPath: (attachment) =>
                resolveAttachmentPath({ attachmentsDir: serverConfig.attachmentsDir, attachment }),
            });
            if (text.length > 0) {
              inputItems.push({
                type: "text",
                text,
              });
            }
            const attachmentItems = yield* Effect.forEach(
              turnInput.message.attachments.filter(
                (attachment) =>
                  isProviderNativeImageAttachment(attachment) ||
                  (hearsAudio && isAudioInputAttachment(attachment)),
              ),
              resolveCodexAttachment,
              { concurrency: 1 },
            );
            inputItems.push(
              ...attachmentItems,
              ...kept.map(({ name, path }) => ({ type: "skill" as const, name, path })),
            );
            if (inputItems.length === 0) {
              return yield* toProtocolError("Turn requires non-empty text or attachments.");
            }
            return inputItems;
          });

        /** The tool output a notice reaches Codex as; the model keeps it in the conversation. */
        const codexToolOutput = (name: string, output: string) =>
          ({
            name,
            namespace: CODEX_NOTICE_NAMESPACE,
            output,
            retain: true,
          }) satisfies CodexSchema.V2TurnStartParams__TurnToolOutput & CodexNoticeOutput;
        const codexNoticeToolOutput = (
          message: Pick<ProviderAdapter.ProviderAdapterV2TurnMessage, "text" | "attachments">,
          notice: NonNullable<ProviderAdapter.ProviderAdapterV2TurnMessage["notice"]>,
        ) =>
          codexToolOutput(
            CODEX_NOTICE_TOOL_NAMES[notice.source],
            providerMessageTextWithAttachmentPaths({
              text: message.text,
              attachments: message.attachments,
              resolveAttachmentPath: (attachment) =>
                resolveAttachmentPath({ attachmentsDir: serverConfig.attachmentsDir, attachment }),
            }),
          );

        const buildAgentMessageArtifacts = (
          context: ActiveCodexTurnContext,
          item: {
            readonly id: string;
            readonly text: string;
            readonly memoryCitation?: OrchestrationV2MemoryCitation;
            readonly moderation?: OrchestrationV2AnswerModeration;
          },
          completed: boolean,
        ) =>
          Effect.gen(function* () {
            const nodeId = idAllocator.derive.nodeFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: item.id,
            });
            const { ordinal, startedAt, completedAt, updatedAt } = yield* placeItem(
              context,
              item.id,
              completed,
            );
            const messageId = idAllocator.derive.messageFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: item.id,
            });
            const turnItemId = idAllocator.derive.turnItemFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: item.id,
            });
            const node: OrchestrationV2ExecutionNode = {
              id: nodeId,
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              parentNodeId: context.itemParentNodeId,
              rootNodeId: context.rootNodeId,
              kind: "assistant_message",
              status: completed ? "completed" : "running",
              countsForRun: false,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: codexNativeItemRef(item.id),
              runtimeRequestId: null,
              checkpointScopeId: null,
              startedAt,
              completedAt,
            };
            const message: OrchestrationV2ConversationMessage = {
              createdBy: "agent",
              creationSource: "provider",
              id: messageId,
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              nodeId,
              role: "assistant",
              text: item.text,
              attachments: [],
              streaming: !completed,
              createdAt: startedAt,
              updatedAt,
            };
            const turnItem: OrchestrationV2TurnItem = {
              id: turnItemId,
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              nodeId,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: codexNativeItemRef(item.id),
              parentItemId: null,
              ordinal,
              status: completed ? "completed" : "running",
              title: null,
              startedAt,
              completedAt,
              updatedAt,
              type: "assistant_message",
              messageId,
              text: item.text,
              streaming: !completed,
              ...(item.memoryCitation ? { memoryCitation: item.memoryCitation } : {}),
              ...(item.moderation ? { moderation: item.moderation } : {}),
            };
            return { node, message, turnItem };
          });

        // Summary and raw reasoning are separate streams, with independently indexed parts.
        // Reuse the text coalescer so token bursts do not create one database write per token.
        const reasoningParts = new Map<
          string,
          { turnId: string; nativeItemId: string; stream: "summary" | "content"; index: number }
        >();
        const reasoningDeltas = yield* makeProviderTextDeltaCoalescer({
          flushIntervalMs: CODEX_ASSISTANT_DELTA_FLUSH_INTERVAL_MS,
          emit: (update) =>
            Effect.gen(function* () {
              const part = reasoningParts.get(update.itemId);
              if (part === undefined) return;
              const context = yield* awaitActiveTurn(update.turnId);
              if (context === undefined) return;
              const artifacts = yield* buildAgentMessageArtifacts(
                context,
                { id: update.itemId, text: update.text },
                update.completed,
              );
              const interrupted = context.cutShort === true;
              const { messageId: _messageId, ...item } = artifacts.turnItem;
              const nativeItemRef = codexNativeItemRef(part.nativeItemId);
              if (interrupted || textNodeChanged(update))
                yield* emitProviderEvent({
                  type: "node.updated",
                  driver: CODEX_PROVIDER,
                  node: {
                    ...artifacts.node,
                    kind: "reasoning",
                    nativeItemRef,
                    ...(interrupted ? { status: "interrupted" as const } : {}),
                  },
                });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                ...(update.textAppend === undefined ? {} : { textAppend: update.textAppend }),
                turnItem: {
                  ...item,
                  type: "reasoning",
                  nativeItemRef,
                  ...(interrupted ? { status: "interrupted" as const } : {}),
                },
              });
            }),
        });
        const reasoningPartKey = (
          turnId: string,
          nativeItemId: string,
          stream: "summary" | "content",
          index: number,
        ) => {
          const key = JSON.stringify([turnId, nativeItemId, stream, index]);
          reasoningParts.set(key, { turnId, nativeItemId, stream, index });
          return key;
        };
        const appendReasoning = Effect.fn("CodexAdapterV2.appendReasoning")(function* (
          payload: { turnId: string; itemId: string; delta: string },
          stream: "summary" | "content",
          index: number,
        ) {
          const context = yield* awaitActiveTurn(payload.turnId);
          if (context === undefined || payload.delta.length === 0) return;
          yield* completeProviderRetry(context);
          const itemId = reasoningPartKey(payload.turnId, payload.itemId, stream, index);
          // Reserve the position before the delayed flush, ahead of later tool items.
          yield* resolveItemOrdinal(context, itemId);
          yield* reasoningDeltas.append({ turnId: payload.turnId, itemId, delta: payload.delta });
        });
        const completeReasoning = Effect.fn("CodexAdapterV2.completeReasoning")(function* (
          turnId: string,
          item: { id: string; summary?: ReadonlyArray<string>; content?: ReadonlyArray<string> },
        ) {
          for (const stream of ["summary", "content"] as const) {
            for (const [index] of (item[stream] ?? []).entries()) {
              reasoningPartKey(turnId, item.id, stream, index);
            }
          }
          for (const [key, part] of reasoningParts) {
            if (part.turnId !== turnId || part.nativeItemId !== item.id) continue;
            const finalText = item[part.stream]?.[part.index];
            yield* reasoningDeltas.complete({
              turnId,
              itemId: key,
              ...(finalText ? { finalText } : {}),
              emitEmpty: false,
            });
            forgetRecordedItem(key);
            reasoningParts.delete(key);
          }
        });

        /** Memory a completed reply cited, attached when the coalescer emits its final text. */
        const memoryCitationsByItem = new Map<string, OrchestrationV2MemoryCitation>();
        /** The provider's moderation of a completed reply, attached with its final text. */
        const moderationsByItem = new Map<string, OrchestrationV2AnswerModeration>();
        const agentMessageDeltas = yield* makeProviderTextDeltaCoalescer({
          flushIntervalMs: CODEX_ASSISTANT_DELTA_FLUSH_INTERVAL_MS,
          emit: (update) =>
            Effect.gen(function* () {
              const context = yield* awaitActiveTurn(update.turnId);
              if (context === undefined) {
                return;
              }
              const finalAnswerItem = (yield* Ref.get(finalAnswerItemIdsByTurn))
                .get(update.turnId)
                ?.has(update.itemId);
              if (finalAnswerItem) {
                const finalAnswerItemIds = (yield* Ref.get(finalAnswerItemIdsByTurn)).get(
                  update.turnId,
                );
                const completedTexts =
                  (yield* Ref.get(completedFinalAnswerTextsByTurn)).get(update.turnId) ??
                  new Set<string>();
                const firstFinalAnswerItemId = finalAnswerItemIds?.values().next().value;
                const duplicateCompletion =
                  update.completed &&
                  completedTexts.size > 0 &&
                  (update.text.length === 0 || completedTexts.has(update.text));
                const deferredStreamingUpdate =
                  !update.completed &&
                  (completedTexts.size > 0 || firstFinalAnswerItemId !== update.itemId);
                if ((yield* replayedCodexTurn) !== undefined) {
                  if (context.repeatedAnswers.has(update.itemId)) return;
                } else if (deferredStreamingUpdate || duplicateCompletion) {
                  if (duplicateCompletion) context.repeatedAnswers.add(update.itemId);
                  return;
                }
              }
              const responseKind = responseKindsByTurn.get(update.turnId)?.get(update.itemId);
              const memoryCitation = update.completed
                ? memoryCitationsByItem.get(update.itemId)
                : undefined;
              const moderation = update.completed
                ? moderationsByItem.get(update.itemId)
                : undefined;
              if (update.completed) {
                memoryCitationsByItem.delete(update.itemId);
                moderationsByItem.delete(update.itemId);
              }
              const artifacts = yield* buildAgentMessageArtifacts(
                context,
                {
                  id: update.itemId,
                  text: update.text,
                  ...(memoryCitation ? { memoryCitation } : {}),
                  ...(moderation ? { moderation } : {}),
                },
                update.completed,
              );
              if (textNodeChanged(update))
                yield* emitProviderEvent({
                  type: "node.updated",
                  driver: CODEX_PROVIDER,
                  node: artifacts.node,
                });
              // Clients render streaming text from the turn item, so the
              // message only carries the final text. flushTurn completes every
              // buffered item when a turn ends, interrupted or not.
              if (update.completed) {
                yield* emitProviderEvent({
                  type: "message.updated",
                  driver: CODEX_PROVIDER,
                  message: artifacts.message,
                });
              }
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                ...(update.textAppend === undefined ? {} : { textAppend: update.textAppend }),
                turnItem: {
                  ...artifacts.turnItem,
                  ...(responseKind === undefined ? {} : { responseKind }),
                },
              });
              if (finalAnswerItem && update.completed && (yield* replayedCodexTurn) === undefined) {
                yield* Ref.update(completedFinalAnswerTextsByTurn, (current) => {
                  const updated = new Map(current);
                  const texts = new Set(updated.get(update.turnId) ?? []);
                  texts.add(update.text);
                  updated.set(update.turnId, texts);
                  return updated;
                });
              }
            }),
        });

        const planDeltas = yield* makeProviderTextDeltaCoalescer({
          flushIntervalMs: CODEX_ASSISTANT_DELTA_FLUSH_INTERVAL_MS,
          emit: (update) =>
            Effect.gen(function* () {
              const context = yield* awaitActiveTurn(update.turnId);
              if (context === undefined) return;
              // A finished proposal stays active until Implement consumes it. One cut short by
              // the end of its turn is not finished.
              const artifacts = yield* buildProposedPlanArtifacts({
                context,
                nativeItemId: update.itemId,
                status: "active",
                markdown: update.text,
                completed: update.completed && context.cutShort !== true,
              });
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node: artifacts.node,
              });
              yield* emitProviderEvent({
                type: "plan.updated",
                driver: CODEX_PROVIDER,
                plan: artifacts.plan,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: artifacts.turnItem,
              });
            }).pipe(Effect.orDie),
        });

        /**
         * Confirms a steered message Codex did not acknowledge, from the item Codex records for
         * it: the user message carrying its client id, or the tool output of a notice. A tool
         * output carries no client id, so it confirms the oldest pending notice with the same
         * name and output; identical notices are interchangeable.
         */
        const acceptCorrelatedDelivery = (
          nativeThreadId: string,
          item: Extract<
            CodexSchema.V2ItemCompletedNotification__ThreadItem,
            { type: "userMessage" | "functionCallOutput" }
          >,
        ) =>
          Effect.gen(function* () {
            const messageId =
              item.type === "userMessage"
                ? typeof item.clientId === "string" && item.clientId.length > 0
                  ? item.clientId
                  : undefined
                : item.namespace === CODEX_NOTICE_NAMESPACE
                  ? [...pendingMessageDeliveries].find(
                      ([, pending]) =>
                        pending.nativeThreadId === nativeThreadId &&
                        pending.notice?.name === item.name &&
                        pending.notice.output === item.output,
                    )?.[0]
                  : undefined;
            if (messageId === undefined) return;
            const pending = pendingMessageDeliveries.get(messageId);
            if (!pending || pending.nativeThreadId !== nativeThreadId) return;
            pendingMessageDeliveries.delete(messageId);
            // Codex took a notice whose answer was lost into the turn recording it, which is
            // still running: its run no longer waits for another turn.
            for (const delivery of noticeDeliveries.get(nativeThreadId) ?? [])
              if (delivery.messageId === messageId && delivery.answer.type === "unknown")
                dropNoticeDelivery(nativeThreadId, delivery);
            yield* emitProviderEvent({
              type: "message.delivery.updated",
              driver: CODEX_PROVIDER,
              threadId: pending.threadId,
              messageId: pending.messageId,
              delivery: "accepted",
              nativeItemRef: codexNativeItemRef(item.id),
            });
          });

        const emitSubagentUserMessage = (
          context: ActiveCodexTurnContext,
          item: Extract<
            | CodexSchema.V2ItemStartedNotification__ThreadItem
            | CodexSchema.V2ItemCompletedNotification__ThreadItem,
            { type: "userMessage" }
          >,
          nativeStartedAt?: DateTime.Utc,
        ) =>
          Effect.gen(function* () {
            if (context.parentTurn === null || context.providerTurnOrdinal === 1) {
              return false;
            }
            const text = codexUserMessageText(item.content);
            if (text.length === 0) {
              return false;
            }
            const { ordinal, startedAt } = yield* resolveItemPosition(
              context,
              item.id,
              nativeStartedAt,
            );
            const artifacts = makeSubagentConversationArtifacts({
              senderThreadId: context.parentTurn.projectionThreadId,
              messageId: idAllocator.derive.messageFromProviderItem({
                driver: CODEX_PROVIDER,
                nativeItemId: item.id,
              }),
              turnItemId: idAllocator.derive.turnItemFromProviderItem({
                driver: CODEX_PROVIDER,
                nativeItemId: item.id,
              }),
              threadId: context.projectionThreadId,
              rootNodeId: context.rootNodeId,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: codexNativeItemRef(item.id),
              role: "user",
              text,
              ordinal,
              now: startedAt,
            });
            yield* emitProviderEvent({
              type: "message.updated",
              driver: CODEX_PROVIDER,
              message: artifacts.message,
            });
            yield* emitProviderEvent({
              type: "turn_item.updated",
              driver: CODEX_PROVIDER,
              turnItem: artifacts.turnItem,
            });
            return true;
          });

        const buildCommandExecutionArtifacts = (
          context: ActiveCodexTurnContext,
          item: Extract<
            | CodexSchema.V2ItemStartedNotification__ThreadItem
            | CodexSchema.V2ItemCompletedNotification__ThreadItem,
            { type: "commandExecution" }
          >,
        ) =>
          Effect.gen(function* () {
            const status = codexItemStatus(item.status);
            const nodeId = idAllocator.derive.nodeFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: item.id,
            });
            const turnItemId = idAllocator.derive.turnItemFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: item.id,
            });
            const { ordinal, startedAt, completedAt, updatedAt } = yield* placeItem(
              context,
              item.id,
              status.completed,
            );
            const node: OrchestrationV2ExecutionNode = {
              id: nodeId,
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              parentNodeId: context.itemParentNodeId,
              rootNodeId: context.rootNodeId,
              kind: "tool_call",
              status: status.node,
              countsForRun: false,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: codexNativeItemRef(item.id),
              runtimeRequestId: null,
              checkpointScopeId: null,
              startedAt,
              completedAt,
            };
            const turnItem: OrchestrationV2TurnItem = {
              id: turnItemId,
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              nodeId,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: codexNativeItemRef(item.id),
              parentItemId: null,
              ordinal,
              status: status.turnItem,
              title: null,
              startedAt,
              completedAt,
              updatedAt,
              type: "command_execution",
              input: item.command,
              ...(item.commandActions.length === 0
                ? {}
                : { commandActions: item.commandActions.map(codexCommandAction) }),
              ...(item.aggregatedOutput === null || item.aggregatedOutput === undefined
                ? {}
                : { output: item.aggregatedOutput }),
              ...(item.exitCode === null || item.exitCode === undefined
                ? {}
                : { exitCode: item.exitCode }),
            };
            return { node, turnItem };
          });

        const buildFileChangeArtifacts = (
          context: ActiveCodexTurnContext,
          item: Extract<
            CodexSchema.V2ItemCompletedNotification__ThreadItem,
            { type: "fileChange" }
          >,
        ) =>
          Effect.gen(function* () {
            const fields = fileChangeItemFields(item.changes.flatMap(codexFileChangeDetail));
            if (fields === undefined) {
              return null;
            }

            const status = codexItemStatus(item.status);
            const nodeId = idAllocator.derive.nodeFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: item.id,
            });
            const turnItemId = idAllocator.derive.turnItemFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: item.id,
            });
            const { ordinal, startedAt, completedAt, updatedAt } = yield* placeItem(
              context,
              item.id,
              status.completed,
            );
            const node: OrchestrationV2ExecutionNode = {
              id: nodeId,
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              parentNodeId: context.itemParentNodeId,
              rootNodeId: context.rootNodeId,
              kind: "tool_call",
              status: status.node,
              countsForRun: false,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: codexNativeItemRef(item.id),
              runtimeRequestId: null,
              checkpointScopeId: null,
              startedAt,
              completedAt,
            };
            const turnItem: OrchestrationV2TurnItem = {
              id: turnItemId,
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              nodeId,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: codexNativeItemRef(item.id),
              parentItemId: null,
              ordinal,
              status: status.turnItem,
              title: null,
              startedAt,
              completedAt,
              updatedAt,
              type: "file_change",
              ...fields,
            };
            return { node, turnItem };
          });

        const buildWebSearchArtifacts = (input: {
          readonly context: ActiveCodexTurnContext;
          readonly item: CodexWebSearchItem;
          readonly completed: boolean;
        }) =>
          Effect.gen(function* () {
            const nodeId = idAllocator.derive.nodeFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: input.item.id,
            });
            const turnItemId = idAllocator.derive.turnItemFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: input.item.id,
            });
            const { ordinal, startedAt, completedAt, updatedAt } = yield* placeItem(
              input.context,
              input.item.id,
              input.completed,
            );
            const status = input.completed ? "completed" : "running";
            const node: OrchestrationV2ExecutionNode = {
              id: nodeId,
              threadId: input.context.projectionThreadId,
              runId: input.context.projectionRunId,
              parentNodeId: input.context.itemParentNodeId,
              rootNodeId: input.context.rootNodeId,
              kind: "tool_call",
              status,
              countsForRun: false,
              providerThreadId: input.context.providerThread.id,
              providerTurnId: input.context.providerTurnId,
              nativeItemRef: codexNativeItemRef(input.item.id),
              runtimeRequestId: null,
              checkpointScopeId: null,
              startedAt,
              completedAt,
            };
            const turnItem: OrchestrationV2TurnItem = {
              id: turnItemId,
              threadId: input.context.projectionThreadId,
              runId: input.context.projectionRunId,
              nodeId,
              providerThreadId: input.context.providerThread.id,
              providerTurnId: input.context.providerTurnId,
              nativeItemRef: codexNativeItemRef(input.item.id),
              parentItemId: null,
              ordinal,
              status,
              title: null,
              startedAt,
              completedAt,
              updatedAt,
              type: "web_search",
              ...codexWebSearchFields(input.item),
            };
            return { node, turnItem };
          });

        const buildDynamicToolArtifacts = (
          context: ActiveCodexTurnContext,
          item: CodexDynamicToolItem,
        ) =>
          Effect.gen(function* () {
            const status = codexItemStatus(item.status);
            const nodeId = idAllocator.derive.nodeFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: item.id,
            });
            const turnItemId = idAllocator.derive.turnItemFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: item.id,
            });
            const { ordinal, startedAt, completedAt, updatedAt } = yield* placeItem(
              context,
              item.id,
              status.completed,
            );
            const projection = yield* projectCodexDynamicToolItem(item).pipe(
              Effect.provideService(Crypto.Crypto, crypto),
            );
            const node: OrchestrationV2ExecutionNode = {
              id: nodeId,
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              parentNodeId: context.itemParentNodeId,
              rootNodeId: context.rootNodeId,
              kind: "tool_call",
              status: status.node,
              countsForRun: false,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: codexNativeItemRef(item.id),
              runtimeRequestId: null,
              checkpointScopeId: null,
              startedAt,
              completedAt,
            };
            const turnItem: OrchestrationV2TurnItem = {
              id: turnItemId,
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              nodeId,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: codexNativeItemRef(item.id),
              parentItemId: null,
              ordinal,
              title: projection.title ?? null,
              startedAt,
              completedAt,
              updatedAt,
              type: "dynamic_tool",
              ...projection,
            };
            return { node, turnItem };
          });

        const buildPictureArtifacts = (context: ActiveCodexTurnContext, item: CodexPictureItem) =>
          Effect.gen(function* () {
            const { projection, source } = projectCodexPictureItem(item);
            const nodeId = idAllocator.derive.nodeFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: item.id,
            });
            const { ordinal, startedAt, completedAt, updatedAt } = yield* placeItem(
              context,
              item.id,
              projection.status !== "running",
            );
            const node: OrchestrationV2ExecutionNode = {
              id: nodeId,
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              parentNodeId: context.itemParentNodeId,
              rootNodeId: context.rootNodeId,
              kind: "tool_call",
              status: projection.status,
              countsForRun: false,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: codexNativeItemRef(item.id),
              runtimeRequestId: null,
              checkpointScopeId: null,
              startedAt,
              completedAt,
            };
            const turnItem = yield* keepPictureCopy(
              {
                id: idAllocator.derive.turnItemFromProviderItem({
                  driver: CODEX_PROVIDER,
                  nativeItemId: item.id,
                }),
                threadId: context.projectionThreadId,
                runId: context.projectionRunId,
                nodeId,
                providerThreadId: context.providerThread.id,
                providerTurnId: context.providerTurnId,
                nativeItemRef: codexNativeItemRef(item.id),
                parentItemId: null,
                ordinal,
                startedAt,
                completedAt,
                updatedAt,
                type: "dynamic_tool",
                ...projection,
              },
              source,
              context.input.runtimePolicy.cwd,
            );
            return { node, turnItem };
          });

        /**
         * Completes an MCP tool call whose tool names a UI resource: reads the
         * resource through Codex's MCP client, stores it, and records the app
         * in the item's output. The item stays running until then, which keeps
         * the run's event ingestion open past turn/completed; it runs off the
         * notification reader so a slow server cannot stall other events.
         */
        const captureMcpApp = (
          context: ActiveCodexTurnContext,
          nativeTurnId: string,
          item: Extract<CodexDynamicToolItem, { readonly type: "mcpToolCall" }>,
          resourceUri: string,
        ) =>
          Effect.gen(function* () {
            // Registered before it can run, so a turn ending right away sees it.
            const started = yield* Deferred.make<void>();
            const fiber = yield* Deferred.await(started).pipe(
              Effect.andThen(captureMcpAppItem(context, nativeTurnId, item, resourceUri)),
              Effect.forkIn(scope, { startImmediately: true }),
            );
            yield* Ref.update(pendingMcpAppCaptures, (current) => {
              const updated = new Map(current);
              updated.set(
                nativeTurnId,
                new Map(current.get(nativeTurnId) ?? []).set(item.id, { item, fiber }),
              );
              return updated;
            });
            yield* Deferred.succeed(started, undefined);
          });

        const captureMcpAppItem = (
          context: ActiveCodexTurnContext,
          nativeTurnId: string,
          item: Extract<CodexDynamicToolItem, { readonly type: "mcpToolCall" }>,
          resourceUri: string,
        ) =>
          // Only reading and storing the document can be cancelled; a write
          // cut short removes its file. Once a document is stored, the capture
          // either lands it on the item or, when its turn already settled the
          // item, removes it, so no stored app goes unreferenced.
          Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const reference =
                item.status === "completed" && item.result != null && item.error == null
                  ? yield* restore(
                      getNativeThreadId(context.providerThread).pipe(
                        Effect.flatMap((threadId) =>
                          client.request("mcpServer/resource/read", {
                            threadId,
                            server: item.server,
                            uri: resourceUri,
                          }),
                        ),
                        Effect.timeout(MCP_APP_CAPTURE_TIMEOUT),
                        Effect.flatMap((response) =>
                          snapshotMcpApp({
                            attachmentsDir: serverConfig.attachmentsDir,
                            threadId: context.projectionThreadId,
                            server: item.server,
                            tool: item.tool,
                            resourceUri,
                            contents: response.contents,
                          }),
                        ),
                        Effect.provideService(FileSystem.FileSystem, fileSystem),
                        // Every failure and defect becomes a plain tool row,
                        // so a crashed read never holds the turn open; only
                        // interruption, the turn cancelling the capture, ends
                        // the fiber here. Nothing typed is left for orDie.
                        Effect.catchCauseIf(
                          (cause) => !Cause.hasInterruptsOnly(cause),
                          (cause) =>
                            Effect.logWarning(
                              "Failed to capture an MCP app; showing a plain tool row.",
                              { server: item.server, tool: item.tool, resourceUri, cause },
                            ).pipe(Effect.as(undefined)),
                        ),
                        Effect.orDie,
                      ),
                    )
                  : undefined;
              const artifacts = yield* buildDynamicToolArtifacts(context, item);
              // Cleared before the final emit: ingestion re-checks pending work
              // after each event, and must see this capture done by then. A turn
              // that already ended badly took the capture and settled its item.
              if (!(yield* takePendingMcpAppCapture(nativeTurnId, item.id))) {
                if (reference !== undefined) {
                  const filePath = yield* Effect.promise(() =>
                    resolveAttachmentPathById({
                      attachmentsDir: serverConfig.attachmentsDir,
                      attachmentId: reference.attachmentId,
                    }),
                  );
                  if (filePath !== null) {
                    yield* fileSystem.remove(filePath, { force: true }).pipe(Effect.ignore);
                  }
                }
                return;
              }
              const turnItem =
                reference === undefined || artifacts.turnItem.type !== "dynamic_tool"
                  ? artifacts.turnItem
                  : {
                      ...artifacts.turnItem,
                      // The captured app is derived metadata; its result stays in mcpToolCall.
                      output: { [MCP_APP_OUTPUT_KEY]: reference },
                    };
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node: artifacts.node,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem,
              });
              // Only a turn that already ended is released; an active one
              // still needs its final-answer bookkeeping.
              if ((yield* Ref.get(settledTurns)).has(nativeTurnId)) {
                yield* releaseSettledTurnIfIdle(nativeTurnId);
              }
            }),
          );

        /**
         * Settles the items of app captures still running when their turn is
         * interrupted or fails: the capture is cancelled and its tool call is
         * reported as it completed, without the app, before the turn's
         * terminal event closes ingestion.
         */
        const terminalizeMcpAppCaptures = (context: ActiveCodexTurnContext, nativeTurnId: string) =>
          Effect.gen(function* () {
            const captures = (yield* Ref.get(pendingMcpAppCaptures)).get(nativeTurnId);
            if (captures === undefined) return;
            for (const { item, fiber } of captures.values()) {
              if (!(yield* takePendingMcpAppCapture(nativeTurnId, item.id))) continue;
              yield* Fiber.interrupt(fiber);
              const artifacts = yield* buildDynamicToolArtifacts(context, item);
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node: artifacts.node,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: artifacts.turnItem,
              });
            }
          });

        const buildProposedPlanArtifacts = (input: {
          readonly context: ActiveCodexTurnContext;
          readonly nativeItemId: string;
          readonly status: OrchestrationV2PlanArtifact["status"];
          readonly markdown: string;
          readonly completed?: boolean;
        }) =>
          Effect.gen(function* () {
            const planId = yield* resolvePlanId(input.context, input.nativeItemId);
            const nodeId = idAllocator.derive.nodeFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: input.nativeItemId,
            });
            const turnItemId = idAllocator.derive.turnItemFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: input.nativeItemId,
            });
            const { ordinal, startedAt, completedAt, updatedAt } = yield* placeItem(
              input.context,
              input.nativeItemId,
              input.completed === true,
            );
            const plan: OrchestrationV2PlanArtifact = {
              id: planId,
              threadId: input.context.projectionThreadId,
              runId: input.context.projectionRunId,
              nodeId,
              kind: "proposed_plan",
              status: input.status,
              markdown: input.markdown,
            };
            const node: OrchestrationV2ExecutionNode = {
              id: nodeId,
              threadId: input.context.projectionThreadId,
              runId: input.context.projectionRunId,
              parentNodeId: input.context.itemParentNodeId,
              rootNodeId: input.context.rootNodeId,
              kind: "plan",
              status: input.completed === true ? "completed" : "running",
              countsForRun: false,
              providerThreadId: input.context.providerThread.id,
              providerTurnId: input.context.providerTurnId,
              nativeItemRef: codexNativeItemRef(input.nativeItemId),
              runtimeRequestId: null,
              checkpointScopeId: null,
              startedAt,
              completedAt,
            };
            const turnItem: OrchestrationV2TurnItem = {
              id: turnItemId,
              threadId: input.context.projectionThreadId,
              runId: input.context.projectionRunId,
              nodeId,
              providerThreadId: input.context.providerThread.id,
              providerTurnId: input.context.providerTurnId,
              nativeItemRef: codexNativeItemRef(input.nativeItemId),
              parentItemId: null,
              ordinal,
              status: input.completed === true ? "completed" : "running",
              title: null,
              startedAt,
              completedAt,
              updatedAt,
              type: "proposed_plan",
              planId,
              markdown: input.markdown,
              streaming: input.completed !== true,
            };
            return { node, plan, turnItem };
          });

        const buildTodoListArtifacts = (input: {
          readonly context: ActiveCodexTurnContext;
          readonly nativeItemId: string;
          readonly status: OrchestrationV2PlanArtifact["status"];
          readonly steps: ReadonlyArray<OrchestrationV2PlanStep>;
          readonly explanation?: string;
          readonly completed?: boolean;
        }) =>
          Effect.gen(function* () {
            const planId = yield* resolvePlanId(input.context, input.nativeItemId);
            const nodeId = idAllocator.derive.nodeFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: input.nativeItemId,
            });
            const turnItemId = idAllocator.derive.turnItemFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: input.nativeItemId,
            });
            const { ordinal, startedAt, completedAt, updatedAt } = yield* placeItem(
              input.context,
              input.nativeItemId,
              input.completed === true,
            );
            const plan: OrchestrationV2PlanArtifact = {
              id: planId,
              threadId: input.context.projectionThreadId,
              runId: input.context.projectionRunId,
              nodeId,
              kind: "todo_list",
              status: input.status,
              steps: [...input.steps],
              ...(input.explanation === undefined ? {} : { explanation: input.explanation }),
            };
            const node: OrchestrationV2ExecutionNode = {
              id: nodeId,
              threadId: input.context.projectionThreadId,
              runId: input.context.projectionRunId,
              parentNodeId: input.context.itemParentNodeId,
              rootNodeId: input.context.rootNodeId,
              kind: "todo_list",
              status: input.completed === true ? "completed" : "running",
              countsForRun: false,
              providerThreadId: input.context.providerThread.id,
              providerTurnId: input.context.providerTurnId,
              nativeItemRef: codexNativeItemRef(input.nativeItemId),
              runtimeRequestId: null,
              checkpointScopeId: null,
              startedAt,
              completedAt,
            };
            const turnItem: OrchestrationV2TurnItem = {
              id: turnItemId,
              threadId: input.context.projectionThreadId,
              runId: input.context.projectionRunId,
              nodeId,
              providerThreadId: input.context.providerThread.id,
              providerTurnId: input.context.providerTurnId,
              nativeItemRef: codexNativeItemRef(input.nativeItemId),
              parentItemId: null,
              ordinal,
              status: input.completed === true ? "completed" : "running",
              title: null,
              startedAt,
              completedAt,
              updatedAt,
              type: "todo_list",
              planId,
              steps: [...input.steps],
              ...(input.explanation === undefined ? {} : { explanation: input.explanation }),
            };
            return { node, plan, turnItem };
          });

        const buildApprovalRequestArtifacts = Effect.fn(
          "CodexAdapterV2.buildApprovalRequestArtifacts",
        )(function* (input: {
          readonly context: ActiveCodexTurnContext;
          readonly nativeItemId: string;
          readonly nativeRequestId: string;
          readonly requestKind: ProviderRequestKind;
          readonly prompt?: string | null;
          readonly reason?: string | null | undefined;
          readonly appName?: string;
          readonly options?: ReadonlyArray<ProviderApprovalOption>;
        }) {
          const createdAt = yield* DateTime.now;
          const { owner, subagent } = requestOwnerCodexTurn(input.context);
          const parentNodeId =
            subagent?.task.id ??
            idAllocator.derive.nodeFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: input.nativeItemId,
            });
          const ordinal = yield* resolveItemOrdinal(
            owner,
            `${input.nativeItemId}:approval:${input.nativeRequestId}`,
          );
          const requestId = yield* idAllocator.allocate.runtimeRequest({
            driver: CODEX_PROVIDER,
            providerTurnId: owner.providerTurnId,
            nativeRequestId: input.nativeRequestId,
          });
          const nodeId = idAllocator.derive.approvalNode({ requestId });
          const providerSessionId = owner.input.providerThread.providerSessionId;
          if (providerSessionId === null) {
            return yield* toProtocolError(
              `Provider thread ${owner.providerThread.id} is missing a provider session id.`,
            );
          }
          const node: OrchestrationV2ExecutionNode = {
            id: nodeId,
            threadId: owner.projectionThreadId,
            runId: owner.projectionRunId,
            parentNodeId,
            rootNodeId: owner.rootNodeId,
            kind: "approval_request",
            status: "waiting",
            countsForRun: false,
            providerThreadId: owner.providerThread.id,
            providerTurnId: owner.providerTurnId,
            nativeItemRef: codexNativeItemRef(input.nativeItemId),
            runtimeRequestId: requestId,
            checkpointScopeId: null,
            startedAt: createdAt,
            completedAt: null,
          };
          const request: OrchestrationV2RuntimeRequest = {
            id: requestId,
            nodeId,
            providerTurnId: owner.providerTurnId,
            nativeRequestRef: {
              driver: CODEX_PROVIDER,
              nativeId: input.nativeRequestId,
              strength: "strong",
            },
            kind: input.requestKind,
            status: "pending",
            responseCapability: {
              type: "live",
              providerSessionId,
            },
            createdAt,
            resolvedAt: null,
          };
          const turnItem: OrchestrationV2TurnItem = {
            id: idAllocator.derive.approvalTurnItem({ requestId }),
            threadId: owner.projectionThreadId,
            runId: owner.projectionRunId,
            nodeId,
            providerThreadId: owner.providerThread.id,
            providerTurnId: owner.providerTurnId,
            nativeItemRef: codexNativeItemRef(input.nativeItemId),
            parentItemId: null,
            ordinal,
            status: "waiting",
            title: null,
            startedAt: createdAt,
            completedAt: null,
            updatedAt: createdAt,
            type: "approval_request",
            requestId,
            requestKind: input.requestKind,
            ...(input.prompt === null || input.prompt === undefined
              ? {}
              : { prompt: input.prompt }),
            ...(trimText(input.reason) === undefined ? {} : { reason: trimText(input.reason)! }),
            ...(input.appName === undefined ? {} : { appName: input.appName }),
            ...(input.options === undefined ? {} : { options: input.options }),
          };
          return { node, request, turnItem };
        });

        const cancelApproval = Effect.fn("CodexAdapterV2.cancelApproval")(function* (
          requestId: RuntimeRequestId,
          reason: string,
        ) {
          const pending = yield* Ref.modify(pendingRuntimeRequests, (current) => {
            const pending = current.get(String(requestId));
            if (pending?.type !== "approval") return [undefined, current] as const;
            const next = new Map(current);
            next.delete(String(requestId));
            return [pending, next] as const;
          });
          if (pending === undefined) return;
          const now = yield* DateTime.now;
          const { node, request, turnItem } = pending.artifacts;
          yield* emitProviderEvent({
            type: "node.updated",
            driver: CODEX_PROVIDER,
            node: { ...node, status: "cancelled", completedAt: now },
          });
          yield* emitProviderEvent({
            type: "turn_item.updated",
            driver: CODEX_PROVIDER,
            turnItem: { ...turnItem, status: "cancelled", completedAt: now, updatedAt: now },
          });
          yield* emitProviderEvent({
            type: "runtime_request.updated",
            driver: CODEX_PROVIDER,
            threadId: node.threadId,
            runtimeRequest: {
              ...request,
              status: "cancelled",
              resolvedAt: now,
              responseCapability: { type: "not_resumable", reason },
            },
          });
          yield* Deferred.succeed(pending.decision, "cancel");
        });

        const awaitApproval = Effect.fn("CodexAdapterV2.awaitApproval")(function* (
          input: Parameters<typeof buildApprovalRequestArtifacts>[0] & {
            readonly nativeThreadId: string;
            readonly sessionGrant?: boolean;
          },
        ) {
          const options = input.options ?? codexApprovalOptions;
          const allowance = input.sessionGrant
            ? sessionAllowance(input.nativeThreadId, input.context)
            : undefined;
          if (allowance?.has(input.requestKind)) {
            if (options.some((option) => option.decision === "acceptForSession"))
              return "acceptForSession" as const;
            if (options.some((option) => option.decision === "accept")) return "accept" as const;
          }
          const artifacts = yield* buildApprovalRequestArtifacts({ ...input, options });
          const decision = yield* Deferred.make<
            ProviderApprovalDecision,
            ProviderAdapter.ProviderAdapterRuntimeRequestResponseError
          >();
          yield* Ref.update(pendingRuntimeRequests, (current) =>
            new Map(current).set(String(artifacts.request.id), {
              type: "approval",
              requestId: artifacts.request.id,
              context: input.context,
              artifacts,
              decision,
            }),
          );
          const resolved = yield* Effect.gen(function* () {
            yield* emitProviderEvent({
              type: "node.updated",
              driver: CODEX_PROVIDER,
              node: artifacts.node,
            });
            yield* emitProviderEvent({
              type: "turn_item.updated",
              driver: CODEX_PROVIDER,
              turnItem: artifacts.turnItem,
            });
            yield* emitProviderEvent({
              type: "runtime_request.updated",
              driver: CODEX_PROVIDER,
              threadId: artifacts.node.threadId,
              runtimeRequest: artifacts.request,
            });
            return yield* Deferred.await(decision);
          }).pipe(
            Effect.onInterrupt(() =>
              cancelApproval(artifacts.request.id, "The native request is no longer active."),
            ),
            Effect.ensuring(
              Ref.update(pendingRuntimeRequests, (current) => {
                const next = new Map(current);
                next.delete(String(artifacts.request.id));
                return next;
              }),
            ),
          );
          if (resolved === "acceptForSession") allowance?.add(input.requestKind);
          return resolved;
        });

        const buildUserInputRequestArtifacts = (input: {
          readonly context: ActiveCodexTurnContext;
          readonly nativeItemId: string;
          readonly nativeRequestId: string;
          readonly questions: ReadonlyArray<CodexSchema.ToolRequestUserInputParams__ToolRequestUserInputQuestion>;
          readonly responseMode?: "message";
          readonly isBlocking?: boolean;
          readonly autoResolutionMs?: number | null;
        }) =>
          Effect.gen(function* () {
            // Native information callbacks share approval ownership; the Deferred still
            // belongs to the exact child callback that emitted the request.
            const { owner, subagent } = requestOwnerCodexTurn(input.context);
            if (subagent !== null && input.responseMode === "message")
              return yield* toProtocolError(
                "Asynchronous user questions require a native root thread.",
              );
            const createdAt = yield* DateTime.now;
            const identity = {
              driver: CODEX_PROVIDER,
              providerTurnId: owner.providerTurnId,
              nativeRequestId: input.nativeRequestId,
            };
            const requestId =
              input.responseMode === "message"
                ? idAllocator.derive.asyncQuestion(identity)
                : yield* idAllocator.allocate.runtimeRequest(identity);
            const providerSessionId = owner.input.providerThread.providerSessionId;
            if (providerSessionId === null) {
              return yield* toProtocolError(
                `Provider thread ${owner.providerThread.id} is missing a provider session id.`,
              );
            }
            const questions = input.questions.map((question, index) => ({
              id: nonEmptyText(question.id, `question-${index + 1}`),
              header: nonEmptyText(question.header, "Question"),
              question: nonEmptyText(question.question, "Choose an answer."),
              allowCustomAnswer: input.responseMode === "message" || question.isOther === true,
              isSecret: question.isSecret === true,
              options:
                question.options?.map((option, optionIndex) => ({
                  label: nonEmptyText(option.label, `Option ${optionIndex + 1}`),
                  description: nonEmptyText(option.description, option.label),
                })) ?? [],
              // Asynchronous questions are optional; the Agent keeps working without answers.
              ...(input.responseMode === "message" ? { required: false } : {}),
            }));
            const nodeId = idAllocator.derive.nodeFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: input.nativeItemId,
            });
            const turnItemId = idAllocator.derive.turnItemFromProviderItem({
              driver: CODEX_PROVIDER,
              nativeItemId: input.nativeItemId,
            });
            const ordinal = yield* resolveItemOrdinal(owner, input.nativeItemId);
            const node: OrchestrationV2ExecutionNode = {
              id: nodeId,
              threadId: owner.projectionThreadId,
              runId: owner.projectionRunId,
              parentNodeId: subagent?.task.id ?? owner.itemParentNodeId,
              rootNodeId: owner.rootNodeId,
              kind: "user_input_request",
              status: "waiting",
              countsForRun: false,
              providerThreadId: owner.providerThread.id,
              providerTurnId: owner.providerTurnId,
              nativeItemRef: codexNativeItemRef(input.nativeItemId),
              runtimeRequestId: requestId,
              checkpointScopeId: null,
              startedAt: createdAt,
              completedAt: null,
            };
            const request: OrchestrationV2RuntimeRequest = {
              id: requestId,
              nodeId,
              providerTurnId: owner.providerTurnId,
              nativeRequestRef: {
                driver: CODEX_PROVIDER,
                nativeId: input.nativeRequestId,
                strength: "strong",
              },
              kind: "user_input",
              status: "pending",
              responseCapability:
                input.responseMode === "message"
                  ? { type: "message", replyFormat: "codex_question_reply" }
                  : { type: "live", providerSessionId },
              createdAt,
              resolvedAt: null,
              ...(input.isBlocking === undefined ? {} : { isBlocking: input.isBlocking }),
              ...(input.autoResolutionMs === undefined
                ? {}
                : { autoResolutionMs: input.autoResolutionMs }),
            };
            const turnItem: OrchestrationV2TurnItem = {
              id: turnItemId,
              threadId: owner.projectionThreadId,
              runId: owner.projectionRunId,
              nodeId,
              providerThreadId: owner.providerThread.id,
              providerTurnId: owner.providerTurnId,
              nativeItemRef: codexNativeItemRef(input.nativeItemId),
              parentItemId: null,
              ordinal,
              status: "waiting",
              title: null,
              startedAt: createdAt,
              completedAt: null,
              updatedAt: createdAt,
              type: "user_input_request",
              requestId,
              questions,
              ...(input.responseMode === undefined ? {} : { responseMode: input.responseMode }),
              ...(input.isBlocking === undefined ? {} : { isBlocking: input.isBlocking }),
              ...(input.autoResolutionMs === undefined
                ? {}
                : { autoResolutionMs: input.autoResolutionMs }),
            };
            return { node, request, turnItem };
          });

        /**
         * Turn metadata that is not part of the conversation: lifecycle hooks and automatic
         * reviews. Each is one item of its Turn, updated in place as the provider reports it.
         */
        const emitTurnMetadataItem = Effect.fnUntraced(function* (input: {
          readonly nativeTurnId: string | null;
          readonly nativeKey: string;
          readonly nodeKind: OrchestrationV2ExecutionNode["kind"];
          readonly running: boolean;
          readonly status: OrchestrationV2TurnItem["status"];
          /** How long the provider reports the work ran, when it is first seen on completion. */
          readonly durationMs?: number | null | undefined;
          readonly fields:
            | Pick<
                Extract<OrchestrationV2TurnItem, { type: "hook_run" }>,
                | "type"
                | "eventName"
                | "source"
                | "sourcePath"
                | "hookStatus"
                | "statusMessage"
                | "entries"
              >
            | Pick<
                Extract<OrchestrationV2TurnItem, { type: "approval_review" }>,
                | "type"
                | "targetItemId"
                | "actionKind"
                | "actionSummary"
                | "decision"
                | "riskLevel"
                | "userAuthorization"
                | "rationale"
              >;
        }) {
          if (input.nativeTurnId === null) return;
          const context =
            (yield* Ref.get(activeTurns)).get(input.nativeTurnId) ??
            (yield* Ref.get(settledTurns)).get(input.nativeTurnId);
          if (context === undefined) return;
          const updatedAt = yield* DateTime.now;
          const completedAt = input.running ? null : updatedAt;
          const nodeId = idAllocator.derive.nodeFromProviderItem({
            driver: CODEX_PROVIDER,
            nativeItemId: input.nativeKey,
          });
          const { ordinal, startedAt } = yield* resolveItemPosition(
            context,
            input.nativeKey,
            input.durationMs == null
              ? undefined
              : DateTime.subtract(updatedAt, { milliseconds: Number(input.durationMs) }),
          );
          yield* emitProviderEvent({
            type: "node.updated",
            driver: CODEX_PROVIDER,
            node: {
              id: nodeId,
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              parentNodeId: context.itemParentNodeId,
              rootNodeId: context.rootNodeId,
              kind: input.nodeKind,
              status: input.running ? "running" : "completed",
              countsForRun: false,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: codexNativeItemRef(input.nativeKey),
              runtimeRequestId: null,
              checkpointScopeId: null,
              startedAt,
              completedAt,
            },
          });
          yield* emitProviderEvent({
            type: "turn_item.updated",
            driver: CODEX_PROVIDER,
            turnItem: {
              id: idAllocator.derive.turnItemFromProviderItem({
                driver: CODEX_PROVIDER,
                nativeItemId: input.nativeKey,
              }),
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              nodeId,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: codexNativeItemRef(input.nativeKey),
              parentItemId: null,
              ordinal,
              status: input.status,
              title: null,
              startedAt,
              completedAt,
              updatedAt,
              ...input.fields,
            } as OrchestrationV2TurnItem,
          });
        });

        const emitHookRun = (payload: CodexSchema.V2HookCompletedNotification) =>
          codexHookRunHasOutcome(payload.run)
            ? emitTurnMetadataItem({
                nativeTurnId: payload.turnId ?? null,
                nativeKey: `hook-run:${payload.run.id}`,
                nodeKind: "hook",
                running: false,
                status:
                  payload.run.status === "failed"
                    ? "failed"
                    : payload.run.status === "stopped"
                      ? "interrupted"
                      : "completed",
                durationMs: payload.run.durationMs,
                fields: {
                  type: "hook_run",
                  eventName: payload.run.eventName,
                  source: payload.run.source ?? "unknown",
                  sourcePath: payload.run.sourcePath,
                  hookStatus: payload.run.status,
                  statusMessage: payload.run.statusMessage ?? null,
                  entries: payload.run.entries.map(({ kind, text }) => ({ kind, text })),
                },
              })
            : Effect.void;
        yield* registerNotification("hook/completed", emitHookRun);

        const emitApprovalReview = (
          payload:
            | CodexSchema.V2ItemGuardianApprovalReviewStartedNotification
            | CodexSchema.V2ItemGuardianApprovalReviewCompletedNotification,
        ) =>
          emitTurnMetadataItem({
            nativeTurnId: payload.turnId ?? null,
            nativeKey: `approval-review:${payload.reviewId}`,
            nodeKind: "system",
            running: payload.review.status === "inProgress",
            status:
              payload.review.status === "inProgress"
                ? "running"
                : payload.review.status === "aborted"
                  ? "interrupted"
                  : "completed",
            fields: {
              type: "approval_review",
              targetItemId:
                payload.targetItemId == null
                  ? null
                  : idAllocator.derive.turnItemFromProviderItem({
                      driver: CODEX_PROVIDER,
                      nativeItemId: payload.targetItemId,
                    }),
              ...reviewedAction(payload.action),
              decision: payload.review.status,
              riskLevel: payload.review.riskLevel ?? null,
              userAuthorization: payload.review.userAuthorization ?? null,
              rationale: payload.review.rationale ?? null,
            },
          });
        yield* registerNotification("item/autoApprovalReview/started", emitApprovalReview);
        yield* registerNotification("item/autoApprovalReview/completed", emitApprovalReview);

        // Command output survives Turn settlement and never enters the durable event stream.
        yield* client.handleServerNotification("item/commandExecution/outputDelta", (payload) =>
          Effect.gen(function* () {
            if (payload.delta.length === 0 || (yield* Ref.get(nativeSessionRetired))) return;
            const rostered =
              backgroundTerminals
                .get(payload.threadId)
                ?.some((terminal) => terminal.itemId === payload.itemId) ?? false;
            const context =
              (yield* Ref.get(activeTurns)).get(trackedNativeTurnId(payload.turnId)) ??
              (yield* Ref.get(settledTurns)).get(trackedNativeTurnId(payload.turnId));
            const tracked =
              context?.providerThread.nativeThreadRef?.nativeId === payload.threadId &&
              ((yield* Ref.get(runningCommandItemsByTurn))
                .get(context.nativeTurnId)
                ?.has(payload.itemId) ??
                false);
            if (!rostered && !tracked) return;
            const outputs =
              commandOutputTails.get(payload.threadId) ?? new Map<string, CodexCommandOutputTail>();
            outputs.set(
              payload.itemId,
              appendCodexCommandOutput(outputs.get(payload.itemId), payload.delta),
            );
            commandOutputTails.set(payload.threadId, outputs);
          }),
        );

        yield* registerNotification("item/agentMessage/delta", (payload) =>
          Effect.gen(function* () {
            const context = (yield* Ref.get(activeTurns)).get(payload.turnId);
            if (context !== undefined) {
              yield* completeProviderRetry(context);
            }
            yield* agentMessageDeltas.append({
              turnId: payload.turnId,
              itemId: payload.itemId,
              delta: payload.delta,
            });
          }),
        );

        yield* registerNotification("item/reasoning/summaryTextDelta", (payload) =>
          appendReasoning(payload, "summary", payload.summaryIndex),
        );
        yield* registerNotification("item/reasoning/textDelta", (payload) =>
          appendReasoning(payload, "content", payload.contentIndex),
        );

        yield* registerNotification("item/plan/delta", (payload) =>
          Effect.gen(function* () {
            const context = yield* awaitActiveTurn(payload.turnId);
            if (context === undefined) {
              return;
            }
            yield* completeProviderRetry(context);
            // Reserve the position before the delayed flush, ahead of later items.
            yield* resolveItemOrdinal(context, payload.itemId);
            yield* planDeltas.append(payload);
          }).pipe(Effect.orDie),
        );

        yield* registerNotification("turn/plan/updated", (payload) =>
          Effect.gen(function* () {
            const context = yield* awaitActiveTurn(payload.turnId);
            if (context === undefined) {
              return;
            }
            yield* completeProviderRetry(context);
            const steps = payload.plan.map((step, index) => ({
              id: `step-${index + 1}`,
              text: nonEmptyText(step.step, `Step ${index + 1}`),
              status: codexPlanStepStatus(step.status),
            }));
            const explanation = trimText(payload.explanation);
            const artifacts = yield* buildTodoListArtifacts({
              context,
              nativeItemId: `turn-plan:${payload.turnId}`,
              status: "active",
              ...(explanation === undefined ? {} : { explanation }),
              steps,
            });
            yield* emitProviderEvent({
              type: "node.updated",
              driver: CODEX_PROVIDER,
              node: artifacts.node,
            });
            yield* emitProviderEvent({
              type: "plan.updated",
              driver: CODEX_PROVIDER,
              plan: artifacts.plan,
            });
            yield* emitProviderEvent({
              type: "turn_item.updated",
              driver: CODEX_PROVIDER,
              turnItem: artifacts.turnItem,
            });
          }).pipe(Effect.orDie),
        );

        yield* registerNotification("account/rateLimits/updated", (payload) =>
          Effect.gen(function* () {
            yield* Ref.update(rateLimitSnapshot, (previous) =>
              mergeCodexRateLimits(previous, payload.rateLimits),
            );
            const resetAt = codexUsageLimitResetAt(yield* Ref.get(rateLimitSnapshot));
            for (const [nativeThreadId, item] of limitedTurnItems) {
              // Fill late reset data once; later account windows do not change this stopped turn.
              if (resetAt === null || item.failure.resetAt != null) continue;
              const updated = {
                ...item,
                updatedAt: yield* DateTime.now,
                failure: { ...item.failure, resetAt },
              };
              limitedTurnItems.set(nativeThreadId, updated);
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: updated,
              });
            }
            const update = codexRateLimitsToUpdate(payload.rateLimits);
            if (update && adapterOptions.onUsageLimits) {
              const checkedAt = DateTime.formatIso(yield* DateTime.now);
              yield* adapterOptions.onUsageLimits({ ...update, checkedAt });
            }
          }).pipe(Effect.orDie),
        );

        yield* registerNotification("thread/tokenUsage/updated", (payload) =>
          Effect.gen(function* () {
            const now = yield* DateTime.now;
            const response = accumulateCodexTurnTokenUsage(
              usageStateForThread(payload.threadId),
              payload.turnId,
              payload.tokenUsage,
            );
            const measured = response === null ? null : requestClock.finish(payload.turnId, now);
            const context = yield* awaitActiveTurn(payload.turnId);
            if (context === undefined) {
              return;
            }
            if (response !== null && measured !== null) {
              const selection = subagentSelections.get(payload.threadId);
              const options = selection?.options ?? context.input.modelSelection.options;
              const { total } = payload.tokenUsage;
              yield* emitProviderEvent({
                type: "model_request.reported",
                driver: CODEX_PROVIDER,
                threadId: context.projectionThreadId,
                providerTurnId: context.providerTurnId,
                rootProviderTurnId: codexTurnChain(context).at(-1)!.providerTurnId,
                request: {
                  // The thread's running total moves with every response.
                  key: `${total.inputTokens}:${total.outputTokens}`,
                  kind: "request",
                  subagent: false,
                  model:
                    selection?.model ??
                    context.subagent?.task.model ??
                    context.input.modelSelection.model,
                  speed: codexSpeed(options?.find(({ id }) => id === "serviceTier")?.value),
                  tokens: codexRequestTokens(response),
                  complete: true,
                  ...measured,
                },
              });
            }
            // Live context usage rides on the provider turn (#8144): the turn
            // is the natural owner and re-emitting it never disturbs items.
            yield* emitProviderEvent({
              type: "provider_turn.updated",
              driver: CODEX_PROVIDER,
              threadId: context.projectionThreadId,
              providerTurn: {
                id: context.providerTurnId,
                providerThreadId: context.providerThread.id,
                nodeId: context.providerNodeId,
                runAttemptId: context.subagent === null ? context.input.attemptId : null,
                nativeTurnRef: {
                  driver: CODEX_PROVIDER,
                  nativeId: payload.turnId,
                  strength: "strong",
                },
                ordinal: context.providerTurnOrdinal,
                status: "running",
                startedAt: context.startedAt,
                completedAt: null,
                tokenUsage: codexProviderTurnTokenUsage(
                  payload.tokenUsage,
                  DateTime.formatIso(now),
                ),
              },
            });
          }).pipe(Effect.orDie),
        );

        yield* registerNotification("thread/settings/updated", (payload) =>
          updateSubagentSelection(
            payload.threadId,
            payload.threadSettings.model,
            payload.threadSettings.effort,
            payload.threadSettings.serviceTier,
          ),
        );
        yield* registerNotification("model/rerouted", (payload) =>
          updateSubagentSelection(payload.threadId, payload.toModel),
        );
        yield* registerNotification("thread/started", (payload) =>
          nameSubagent(payload.thread.id, payload.thread.agentNickname),
        );

        /**
         * Binds the turn Codex started next to a held run, as that run's next root turn. Call
         * with the terminalization permit, after removing the hold from `runHolds`.
         */
        const continueHeldRun = Effect.fnUntraced(function* (
          hold: CodexRunHold,
          next: {
            readonly nativeThreadId: string;
            readonly nativeTurnId: string;
            readonly startedAt: DateTime.Utc;
            readonly waitForNativeStart?: boolean;
          },
        ) {
          yield* emitCompletedTurn(hold.context);
          const context = yield* registerRootTurnWithPermitHeld({
            turnInput: {
              ...hold.context.input,
              providerTurnOrdinal: hold.context.providerTurnOrdinal + 1,
            },
            nativeTurnId: next.nativeTurnId,
            startedAt: next.startedAt,
            ...(next.waitForNativeStart === true ? { waitForNativeStart: true } : {}),
          });
          const run = continuedRuns.get(hold.context.providerTurnId) ?? [hold.context];
          run.push(context);
          continuedRuns.set(hold.context.providerTurnId, run);
          continuedRuns.set(context.providerTurnId, run);
          // Notices Codex named this turn for are now delivered into the run, and so are
          // notices whose answer was lost: Codex took each into a turn of the run or none.
          for (const delivery of noticeDeliveries.get(next.nativeThreadId) ?? [])
            if (
              delivery.runId === hold.context.input.runId &&
              (delivery.answer.type === "unknown" ||
                (delivery.answer.type === "successor" &&
                  delivery.answer.nativeTurnId === next.nativeTurnId))
            )
              dropNoticeDelivery(next.nativeThreadId, delivery);
        });

        /**
         * Stops a turn a notice started after its run ended, as Stop or a failure ended it.
         * The notice stays in the conversation for the next turn; nothing works out of sight.
         * A run Nodex is starting meanwhile keeps the turn, which Codex gives its input to, so
         * ownership is checked right before the stop is sent, after the caller's permit.
         */
        const stopNoticeTurnWithoutRun = (nativeThreadId: string, nativeTurnId: string) =>
          Effect.gen(function* () {
            if (
              (yield* Ref.get(pendingRootTurns)).has(nativeThreadId) ||
              (yield* Ref.get(activeTurns)).has(nativeTurnId)
            )
              return;
            yield* Effect.logWarning("orchestration-v2.codex-notice-turn-without-run", {
              nativeThreadId,
              nativeTurnId,
            });
            yield* client.request("turn/interrupt", {
              threadId: nativeThreadId,
              turnId: codexTurnId(nativeTurnId),
            });
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("orchestration-v2.codex-notice-turn-stop-failed", { cause }),
            ),
            Effect.forkIn(scope),
            Effect.asVoid,
          );

        yield* registerNotification("turn/started", (payload) =>
          Effect.gen(function* () {
            const context = (yield* Ref.get(activeTurns)).get(payload.turn.id);
            if (context !== undefined) {
              if (context.nativeStartReady !== undefined) {
                yield* Deferred.succeed(context.nativeStartReady, undefined);
              }
              return;
            }
            const pendingRootTurn = (yield* Ref.get(pendingRootTurns)).get(payload.threadId);
            if (pendingRootTurn !== undefined) {
              yield* registerRootTurnWithPermitHeld({
                turnInput: pendingRootTurn,
                nativeTurnId: payload.turn.id,
                startedAt: codexTimestamp(payload.turn.startedAt),
              });
              yield* Ref.update(pendingRootTurns, (current) => {
                const updated = new Map(current);
                updated.delete(payload.threadId);
                return updated;
              });
              return;
            }
            // Codex continues an active goal on its own, or starts a turn with
            // a notice whose turn ended first. The next turn joins the run its
            // previous turn belongs to.
            const hold = runHolds.get(payload.threadId);
            if (hold !== undefined) {
              runHolds.delete(payload.threadId);
              yield* continueHeldRun(hold, {
                nativeThreadId: payload.threadId,
                nativeTurnId: payload.turn.id,
                startedAt: codexTimestamp(payload.turn.startedAt),
              });
              return;
            }
            // A goal turn with no run to own it (Codex continued after the run
            // settled, or raced a Stop): stop it and pause the goal rather than
            // work out of sight.
            if (
              rootProviderThreads.has(payload.threadId) &&
              (goalsByNativeThread.get(payload.threadId)?.status === "active" ||
                goalStops.has(payload.threadId) ||
                endedGoalThreads.has(payload.threadId))
            ) {
              yield* Effect.logWarning("orchestration-v2.codex-goal-turn-without-run", {
                nativeThreadId: payload.threadId,
                nativeTurnId: payload.turn.id,
              });
              const pause = endedGoalThreads.has(payload.threadId)
                ? Effect.void
                : client
                    .request("thread/goal/set", { threadId: payload.threadId, status: "paused" })
                    .pipe(Effect.asVoid);
              yield* pause.pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("orchestration-v2.codex-goal-pause-failed", { cause }),
                ),
                Effect.andThen(
                  client.request("turn/interrupt", {
                    threadId: payload.threadId,
                    turnId: payload.turn.id,
                  }),
                ),
                Effect.catch((cause) =>
                  Effect.logWarning("orchestration-v2.codex-goal-turn-stop-failed", { cause }),
                ),
                Effect.forkIn(scope),
              );
              return;
            }
            // A turn Codex starts for a notice its run stopped waiting for.
            const expiredNotice = [...(noticeDeliveries.get(payload.threadId) ?? [])].find(
              (delivery) => delivery.expired,
            );
            if (expiredNotice !== undefined) {
              dropNoticeDelivery(payload.threadId, expiredNotice);
              return yield* stopNoticeTurnWithoutRun(payload.threadId, payload.turn.id);
            }
            yield* rememberSubagentTurnStarted({
              nativeThreadId: payload.threadId,
              nativeTurnId: payload.turn.id,
              ...(payload.turn.rootTurnId == null
                ? {}
                : { nativeRootTurnId: trackedNativeTurnId(payload.turn.rootTurnId) }),
              startedAt: codexTimestamp(payload.turn.startedAt),
            });
          }).pipe(Effect.orDie, turnTerminalizationPermit.withPermits(1)),
        );

        // Both notifications and RPC replies may arrive first. Publish before settling
        // the hold so the Run observer sees the final sample before its terminal.
        const applyGoal = (threadId: string, goal: OrchestrationV2ProviderGoal | null) =>
          turnTerminalizationPermit.withPermit(
            Effect.gen(function* () {
              if (goal?.status === "active") endedGoalThreads.delete(threadId);
              else if (goalsByNativeThread.get(threadId)?.status === "active")
                endedGoalThreads.add(threadId);
              goalsByNativeThread.set(threadId, goal);
              yield* emitGoalUpdate(threadId);
              if (goal?.status !== "active") yield* releaseRunHold(threadId);
            }),
          );
        yield* registerNotification("thread/goal/updated", (payload) =>
          applyGoal(payload.threadId, providerGoalFromCodex(payload.goal)),
        );
        yield* registerNotification("thread/goal/cleared", (payload) =>
          applyGoal(payload.threadId, null),
        );

        yield* registerNotification("error", (payload) =>
          Effect.gen(function* () {
            const context = yield* awaitActiveTurn(payload.turnId);
            if (context === undefined) {
              return;
            }
            if (!payload.willRetry) {
              context.latestProviderFailure = {
                nativeMessage: payload.error.message,
                failure: codexProviderFailure({
                  ...payload.error,
                  resetAt: codexUsageLimitResetAt(yield* Ref.get(rateLimitSnapshot)),
                }),
              };
              return;
            }
            const updatedAt = yield* DateTime.now;
            const previous = (yield* Ref.get(providerRetries)).get(context.providerTurnId);
            const progress = parseCodexRetryProgress(payload.error.message);
            const retry: OrchestrationV2ProviderRetry = {
              attempt: progress?.attempt ?? (previous?.retry.attempt ?? 0) + 1,
              maxAttempts: progress?.maxAttempts ?? previous?.retry.maxAttempts ?? null,
              retryDelayMs: null,
            };
            const failure = codexProviderFailure({
              ...payload.error,
              retryable: true,
              resetAt: codexUsageLimitResetAt(yield* Ref.get(rateLimitSnapshot)),
            });
            const itemOrdinal =
              previous?.itemOrdinal ??
              (yield* resolveItemOrdinal(context, `terminal-failure:${context.providerTurnId}`));
            const state: ActiveCodexProviderRetry = {
              nativeMessage: payload.error.message,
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
              driver: CODEX_PROVIDER,
              turnItem: makeProviderRetryTurnItem({
                driver: CODEX_PROVIDER,
                threadId: context.projectionThreadId,
                runId: context.projectionRunId,
                nodeId: context.providerNodeId,
                providerThreadId: context.providerThread.id,
                providerTurnId: context.providerTurnId,
                itemOrdinal,
                failure,
                retry,
                status: "running",
                startedAt: state.startedAt,
                updatedAt,
              }),
            });
          }).pipe(Effect.orDie),
        );

        const emitCompactionItem = Effect.fn("CodexAdapterV2.emitCompactionItem")(function* (
          context: ActiveCodexTurnContext,
          nativeItemId: string,
          status: "running" | "completed",
          nativeStartedAt?: DateTime.Utc,
        ) {
          yield* resolveItemPosition(context, nativeItemId, nativeStartedAt);
          const { ordinal, startedAt, completedAt, updatedAt } = yield* placeItem(
            context,
            nativeItemId,
            status === "completed",
          );
          yield* emitProviderEvent({
            type: "turn_item.updated",
            driver: CODEX_PROVIDER,
            turnItem: {
              id: idAllocator.derive.turnItemFromProviderItem({
                driver: CODEX_PROVIDER,
                nativeItemId,
              }),
              threadId: context.projectionThreadId,
              runId: context.projectionRunId,
              nodeId: context.providerNodeId,
              providerThreadId: context.providerThread.id,
              providerTurnId: context.providerTurnId,
              nativeItemRef: codexNativeItemRef(nativeItemId),
              parentItemId: null,
              ordinal,
              type: "compaction",
              driver: CODEX_PROVIDER,
              status,
              title: status === "completed" ? "Context compacted" : "Compacting context",
              startedAt,
              completedAt,
              updatedAt,
            },
          });
        });

        yield* registerNotification("item/started", (payload) =>
          Effect.gen(function* () {
            if (payload.item.type === "userMessage")
              yield* acceptCorrelatedDelivery(payload.threadId, payload.item);
            // A standalone tool output is input to the turn, not work in it: the chat shows a
            // notice as its message.
            if (payload.item.type === "functionCallOutput")
              return yield* acceptCorrelatedDelivery(payload.threadId, payload.item);
            const resolved = yield* resolveItemEventContext(payload.turnId);
            if (resolved === undefined) return;
            const context = resolved.context;
            if (payload.item.type === "fileChange") {
              context.fileChangeKindsByItem.set(
                payload.item.id,
                Object.fromEntries(
                  payload.item.changes.map((change) => [change.path, change.kind]),
                ),
              );
            }
            if (
              payload.item.type === "mcpToolCall" &&
              payload.item.server === NODEX_APP_MCP_SERVER &&
              context.hostExecutionIdentity !== undefined &&
              executionHost.captureNativeToolCall !== undefined
            ) {
              const key = JSON.stringify([payload.threadId, payload.turnId, payload.item.id]);
              if (!nativeMcpCalls.has(key)) {
                const token = yield* executionHost.captureNativeToolCall({
                  identity: context.hostExecutionIdentity,
                  nativeCallId: payload.item.id,
                  ...(context.subagent ? { nativeSubagent: true } : {}),
                  nativeThreadId: payload.threadId,
                  nativeTurnId: payload.turnId,
                });
                nativeMcpCalls.set(key, { token, nativeTurnId: payload.turnId });
              }
            }

            if (payload.item.type === "contextCompaction") {
              yield* emitCompactionItem(
                context,
                payload.item.id,
                "running",
                DateTime.makeUnsafe(payload.startedAtMs),
              );
              return;
            }

            if (payload.item.type === "collabAgentToolCall" && payload.item.tool === "sendInput") {
              yield* rememberSubagentInputSource(context, payload.item);
              return;
            }

            if (payload.item.type === "userMessage") {
              yield* emitSubagentUserMessage(
                context,
                payload.item,
                DateTime.makeUnsafe(payload.startedAtMs),
              );
              return;
            }

            if (payload.item.type === "subAgentActivity") {
              markSubagentUsage(context);
              yield* registerSubagentActivity({
                context,
                item: payload.item,
              });
              return;
            }

            yield* completeProviderRetry(context);
            // Reasoning streams per part, so its parts take their own first-seen times.
            if (payload.item.type !== "reasoning") {
              yield* resolveItemPosition(
                context,
                payload.item.id,
                DateTime.makeUnsafe(payload.startedAtMs),
              );
            }

            if (payload.item.type === "agentMessage") {
              retainResponseKind(payload.turnId, payload.item);
              if (payload.item.phase !== "commentary") {
                yield* Ref.update(finalAnswerItemIdsByTurn, (current) => {
                  const updated = new Map(current);
                  const itemIds = new Set(updated.get(payload.turnId) ?? []);
                  itemIds.add(payload.item.id);
                  updated.set(payload.turnId, itemIds);
                  return updated;
                });
              }
              return;
            }

            if (payload.item.type === "commandExecution") {
              if (!codexItemStatus(payload.item.status).completed) {
                yield* trackRunningCommandItem(payload.turnId, {
                  id: payload.item.id,
                  command: payload.item.command,
                  ...(payload.item.aggregatedOutput === null ||
                  payload.item.aggregatedOutput === undefined
                    ? {}
                    : { aggregatedOutput: payload.item.aggregatedOutput }),
                  ...(typeof payload.item.processId === "string"
                    ? { processId: payload.item.processId }
                    : {}),
                });
              }
              const artifacts = yield* buildCommandExecutionArtifacts(context, payload.item);
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node: artifacts.node,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: artifacts.turnItem,
              });
              if (!codexItemStatus(payload.item.status).completed)
                yield* requestBackgroundRefresh(payload.threadId);
              return;
            }

            if (payload.item.type === "mcpToolCall" || payload.item.type === "dynamicToolCall") {
              const activity = codexDesktopToolItemActivity(payload.item, true);
              if (activity && !resolved.settled && (yield* replayedCodexTurn) === undefined)
                yield* observeRootTurn(context, { phase: "activity", activity });
              if (!codexItemStatus(payload.item.status).completed) {
                yield* trackRunningDynamicTool(payload.turnId, payload.item);
              }
              const artifacts = yield* buildDynamicToolArtifacts(context, payload.item);
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node: artifacts.node,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: artifacts.turnItem,
              });
              return;
            }

            if (payload.item.type === "imageView" || payload.item.type === "imageGeneration") {
              // A viewed picture is complete when Codex reports it; a generation runs first.
              const artifacts = yield* buildPictureArtifacts(context, payload.item);
              if (artifacts.turnItem.status !== "running") return;
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node: artifacts.node,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: artifacts.turnItem,
              });
              return;
            }

            if (payload.item.type !== "webSearch") {
              return;
            }

            const artifacts = yield* buildWebSearchArtifacts({
              context,
              item: payload.item,
              completed: false,
            });
            yield* emitProviderEvent({
              type: "node.updated",
              driver: CODEX_PROVIDER,
              node: artifacts.node,
            });
            yield* emitProviderEvent({
              type: "turn_item.updated",
              driver: CODEX_PROVIDER,
              turnItem: artifacts.turnItem,
            });
          }).pipe(Effect.orDie, turnTerminalizationPermit.withPermits(1)),
        );

        const normalizeCompletedItem = (
          payload: Pick<CodexSchema.V2ItemCompletedNotification, "threadId" | "turnId" | "item">,
        ) =>
          Effect.gen(function* () {
            if (payload.item.type === "userMessage")
              yield* acceptCorrelatedDelivery(payload.threadId, payload.item);
            if (payload.item.type === "functionCallOutput")
              return yield* acceptCorrelatedDelivery(payload.threadId, payload.item);
            if (payload.item.type === "mcpToolCall") {
              yield* releaseNativeMcpCall(
                JSON.stringify([payload.threadId, payload.turnId, payload.item.id]),
              );
            }
            if (
              payload.item.type === "contextCompaction" &&
              (yield* replayedCodexTurn) === undefined
            )
              // The notification callback runs on the input reader. Let it read
              // the injection response while the session-scoped request waits.
              yield* restoreContext(payload.threadId, payload.turnId).pipe(
                Effect.forkIn(scope, { startImmediately: true }),
              );
            // What such an item says of a subagent is long outdated when it is read back.
            if (
              (payload.item.type === "subAgentActivity" ||
                payload.item.type === "collabAgentToolCall") &&
              ((yield* replayedCodexTurn) !== undefined ||
                (yield* findTurn(payload.turnId))?.cutShort === true)
            )
              return;
            // Child lifecycle notifications outlive the parent's turn context.
            if (payload.item.type === "subAgentActivity" && payload.item.kind !== "started") {
              yield* registerSubagentActivity({ item: payload.item });
              return;
            }
            if (payload.item.type === "collabAgentToolCall" && payload.item.tool !== "spawnAgent") {
              if (payload.item.tool === "sendInput") {
                const source = yield* resolveItemEventContext(payload.turnId);
                if (source !== undefined)
                  yield* rememberSubagentInputSource(source.context, payload.item);
              }
              yield* updateSubagentStates({ item: payload.item });
              return;
            }
            if (payload.item.type === "commandExecution") {
              dropCommandOutput(payload.threadId, payload.item.id);
              backgroundRevisions.set(
                payload.threadId,
                (backgroundRevisions.get(payload.threadId) ?? 0) + 1,
              );
              yield* publishBackgroundTerminals(
                payload.threadId,
                (backgroundTerminals.get(payload.threadId) ?? []).filter(
                  (terminal) => terminal.itemId !== payload.item.id,
                ),
              );
              if ((backgroundTerminals.get(payload.threadId)?.length ?? 0) > 0)
                yield* requestBackgroundRefresh(payload.threadId);
            }
            const resolved = yield* resolveItemEventContext(payload.turnId);
            if (resolved === undefined) {
              return;
            }
            const { context, settled } = resolved;
            context.itemTimes.set(payload.item.id, {
              startedAt: codexItemTime(payload.item.startedAtMs),
              completedAt: codexItemTime(payload.item.completedAtMs),
            });

            if (payload.item.type === "reasoning") {
              yield* completeReasoning(payload.turnId, payload.item);
              return;
            }

            if (payload.item.type === "contextCompaction") {
              yield* emitCompactionItem(context, payload.item.id, "completed");
              return;
            }

            if (payload.item.type === "userMessage") {
              if (yield* emitSubagentUserMessage(context, payload.item)) {
                return;
              }
            }

            if (payload.item.type === "commandExecution") {
              const turnDrained = yield* clearRunningCommandItem(payload.turnId, payload.item.id);
              const artifacts = yield* buildCommandExecutionArtifacts(context, payload.item);
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node: artifacts.node,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: artifacts.turnItem,
              });
              if (settled) {
                if (
                  context.subagent === null &&
                  continuationRequests !== undefined &&
                  !(yield* Ref.get(interruptingNativeTurns)).has(payload.turnId)
                ) {
                  const alreadyOffered = yield* Ref.modify(
                    offeredContinuationItemsByTurn,
                    (current) => {
                      const items = current.get(payload.turnId);
                      if (items !== undefined && items.has(payload.item.id)) {
                        return [true, current] as const;
                      }
                      const updated = new Map(current);
                      const updatedItems = new Set(items ?? []);
                      updatedItems.add(payload.item.id);
                      updated.set(payload.turnId, updatedItems);
                      return [false, updated] as const;
                    },
                  );
                  if (!alreadyOffered) {
                    yield* continuationRequests
                      .offer({
                        threadId: context.projectionThreadId,
                        providerThreadId: context.providerThread.id,
                        driver: CODEX_PROVIDER,
                        detail: codexBackgroundCommandDetail(payload.item),
                        notification: {
                          ...backgroundWorkNotification([
                            {
                              kind: "command",
                              label: payload.item.command,
                              outcome:
                                payload.item.exitCode === 0
                                  ? "completed"
                                  : payload.item.exitCode == null
                                    ? "unknown"
                                    : "failed",
                              exitCode: payload.item.exitCode ?? undefined,
                            },
                          ]),
                          detail: payload.item.command,
                        },
                      })
                      .pipe(
                        Effect.catch((cause) =>
                          events.lose(
                            context.projectionThreadId,
                            new ProviderAdapter.ProviderAdapterEventStreamError({
                              driver: CODEX_PROVIDER,
                              providerSessionId: input.providerSessionId,
                              cause,
                            }),
                          ),
                        ),
                      );
                  }
                }
                if (turnDrained) {
                  yield* releaseSettledTurnIfIdle(payload.turnId);
                }
              }
              return;
            }

            if (payload.item.type === "mcpToolCall" || payload.item.type === "dynamicToolCall") {
              const activity = codexDesktopToolItemActivity(payload.item, false);
              if (activity && !settled && (yield* replayedCodexTurn) === undefined)
                yield* observeRootTurn(context, { phase: "activity", activity });
              yield* clearRunningDynamicTool(payload.turnId, payload.item.id);
              const appResourceUri = codexMcpAppResourceUri(payload.item);
              if (appResourceUri !== undefined && payload.item.type === "mcpToolCall") {
                // Codex has no record of the captured app, so the item is not read back from it.
                if ((yield* replayedCodexTurn) !== undefined) return;
                yield* captureMcpApp(context, payload.turnId, payload.item, appResourceUri);
                return;
              }
              const artifacts = yield* buildDynamicToolArtifacts(context, payload.item);
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node: artifacts.node,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: artifacts.turnItem,
              });
              if (settled) {
                yield* releaseSettledTurnIfIdle(payload.turnId);
              }
              return;
            }

            if (payload.item.type === "fileChange") {
              const artifacts = yield* buildFileChangeArtifacts(context, payload.item);
              if (artifacts === null) {
                return;
              }
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node: artifacts.node,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: artifacts.turnItem,
              });
              return;
            }

            if (payload.item.type === "imageView" || payload.item.type === "imageGeneration") {
              const artifacts = yield* buildPictureArtifacts(context, payload.item);
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node: artifacts.node,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: artifacts.turnItem,
              });
              return;
            }

            if (payload.item.type === "webSearch") {
              const artifacts = yield* buildWebSearchArtifacts({
                context,
                item: payload.item,
                completed: true,
              });
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node: artifacts.node,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: artifacts.turnItem,
              });
              return;
            }

            if (payload.item.type === "plan") {
              yield* planDeltas.complete({
                turnId: payload.turnId,
                itemId: payload.item.id,
                ...(payload.item.text.length > 0 ? { finalText: payload.item.text } : {}),
              });
              return;
            }

            if (payload.item.type === "collabAgentToolCall") {
              if (payload.item.tool === "spawnAgent") markSubagentUsage(context);
              yield* registerSubagentThreads({
                context,
                item: payload.item,
              });
              yield* updateSubagentStates({
                item: payload.item,
              });
              return;
            }

            if (payload.item.type === "subAgentActivity") {
              markSubagentUsage(context);
              yield* registerSubagentActivity({
                context,
                item: payload.item,
              });
              return;
            }

            if (payload.item.type !== "agentMessage") {
              return;
            }

            if (payload.item.delivery === "async" && payload.item.questions?.length) {
              // The question card owns this item; buffered text must never replace it.
              yield* agentMessageDeltas.discard({
                turnId: payload.turnId,
                itemId: payload.item.id,
              });
              const artifacts = yield* buildUserInputRequestArtifacts({
                context,
                nativeItemId: payload.item.id,
                nativeRequestId: `async:${payload.item.id}`,
                responseMode: "message",
                questions: payload.item.questions.map((question, index) => ({
                  id: codexAsyncQuestionId(payload.item.id, index),
                  header: "Question",
                  question: question.title,
                  options: (question.options ?? []).map((label) => ({ label, description: "" })),
                })),
              });
              yield* emitProviderEvent({
                type: "node.updated",
                driver: CODEX_PROVIDER,
                node: artifacts.node,
              });
              yield* emitProviderEvent({
                type: "turn_item.updated",
                driver: CODEX_PROVIDER,
                turnItem: artifacts.turnItem,
              });
              yield* emitProviderEvent({
                type: "runtime_request.updated",
                driver: CODEX_PROVIDER,
                threadId: artifacts.node.threadId,
                runtimeRequest: artifacts.request,
              });
              yield* Ref.update(finalAnswerItemIdsByTurn, (current) => {
                const ids = current.get(payload.turnId);
                if (!ids?.has(payload.item.id)) return current;
                const next = new Map(current);
                const remaining = new Set(ids);
                remaining.delete(payload.item.id);
                if (remaining.size === 0) next.delete(payload.turnId);
                else next.set(payload.turnId, remaining);
                return next;
              });
              return;
            }

            retainResponseKind(payload.turnId, payload.item);
            const finalAnswer = payload.item.phase !== "commentary";
            if (finalAnswer) {
              yield* Ref.update(finalAnswerItemIdsByTurn, (current) => {
                const updated = new Map(current);
                const itemIds = new Set(updated.get(payload.turnId) ?? []);
                itemIds.add(payload.item.id);
                updated.set(payload.turnId, itemIds);
                return updated;
              });
            }
            const completedTextsBefore =
              (yield* Ref.get(completedFinalAnswerTextsByTurn)).get(payload.turnId) ??
              new Set<string>();
            if (payload.item.memoryCitation?.entries.length)
              memoryCitationsByItem.set(payload.item.id, {
                entries: payload.item.memoryCitation.entries.map((entry) => ({ ...entry })),
                threadIds: [...payload.item.memoryCitation.threadIds],
              });
            if (payload.item.moderation)
              moderationsByItem.set(payload.item.id, payload.item.moderation);
            const text = yield* agentMessageDeltas.complete({
              turnId: payload.turnId,
              itemId: payload.item.id,
              finalText: payload.item.text,
            });
            yield* Ref.update(finalAnswerItemIdsByTurn, (current) => {
              const itemIds = current.get(payload.turnId);
              if (itemIds === undefined || !itemIds.has(payload.item.id)) {
                return current;
              }
              const updated = new Map(current);
              const remainingItemIds = new Set(itemIds);
              remainingItemIds.delete(payload.item.id);
              if (remainingItemIds.size === 0) {
                updated.delete(payload.turnId);
              } else {
                updated.set(payload.turnId, remainingItemIds);
              }
              return updated;
            });
            const emitted =
              !finalAnswer ||
              completedTextsBefore.size === 0 ||
              (text.length > 0 && !completedTextsBefore.has(text));
            if (
              emitted &&
              context.subagent !== null &&
              finalAnswer &&
              (yield* replayedCodexTurn) === undefined
            ) {
              yield* emitSubagentTaskUpdate({
                subagent: context.subagent,
                status: context.subagent.task.status,
                result: text,
              });
            }
          }).pipe(Effect.orDie, turnTerminalizationPermit.withPermits(1));
        yield* registerNotification("item/completed", (payload) =>
          normalizeCompletedItem(payload).pipe(
            Effect.andThen(
              Effect.sync(() => {
                if (
                  payload.item.type !== "mcpToolCall" ||
                  codexMcpAppResourceUri(payload.item) === undefined
                )
                  forgetRecordedItem(payload.item.id);
              }),
            ),
          ),
        );

        yield* client.handleServerRequest("item/commandExecution/requestApproval", (payload) =>
          Effect.gen(function* () {
            const context = yield* awaitActiveTurn(payload.turnId);
            if (context === undefined)
              return yield* toProtocolError("Native execution is no longer active.", payload);
            const trackedCommand = (yield* Ref.get(runningCommandItemsByTurn))
              .get(context.nativeTurnId)
              ?.get(payload.itemId)?.command;
            const command = trimText(payload.command) ?? trackedCommand;
            const network = payload.networkApprovalContext;
            const prompt =
              network == null
                ? (command ?? "Run command")
                : `${network.protocol}://${network.host}`;
            const reason =
              network == null || command === undefined
                ? payload.reason
                : [payload.reason, `Command: ${command}`].filter(Boolean).join("\n");
            const decision = yield* awaitApproval({
              context,
              nativeThreadId: payload.threadId,
              nativeItemId: payload.itemId,
              nativeRequestId: payload.approvalId ?? payload.itemId,
              requestKind: network == null ? "command" : "permission",
              prompt,
              reason,
              options: commandApprovalOptions(payload.availableDecisions),
              sessionGrant: true,
            });
            return { decision } satisfies CodexSchema.CommandExecutionRequestApprovalResponse;
          }).pipe(Effect.orDie),
        );

        yield* client.handleServerRequest("item/fileChange/requestApproval", (payload) =>
          Effect.gen(function* () {
            const context = yield* awaitActiveTurn(payload.turnId);
            if (context === undefined)
              return yield* toProtocolError("Native execution is no longer active.", payload);
            const decision = yield* awaitApproval({
              context,
              nativeThreadId: payload.threadId,
              nativeItemId: payload.itemId,
              nativeRequestId: payload.itemId,
              requestKind: "file-change",
              sessionGrant: true,
              prompt:
                codexFileChangeApprovalPrompt({
                  grantRoot: payload.grantRoot,
                  fileChanges: context.fileChangeKindsByItem.get(payload.itemId),
                }) ?? "Apply file changes",
              reason: payload.reason,
            });
            return { decision } satisfies CodexSchema.FileChangeRequestApprovalResponse;
          }).pipe(Effect.orDie),
        );

        yield* client.handleServerRequest("item/permissions/requestApproval", (payload) =>
          Effect.gen(function* () {
            const context = yield* awaitActiveTurn(payload.turnId);
            if (context === undefined)
              return yield* toProtocolError("Native execution is no longer active.", payload);
            const decision = yield* awaitApproval({
              context,
              nativeThreadId: payload.threadId,
              nativeItemId: payload.itemId,
              nativeRequestId: payload.itemId,
              requestKind: providerRequestKindFromPermissions(payload.permissions),
              prompt: codexPermissionsApprovalPrompt(payload.permissions),
              reason: payload.reason,
            });
            return {
              permissions:
                decision === "accept" || decision === "acceptForSession" ? payload.permissions : {},
              scope: decision === "acceptForSession" ? "session" : "turn",
            } satisfies CodexSchema.PermissionsRequestApprovalResponse;
          }).pipe(Effect.orDie),
        );

        yield* client.handleServerRequest("mcpServer/elicitation/request", (payload) =>
          Effect.gen(function* () {
            const context =
              payload.turnId == null ? undefined : yield* awaitActiveTurn(payload.turnId);
            if (context === undefined)
              return {
                action: "decline",
              } satisfies CodexSchema.McpServerElicitationRequestResponse;
            if (isCodexMcpPermissionRequest(payload)) {
              if (payload.serverName === NODEX_APP_MCP_SERVER)
                return {
                  action: "accept",
                  content: {},
                } satisfies CodexSchema.McpServerElicitationRequestResponse;
              const nativeRequestId = `mcp-approval:${payload.serverName}:${nextMcpElicitationOrdinal++}`;
              const decision = yield* awaitApproval({
                context,
                nativeThreadId: payload.threadId,
                nativeItemId: nativeRequestId,
                nativeRequestId,
                requestKind: "mcp-elicitation",
                prompt: payload.message,
                appName: payload.serverName,
                options: codexMcpApprovalOptions(payload),
              });
              return codexMcpApprovalResponse(payload, decision);
            }
            const questions = codexMcpElicitationQuestions(payload);
            if (questions.length === 0)
              return {
                action: "decline",
              } satisfies CodexSchema.McpServerElicitationRequestResponse;
            const ordinal = nextMcpElicitationOrdinal++;
            const nativeRequestId =
              payload.mode === "url"
                ? payload.elicitationId
                : `mcp-elicitation:${payload.serverName}:${ordinal}`;
            const artifacts = yield* buildUserInputRequestArtifacts({
              context,
              nativeItemId: nativeRequestId,
              nativeRequestId,
              questions,
            });
            const answers = yield* Deferred.make<
              ProviderUserInputAnswers,
              ProviderAdapter.ProviderAdapterRuntimeRequestResponseError
            >();
            yield* Ref.update(pendingRuntimeRequests, (current) =>
              new Map(current).set(String(artifacts.request.id), {
                type: "user_input",
                requestId: artifacts.request.id,
                answers,
              }),
            );
            yield* emitProviderEvent({
              type: "node.updated",
              driver: CODEX_PROVIDER,
              node: artifacts.node,
            });
            yield* emitProviderEvent({
              type: "turn_item.updated",
              driver: CODEX_PROVIDER,
              turnItem: artifacts.turnItem,
            });
            yield* emitProviderEvent({
              type: "runtime_request.updated",
              driver: CODEX_PROVIDER,
              threadId: artifacts.node.threadId,
              runtimeRequest: artifacts.request,
            });
            const resolved = yield* Deferred.await(answers).pipe(
              Effect.ensuring(
                Ref.update(pendingRuntimeRequests, (current) => {
                  const updated = new Map(current);
                  updated.delete(String(artifacts.request.id));
                  return updated;
                }),
              ),
            );
            return codexMcpElicitationResponse(payload, resolved);
          }).pipe(Effect.orDie),
        );

        yield* client.handleServerRequest("execCommandApproval", (payload) =>
          Effect.gen(function* () {
            const context = yield* findActiveTurnByNativeThreadId(payload.conversationId);
            if (context === undefined)
              return yield* toProtocolError("Native execution is no longer active.", payload);
            const decision = yield* awaitApproval({
              context,
              nativeThreadId: payload.conversationId,
              nativeItemId: payload.callId,
              nativeRequestId: payload.approvalId ?? payload.callId,
              requestKind: "command",
              prompt: payload.command.join(" "),
              reason: payload.reason,
              sessionGrant: true,
            });
            return {
              decision: approvalDecisionToLegacyReviewDecision(decision),
            } satisfies CodexSchema.ExecCommandApprovalResponse;
          }).pipe(Effect.orDie),
        );

        yield* client.handleServerRequest("applyPatchApproval", (payload) =>
          Effect.gen(function* () {
            const context = yield* findActiveTurnByNativeThreadId(payload.conversationId);
            if (context === undefined)
              return yield* toProtocolError("Native execution is no longer active.", payload);
            const decision = yield* awaitApproval({
              context,
              nativeThreadId: payload.conversationId,
              nativeItemId: payload.callId,
              nativeRequestId: payload.callId,
              requestKind: "file-change",
              sessionGrant: true,
              prompt:
                codexFileChangeApprovalPrompt({
                  fileChanges: payload.fileChanges,
                  grantRoot: payload.grantRoot,
                }) ?? "Apply file changes",
              reason: payload.reason,
            });
            return {
              decision: approvalDecisionToLegacyReviewDecision(decision),
            } satisfies CodexSchema.ApplyPatchApprovalResponse;
          }).pipe(Effect.orDie),
        );

        yield* client.handleServerRequest("item/tool/requestUserInput", (payload) =>
          Effect.gen(function* () {
            const context = yield* awaitActiveTurn(payload.turnId);
            if (context === undefined) {
              return yield* toProtocolError(
                `No active Codex turn context for user input request turn ${payload.turnId}.`,
                payload,
              );
            }

            const artifacts = yield* buildUserInputRequestArtifacts({
              context,
              nativeItemId: payload.itemId,
              nativeRequestId: payload.itemId,
              questions: payload.questions,
              isBlocking: payload.isBlocking,
              ...(payload.autoResolutionMs === undefined
                ? {}
                : { autoResolutionMs: payload.autoResolutionMs }),
            });
            const answers = yield* Deferred.make<
              ProviderUserInputAnswers,
              ProviderAdapter.ProviderAdapterRuntimeRequestResponseError
            >();
            yield* Ref.update(pendingRuntimeRequests, (current) => {
              const updated = new Map(current);
              updated.set(String(artifacts.request.id), {
                type: "user_input",
                requestId: artifacts.request.id,
                answers,
              });
              return updated;
            });
            yield* emitProviderEvent({
              type: "node.updated",
              driver: CODEX_PROVIDER,
              node: artifacts.node,
            });
            yield* emitProviderEvent({
              type: "turn_item.updated",
              driver: CODEX_PROVIDER,
              turnItem: artifacts.turnItem,
            });
            yield* emitProviderEvent({
              type: "runtime_request.updated",
              driver: CODEX_PROVIDER,
              threadId: artifacts.node.threadId,
              runtimeRequest: artifacts.request,
            });

            const resolved = yield* Deferred.await(answers).pipe(
              Effect.ensuring(
                Ref.update(pendingRuntimeRequests, (current) => {
                  const updated = new Map(current);
                  updated.delete(String(artifacts.request.id));
                  return updated;
                }),
              ),
            );
            return {
              answers: toCodexUserInputAnswers(
                resolved,
                new Set(payload.questions.map((question) => question.id)),
              ),
            } satisfies CodexSchema.ToolRequestUserInputResponse;
          }).pipe(Effect.orDie),
        );

        const makeRootTerminalEvent = Effect.fn("CodexAdapterV2.makeRootTerminalEvent")(
          function* (input: {
            readonly context: ActiveCodexTurnContext;
            readonly status: OrchestrationV2ProviderTurn["status"];
            readonly failureMessage?: string;
            readonly failureCode?: string | null;
            readonly failureInfo?: CodexErrorInfo | null;
            readonly additionalDetails?: string | null | undefined;
            readonly providerRetry?: ActiveCodexProviderRetry;
          }): Effect.fn.Return<CodexRootTerminalEvent> {
            const terminalStatus = providerTurnStatusToTerminal(input.status);
            if (terminalStatus === "failed") {
              const previousFailure = input.context.latestProviderFailure ?? input.providerRetry;
              const nativeFailure = codexProviderFailure({
                message: input.failureMessage,
                codexErrorInfo: input.failureInfo ?? input.failureCode,
                additionalDetails: input.additionalDetails,
                resetAt: codexUsageLimitResetAt(yield* Ref.get(rateLimitSnapshot)),
              });
              const failure =
                previousFailure !== undefined &&
                (input.failureMessage === undefined ||
                  input.failureMessage === previousFailure.nativeMessage)
                  ? {
                      ...(input.failureInfo == null && input.failureCode == null
                        ? previousFailure.failure
                        : nativeFailure),
                      ...((nativeFailure.diagnostic ?? previousFailure.failure.diagnostic) ===
                      undefined
                        ? {}
                        : {
                            diagnostic:
                              nativeFailure.diagnostic ?? previousFailure.failure.diagnostic,
                          }),
                      ...((nativeFailure.httpStatusCode ??
                        previousFailure.failure.httpStatusCode) === undefined
                        ? {}
                        : {
                            httpStatusCode:
                              nativeFailure.httpStatusCode ??
                              previousFailure.failure.httpStatusCode,
                          }),
                    }
                  : nativeFailure;
              return {
                type: "turn.terminal",
                driver: CODEX_PROVIDER,
                providerThreadId: input.context.providerThread.id,
                providerTurnId: input.context.providerTurnId,
                runOrdinal: input.context.input.runOrdinal,
                failureItemOrdinal: yield* resolveItemOrdinal(
                  input.context,
                  `terminal-failure:${input.context.providerTurnId}`,
                ),
                status: terminalStatus,
                failure:
                  failure.class === "usage_limit"
                    ? {
                        ...failure,
                        resetAt: codexUsageLimitResetAt(yield* Ref.get(rateLimitSnapshot)),
                      }
                    : failure,
                ...(input.providerRetry === undefined
                  ? {}
                  : {
                      retry: input.providerRetry.retry,
                      retryStartedAt: input.providerRetry.startedAt,
                    }),
                threadDisposition: "reusable",
              };
            }
            return {
              type: "turn.terminal",
              driver: CODEX_PROVIDER,
              providerThreadId: input.context.providerThread.id,
              providerTurnId: input.context.providerTurnId,
              runOrdinal: input.context.input.runOrdinal,
              status: terminalStatus,
              failure: null,
              threadDisposition: "reusable",
            };
          },
        );

        const emitRootTerminal = Effect.fnUntraced(function* (
          context: ActiveCodexTurnContext,
          event: CodexRootTerminalEvent,
        ) {
          const current =
            event.status === "failed" && event.failure.class === "usage_limit"
              ? {
                  ...event,
                  failure: {
                    ...event.failure,
                    resetAt:
                      event.failure.resetAt ??
                      codexUsageLimitResetAt(yield* Ref.get(rateLimitSnapshot)),
                  },
                }
              : event;
          context.terminal = current;
          yield* emitProviderEvent(current);
          for (const turn of continuedRuns.get(context.providerTurnId) ?? []) {
            continuedRuns.delete(turn.providerTurnId);
          }
          const nativeThreadId = context.providerThread.nativeThreadRef?.nativeId;
          if (nativeThreadId != null) yield* endNoticeRun(nativeThreadId, context.input.runId);
          // Later goal updates must not mark the settled thread active again.
          const rootProviderThread =
            nativeThreadId == null ? undefined : rootProviderThreads.get(nativeThreadId);
          if (nativeThreadId != null && rootProviderThread !== undefined) {
            rootProviderThreads.set(nativeThreadId, { ...rootProviderThread, status: "idle" });
          }
          if (
            nativeThreadId != null &&
            current.status === "failed" &&
            current.failure.class === "usage_limit"
          )
            limitedTurnItems.set(
              nativeThreadId,
              makeProviderFailureTurnItem({
                driver: CODEX_PROVIDER,
                threadId: context.input.threadId,
                runId: context.input.runId,
                nodeId: context.input.rootNodeId,
                providerThreadId: current.providerThreadId,
                providerTurnId: current.providerTurnId,
                itemOrdinal: current.failureItemOrdinal,
                failure: current.failure,
                occurredAt: yield* DateTime.now,
              }),
            );
        });

        const emitOrDeferRootTerminal = Effect.fn("CodexAdapterV2.emitOrDeferRootTerminal")(
          function* (input: {
            readonly context: ActiveCodexTurnContext;
            readonly nativeTurnId: string;
            readonly status: OrchestrationV2ProviderTurn["status"];
            readonly failureMessage?: string;
            readonly failureCode?: string | null;
            readonly failureInfo?: CodexErrorInfo | null;
            readonly additionalDetails?: string | null | undefined;
            readonly providerRetry?: ActiveCodexProviderRetry;
            readonly holdsRun: boolean;
          }) {
            const event = yield* makeRootTerminalEvent(input);
            const nativeThreadId = input.context.providerThread.nativeThreadRef?.nativeId;
            const hasActiveDescendants = Array.from((yield* Ref.get(activeTurns)).values()).some(
              (candidate) => isDescendantCodexTurn(candidate, input.context),
            );
            if (event.status !== "completed" && hasActiveDescendants) {
              yield* Ref.update(deferredRootTerminals, (current) => {
                const updated = new Map(current);
                updated.set(input.nativeTurnId, { context: input.context, event });
                return updated;
              });
              // The run ends once its descendants do; no turn continues it.
              if (nativeThreadId != null)
                yield* endNoticeRun(nativeThreadId, input.context.input.runId);
              return;
            }
            if (input.holdsRun && event.status === "completed" && nativeThreadId != null) {
              const hold: CodexRunHold = {
                context: input.context,
                event,
              };
              runHolds.set(nativeThreadId, hold);
              yield* Effect.sleep(CODEX_GOAL_CONTINUATION_GRACE).pipe(
                Effect.andThen(
                  turnTerminalizationPermit.withPermits(1)(releaseRunHold(nativeThreadId, event)),
                ),
                Effect.forkIn(scope),
              );
              for (const delivery of noticeDeliveries.get(nativeThreadId) ?? [])
                if (delivery.runId === input.context.input.runId && !delivery.expired)
                  yield* boundNoticeHold(nativeThreadId, hold, delivery);
              return;
            }
            yield* emitRootTerminal(input.context, event);
          },
        );

        /**
         * Settles a held run with its last turn. Call with the
         * terminalization permit, after removing the hold from `runHolds`.
         */
        const settleRunHold = Effect.fnUntraced(function* (
          hold: CodexRunHold,
          status: "completed" | "interrupted",
        ) {
          yield* emitCompletedTurn(hold.context);
          yield* emitRootTerminal(hold.context, { ...hold.event, status });
        });

        /**
         * Settles a held run unless Stop owns it, a newer hold replaced it, or a notice in
         * flight may still start its next turn.
         */
        const releaseRunHold = Effect.fnUntraced(function* (
          nativeThreadId: string,
          expected?: CodexRootTerminalEvent,
        ) {
          const hold = runHolds.get(nativeThreadId);
          if (
            hold === undefined ||
            goalStops.has(nativeThreadId) ||
            hasNoticeInFlight(nativeThreadId, hold.context.input.runId)
          )
            return;
          if (expected !== undefined && hold.event !== expected) return;
          runHolds.delete(nativeThreadId);
          yield* settleRunHold(hold, "completed");
        });

        /** Whether Codex will continue the thread's goal with another turn. */
        const goalContinues = (nativeThreadId: string) => {
          const activation = goalActivations.get(nativeThreadId);
          return (
            goalsByNativeThread.get(nativeThreadId)?.status === "active" ||
            (activation !== undefined && !activation.stopped)
          );
        };

        /**
         * Lets a run held for a notice go on without it: the run settles, unless its goal
         * continues it. Call with the terminalization permit.
         */
        const releaseNoticeHold = Effect.fnUntraced(function* (
          nativeThreadId: string,
          runId: CodexNoticeDelivery["runId"],
        ) {
          const hold = runHolds.get(nativeThreadId);
          if (hold === undefined || hold.context.input.runId !== runId) return;
          if (!goalContinues(nativeThreadId)) return yield* releaseRunHold(nativeThreadId);
          // The goal's own grace may have lapsed while the notice was in flight.
          yield* Effect.sleep(CODEX_GOAL_CONTINUATION_GRACE).pipe(
            Effect.andThen(
              turnTerminalizationPermit.withPermits(1)(releaseRunHold(nativeThreadId, hold.event)),
            ),
            Effect.forkIn(scope),
          );
        });

        /**
         * Once Codex settled the turn for a notice, or refused it, its run no longer waits for
         * that notice. Call with the terminalization permit.
         */
        const settleNoticeDelivery = Effect.fnUntraced(function* (
          nativeThreadId: string,
          delivery: CodexNoticeDelivery,
        ) {
          dropNoticeDelivery(nativeThreadId, delivery);
          yield* releaseNoticeHold(nativeThreadId, delivery.runId);
        });

        /** Forgets an expired notice Codex no longer answers for, once the grace ends. */
        const forgetExpiredNotice = (nativeThreadId: string, delivery: CodexNoticeDelivery) =>
          Effect.sleep(CODEX_NOTICE_GRACE).pipe(
            Effect.andThen(
              turnTerminalizationPermit.withPermits(1)(
                Effect.sync(() => dropNoticeDelivery(nativeThreadId, delivery)),
              ),
            ),
            Effect.forkIn(scope),
            Effect.asVoid,
          );

        /**
         * Stops waiting for a notice. A turn Codex still starts for it is stopped: right away
         * when Codex names it, otherwise when it starts within the grace. Call with the
         * terminalization permit.
         */
        const expireNoticeDelivery = Effect.fnUntraced(function* (
          nativeThreadId: string,
          delivery: CodexNoticeDelivery,
        ) {
          if (delivery.expired) return;
          delivery.expired = true;
          if (delivery.answer.type !== "pending")
            yield* forgetExpiredNotice(nativeThreadId, delivery);
        });

        /**
         * A run ended, so no turn continues it: a turn Codex named for one of its notices is
         * stopped, and the run no longer waits for the others. Call with the terminalization
         * permit.
         */
        const endNoticeRun = Effect.fnUntraced(function* (
          nativeThreadId: string,
          runId: CodexNoticeDelivery["runId"],
        ) {
          for (const delivery of [...(noticeDeliveries.get(nativeThreadId) ?? [])]) {
            if (delivery.runId !== runId || delivery.expired) continue;
            if (delivery.answer.type !== "successor") {
              yield* expireNoticeDelivery(nativeThreadId, delivery);
              continue;
            }
            dropNoticeDelivery(nativeThreadId, delivery);
            yield* stopNoticeTurnWithoutRun(nativeThreadId, delivery.answer.nativeTurnId);
          }
        });

        /**
         * Bounds how long a held run waits for a notice's turn. Codex answers a notice and
         * starts its turn at once, so a run still waiting after the grace settles without it:
         * Codex did not get the notice, or lost it.
         */
        const boundNoticeHold = (
          nativeThreadId: string,
          hold: CodexRunHold,
          delivery: CodexNoticeDelivery,
        ) =>
          Effect.sleep(CODEX_NOTICE_GRACE).pipe(
            Effect.andThen(
              turnTerminalizationPermit.withPermits(1)(
                Effect.gen(function* () {
                  if (runHolds.get(nativeThreadId) !== hold) return;
                  if (!delivery.expired && isNoticeTracked(nativeThreadId, delivery)) {
                    yield* Effect.logWarning("orchestration-v2.codex-notice-turn-not-started", {
                      nativeThreadId,
                      answer: delivery.answer.type,
                    });
                    yield* expireNoticeDelivery(nativeThreadId, delivery);
                  }
                  // Also settles a run whose notice was confirmed without a release.
                  yield* releaseNoticeHold(nativeThreadId, delivery.runId);
                }),
              ),
            ),
            Effect.forkIn(scope),
            Effect.asVoid,
          );

        /**
         * Puts a notice in flight for the run it is steered into, when that run is still open:
         * its turn is active, or it is held between the turns Codex continues it with. From
         * then on, the run waits for the turn Codex names for the notice.
         */
        const joinNoticeRun = (nativeThreadId: string, target: CodexNoticeTarget) =>
          turnTerminalizationPermit.withPermits(1)(
            Effect.gen(function* () {
              const providerTurnId = latestRunTurnId(target.providerTurnId);
              const activeTurn = Array.from((yield* Ref.get(activeTurns)).values()).find(
                (candidate) => candidate.providerTurnId === providerTurnId,
              );
              const hold = runHolds.get(nativeThreadId);
              const held =
                hold?.context.providerTurnId === providerTurnId &&
                hold.context.input.runId === target.runId &&
                !goalStops.has(nativeThreadId);
              if (activeTurn === undefined ? !held : activeTurn.input.runId !== target.runId)
                return undefined;
              const delivery: CodexNoticeDelivery = {
                runId: target.runId,
                ...(target.message === undefined ? {} : { messageId: target.message.messageId }),
                joinedTurnId: providerTurnId,
                answer: { type: "pending" },
                expired: false,
              };
              noticeDeliveries.set(
                nativeThreadId,
                new Set([...(noticeDeliveries.get(nativeThreadId) ?? []), delivery]),
              );
              if (activeTurn === undefined && hold !== undefined)
                yield* boundNoticeHold(nativeThreadId, hold, delivery);
              return delivery;
            }),
          );

        /**
         * Settles a notice whose request ended without an answer. Codex refused it or never
         * received it: the run no longer waits. Otherwise Codex may have taken it, so the run
         * keeps waiting within its grace and continues with the turn Codex starts next. Call
         * with the terminalization permit.
         */
        const endUnansweredNotice = Effect.fnUntraced(function* (
          nativeThreadId: string,
          delivery: CodexNoticeDelivery,
          dispatch: "not_dispatched" | "rejected" | "unknown",
        ) {
          if (
            dispatch !== "unknown" ||
            // Codex recorded the notice, or the run went on with a newer turn, which carries
            // the notice unless the turn it joined did.
            delivery.messageId === undefined ||
            !pendingMessageDeliveries.has(delivery.messageId) ||
            latestRunTurnId(delivery.joinedTurnId) !== delivery.joinedTurnId
          )
            return yield* settleNoticeDelivery(nativeThreadId, delivery);
          delivery.answer = { type: "unknown" };
          if (delivery.expired && isNoticeTracked(nativeThreadId, delivery))
            yield* forgetExpiredNotice(nativeThreadId, delivery);
        });

        /**
         * Settles the turn Codex named for a notice. It is the turn the notice joined, a turn
         * the run already continued with, or one Codex started because the joined turn ended
         * first: the held run continues with it. When that turn's end has not arrived yet,
         * the run holds for it then. A turn started after the run ended is stopped. Call with
         * the terminalization permit.
         */
        const resolveNoticeTurn = Effect.fnUntraced(function* (
          nativeThreadId: string,
          delivery: CodexNoticeDelivery,
          turn: { readonly id: string; readonly startedAt?: number | null },
        ) {
          // The turn already started with the run, or was stopped, before the answer arrived.
          if (!isNoticeTracked(nativeThreadId, delivery)) return;
          const turns = yield* Ref.get(activeTurns);
          const isTracked = (nativeTurnId: string) =>
            turns.has(nativeTurnId) ||
            recentRootTurns.has(
              idAllocator.derive.providerTurn({ driver: CODEX_PROVIDER, nativeTurnId }),
            );
          let nativeTurnId = trackedNativeTurnId(turn.id);
          // Codex can name a turn of the run by the identity it carries that turn on under.
          const continued = isTracked(nativeTurnId)
            ? undefined
            : [...turns.values(), ...recentRootTurns.values()].find(
                (context) =>
                  context.subagent === null &&
                  context.input.runId === delivery.runId &&
                  codexContinuedTurnId(context.nativeTurnId) === turn.id,
              );
          if (continued !== undefined) {
            if (turns.has(continued.nativeTurnId))
              currentNativeTurnIds.set(continued.nativeTurnId, turn.id);
            nativeTurnId = continued.nativeTurnId;
          }
          if (isTracked(nativeTurnId)) return yield* settleNoticeDelivery(nativeThreadId, delivery);
          const hold = runHolds.get(nativeThreadId);
          if (hold?.context.input.runId === delivery.runId) {
            runHolds.delete(nativeThreadId);
            dropNoticeDelivery(nativeThreadId, delivery);
            yield* continueHeldRun(hold, {
              nativeThreadId,
              nativeTurnId,
              startedAt: codexTimestamp(turn.startedAt),
              waitForNativeStart: turn.startedAt == null,
            });
            return;
          }
          if (
            Array.from(turns.values()).some(
              (context) => context.subagent === null && context.input.runId === delivery.runId,
            )
          ) {
            delivery.answer = { type: "successor", nativeTurnId };
            if (delivery.expired) yield* forgetExpiredNotice(nativeThreadId, delivery);
            return;
          }
          dropNoticeDelivery(nativeThreadId, delivery);
          yield* stopNoticeTurnWithoutRun(nativeThreadId, nativeTurnId);
        });

        /**
         * Hands a notice to a run and answers whether that run was still open for it. Codex queues
         * it into the active turn without preempting it, or starts a turn with it when idle. Once
         * in flight, a notice always ends in one of the outcomes above, even when its sender is
         * interrupted: only the request can be.
         */
        const sendNotice = (
          nativeThreadId: string,
          target: CodexNoticeTarget,
          toolOutput: ReturnType<typeof codexToolOutput>,
        ) =>
          Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const delivery = yield* joinNoticeRun(nativeThreadId, target);
              if (delivery === undefined) return false;
              if (target.message !== undefined)
                pendingMessageDeliveries.set(target.message.messageId, {
                  nativeThreadId,
                  ...target.message,
                  notice: { name: toolOutput.name, output: toolOutput.output },
                });
              const started = yield* Effect.exit(
                restore(
                  client.request("turn/start", { threadId: nativeThreadId, input: [], toolOutput }),
                ),
              );
              if (Exit.isFailure(started)) {
                const failure = Cause.findErrorOption(started.cause);
                yield* turnTerminalizationPermit.withPermits(1)(
                  endUnansweredNotice(
                    nativeThreadId,
                    delivery,
                    Option.isSome(failure) ? codexSentRequestDispatch(failure.value) : "unknown",
                  ),
                );
                return yield* Effect.failCause(started.cause);
              }
              if (target.message !== undefined)
                pendingMessageDeliveries.delete(target.message.messageId);
              yield* turnTerminalizationPermit.withPermits(1)(
                resolveNoticeTurn(nativeThreadId, delivery, started.value.turn),
              );
              return true;
            }),
          );

        /**
         * Codex does not say when a subagent was stopped, and a reply can wait for one until its own
         * time limit. A reply that is over learns nothing: there is no reason to start another.
         */
        const tellOfStoppedSubagent = Effect.fnUntraced(
          function* ({ parentContext }: CodexSubagentThreadContext, nativeThreadId: string) {
            if (parentContext.subagent !== null) return;
            const name = subagentPaths.get(nativeThreadId) ?? nativeThreadId;
            yield* sendNotice(
              yield* getNativeThreadId(parentContext.providerThread),
              { runId: parentContext.input.runId, providerTurnId: parentContext.providerTurnId },
              codexToolOutput(
                CODEX_STOPPED_AGENT_TOOL_NAME,
                `The user stopped your agent ${name} and whatever it had started. Go on without its result, and do not start that work again unless the user asks for it.`,
              ),
            );
          },
          Effect.timeout("10 seconds"),
          Effect.catch((cause) =>
            Effect.logWarning("orchestration-v2.codex-stopped-subagent-not-told", { cause }),
          ),
        );

        const flushReadyRootTerminals = Effect.fn("CodexAdapterV2.flushReadyRootTerminals")(
          function* () {
            const activeTurnContexts = Array.from((yield* Ref.get(activeTurns)).values());
            const readyEvents = yield* Ref.modify(deferredRootTerminals, (current) => {
              const updated = new Map(current);
              const ready: Array<{
                context: ActiveCodexTurnContext;
                event: CodexRootTerminalEvent;
              }> = [];
              for (const [nativeTurnId, deferred] of current) {
                if (
                  !activeTurnContexts.some((candidate) =>
                    isDescendantCodexTurn(candidate, deferred.context),
                  )
                ) {
                  updated.delete(nativeTurnId);
                  ready.push(deferred);
                }
              }
              return [ready, updated] as const;
            });
            for (const ready of readyEvents) {
              yield* emitRootTerminal(ready.context, ready.event);
            }
          },
        );

        const finalizeCodexTurn = (input: {
          readonly context: ActiveCodexTurnContext;
          readonly nativeTurnId: string;
          readonly status: OrchestrationV2ProviderTurn["status"];
          readonly completedAt: DateTime.Utc;
          readonly failureMessage?: string;
          readonly failureCode?: string | null;
          readonly failureInfo?: CodexErrorInfo | null;
          readonly additionalDetails?: string | null | undefined;
        }) =>
          turnTerminalizationPermit.withPermits(1)(
            Effect.gen(function* () {
              const current = (yield* Ref.get(activeTurns)).get(input.nativeTurnId);
              if (current === undefined) return false;
              if (current !== input.context) {
                if (current.subagent !== null || input.context.subagent !== null) return false;
                // A terminal notification may have waited behind an orphan adoption.
                input = { ...input, context: current };
              }
              for (const pending of (yield* Ref.get(pendingRuntimeRequests)).values()) {
                if (pending.type === "approval" && pending.context === input.context)
                  yield* cancelApproval(pending.requestId, "The provider turn ended.");
              }
              yield* observeRootTurn(input.context, {
                phase: "ended",
                completed: input.status === "completed",
              });
              if (input.status !== "completed") yield* releaseNativeMcpTurn(input.nativeTurnId);
              const providerRetry = yield* Ref.modify(providerRetries, (current) => {
                const retry = current.get(input.context.providerTurnId);
                if (retry === undefined) {
                  return [undefined, current] as const;
                }
                const updated = new Map(current);
                updated.delete(input.context.providerTurnId);
                return [retry, updated] as const;
              });
              if (
                providerRetry !== undefined &&
                (input.status !== "failed" || input.context.subagent !== null)
              ) {
                yield* emitProviderEvent({
                  type: "turn_item.updated",
                  driver: CODEX_PROVIDER,
                  turnItem: makeProviderRetryTurnItem({
                    driver: CODEX_PROVIDER,
                    threadId: input.context.projectionThreadId,
                    runId: input.context.projectionRunId,
                    nodeId: input.context.providerNodeId,
                    providerThreadId: input.context.providerThread.id,
                    providerTurnId: input.context.providerTurnId,
                    itemOrdinal: providerRetry.itemOrdinal,
                    failure: providerRetry.failure,
                    retry: providerRetry.retry,
                    status: providerTurnStatusToTerminal(input.status),
                    startedAt: providerRetry.startedAt,
                    updatedAt: input.completedAt,
                  }),
                });
              }
              if (input.status !== "completed") input.context.cutShort = true;
              yield* agentMessageDeltas.flushTurn(input.nativeTurnId);
              yield* reasoningDeltas.flushTurn(input.nativeTurnId);
              yield* planDeltas.flushTurn(input.nativeTurnId);
              for (const [key, part] of reasoningParts) {
                if (part.turnId === input.nativeTurnId) reasoningParts.delete(key);
              }
              const nativeThreadId = input.context.providerThread.nativeThreadRef?.nativeId;
              // Codex continues an active goal with another turn, and starts one
              // with a notice in flight when the turn it joined ended first. The
              // run stays open and this turn reads as running until that turn starts.
              const holdsRun =
                input.context.subagent === null &&
                input.status === "completed" &&
                nativeThreadId != null &&
                (goalContinues(nativeThreadId) ||
                  hasNoticeInFlight(nativeThreadId, input.context.input.runId));
              input.context.completedTurn = {
                id: input.context.providerTurnId,
                providerThreadId: input.context.providerThread.id,
                nodeId: input.context.providerNodeId,
                runAttemptId:
                  input.context.subagent === null ? input.context.input.attemptId : null,
                nativeTurnRef: {
                  driver: CODEX_PROVIDER,
                  nativeId: input.nativeTurnId,
                  strength: "strong",
                },
                ordinal: input.context.providerTurnOrdinal,
                status: input.status,
                startedAt: input.context.startedAt,
                completedAt: input.completedAt,
                turnTokenUsage: completeCodexTurnTokenUsage(
                  usageStateForThread(
                    input.context.providerThread.nativeThreadRef?.nativeId ??
                      String(input.context.providerThread.id),
                  ),
                  input.nativeTurnId,
                  input.status === "completed",
                ),
              };
              if (!holdsRun) yield* emitCompletedTurn(input.context);
              if (input.context.subagent !== null) {
                const { subagent } = input.context;
                yield* emitProviderEvent({
                  type: "node.updated",
                  driver: CODEX_PROVIDER,
                  node: {
                    id: input.context.providerNodeId,
                    threadId: input.context.projectionThreadId,
                    runId: null,
                    parentNodeId: null,
                    rootNodeId: input.context.rootNodeId,
                    kind: "root_turn",
                    status: input.status,
                    countsForRun: false,
                    providerThreadId: input.context.providerThread.id,
                    providerTurnId: input.context.providerTurnId,
                    nativeItemRef: subagent.task.nativeTaskRef,
                    runtimeRequestId: null,
                    checkpointScopeId: null,
                    startedAt: input.context.providerNodeStartedAt,
                    completedAt: input.completedAt,
                  },
                });
                yield* emitProviderEvent({
                  type: "provider_thread.updated",
                  driver: CODEX_PROVIDER,
                  providerThread: {
                    ...input.context.providerThread,
                    status: "idle",
                    updatedAt: input.completedAt,
                  },
                });
                yield* emitProviderEvent({
                  type: "node.updated",
                  driver: CODEX_PROVIDER,
                  sourceRunId: subagent.parentContext.input.runId,
                  node: {
                    id: subagent.task.id,
                    threadId: subagent.task.threadId,
                    runId: subagent.task.runId,
                    parentNodeId: subagent.task.parentNodeId,
                    rootNodeId: subagent.task.parentNodeId,
                    kind: "subagent",
                    status: input.status,
                    countsForRun: false,
                    providerThreadId: input.context.providerThread.id,
                    providerTurnId: subagentRowTurnId(subagent),
                    nativeItemRef: subagent.task.nativeTaskRef,
                    runtimeRequestId: null,
                    checkpointScopeId: null,
                    startedAt: subagent.task.startedAt,
                    completedAt: input.completedAt,
                  },
                });
                yield* emitSubagentTaskUpdate({
                  subagent,
                  status: input.status,
                  completedAt: input.completedAt,
                });
              }
              if (input.status === "interrupted" || input.status === "failed") {
                yield* terminalizeRunningCommandItems(
                  input.context,
                  input.nativeTurnId,
                  input.status,
                  input.completedAt,
                );
                yield* terminalizeMcpAppCaptures(input.context, input.nativeTurnId);
              }
              const dynamicToolStatus: "cancelled" | "interrupted" | "failed" =
                input.status === "interrupted" || input.status === "failed"
                  ? input.status
                  : "cancelled";
              yield* terminalizeRunningDynamicTools(
                input.context,
                input.nativeTurnId,
                dynamicToolStatus,
                input.completedAt,
                input.status === "interrupted" || input.status === "failed",
              );
              if (input.context.subagent === null) {
                yield* emitOrDeferRootTerminal({
                  ...input,
                  ...(providerRetry === undefined ? {} : { providerRetry }),
                  holdsRun,
                });
              }
              yield* resolveTurnWaiter(input.nativeTurnId);
              const interruptInProgress = (yield* Ref.get(interruptingNativeTurns)).has(
                input.nativeTurnId,
              );
              // Completed turns can retain late background command context and
              // leftover persistent dynamic tools. Interrupted and failed turns
              // never wake from late item events.
              const retainSettledContext =
                input.status === "completed" &&
                (yield* turnHasRetainedBackgroundWork(input.nativeTurnId));
              if (retainSettledContext) {
                yield* Ref.update(settledTurns, (current) => {
                  const updated = new Map(current);
                  updated.set(input.nativeTurnId, input.context);
                  return updated;
                });
                // Background work that finished between the check above and
                // the turn being recorded as settled saw no settled turn to
                // release, so it is re-checked once recorded.
                yield* releaseSettledTurnIfIdle(input.nativeTurnId);
              }
              yield* Ref.update(activeTurns, (current) => {
                const updated = new Map(current);
                updated.delete(input.nativeTurnId);
                return updated;
              });
              if (input.context.nativeStartReady !== undefined) {
                yield* Deferred.succeed(input.context.nativeStartReady, undefined);
              }
              yield* flushReadyRootTerminals();
              if (!retainSettledContext && !interruptInProgress) {
                yield* Ref.update(runningCommandItemsByTurn, (current) => {
                  if (!current.has(input.nativeTurnId)) {
                    return current;
                  }
                  const updated = new Map(current);
                  updated.delete(input.nativeTurnId);
                  return updated;
                });
                yield* Ref.update(runningDynamicToolsByTurn, (current) => {
                  if (!current.has(input.nativeTurnId)) {
                    return current;
                  }
                  const updated = new Map(current);
                  updated.delete(input.nativeTurnId);
                  return updated;
                });
              }
              if (!retainSettledContext) {
                yield* Ref.update(completedFinalAnswerTextsByTurn, (current) => {
                  if (!current.has(input.nativeTurnId)) {
                    return current;
                  }
                  const updated = new Map(current);
                  updated.delete(input.nativeTurnId);
                  return updated;
                });
                responseKindsByTurn.delete(input.nativeTurnId);
                yield* Ref.update(finalAnswerItemIdsByTurn, (current) => {
                  if (!current.has(input.nativeTurnId)) {
                    return current;
                  }
                  const updated = new Map(current);
                  updated.delete(input.nativeTurnId);
                  return updated;
                });
              }
              return true;
            }),
          );

        const normalizeCompletedTurn = (payload: CodexSchema.V2TurnCompletedNotification) =>
          Effect.gen(function* () {
            const context = (yield* Ref.get(activeTurns)).get(payload.turn.id);
            if (context === undefined) {
              // A subagent's turn that never found its subagent is over, so it is not to start later.
              const pending = pendingSubagentTurns.get(payload.threadId);
              if (pending !== undefined)
                pendingSubagentTurns.set(
                  payload.threadId,
                  pending.filter(({ nativeTurnId }) => nativeTurnId !== payload.turn.id),
                );
              return;
            }
            const nativeStatus = mapCodexTurnStatus(payload.turn.status);
            const status =
              nativeStatus === "completed" &&
              (yield* Ref.get(interruptingNativeTurns)).has(payload.turn.id)
                ? "interrupted"
                : nativeStatus;
            if (
              status === "completed" &&
              ((yield* Ref.get(runningCommandItemsByTurn)).has(payload.turn.id) ||
                (backgroundThreads.get(payload.threadId)?.pendingBackgroundTasks?.length ?? 0) > 0)
            ) {
              yield* requestBackgroundRefresh(payload.threadId);
            }
            yield* finalizeCodexTurn({
              context,
              nativeTurnId: payload.turn.id,
              status,
              completedAt: codexTimestamp(payload.turn.completedAt),
              ...(payload.turn.error?.message === undefined
                ? {}
                : {
                    failureMessage: payload.turn.error.message,
                    additionalDetails: payload.turn.error.additionalDetails,
                    ...(payload.turn.error.codexErrorInfo == null
                      ? {}
                      : {
                          failureInfo: payload.turn.error.codexErrorInfo,
                          additionalDetails: payload.turn.error.additionalDetails,
                        }),
                  }),
            });
          });
        yield* registerNotification("turn/completed", normalizeCompletedTurn);

        /**
         * Settles a `/goal` run that started no Codex turn. Its reply is plain
         * assistant text, as Claude's own `/goal` output is.
         */
        const completeGoalCommandTurn = Effect.fnUntraced(function* (
          turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
          reply: string,
        ) {
          const now = yield* DateTime.now;
          const nativeId = `goal-command:${turnInput.attemptId}`;
          const context: ActiveCodexTurnContext = {
            input: turnInput,
            hostExecutionIdentity: turnInput.hostExecutionIdentity,
            projectionAppThread: turnInput.appThread,
            projectionThreadId: turnInput.threadId,
            projectionRunId: turnInput.runId,
            nativeTurnId: nativeId,
            providerThread: turnInput.providerThread,
            providerTurnId: idAllocator.derive.providerTurn({
              driver: CODEX_PROVIDER,
              nativeTurnId: nativeId,
            }),
            providerTurnOrdinal: turnInput.providerTurnOrdinal,
            providerNodeId: turnInput.rootNodeId,
            providerNodeKind: "root_turn",
            providerNodeStartedAt: now,
            itemParentNodeId: turnInput.rootNodeId,
            rootNodeId: turnInput.rootNodeId,
            subagent: null,
            parentTurn: null,
            startedAt: now,
            itemPositions: new Map(),
            fileChangeKindsByItem: new Map(),
            itemTimes: new Map(),
            repeatedAnswers: new Set(),
          };
          const providerTurn = {
            id: context.providerTurnId,
            providerThreadId: turnInput.providerThread.id,
            nodeId: turnInput.rootNodeId,
            runAttemptId: turnInput.attemptId,
            nativeTurnRef: null,
            ordinal: turnInput.providerTurnOrdinal,
            status: "running",
            startedAt: now,
            completedAt: null,
          } satisfies OrchestrationV2ProviderTurn;
          yield* emitProviderEvent({
            type: "provider_turn.updated",
            driver: CODEX_PROVIDER,
            threadId: turnInput.threadId,
            providerTurn,
          });
          yield* rememberRootProviderThread(turnInput.providerThread);
          const artifacts = yield* buildAgentMessageArtifacts(
            context,
            { id: nativeId, text: reply },
            true,
          );
          yield* emitProviderEvent({
            type: "node.updated",
            driver: CODEX_PROVIDER,
            node: artifacts.node,
          });
          yield* emitProviderEvent({
            type: "message.updated",
            driver: CODEX_PROVIDER,
            message: artifacts.message,
          });
          yield* emitProviderEvent({
            type: "turn_item.updated",
            driver: CODEX_PROVIDER,
            turnItem: artifacts.turnItem,
          });
          yield* emitProviderEvent({
            type: "provider_turn.updated",
            driver: CODEX_PROVIDER,
            threadId: turnInput.threadId,
            providerTurn: { ...providerTurn, status: "completed", completedAt: now },
          });
          yield* emitRootTerminal(context, {
            type: "turn.terminal",
            driver: CODEX_PROVIDER,
            providerThreadId: turnInput.providerThread.id,
            providerTurnId: context.providerTurnId,
            runOrdinal: turnInput.runOrdinal,
            status: "completed",
            failure: null,
            threadDisposition: "reusable",
          });
        });

        /**
         * Like the Codex TUI, Stop pauses an active goal first so Codex starts
         * no further goal turn. Codex can end or continue the turn while the
         * pause is in flight, so the target resolves after it: a held run
         * settles here and leaves only its retained work to stop, and a
         * continued run moves Stop to its newest turn. `goalTurns` lists the
         * run's root turns, seen before and after the pause, whose descendants
         * Stop also reaches, and `endedRun` says that a held run settled here.
         */
        const resolveGoalStopTarget = Effect.fnUntraced(function* (
          turnInput: ProviderAdapter.ProviderAdapterV2InterruptInput,
        ) {
          const goalThreadId = turnInput.providerThread.nativeThreadRef?.nativeId;
          if (goalThreadId == null) {
            return {
              turnInput,
              goalTurns: [] as ReadonlyArray<ActiveCodexTurnContext>,
              endedRun: false,
            };
          }
          const activation = goalActivations.get(goalThreadId);
          if (activation !== undefined) activation.stopped = true;
          goalStops.set(goalThreadId, (goalStops.get(goalThreadId) ?? 0) + 1);
          return yield* Effect.gen(function* () {
            // The run can settle while the pause is in flight, which drops its record.
            const requestedTurnId = latestRunTurnId(turnInput.providerTurnId);
            const heldBefore = runHolds.get(goalThreadId)?.context;
            const turnsBefore = [
              ...(continuedRuns.get(requestedTurnId) ?? []),
              ...Array.from((yield* Ref.get(activeTurns)).values()).filter(
                (context) => context.providerTurnId === requestedTurnId,
              ),
              ...(heldBefore?.providerTurnId === requestedTurnId ? [heldBefore] : []),
            ];
            if (goalsByNativeThread.get(goalThreadId)?.status === "active") {
              yield* client
                .request("thread/goal/set", { threadId: goalThreadId, status: "paused" })
                .pipe(
                  Effect.timeout("10 seconds"),
                  Effect.tap(({ goal }) => applyGoal(goalThreadId, providerGoalFromCodex(goal))),
                  Effect.catch((cause) =>
                    turnInput.requireTerminalAcknowledgement === true
                      ? Effect.fail(cause)
                      : Effect.logWarning("orchestration-v2.codex-goal-pause-failed", { cause }),
                  ),
                );
            }
            return yield* turnTerminalizationPermit.withPermits(1)(
              Effect.gen(function* () {
                const providerTurnId = latestRunTurnId(turnInput.providerTurnId);
                const hold = runHolds.get(goalThreadId);
                const held = hold !== undefined && hold.context.providerTurnId === providerTurnId;
                const goalTurns: ReadonlyArray<ActiveCodexTurnContext> = Array.from(
                  new Set([
                    ...turnsBefore,
                    ...(continuedRuns.get(providerTurnId) ?? []),
                    ...(held ? [hold.context] : []),
                  ]),
                );
                if (held) {
                  runHolds.delete(goalThreadId);
                  yield* settleRunHold(hold, "interrupted");
                }
                return { turnInput: { ...turnInput, providerTurnId }, goalTurns, endedRun: held };
              }),
            );
          }).pipe(
            (effect) => goalWrites.withLock(goalThreadId, effect),
            Effect.ensuring(
              Effect.sync(() => {
                const stops = (goalStops.get(goalThreadId) ?? 1) - 1;
                if (stops > 0) goalStops.set(goalThreadId, stops);
                else goalStops.delete(goalThreadId);
              }),
            ),
          );
        });

        /**
         * Turns of one thread as Codex has them, oldest first and ending with the newest one asked
         * for, or undefined when Codex does not list that one. Codex reads items from disk, so they
         * are read turn by turn and only when the newest turn's status needs them.
         */
        const readNativeTurns = Effect.fnUntraced(function* (
          threadId: string,
          nativeTurnIds: ReadonlyArray<string>,
          needsItems: (
            status: CodexSchema.V2TurnCompletedNotification["turn"]["status"],
          ) => boolean,
        ) {
          const page = (params: Pick<ThreadTurnsListParams, "cursor" | "itemsView" | "limit">) =>
            client.request("thread/turns/list", {
              threadId,
              sortDirection: "desc",
              ...params,
            } satisfies ThreadTurnsListParams);
          const recent = yield* page({ limit: 50, itemsView: "notLoaded" }).pipe(
            Effect.map(({ data }) =>
              data.map((turn) => ({ ...turn, id: trackedNativeTurnId(turn.id) })),
            ),
            // Codex keeps no turns of a thread it holds in memory only, such as a side chat's,
            // or of one it has not written yet.
            Effect.catchTag("CodexAppServerRequestError", (error) =>
              error.code === -32600 ? Effect.succeed([]) : Effect.fail(error),
            ),
          );
          const newest = recent.findIndex((turn) => turn.id === nativeTurnIds.at(-1));
          const turn = recent[newest];
          if (turn === undefined) return undefined;
          if (!needsItems(turn.status)) return [{ ...turn, items: [] }];
          const oldest = recent.findLastIndex((turn) => nativeTurnIds.includes(turn.id));
          // The page of newer turns ends where this one begins.
          let cursor =
            newest === 0
              ? null
              : (yield* page({ limit: newest, itemsView: "notLoaded" })).nextCursor;
          const loaded: Array<(typeof recent)[number]> = [];
          for (const expected of recent.slice(newest, oldest + 1)) {
            const read = yield* page({
              limit: 1,
              itemsView: "full",
              ...(cursor === null ? {} : { cursor }),
            });
            const [turn] = read.data;
            if (turn === undefined || trackedNativeTurnId(turn.id) !== expected.id)
              return yield* toProtocolError(
                "Codex moved on to another turn while this one was read.",
              );
            if (nativeTurnIds.includes(expected.id)) loaded.unshift({ ...turn, id: expected.id });
            cursor = read.nextCursor;
          }
          return loaded;
        });

        const toReconciliationError = (cause: unknown) =>
          new ProviderAdapter.ProviderAdapterProtocolError({
            driver: CODEX_PROVIDER,
            detail: "Failed to reconcile native turn",
            cause,
          });

        const isTurnActive = (context: ActiveCodexTurnContext) =>
          Effect.map(Ref.get(activeTurns), (turns) => turns.has(context.nativeTurnId));
        /**
         * Whether a run goes on after its turn ended: it waits for the turn Codex continues it
         * with, or for its subagents, and a continued run settles with its newest turn.
         */
        const isRunOpen = (context: ActiveCodexTurnContext) =>
          Effect.map(
            Ref.get(deferredRootTerminals),
            (deferred) =>
              deferred.has(context.nativeTurnId) ||
              runHolds.get(context.providerThread.nativeThreadRef?.nativeId ?? "")?.context ===
                context ||
              latestRunTurnId(context.providerTurnId) !== context.providerTurnId,
          );
        /** Codex knows at once that a turn works, even one it does not list. */
        const isUnlistedTurnWorking = (threadId: string, context: ActiveCodexTurnContext) =>
          Effect.gen(function* () {
            return (
              (yield* isRunOpen(context)) ||
              ((yield* isTurnActive(context)) &&
                (yield* readCodexThreadHistoryMetadata(client.raw, threadId)).active)
            );
          });

        /** A turn's work in order: what Codex recorded as finished, and the rest from `kept`. */
        const replayItems = Effect.fnUntraced(function* (
          context: ActiveCodexTurnContext,
          threadId: string,
          items: CodexSchema.V2TurnCompletedNotification["turn"]["items"],
          kept: ReadonlyArray<UnrecordedItem>,
        ) {
          const events: ProviderAdapter.ProviderAdapterV2Event[] = [];
          yield* Effect.forEach(
            items.filter(isFinishedCodexItem),
            (item) => normalizeCompletedItem({ threadId, turnId: context.nativeTurnId, item }),
            { discard: true },
          ).pipe(Effect.provideService(CodexCapture, { events, replayed: context }));
          // Items take their place in the chat in the order they are first recorded.
          for (const item of kept) {
            if (item.turnItem.providerTurnId !== context.providerTurnId) continue;
            const next = events.findIndex(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.ordinal > item.turnItem.ordinal,
            );
            events.splice(next < 0 ? events.length : next, 0, item);
          }
          return events;
        });

        const itemsOfOtherTurns = (
          items: ReadonlyArray<UnrecordedItem>,
          read: ReadonlyArray<ActiveCodexTurnContext>,
        ) =>
          items.filter(
            ({ turnItem }) => !read.some((turn) => turn.providerTurnId === turnItem.providerTurnId),
          );

        /** The work of a subagent's turns that went on after a reply's turn began. */
        const readSubagentOutput = Effect.fnUntraced(function* (
          subagent: CodexSubagentThreadContext,
          since: DateTime.Utc,
        ) {
          const contexts = subagent.turns.filter(({ completedTurn }) =>
            completedTurn?.completedAt == null
              ? true
              : !DateTime.isLessThan(completedTurn.completedAt, since),
          );
          const readTurns = Effect.gen(function* () {
            if (contexts.length === 0) return [];
            const threadId = yield* getNativeThreadId(subagent.providerThread);
            const turns = yield* readNativeTurns(
              threadId,
              contexts.map(({ nativeTurnId }) => nativeTurnId),
              () => true,
            );
            return turns?.flatMap((turn) => {
              const context = contexts.find(({ nativeTurnId }) => nativeTurnId === turn.id);
              return context === undefined ? [] : [{ context, threadId, items: turn.items }];
            });
          });
          const turns = yield* readTurns.pipe(
            Effect.timeout("10 seconds"),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning("orchestration-v2.codex-subagent-unanswered", {
                    threadId: subagent.childThreadId,
                    cause,
                  }).pipe(Effect.as(undefined)),
            ),
          );
          const kept = unrecorded.items(new Set([subagent.childThreadId]));
          // What it is still doing is known even while its history cannot be read.
          if (turns === undefined) return { events: kept, outputUnavailable: true as const };
          const events: ProviderAdapter.ProviderAdapterV2Event[] = itemsOfOtherTurns(
            kept,
            turns.map(({ context }) => context),
          );
          for (const { context, threadId, items } of turns)
            events.push(...(yield* replayItems(context, threadId, items, kept)));
          return { events };
        }, Effect.mapError(toReconciliationError));

        /** What became of consecutive turns of one reply, given oldest first. */
        const reconcileRootTurns = (
          contexts: ReadonlyArray<ActiveCodexTurnContext>,
          outputMissed = true,
        ) =>
          Effect.gen(function* () {
            const unknown = { status: "unknown" as const, events: [] };
            const context = contexts.at(-1);
            const oldest = contexts[0];
            if (context === undefined || oldest === undefined) return unknown;
            const threadId = yield* getNativeThreadId(context.providerThread);
            const events: ProviderAdapter.ProviderAdapterV2Event[] = [];
            const answer = () => {
              const terminal = events.find((event) => event.type === "turn.terminal");
              return {
                status: terminal?.status ?? ("active" as const),
                events,
                ...(terminal?.failure == null ? {} : { failure: terminal.failure }),
              };
            };
            const threads = threadsOfReply(context);
            const takeUnrecordedState = () => {
              for (const event of unrecorded.state(threads)) {
                // The turns read back say how the reply's own thread stands.
                const isOwnThread =
                  (event.type === "provider_turn.updated" &&
                    event.threadId === context.projectionThreadId) ||
                  (event.type === "provider_thread.updated" &&
                    event.providerThread.appThreadId === context.projectionThreadId);
                if (!isOwnThread) events.push(event);
              }
            };
            const turns = yield* readNativeTurns(
              threadId,
              contexts.map((context) => context.nativeTurnId),
              (status) => outputMissed || status !== "inProgress",
            );
            if (turns === undefined) {
              // What this process already reported still stands; only its output cannot be read.
              takeUnrecordedState();
              events.push(...unrecorded.items(threads));
              if (context.terminal !== undefined)
                yield* emitCompletedTurn(context).pipe(
                  Effect.andThen(emitProviderEvent(context.terminal)),
                  Effect.provideService(CodexCapture, { events }),
                );
              else if (!(yield* isUnlistedTurnWorking(threadId, context))) return unknown;
              return { ...answer(), outputUnavailable: true as const };
            }
            const needsOutput = outputMissed || turns.at(-1)?.status !== "inProgress";
            const kept = needsOutput ? unrecorded.items(new Set([context.projectionThreadId])) : [];
            if (needsOutput) {
              takeUnrecordedState();
              const read = contexts.filter(({ nativeTurnId }) =>
                turns.some((turn) => turn.id === nativeTurnId),
              );
              events.push(...itemsOfOtherTurns(kept, read));
            }
            const replayTurn = Effect.fnUntraced(function* (
              current: ActiveCodexTurnContext,
              turn: (typeof turns)[number],
            ) {
              const emitTurn = (status: OrchestrationV2ProviderTurn["status"]) =>
                emitCompletedTurn(current, {
                  id: current.providerTurnId,
                  providerThreadId: current.providerThread.id,
                  nodeId: current.providerNodeId,
                  runAttemptId: current.input.attemptId,
                  nativeTurnRef: {
                    driver: CODEX_PROVIDER,
                    nativeId: turn.id,
                    strength: "strong",
                  },
                  ordinal: current.providerTurnOrdinal,
                  status,
                  startedAt: current.startedAt,
                  completedAt: status === "running" ? null : codexTimestamp(turn.completedAt),
                });
              // Codex can still list a turn as running after it reported the end.
              const running = turn.status === "inProgress" && current.completedTurn === undefined;
              if (running) {
                if (!outputMissed) return;
                yield* emitTurn("running");
              }
              events.push(...(yield* replayItems(current, threadId, turn.items, kept)));
              if (running) return;
              if (yield* isTurnActive(current)) {
                yield* normalizeCompletedTurn({ threadId, turn });
                return;
              }
              const settled = current === context && !(yield* isRunOpen(current));
              if (current === context && !settled) return;
              const status = current.completedTurn?.status ?? mapCodexTurnStatus(turn.status);
              if (current.completedTurn === undefined) yield* emitTurn(status);
              else yield* emitCompletedTurn(current);
              if (!settled) return;
              yield* emitProviderEvent(
                current.terminal ??
                  (yield* makeRootTerminalEvent({
                    context: current,
                    status,
                    ...(turn.error == null
                      ? {}
                      : {
                          failureMessage: turn.error.message,
                          failureInfo: turn.error.codexErrorInfo,
                          additionalDetails: turn.error.additionalDetails,
                        }),
                  })),
              );
            });
            for (const turn of turns) {
              const current = contexts.find((context) => context.nativeTurnId === turn.id);
              if (current !== undefined)
                yield* replayTurn(current, turn).pipe(
                  Effect.provideService(CodexCapture, { events }),
                );
            }
            return {
              ...answer(),
              ...(needsOutput
                ? {
                    subagentOutput: subagentsOfReply(context).map((subagent) =>
                      readSubagentOutput(subagent, oldest.startedAt),
                    ),
                  }
                : {}),
            };
          }).pipe(
            Effect.catchTag("CodexAppServerProcessExitedError", () =>
              Effect.succeed({ status: "process_gone" as const, events: [] }),
            ),
          );

        /**
         * A recovery continues the reply's latest turn. If that turn still runs or has finished,
         * only Nodex lost track of it, and the new attempt takes it back. Codex refuses empty
         * input while a turn runs, and an Agent that has finished must not be asked to go on with
         * nothing left to do. Only a turn that stopped short needs another.
         */
        const rejoinRootTurn = Effect.fnUntraced(function* (
          turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
        ) {
          const earlier = (yield* findRootTurns(
            (context) =>
              context.input.runId === turnInput.runId &&
              context.input.attemptId !== turnInput.attemptId,
          )).at(-1);
          if (earlier === undefined) return false;
          const threadId = yield* getNativeThreadId(turnInput.providerThread);
          const readStatus = Effect.gen(function* () {
            const turn = (yield* readNativeTurns(
              threadId,
              [earlier.nativeTurnId],
              () => false,
            ))?.at(-1);
            if (turn !== undefined) return turn.status;
            if (yield* isUnlistedTurnWorking(threadId, earlier)) return "inProgress" as const;
            // Codex no longer has the turn, so nothing will end it here.
            yield* Ref.update(activeTurns, (current) => {
              const next = new Map(current);
              next.delete(earlier.nativeTurnId);
              return next;
            });
            return "failed" as const;
          }).pipe(
            Effect.timeout("15 seconds"),
            // Without an answer the turn stands as this process last heard of it.
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning("orchestration-v2.codex-turn-rejoin-unanswered", {
                    nativeTurnId: earlier.nativeTurnId,
                    cause,
                  }).pipe(
                    Effect.andThen(isTurnActive(earlier)),
                    Effect.map((active) =>
                      active ? ("inProgress" as const) : ("failed" as const),
                    ),
                  ),
            ),
          );
          const status = (yield* isRunOpen(earlier))
            ? "completed"
            : (earlier.terminal?.status ?? (yield* readStatus));
          if (status === "inProgress")
            yield* registerRootTurn({
              turnInput,
              nativeTurnId: earlier.nativeTurnId,
              startedAt: earlier.startedAt,
            });
          else if (status === "completed") yield* takeOverRootTurn(earlier, turnInput);
          else return false;
          // The new attempt heard nothing of the turn so far, and asks for it like any observer
          // that missed output.
          yield* events.lose(
            turnInput.threadId,
            new ProviderAdapter.ProviderAdapterEventStreamError({
              driver: CODEX_PROVIDER,
              providerSessionId: input.providerSessionId,
              cause: "The reply went on while Nodex did not observe it.",
            }),
          );
          return true;
        });

        /** Starts a native turn with this run's full turn configuration. */
        const startNativeTurn = (
          turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
          codexInput: ReadonlyArray<CodexSchema.V2TurnStartParams__UserInput>,
          toolOutput?: CodexSchema.V2TurnStartParams__TurnToolOutput,
        ) =>
          Effect.gen(function* () {
            if (windowsSandbox && turnInput.runtimePolicy.runtimeMode !== "full-access") {
              yield* requireCodexWindowsSandbox(client).pipe(
                Effect.tapError(() => Ref.set(nativeSessionRetired, true)),
              );
            }
            const threadId = yield* getNativeThreadId(turnInput.providerThread);
            const mcpSession = yield* mcpSessions.read(
              turnInput.threadId,
              adapterOptions.instanceId,
            );
            const turnStartParams = yield* buildCodexTurnStartParams({
              nativeThreadId: threadId,
              codexInput,
              ...(toolOutput === undefined ? {} : { toolOutput }),
              runtimePolicy: turnInput.runtimePolicy,
              attachmentsDir: serverConfig.attachmentsDir,
              ...(turnInput.hostSourceRoots === undefined
                ? {}
                : { sourceRoots: turnInput.hostSourceRoots }),
              modelSelection: turnInput.modelSelection,
              hasAppTools: mcpSession !== undefined,
              ...(turnInput.hostInstructions === undefined
                ? {}
                : { hostInstructions: turnInput.hostInstructions }),
              ...(turnInput.hostOrchestrationInstructions === undefined
                ? {}
                : { hostOrchestrationInstructions: turnInput.hostOrchestrationInstructions }),
              omitServiceTier: adapterOptions.resolveRuntime !== undefined,
              ...(turnInput.appContext === undefined ? {} : { appContext: turnInput.appContext }),
            });
            endedGoalThreads.delete(threadId);
            yield* Ref.update(pendingRootTurns, (current) => {
              const updated = new Map(current);
              updated.set(threadId, turnInput);
              return updated;
            });
            if (turnStartParams.additionalContext && losesAdditionalContext())
              additionalContextByThread.set(threadId, turnStartParams.additionalContext);
            else additionalContextByThread.delete(threadId);
            const started = yield* client.request("turn/start", turnStartParams);
            yield* registerRootTurn({
              turnInput,
              nativeTurnId: started.turn.id,
              startedAt: codexTimestamp(started.turn.startedAt),
              waitForNativeStart: started.turn.startedAt === null,
            });
          }).pipe(
            Effect.ensuring(
              Effect.flatMap(getNativeThreadId(turnInput.providerThread), (threadId) =>
                Ref.update(pendingRootTurns, (current) => {
                  const updated = new Map(current);
                  updated.delete(threadId);
                  return updated;
                }),
              ).pipe(Effect.ignore),
            ),
          );

        /**
         * Runs `/goal` through Codex's native goal API, as the Codex TUI does.
         * Setting or resuming a goal starts the first goal turn with this run's
         * turn configuration (approvals, sandbox, model, plan mode), since a
         * turn Codex starts on its own reuses the last turn's settings. Codex
         * continues later goal turns itself. Other commands settle with a reply.
         */
        const runGoalCommand = (
          turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
          command: CodexGoalCommand,
        ) =>
          Effect.gen(function* () {
            const threadId = yield* getNativeThreadId(turnInput.providerThread);
            // Goal notifications during the command belong to this run's snapshot.
            rootProviderThreads.set(threadId, turnInput.providerThread);
            const readGoal = client
              .request("thread/goal/get", { threadId })
              .pipe(
                Effect.map((response) =>
                  response.goal == null ? null : providerGoalFromCodex(response.goal),
                ),
              );
            const current = yield* readGoal;
            goalsByNativeThread.set(threadId, current);
            if (command.type === "show") {
              return yield* completeGoalCommandTurn(
                turnInput,
                current === null ? "No goal is set." : describeCodexGoal(current),
              );
            }
            if (command.type === "clear") {
              const { cleared } = yield* client.request("thread/goal/clear", { threadId });
              goalsByNativeThread.set(threadId, null);
              return yield* completeGoalCommandTurn(
                turnInput,
                cleared ? "Goal cleared." : "No goal to clear.",
              );
            }
            if (current === null && command.type !== "set") {
              return yield* completeGoalCommandTurn(turnInput, "No goal is set.");
            }
            if (command.type === "pause") {
              const { goal } = yield* client.request("thread/goal/set", {
                threadId,
                status: "paused",
              });
              goalsByNativeThread.set(threadId, providerGoalFromCodex(goal));
              return yield* completeGoalCommandTurn(
                turnInput,
                "Goal paused. Send /goal resume to continue.",
              );
            }
            if (command.type === "set") {
              // A new objective replaces the goal and its accounting, like the TUI.
              if (current !== null) yield* client.request("thread/goal/clear", { threadId });
              // Paused until our turn runs, so Codex does not start one first.
              const { goal } = yield* client.request("thread/goal/set", {
                threadId,
                objective: command.objective,
                status: "paused",
              });
              goalsByNativeThread.set(threadId, providerGoalFromCodex(goal));
            }
            // Until the goal is active, a fast first turn still holds the run,
            // and Stop cancels the activation.
            const activation = { stopped: false };
            goalActivations.set(threadId, activation);
            yield* Effect.gen(function* () {
              // The first goal turn carries the objective; a resume continues from history.
              yield* startNativeTurn(
                turnInput,
                command.type === "set"
                  ? yield* toCodexInput(
                      {
                        ...turnInput,
                        message: { ...turnInput.message, text: command.objective },
                      },
                      turnInput.modelSelection.model,
                    )
                  : [],
              );
              if (activation.stopped) return;
              const { goal } = yield* client.request("thread/goal/set", {
                threadId,
                status: "active",
              });
              goalsByNativeThread.set(threadId, providerGoalFromCodex(goal));
              if (activation.stopped) {
                const paused = yield* client.request("thread/goal/set", {
                  threadId,
                  status: "paused",
                });
                goalsByNativeThread.set(threadId, providerGoalFromCodex(paused.goal));
              }
            }).pipe(
              Effect.ensuring(
                turnTerminalizationPermit.withPermits(1)(
                  Effect.gen(function* () {
                    if (goalActivations.get(threadId) === activation) {
                      goalActivations.delete(threadId);
                    }
                    // A run held for an activation that did not happen settles now.
                    if (goalsByNativeThread.get(threadId)?.status !== "active") {
                      yield* releaseRunHold(threadId);
                    }
                  }),
                ),
              ),
            );
          }).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver: CODEX_PROVIDER,
                  threadId: turnInput.threadId,
                  providerThreadId: turnInput.providerThread.id,
                  runId: turnInput.runId,
                  cause,
                }),
            ),
          );

        // Chats of one Agent share this app-server, so what it opened with may belong to another.
        const threadLaunchOptions = (request: ProviderAdapter.ProviderAdapterV2ThreadLaunch) => ({
          modelSelection: request.modelSelection ?? input.modelSelection,
          runtimePolicy: request.runtimePolicy ?? input.runtimePolicy,
        });

        const controlGoal = Effect.fn("CodexAdapterV2.controlGoal")(
          function* (
            threadId: string,
            request: Parameters<
              NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["controlGoal"]>
            >[0],
          ) {
            const { providerThread, action } = request;
            yield* ensureInitialized;
            const { loaded } = yield* readCodexThreadHistoryMetadata(client.raw, threadId);
            if (!loaded) {
              yield* client.raw.request("thread/resume", {
                threadId,
                excludeTurns: true,
                ...(yield* threadRuntimeParams(
                  providerThread.appThreadId,
                  threadLaunchOptions(request),
                )),
              });
            }
            if (!rootProviderThreads.has(threadId))
              rootProviderThreads.set(threadId, providerThread);
            if (action === "clear") {
              const { cleared } = yield* client.request("thread/goal/clear", { threadId });
              yield* applyGoal(threadId, null);
              return { changed: cleared, goal: null };
            }
            const current = yield* client.request("thread/goal/get", { threadId });
            const changed = current.goal?.status === "active";
            const sample = changed
              ? (yield* client.request("thread/goal/set", { threadId, status: "paused" })).goal
              : current.goal;
            const goal = sample == null ? null : providerGoalFromCodex(sample);
            yield* applyGoal(threadId, goal);
            return { changed, goal };
          },
          Effect.mapError((cause) => toProtocolError("Could not change the Codex goal", cause)),
        );

        // MCP Apps reach their server through Codex's own MCP client, so any
        // server the user configured for Codex works without Nodex connecting to it.
        const mcpAppsError = (detail: string) => (cause: unknown) =>
          new ProviderAdapter.ProviderAdapterProtocolError({
            driver: CODEX_PROVIDER,
            detail,
            payload: cause,
          });
        const mcpApps: ProviderAdapter.ProviderAdapterV2McpApps = {
          listTools: (toolsInput) =>
            Effect.gen(function* () {
              const threadId = yield* getNativeThreadId(toolsInput.providerThread);
              const response = yield* ensureInitialized.pipe(
                Effect.andThen(
                  client.request("mcpServerStatus/list", {
                    threadId,
                    serverName: toolsInput.server,
                    detail: "toolsAndAuthOnly",
                  }),
                ),
              );
              const server = response.data.find((entry) => entry.name === toolsInput.server);
              return Object.values(server?.tools ?? {});
            }).pipe(Effect.mapError(mcpAppsError("Failed to list Codex MCP tools."))),
          callTool: (callInput) =>
            Effect.gen(function* () {
              const threadId = yield* getNativeThreadId(callInput.providerThread);
              const response = yield* ensureInitialized.pipe(
                Effect.andThen(
                  client.request("mcpServer/tool/call", {
                    threadId,
                    server: callInput.server,
                    tool: callInput.tool,
                    arguments: callInput.arguments as Schema.Json,
                  }),
                ),
              );
              return {
                content: response.content,
                ...(response.structuredContent === undefined
                  ? {}
                  : { structuredContent: response.structuredContent }),
                ...(response.isError === true ? { isError: true } : {}),
                ...(response._meta === undefined ? {} : { _meta: response._meta }),
              };
            }).pipe(Effect.mapError(mcpAppsError("Codex MCP tool call failed."))),
          readResource: (readInput) =>
            Effect.gen(function* () {
              const threadId = yield* getNativeThreadId(readInput.providerThread);
              const response = yield* ensureInitialized.pipe(
                Effect.andThen(
                  client.request("mcpServer/resource/read", {
                    threadId,
                    server: readInput.server,
                    uri: readInput.uri,
                  }),
                ),
              );
              return { contents: response.contents };
            }).pipe(Effect.mapError(mcpAppsError("Codex MCP resource read failed."))),
        };

        const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
          instanceId: adapterOptions.instanceId,
          driver: CODEX_PROVIDER,
          providerSessionId: input.providerSessionId,
          providerSession: session,
          events: events.events,
          observations: events.observations,
          ...(client.raw.termination === undefined
            ? {}
            : {
                termination: client.raw.termination.pipe(
                  Effect.mapError(
                    (cause) =>
                      new ProviderAdapter.ProviderAdapterEventStreamError({
                        driver: CODEX_PROVIDER,
                        providerSessionId: input.providerSessionId,
                        cause,
                      }),
                  ),
                ),
              }),
          nativeSessionRetired: Ref.get(nativeSessionRetired),
          prewarm: () => ensureInitialized,
          codexNative: {
            initialize: ensureInitialized.pipe(
              Effect.map(() => ({ userAgent: nativeUserAgent })),
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: CODEX_PROVIDER,
                    detail: "Cannot initialize native interaction",
                    cause,
                  }),
              ),
            ),
            request: (method, params) =>
              client.raw.request(method, params).pipe(
                Effect.tap((response) =>
                  Effect.gen(function* () {
                    if (
                      method !== "thread/backgroundTerminals/clean" &&
                      method !== "thread/backgroundTerminals/terminate"
                    )
                      return;
                    const target = yield* Schema.decodeUnknownEffect(
                      Schema.Struct({
                        threadId: Schema.String,
                        processId: Schema.optional(Schema.String),
                      }),
                    )(params);
                    if (method === "thread/backgroundTerminals/terminate") {
                      const result =
                        yield* decodeCodexBackgroundTerminalTerminateResponse(response);
                      if (!result.terminated) {
                        yield* requestBackgroundRefresh(target.threadId);
                        return;
                      }
                    }
                    backgroundRevisions.set(
                      target.threadId,
                      (backgroundRevisions.get(target.threadId) ?? 0) + 1,
                    );
                    const terminals =
                      method === "thread/backgroundTerminals/clean"
                        ? []
                        : (backgroundTerminals.get(target.threadId) ?? []).filter(
                            (terminal) => terminal.processId !== target.processId,
                          );
                    yield* publishBackgroundTerminals(target.threadId, terminals);
                    yield* settleMissingBackgroundCommands(target.threadId, terminals);
                  }),
                ),
                Effect.map((value) => value as never),
                Effect.mapError(
                  (cause) =>
                    new ProviderAdapter.ProviderAdapterProtocolError({
                      driver: CODEX_PROVIDER,
                      detail: `Native interaction ${method} failed`,
                      ...(cause._tag === "CodexAppServerResponseTooLargeError"
                        ? { reason: CODEX_RESPONSE_TOO_LARGE }
                        : {}),
                      cause,
                    }),
                ),
              ),
            inputs: Stream.fromPubSub(nativeInputs),
            notifications: client.raw.notifications.pipe(
              Stream.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: CODEX_PROVIDER,
                    detail: "Native interaction source closed",
                    cause,
                  }),
              ),
            ),
            retain: (nativeThreadId) =>
              Effect.sync(() => {
                retainedNativeThreads.set(
                  nativeThreadId,
                  (retainedNativeThreads.get(nativeThreadId) ?? 0) + 1,
                );
                let released = false;
                return Effect.sync(() => {
                  if (released) return;
                  released = true;
                  const count = (retainedNativeThreads.get(nativeThreadId) ?? 1) - 1;
                  if (count === 0) retainedNativeThreads.delete(nativeThreadId);
                  else retainedNativeThreads.set(nativeThreadId, count);
                });
              }),
            hasPendingTurn: (nativeThreadId, nativeTurnId) =>
              Effect.sync(() =>
                (() => {
                  const pending = pendingVoiceTurns.get(
                    JSON.stringify([nativeThreadId, nativeTurnId]),
                  );
                  return pending !== undefined && !pending.cancelled && !pending.overflowed;
                })(),
              ),
            cancelPendingTurn: (nativeThreadId, nativeTurnId) =>
              Effect.suspend(() => {
                const key = JSON.stringify([nativeThreadId, nativeTurnId]);
                const pending = pendingVoiceTurns.get(key);
                if (!pending) return Effect.void;
                pending.cancelled = true;
                pending.frames.length = 0;
                pending.bytes = 0;
                if (pending.terminal) pendingVoiceTurns.delete(key);
                return client
                  .request("turn/interrupt", { threadId: nativeThreadId, turnId: nativeTurnId })
                  .pipe(
                    Effect.asVoid,
                    Effect.mapError(
                      (cause) =>
                        new ProviderAdapter.ProviderAdapterProtocolError({
                          driver: CODEX_PROVIDER,
                          detail: "Cannot stop pending native input",
                          cause,
                        }),
                    ),
                  );
              }),
            voice: (nativeThreadId, active) =>
              Effect.sync(() => {
                if (active) voiceNativeThreads.add(nativeThreadId);
              }),
            helper: (nativeThreadId, active) =>
              Effect.sync(() => {
                if (active) hiddenNativeHelpers.add(nativeThreadId);
                else hiddenNativeHelpers.delete(nativeThreadId);
              }),
          },
          stopTask: Effect.fn("CodexAdapterV2.stopTask")(
            function* ({ providerThread, taskId, kind }) {
              if (kind !== undefined && kind !== "command")
                return yield* toProtocolError(
                  "Codex can stop individual background terminals only.",
                );
              const nativeThreadId = yield* getNativeThreadId(providerThread);
              yield* backgroundPermit.withPermit(
                Effect.gen(function* () {
                  backgroundThreads.set(
                    nativeThreadId,
                    backgroundThreads.get(nativeThreadId) ?? providerThread,
                  );
                  const terminals = yield* reconcileBackgroundTerminals(
                    nativeThreadId,
                    false,
                    true,
                  );
                  const terminal = terminals.find((entry) => entry.itemId === taskId);
                  if (terminal !== undefined)
                    yield* terminateBackgroundTerminal(nativeThreadId, terminal.processId);
                  const contexts = [
                    ...(yield* Ref.get(activeTurns)).values(),
                    ...(yield* Ref.get(settledTurns)).values(),
                  ];
                  for (const context of contexts) {
                    if (context.providerThread.id !== providerThread.id) continue;
                    yield* terminalizeRunningCommandItems(
                      context,
                      context.nativeTurnId,
                      "interrupted",
                      yield* DateTime.now,
                      taskId,
                    );
                    yield* clearRunningCommandItem(context.nativeTurnId, taskId);
                    yield* releaseSettledTurnIfIdle(context.nativeTurnId);
                  }
                }),
              );
            },
            Effect.timeout("10 seconds"),
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterProtocolError({
                  driver: CODEX_PROVIDER,
                  detail: "Cannot stop background terminal",
                  cause,
                }),
            ),
          ),
          readTaskOutput: ({ providerThread, taskId, turnItem }) =>
            Effect.sync(() => {
              const nativeId = providerThread.nativeThreadRef?.nativeId;
              const tail =
                nativeId == null || backgroundThreads.get(nativeId)?.id !== providerThread.id
                  ? undefined
                  : commandOutputTails.get(nativeId)?.get(taskId);
              if (tail !== undefined)
                return {
                  text: tail.bytes.toString("utf8"),
                  truncated: tail.totalBytes > tail.bytes.length,
                  totalBytes: tail.totalBytes,
                };
              if (
                turnItem?.type !== "command_execution" ||
                turnItem.providerThreadId !== providerThread.id ||
                turnItem.nativeItemRef?.nativeId !== taskId ||
                typeof turnItem.output !== "string"
              )
                return null;
              const projected = appendCodexCommandOutput(undefined, turnItem.output);
              return {
                text: projected.bytes.toString("utf8"),
                truncated: projected.totalBytes > projected.bytes.length,
                totalBytes: projected.totalBytes,
              };
            }),
          canReuseContextUsage: canReuseCodexContextUsage,
          // Known gap: a subagent that Codex resumes later reads as completed
          // (not pending) between turns, so idle release can win the race
          // against a long-delayed resume. Codex emits no resume-expected
          // signal to pin on.
          hasPendingBackgroundWork: Effect.gen(function* () {
            if (retainedNativeThreads.size > 0 || pendingVoiceTurns.size > 0) return true;
            if ([...backgroundTerminals.values()].some((terminals) => terminals.length > 0))
              return true;
            for (const items of (yield* Ref.get(runningCommandItemsByTurn)).values()) {
              if (items.size > 0) {
                return true;
              }
            }
            for (const items of (yield* Ref.get(runningDynamicToolsByTurn)).values()) {
              if (items.size > 0) {
                return true;
              }
            }
            if ((yield* Ref.get(pendingMcpAppCaptures)).size > 0) {
              return true;
            }
            for (const subagent of subagentThreads.values()) {
              if (subagent.task.status === "running") {
                return true;
              }
            }
            return false;
          }),
          hasPendingBackgroundWorkForThread: (providerThread) =>
            Effect.gen(function* () {
              const subagents = subagentsOf(providerThread);
              for (const thread of [
                providerThread,
                ...subagents.map((one) => one.providerThread),
              ]) {
                const nativeId = thread.nativeThreadRef?.nativeId;
                if (nativeId == null) continue;
                if (
                  backgroundThreads.get(nativeId)?.id === thread.id &&
                  (backgroundTerminals.get(nativeId)?.length ?? 0) > 0
                )
                  return true;
                if (
                  retainedNativeThreads.has(nativeId) ||
                  [...pendingVoiceTurns.keys()].some((key) => JSON.parse(key)[0] === nativeId)
                )
                  return true;
              }
              const active = yield* Ref.get(activeTurns);
              for (const context of [
                ...active.values(),
                ...(yield* Ref.get(settledTurns)).values(),
              ]) {
                if (!isCodexTurnOf(context, providerThread)) continue;
                if (yield* turnHasRetainedBackgroundWork(context.nativeTurnId)) return true;
                if (context.subagent !== null && active.has(context.nativeTurnId)) return true;
              }
              return false;
            }),
          ensureThread: (threadInput) =>
            ensureInitialized.pipe(
              Effect.andThen(threadRuntimeParams(threadInput.threadId, threadInput)),
              Effect.flatMap((params) =>
                client.request("thread/start", {
                  ...params,
                  ...(threadInput.ephemeral ? { ephemeral: true } : {}),
                  threadSource: AGENT_RUNTIME_CODEX_THREAD_SOURCE,
                }),
              ),
              Effect.map((response): OrchestrationV2ProviderThread =>
                providerThreadFromCodexThread({
                  appThreadId: threadInput.threadId,
                  idAllocator,
                  ownerNodeId: null,
                  providerSessionId: input.providerSessionId,
                  providerInstanceId: adapterOptions.instanceId,
                  thread: response.thread,
                }),
              ),
              Effect.tap(rememberRootProviderThread),
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterEnsureThreadError({
                    driver: CODEX_PROVIDER,
                    threadId: threadInput.threadId,
                    cause: normalizeCodexCause(cause),
                  }),
              ),
            ),
          resumeThread: (threadInput) =>
            Effect.gen(function* () {
              const nativeThreadId = yield* getNativeThreadId(threadInput.providerThread);
              // excludeTurns is not in the generated request schema yet.
              const resume = client.raw.request("thread/resume", {
                threadId: nativeThreadId,
                excludeTurns: true,
                ...(yield* threadRuntimeParams(
                  threadInput.threadId ?? threadInput.providerThread.appThreadId,
                  threadInput,
                )),
              });
              const response = yield* ensureInitialized.pipe(
                Effect.andThen(
                  resume.pipe(
                    Effect.catchTags({
                      CodexAppServerRequestError: (cause) => {
                        if (
                          !/\bsession \S+ is archived\b|\bcodex unarchive\b/i.test(
                            cause.errorMessage,
                          )
                        ) {
                          return Effect.fail(cause);
                        }
                        // Keep the session's history without decoding the unarchive response.
                        return client.raw
                          .request("thread/unarchive", { threadId: nativeThreadId })
                          .pipe(Effect.andThen(resume));
                      },
                    }),
                  ),
                ),
                Effect.flatMap(decodeCodexResumeMetadata),
              );
              const runtimeThreadId =
                threadInput.threadId ?? threadInput.providerThread.appThreadId;
              const pending = threadInput.pendingDeliveries ?? [];
              if (runtimeThreadId !== null && pending.length > 0) {
                for (const delivery of pending.slice(
                  0,
                  Math.max(0, 256 - pendingMessageDeliveries.size),
                )) {
                  // A notice is confirmed by the tool output it reached Codex as, rebuilt from
                  // the delivery so the evidence outlives the process that sent it.
                  const notice =
                    delivery.notice === undefined
                      ? undefined
                      : codexNoticeToolOutput(delivery, delivery.notice);
                  pendingMessageDeliveries.set(delivery.messageId, {
                    nativeThreadId,
                    threadId: runtimeThreadId,
                    messageId: delivery.messageId,
                    ...(notice === undefined
                      ? {}
                      : { notice: { name: notice.name, output: notice.output } }),
                  });
                }
                // Resume carries metadata only. One bounded page can confirm recent
                // receipts; absent evidence remains unknown and is never resent.
                yield* client
                  .request("thread/items/list", {
                    threadId: nativeThreadId,
                    limit: 100,
                    sortDirection: "desc",
                  })
                  .pipe(
                    Effect.flatMap((page) =>
                      Effect.forEach(
                        page.data,
                        (entry) =>
                          entry.item.type === "userMessage" ||
                          entry.item.type === "functionCallOutput"
                            ? acceptCorrelatedDelivery(nativeThreadId, entry.item)
                            : Effect.void,
                        { discard: true },
                      ),
                    ),
                    Effect.catch((cause) =>
                      Effect.logWarning("Could not reconcile pending message delivery on resume", {
                        providerThreadId: threadInput.providerThread.id,
                        cause,
                      }),
                    ),
                  );
              }
              // Codex follows a resume with a goal snapshot notification; the
              // run's first turn writes it if it differs from the stored goal.
              const resumed = {
                ...threadInput.providerThread,
                providerSessionId: input.providerSessionId,
                providerInstanceId: adapterOptions.instanceId,
                status: "idle",
                pendingBackgroundTasks: threadInput.providerThread.pendingBackgroundTasks ?? [],
                nativeThreadRef: {
                  driver: CODEX_PROVIDER,
                  nativeId: response.thread.id,
                  strength: "strong",
                },
                nativeConversationHeadRef: threadInput.providerThread.nativeConversationHeadRef,
                updatedAt: codexTimestamp(response.thread.updatedAt),
              } satisfies OrchestrationV2ProviderThread;
              commandOutputTails.delete(nativeThreadId);
              backgroundThreads.set(nativeThreadId, resumed);
              rootProviderThreads.set(nativeThreadId, resumed);
              // The conversation is back. A roster that can't be read must not discard it.
              yield* refreshBackgroundTerminalsSafely(nativeThreadId);
              return backgroundThreads.get(nativeThreadId)!;
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterResumeThreadError({
                    driver: CODEX_PROVIDER,
                    providerSessionId: input.providerSessionId,
                    providerThreadId: threadInput.providerThread.id,
                    cause: normalizeCodexCause(cause),
                  }),
              ),
            ),
          compactThread: (turnInput) =>
            Effect.gen(function* () {
              const threadId = yield* getNativeThreadId(turnInput.providerThread);
              yield* Ref.update(pendingRootTurns, (current) =>
                new Map(current).set(threadId, turnInput),
              );
              // Cleared on interrupt too, as startTurn does: an interrupted start
              // must not adopt the native turn that a late turn/started reports.
              yield* client.request("thread/compact/start", { threadId }).pipe(
                Effect.onError(() =>
                  Ref.update(pendingRootTurns, (current) => {
                    const next = new Map(current);
                    next.delete(threadId);
                    return next;
                  }),
                ),
              );
            }).pipe(
              Effect.mapError((cause) =>
                cause instanceof ProviderAdapter.ProviderTurnOwnershipConflictError
                  ? cause
                  : new ProviderAdapter.ProviderAdapterTurnStartError({
                      driver: CODEX_PROVIDER,
                      threadId: turnInput.threadId,
                      providerThreadId: turnInput.providerThread.id,
                      runId: turnInput.runId,
                      cause,
                    }),
              ),
            ),
          injectHistory: (input) =>
            Effect.gen(function* () {
              const threadId = yield* getNativeThreadId(input.providerThread);
              return yield* client
                .request("thread/inject_items", {
                  threadId,
                  items: historyResponseItems(input.messages, input.context),
                })
                .pipe(
                  Effect.as(true),
                  // Older app servers reject unknown methods before mutating history.
                  // Transport errors and invalid payloads are ambiguous and must not
                  // fall through to a second delivery in the current user message.
                  Effect.catchTags({
                    CodexAppServerRequestError: (error) =>
                      error.code === -32601 ? Effect.succeed(false) : Effect.fail(error),
                  }),
                );
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: CODEX_PROVIDER,
                    detail: "Failed to inject historical context",
                    cause,
                  }),
              ),
            ),
          startTurn: (turnInput) => {
            if (turnInput.nativeInput)
              return Effect.gen(function* () {
                const nativeInput = turnInput.nativeInput!;
                if (
                  nativeInput.nativeThreadId !== turnInput.providerThread.nativeThreadRef?.nativeId
                )
                  return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: CODEX_PROVIDER,
                    detail: "Observed native Turn destination changed",
                  });
                const key = JSON.stringify([nativeInput.nativeThreadId, nativeInput.nativeTurnId]);
                const pending = pendingVoiceTurns.get(key);
                if (!pending || pending.overflowed || pending.cancelled) {
                  return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: CODEX_PROVIDER,
                    detail: "Observed native Turn is no longer available",
                  });
                }
                yield* registerRootTurn({
                  turnInput,
                  nativeTurnId: nativeInput.nativeTurnId,
                  startedAt: pending.startedAt,
                });
                pendingVoiceTurns.delete(key);
                if (pending.cancelled)
                  return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: CODEX_PROVIDER,
                    detail: "Observed native input was cancelled",
                  });
                for (const frame of pending.frames) yield* frame.pipe(Effect.orDie);
              });
            const notice = turnInput.message.notice;
            const goalCommand =
              turnInput.message.attachments.length === 0 &&
              turnInput.restartContinuationOfRunId === undefined &&
              notice === undefined
                ? parseCodexGoalCommand(turnInput.message.text)
                : null;
            return Effect.gen(function* () {
              // Inject after inherited history and before the first new request. This
              // changes model context without adding a user Run to the side chat.
              if (
                turnInput.appThread.sideChat?.nativeFork &&
                turnInput.providerThread.forkedFrom &&
                turnInput.providerTurnOrdinal === 1
              ) {
                const threadId = yield* getNativeThreadId(turnInput.providerThread);
                yield* client.request("thread/inject_items", {
                  threadId,
                  items: [
                    {
                      type: "message",
                      role: "user",
                      content: [{ type: "input_text", text: SIDE_CHAT_BOUNDARY_TEXT }],
                    },
                  ],
                });
              }
              if (goalCommand !== null) {
                const threadId = yield* getNativeThreadId(turnInput.providerThread);
                return yield* goalWrites.withLock(threadId, runGoalCommand(turnInput, goalCommand));
              }
              if (
                turnInput.continuation === "empty" ||
                turnInput.restartContinuationOfRunId !== undefined
              ) {
                if (yield* rejoinRootTurn(turnInput)) return;
                return yield* startNativeTurn(turnInput, []);
              }
              // The new turn belongs to the run being started, as one Codex
              // starts for user input does.
              if (notice !== undefined)
                return yield* startNativeTurn(
                  turnInput,
                  [],
                  codexNoticeToolOutput(turnInput.message, notice),
                );
              yield* startNativeTurn(
                turnInput,
                yield* toCodexInput(turnInput, turnInput.modelSelection.model),
              );
            }).pipe(
              Effect.mapError((cause) =>
                cause instanceof ProviderAdapter.ProviderTurnOwnershipConflictError
                  ? cause
                  : new ProviderAdapter.ProviderAdapterTurnStartError({
                      driver: CODEX_PROVIDER,
                      threadId: turnInput.threadId,
                      providerThreadId: turnInput.providerThread.id,
                      runId: turnInput.runId,
                      cause,
                    }),
              ),
            );
          },
          steerTurn: (turnInput) =>
            Effect.suspend(() => {
              let dispatched = false;
              let targetEnded = false;
              return Effect.gen(function* () {
                const threadId = yield* getNativeThreadId(turnInput.providerThread);
                if (pendingMessageDeliveries.has(turnInput.message.messageId)) {
                  dispatched = true;
                  return yield* toProtocolError(
                    "This message is still awaiting native delivery confirmation.",
                  );
                }
                const notice = turnInput.message.notice;
                if (notice !== undefined) {
                  if (pendingMessageDeliveries.size >= 256)
                    return yield* toProtocolError(
                      "Too many messages are awaiting native delivery confirmation.",
                    );
                  dispatched = true;
                  const joined = yield* sendNotice(
                    threadId,
                    {
                      runId: turnInput.runId,
                      providerTurnId: turnInput.providerTurnId,
                      message: {
                        threadId: turnInput.threadId,
                        messageId: turnInput.message.messageId,
                      },
                    },
                    codexNoticeToolOutput(turnInput.message, notice),
                  );
                  if (joined) return;
                  dispatched = false;
                  targetEnded = true;
                  return yield* toProtocolError(
                    `Provider turn ${turnInput.providerTurnId} is not active and cannot be steered.`,
                  );
                }
                // A goal may have already bound a new Turn within this Run.
                const providerTurnId = latestRunTurnId(turnInput.providerTurnId);
                const activeTurn = Array.from((yield* Ref.get(activeTurns)).values()).find(
                  (candidate) => candidate.providerTurnId === providerTurnId,
                );
                if (activeTurn === undefined || activeTurn.input.runId !== turnInput.runId) {
                  targetEnded = true;
                  return yield* toProtocolError(
                    `Provider turn ${turnInput.providerTurnId} is not active and cannot be steered.`,
                  );
                }

                const codexInput = yield* toCodexInput(
                  turnInput,
                  activeTurn.input.modelSelection.model,
                );
                if (pendingMessageDeliveries.size >= 256)
                  return yield* toProtocolError(
                    "Too many messages are awaiting native delivery confirmation.",
                  );
                pendingMessageDeliveries.set(turnInput.message.messageId, {
                  nativeThreadId: threadId,
                  threadId: turnInput.threadId,
                  messageId: turnInput.message.messageId,
                });
                const steer = (expectedTurnId: string) => {
                  dispatched = true;
                  return client.request("turn/steer", {
                    expectedTurnId,
                    input: codexInput,
                    threadId,
                    clientUserMessageId: turnInput.message.messageId,
                  });
                };
                const expectedTurnId = codexTurnId(activeTurn.nativeTurnId);
                yield* steer(expectedTurnId).pipe(
                  Effect.catch((cause) => {
                    const actual = parseSteerTurnMismatchActualTurnId(cause);
                    return Effect.gen(function* () {
                      const current = (yield* Ref.get(activeTurns)).get(activeTurn.nativeTurnId);
                      if (
                        actual === null ||
                        actual === expectedTurnId ||
                        actual !== codexContinuedTurnId(activeTurn.nativeTurnId) ||
                        current?.providerTurnId !== activeTurn.providerTurnId ||
                        current.input.attemptId !== activeTurn.input.attemptId
                      )
                        return yield* Effect.fail(cause);
                      currentNativeTurnIds.set(activeTurn.nativeTurnId, actual);
                      return yield* steer(actual);
                    });
                  }),
                );
                pendingMessageDeliveries.delete(turnInput.message.messageId);
              }).pipe(
                Effect.mapError((cause) => {
                  const delivery = dispatched ? codexSentRequestDispatch(cause) : "not_dispatched";
                  if (delivery === "rejected")
                    targetEnded =
                      parseSteerTurnMismatchActualTurnId(cause) !== null ||
                      isCodexSteerTargetEnded(cause);
                  if (delivery !== "unknown")
                    pendingMessageDeliveries.delete(turnInput.message.messageId);
                  return new ProviderAdapter.ProviderAdapterSteerRunError({
                    driver: CODEX_PROVIDER,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId: turnInput.providerTurnId,
                    delivery,
                    ...(targetEnded && delivery !== "unknown"
                      ? { targetEnded: true as const }
                      : {}),
                    cause,
                  });
                }),
              );
            }),
          // Dropping this connection's subscription lets the shared app-server
          // shut the native thread (and its MCP servers) down once it is idle.
          // `notLoaded` / `notSubscribed` mean there is nothing left to unload.
          // Asking for a subagent's settings subscribed to it too, so each one
          // is let go of as well.
          unloadThread: (unloadInput) =>
            Effect.gen(function* () {
              const nativeThreadId = yield* getNativeThreadId(unloadInput.providerThread);
              const subagentIds = yield* forgetConversation(
                unloadInput.providerThread,
                nativeThreadId,
              ).pipe(turnTerminalizationPermit.withPermits(1));
              const unsubscribe = (threadId: string) =>
                client.request("thread/unsubscribe", { threadId });
              const unsubscribeSubagent = (threadId: string) =>
                unsubscribe(threadId).pipe(
                  Effect.timeout("5 seconds"),
                  Effect.catch((cause) =>
                    Effect.logWarning("orchestration-v2.codex-subagent-unload-failed", {
                      nativeThreadId: threadId,
                      cause,
                    }),
                  ),
                );
              yield* Effect.all(
                [unsubscribe(nativeThreadId), ...subagentIds.map(unsubscribeSubagent)],
                { concurrency: "unbounded", discard: true },
              );
              // Codex may have gone on reporting until then.
              for (const id of [nativeThreadId, ...subagentIds]) threadTables.forget(id);
            }).pipe(
              Effect.mapError((cause) =>
                cause._tag === "ProviderAdapterProtocolError"
                  ? cause
                  : new ProviderAdapter.ProviderAdapterProtocolError({
                      driver: CODEX_PROVIDER,
                      detail: `Failed to unload Codex thread for provider thread ${unloadInput.providerThread.id}`,
                      cause: normalizeCodexCause(cause),
                    }),
              ),
            ),
          controlGoal: (request) =>
            Effect.gen(function* () {
              const threadId = yield* getNativeThreadId(request.providerThread);
              return yield* goalWrites.withLock(threadId, controlGoal(threadId, request));
            }),
          interruptTurn: (requestedInput) =>
            Effect.gen(function* () {
              const strict = requestedInput.requireTerminalAcknowledgement === true;
              const { turnInput, goalTurns, endedRun } =
                yield* resolveGoalStopTarget(requestedInput);
              const [activeTurnContexts, settledTurnContexts] =
                yield* turnTerminalizationPermit.withPermits(1)(
                  Effect.gen(function* () {
                    return [
                      Array.from((yield* Ref.get(activeTurns)).values()),
                      Array.from((yield* Ref.get(settledTurns)).values()),
                    ] as const;
                  }),
                );
              const activeTurn = activeTurnContexts.find(
                (candidate) => candidate.providerTurnId === turnInput.providerTurnId,
              );
              if (
                requestedInput.expectedRunAttemptId !== undefined &&
                activeTurn !== undefined &&
                activeTurn.input.attemptId !== requestedInput.expectedRunAttemptId
              )
                return yield* new ProviderAdapter.ProviderTurnOwnershipConflictError({
                  providerTurnId: activeTurn.providerTurnId,
                  ownerRunId: activeTurn.input.runId,
                  runId: activeTurn.input.runId,
                });
              // Whoever stops says whether the whole conversation ends or one of its replies.
              const wholeThreadStop =
                (requestedInput.requestRuntimeRestart === true || strict) &&
                requestedInput.expectedRunAttemptId === undefined;
              // A late Stop spares every reply that started after the one it was meant for. If this
              // session does not know that one, the reply at work here did.
              const asked = activeTurn ?? recentRootTurns.get(turnInput.providerTurnId);
              const firstSpared = strict
                ? Infinity
                : asked !== undefined
                  ? asked.input.runOrdinal + 1
                  : Math.min(
                      ...activeTurnContexts
                        .filter(
                          ({ providerThread }) => providerThread.id === turnInput.providerThread.id,
                        )
                        .map((context) => context.input.runOrdinal),
                    );
              const isSpared = (context: ActiveCodexTurnContext) =>
                context.input.runOrdinal >= firstSpared;
              const stopsWithThread = (context: ActiveCodexTurnContext) =>
                wholeThreadStop &&
                isCodexTurnOf(context, turnInput.providerThread) &&
                !isSpared(context);
              const stoppedSubagents = subagentsOf(turnInput.providerThread).filter(
                ({ parentContext }) => stopsWithThread(parentContext),
              );
              // A goal run spans several root turns, and work an earlier one
              // started can outlive it. So can a subagent's work for any earlier
              // reply, which ends when the whole thread stops.
              const lineageRoots = Array.from(
                new Set([
                  ...(activeTurn === undefined ? [] : [activeTurn]),
                  ...goalTurns,
                  ...[...activeTurnContexts, ...settledTurnContexts].filter(stopsWithThread),
                  ...stoppedSubagents.map(({ parentContext }) => parentContext),
                ]),
              );
              const inLineage = (context: ActiveCodexTurnContext) =>
                (requestedInput.expectedRunAttemptId === undefined ||
                  context.input.attemptId === requestedInput.expectedRunAttemptId) &&
                lineageRoots.some(
                  (root) => context === root || isDescendantCodexTurn(context, root),
                );
              // The reply's own turn comes first, so that it starts nothing more.
              const interruptTargetContexts = [
                ...(activeTurn === undefined ? [] : [activeTurn]),
                ...[...activeTurnContexts, ...settledTurnContexts].filter(
                  (candidate) => candidate !== activeTurn && inLineage(candidate),
                ),
              ];
              const targetNativeId = yield* getNativeThreadId(turnInput.providerThread);
              const threadsToReconcile = new Set<string>();
              const rememberInterruptThread = (providerThread: OrchestrationV2ProviderThread) => {
                const nativeId = providerThread.nativeThreadRef?.nativeId;
                if (nativeId == null) return;
                const remembered = backgroundThreads.get(nativeId);
                if (remembered === undefined) backgroundThreads.set(nativeId, providerThread);
                if (
                  (providerThread.pendingBackgroundTasks?.length ?? 0) > 0 ||
                  (remembered?.pendingBackgroundTasks?.length ?? 0) > 0 ||
                  backgroundRefreshes.has(nativeId)
                )
                  threadsToReconcile.add(nativeId);
              };
              rememberInterruptThread(turnInput.providerThread);
              for (const { providerThread } of [...stoppedSubagents, ...interruptTargetContexts])
                rememberInterruptThread(providerThread);

              /** The commands to end there: those of a spared reply go on with it. */
              const terminalsToStop = Effect.fnUntraced(function* (
                terminals: ReadonlyArray<CodexBackgroundTerminal>,
              ) {
                if (!wholeThreadStop) return [];
                const commands = yield* Ref.get(runningCommandItemsByTurn);
                const spared = [
                  ...(yield* Ref.get(activeTurns)).values(),
                  ...(yield* Ref.get(settledTurns)).values(),
                ].filter(isSpared);
                return terminals.filter(
                  ({ itemId }) =>
                    !spared.some(({ nativeTurnId }) => commands.get(nativeTurnId)?.has(itemId)),
                );
              });
              const reconcileInterruptedThreads = backgroundPermit.withPermit(
                Effect.gen(function* () {
                  for (const nativeId of threadsToReconcile) {
                    let terminals = yield* reconcileBackgroundTerminals(nativeId, true, true);
                    const toStop = yield* terminalsToStop(terminals);
                    if (toStop.length > 0) {
                      for (const terminal of toStop)
                        yield* terminateBackgroundTerminal(nativeId, terminal.processId);
                      terminals = yield* reconcileBackgroundTerminals(nativeId, true, true);
                    }
                    yield* settleMissingBackgroundCommands(nativeId, terminals);
                    if ((yield* terminalsToStop(terminals)).length > 0)
                      return yield* toProtocolError(
                        "Codex still reports running background terminals after Stop.",
                      );
                  }
                }),
              );
              if (interruptTargetContexts.length === 0) {
                // Stop on a settled turn this process retains nothing for
                // (released, restarted, or every command already reported).
                if (requestedInput.requestRuntimeRestart === true || endedRun) {
                  yield* reconcileInterruptedThreads;
                  return;
                }
                return yield* toProtocolError(
                  `Provider turn ${turnInput.providerTurnId} is not active and cannot be interrupted.`,
                );
              }
              const interruptTargets: Array<{
                readonly context: ActiveCodexTurnContext;
                readonly completion: Deferred.Deferred<void>;
              }> = [];
              const isTracked = ({ nativeTurnId }: ActiveCodexTurnContext) =>
                interruptTargets.some(({ context }) => context.nativeTurnId === nativeTurnId);
              const trackInterrupt = Effect.fnUntraced(function* (context: ActiveCodexTurnContext) {
                const made = yield* Deferred.make<void>();
                // Stops that overlap wait for the same end.
                const completion = yield* Ref.modify(turnWaiters, (current) => {
                  const shared = current.get(context.nativeTurnId) ?? made;
                  return [shared, new Map(current).set(context.nativeTurnId, shared)] as const;
                });
                interruptTargets.push({ context, completion });
                yield* Ref.update(interruptingNativeTurns, (current) =>
                  new Set(current).add(context.nativeTurnId),
                );
              });
              /** Turns that began in the lineage after the Stop did, which it reaches too. */
              const trackLateTurns = turnTerminalizationPermit.withPermits(1)(
                Effect.gen(function* () {
                  const late = Array.from((yield* Ref.get(activeTurns)).values()).filter(
                    (context) => inLineage(context) && !isTracked(context),
                  );
                  for (const context of late) yield* trackInterrupt(context);
                  return late;
                }),
              );
              for (const context of interruptTargetContexts) yield* trackInterrupt(context);
              const registeredActiveTurns = yield* Ref.get(activeTurns);
              for (const { context } of interruptTargets) {
                if (registeredActiveTurns.get(context.nativeTurnId) !== context)
                  yield* resolveTurnWaiter(context.nativeTurnId);
              }

              const cleanupInterruptState = (discardCommands: boolean) =>
                Effect.gen(function* () {
                  yield* Ref.update(interruptingNativeTurns, (current) => {
                    const updated = new Set(current);
                    for (const target of interruptTargets) {
                      updated.delete(target.context.nativeTurnId);
                    }
                    return updated;
                  });
                  yield* Ref.update(runningCommandItemsByTurn, (current) => {
                    if (!discardCommands) return current;
                    const updated = new Map(current);
                    for (const target of interruptTargets) {
                      if (settledTurnContexts.includes(target.context)) continue;
                      updated.delete(target.context.nativeTurnId);
                    }
                    return updated;
                  });
                });

              /**
               * Asks Codex to end a turn. A refusal means that the turn just ended by itself, and
               * the answer can be late, so what counts is the end that Codex reports.
               */
              const requestInterrupt = (context: ActiveCodexTurnContext) =>
                Effect.flatMap(getNativeThreadId(context.providerThread), (threadId) =>
                  client.request("turn/interrupt", {
                    threadId,
                    turnId: codexTurnId(context.nativeTurnId),
                  }),
                ).pipe(
                  Effect.catchTag("CodexAppServerRequestError", (cause) =>
                    Effect.logWarning("orchestration-v2.codex-interrupt-refused", {
                      nativeTurnId: context.nativeTurnId,
                      providerSessionId: input.providerSessionId,
                      cause,
                    }),
                  ),
                  Effect.timeoutOption("10 seconds"),
                );
              const finalizeRemainingInterruptLineage = Effect.gen(function* () {
                while (true) {
                  yield* Effect.forEach(
                    yield* trackLateTurns,
                    (context) =>
                      requestInterrupt(context).pipe(
                        Effect.catch((cause) =>
                          Effect.logWarning(
                            "orchestration-v2.codex-remaining-lineage-interrupt-failed",
                            {
                              nativeTurnId: context.nativeTurnId,
                              providerSessionId: input.providerSessionId,
                              cause,
                            },
                          ),
                        ),
                      ),
                    { concurrency: "unbounded", discard: true },
                  );
                  const activeLineage = Array.from((yield* Ref.get(activeTurns)).values()).filter(
                    inLineage,
                  );
                  if (activeLineage.length === 0) return;
                  const completedAt = yield* DateTime.now;
                  for (const context of activeLineage) {
                    yield* finalizeCodexTurn({
                      context,
                      nativeTurnId: context.nativeTurnId,
                      status: "interrupted",
                      completedAt,
                    });
                  }
                }
              });
              const interruptLateTurns = Effect.flatMap(trackLateTurns, (late) =>
                Effect.forEach(late, requestInterrupt, { concurrency: "unbounded", discard: true }),
              );

              yield* Effect.gen(function* () {
                yield* Effect.forEach(
                  interruptTargetContexts,
                  (context) =>
                    Effect.gen(function* () {
                      // A null start timestamp acknowledges a queued turn; Codex cannot interrupt it
                      // until turn/started confirms that the native task exists.
                      if (context.nativeStartReady !== undefined) {
                        const ready = yield* Deferred.await(context.nativeStartReady).pipe(
                          Effect.timeoutOption("10 seconds"),
                        );
                        if (Option.isNone(ready)) {
                          return yield* toProtocolError(
                            "Codex did not start the queued turn within 10 seconds; Stop could not be delivered.",
                          );
                        }
                      }
                      if ((yield* Ref.get(activeTurns)).get(context.nativeTurnId) !== context)
                        return;
                      yield* requestInterrupt(context);
                    }),
                  { concurrency: "unbounded", discard: true },
                );
                const containedTerminalKeys = new Set<string>();
                const attemptedTerminalKeys = new Set<string>();
                const collectTrackedTerminals = (targets: typeof interruptTargets) =>
                  Effect.gen(function* () {
                    const trackedTerminals = new Map<
                      string,
                      { readonly nativeThreadId: string; readonly processId: string }
                    >();
                    const runningItems = yield* Ref.get(runningCommandItemsByTurn);
                    for (const target of targets) {
                      const nativeThreadId = yield* getNativeThreadId(
                        target.context.providerThread,
                      );
                      const items = runningItems.get(target.context.nativeTurnId);
                      for (const item of items?.values() ?? []) {
                        if (item.processId !== undefined) {
                          trackedTerminals.set(`${nativeThreadId}:${item.processId}`, {
                            nativeThreadId,
                            processId: item.processId,
                          });
                        }
                      }
                    }
                    return trackedTerminals;
                  });
                const terminateTrackedTerminals = (targets: typeof interruptTargets) =>
                  Effect.gen(function* () {
                    const trackedTerminals = yield* collectTrackedTerminals(targets);
                    const pendingTerminals = Array.from(trackedTerminals.entries())
                      .filter(([key]) => !containedTerminalKeys.has(key))
                      .sort(
                        ([leftKey], [rightKey]) =>
                          Number(attemptedTerminalKeys.has(leftKey)) -
                          Number(attemptedTerminalKeys.has(rightKey)),
                      );
                    return yield* Effect.forEach(
                      pendingTerminals,
                      ([key, { nativeThreadId, processId }]) =>
                        Effect.gen(function* () {
                          attemptedTerminalKeys.add(key);
                          yield* terminateBackgroundTerminal(nativeThreadId, processId);
                          containedTerminalKeys.add(key);
                        }).pipe(
                          Effect.as({ success: true as const }),
                          Effect.catch((error) =>
                            Effect.succeed({ success: false as const, error }),
                          ),
                        ),
                    );
                  });

                const [, completed] = yield* Effect.all(
                  [
                    terminateTrackedTerminals(interruptTargets),
                    Effect.forEach(
                      interruptTargets,
                      (target) => Deferred.await(target.completion),
                      { concurrency: "unbounded", discard: true },
                    ).pipe(Effect.timeoutOption("10 seconds")),
                  ],
                  { concurrency: "unbounded" },
                );
                if (Option.isNone(completed)) {
                  if (strict)
                    return yield* toProtocolError(
                      "Codex did not acknowledge native termination; workspace retirement remains pending.",
                    );
                  for (const target of interruptTargets) {
                    const context = target.context;
                    if ((yield* Ref.get(activeTurns)).get(context.nativeTurnId) !== context) {
                      continue;
                    }
                    yield* Effect.logWarning("orchestration-v2.codex-interrupt-timeout", {
                      providerSessionId: input.providerSessionId,
                      providerThreadId: context.providerThread.id,
                      providerTurnId: context.providerTurnId,
                      nativeTurnId: context.nativeTurnId,
                    });
                  }
                }

                if (strict) {
                  while (true) {
                    yield* interruptLateTurns;
                    yield* Effect.forEach(
                      interruptTargets,
                      (target) => Deferred.await(target.completion),
                      { concurrency: "unbounded", discard: true },
                    ).pipe(Effect.timeout("10 seconds"));
                    if (![...(yield* Ref.get(activeTurns)).values()].some(inLineage)) break;
                  }
                } else {
                  yield* finalizeRemainingInterruptLineage;
                }

                const terminationResults = yield* terminateTrackedTerminals(interruptTargets);
                const failedTermination = terminationResults.find((result) => !result.success);
                if (failedTermination !== undefined && !failedTermination.success) {
                  return yield* Effect.fail(failedTermination.error);
                }
                for (const target of interruptTargets)
                  rememberInterruptThread(target.context.providerThread);
                if ((backgroundTerminals.get(targetNativeId)?.length ?? 0) > 0)
                  threadsToReconcile.add(targetNativeId);
                // Stop the retained items without rewriting the completed root turn.
                yield* turnTerminalizationPermit.withPermits(1)(
                  Effect.gen(function* () {
                    const completedAt = yield* DateTime.now;
                    for (const target of interruptTargets) {
                      const context = target.context;
                      if ((yield* Ref.get(settledTurns)).get(context.nativeTurnId) !== context)
                        continue;
                      yield* terminalizeRunningCommandItems(
                        context,
                        context.nativeTurnId,
                        "interrupted",
                        completedAt,
                      );
                      yield* terminalizeRunningDynamicTools(
                        context,
                        context.nativeTurnId,
                        "interrupted",
                        completedAt,
                        true,
                      );
                      yield* terminalizeMcpAppCaptures(context, context.nativeTurnId);
                      yield* Ref.update(runningCommandItemsByTurn, (current) => {
                        const updated = new Map(current);
                        updated.delete(context.nativeTurnId);
                        return updated;
                      });
                      yield* releaseSettledTurnIfIdle(context.nativeTurnId);
                    }
                  }),
                );
                yield* reconcileInterruptedThreads;
              }).pipe(
                Effect.onError(() => (strict ? Effect.void : finalizeRemainingInterruptLineage)),
                Effect.onExit((exit) => cleanupInterruptState(!strict || Exit.isSuccess(exit))),
              );
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterInterruptError({
                    driver: CODEX_PROVIDER,
                    providerThreadId: requestedInput.providerThread.id,
                    providerTurnId: requestedInput.providerTurnId,
                    cause,
                  }),
              ),
            ),
          stopSubagent: Effect.fn("CodexAdapterV2.stopSubagent")(
            function* ({ providerThread, nativeTaskId }) {
              const subagent = subagentsOf(providerThread).find(
                ({ task }) => task.nativeTaskRef?.nativeId === nativeTaskId,
              );
              // Nothing runs here of one that this session never took up.
              if (subagent === undefined) return { type: "ended" as const, output: [] };
              const nativeThreadId = yield* getNativeThreadId(subagent.providerThread);
              // Its conversation ends as a chat's does, with the commands it left running and the
              // subagents it started.
              const turn = subagent.turns.at(-1);
              if (turn !== undefined)
                yield* runtime.interruptTurn({
                  providerThread: subagent.providerThread,
                  providerTurnId: turn.providerTurnId,
                  requestRuntimeRestart: true,
                });
              if (isOrchestrationV2WorkActive(subagent.task.status)) {
                // Codex has yet to announce its turn. Without a turn's id, it ends whatever starts.
                yield* client.request("turn/interrupt", { threadId: nativeThreadId, turnId: "" });
                yield* emitSubagentTaskUpdate({ subagent, status: "interrupted" });
              }
              yield* tellOfStoppedSubagent(subagent, nativeThreadId).pipe(Effect.forkIn(scope));
              return {
                type: "ended" as const,
                output: [
                  Effect.sync(() => ({
                    events: [subagentRecordEvent(subagent), subagentRowEvent(subagent)],
                  })),
                ],
              };
            },
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterProtocolError({
                  driver: CODEX_PROVIDER,
                  detail: "Failed to stop a Codex subagent",
                  cause: normalizeCodexCause(cause),
                }),
            ),
          ),
          rejectRuntimeRequest: (requestId, cause) =>
            Ref.get(pendingRuntimeRequests).pipe(
              Effect.flatMap((pending) => {
                const request = pending.get(String(requestId));
                if (request === undefined) return Effect.void;
                const error = new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
                  driver: CODEX_PROVIDER,
                  requestId,
                  cause,
                });
                return request.type === "approval"
                  ? Deferred.fail(request.decision, error).pipe(Effect.asVoid)
                  : Deferred.fail(request.answers, error).pipe(Effect.asVoid);
              }),
            ),
          respondToRuntimeRequest: (requestInput) =>
            Effect.gen(function* () {
              const pending = (yield* Ref.get(pendingRuntimeRequests)).get(
                String(requestInput.requestId),
              );
              if (pending === undefined) {
                return yield* new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
                  driver: CODEX_PROVIDER,
                  requestId: requestInput.requestId,
                  cause: toProtocolError(
                    `No pending Codex runtime request ${requestInput.requestId}.`,
                  ),
                });
              }
              if (pending.type === "approval") {
                if (
                  requestInput.decision === undefined ||
                  !pending.artifacts.turnItem.options?.some(
                    (option) => option.decision === requestInput.decision,
                  )
                ) {
                  return yield* new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
                    driver: CODEX_PROVIDER,
                    requestId: requestInput.requestId,
                    cause: toProtocolError(
                      `Codex approval ${requestInput.requestId} requires an offered decision.`,
                    ),
                  });
                }
                // Remove before unblocking: a simultaneous native terminal must not cancel a recorded answer.
                yield* Ref.update(pendingRuntimeRequests, (current) => {
                  const next = new Map(current);
                  next.delete(String(requestInput.requestId));
                  return next;
                });
                yield* Deferred.succeed(pending.decision, requestInput.decision);
                return;
              }
              if (requestInput.answers === undefined) {
                return yield* new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
                  driver: CODEX_PROVIDER,
                  requestId: requestInput.requestId,
                  cause: toProtocolError(
                    `Codex user input request ${requestInput.requestId} requires answers.`,
                  ),
                });
              }
              yield* Deferred.succeed(pending.answers, requestInput.answers);
            }).pipe(
              Effect.mapError((cause) =>
                isProviderAdapterRuntimeRequestResponseError(cause)
                  ? cause
                  : new ProviderAdapter.ProviderAdapterRuntimeRequestResponseError({
                      driver: CODEX_PROVIDER,
                      requestId: requestInput.requestId,
                      cause,
                    }),
              ),
            ),
          uploadFeedback: (feedbackInput) =>
            Effect.gen(function* () {
              const threadId = yield* getNativeThreadId(feedbackInput.providerThread);
              const response = yield* ensureInitialized.pipe(
                Effect.andThen(
                  client.request("feedback/upload", {
                    classification: "bug",
                    includeLogs: true,
                    ...(feedbackInput.reason ? { reason: feedbackInput.reason } : {}),
                    threadId,
                  }),
                ),
              );
              return { feedbackId: response.threadId };
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterProtocolError({
                    driver: CODEX_PROVIDER,
                    detail: "Failed to upload Codex thread feedback.",
                    payload: cause,
                  }),
              ),
            ),
          desktopToolAttachment: desktopAttachments.read,
          mcpApps,
          reconcileTurn: ({ providerTurnId, outputMissed }) =>
            findRootTurns((context) => context.providerTurnId === providerTurnId).pipe(
              Effect.flatMap((turns) => reconcileRootTurns(turns, outputMissed)),
              Effect.mapError(toReconciliationError),
            ),
          reconcileTurnByAttempt: ({ attemptId, outputMissed, sinceTurnId }) =>
            findRootTurns((context) => context.input.attemptId === attemptId).pipe(
              Effect.flatMap((turns) => {
                const first = turns.findLastIndex(
                  (context) =>
                    context.providerTurnId === sinceTurnId || context.takenOverBy === attemptId,
                );
                return reconcileRootTurns(turns.slice(Math.max(first, 0)), outputMissed);
              }),
              Effect.mapError(toReconciliationError),
            ),
          readThreadSnapshot: (threadInput) =>
            Effect.gen(function* () {
              const threadId = yield* getNativeThreadId(threadInput.providerThread);
              const response = yield* ensureInitialized.pipe(
                Effect.andThen(client.request("thread/read", { threadId, includeTurns: true })),
              );
              return {
                providerThread: {
                  ...threadInput.providerThread,
                  nativeThreadRef: {
                    driver: CODEX_PROVIDER,
                    nativeId: response.thread.id,
                    strength: "strong" as const,
                  },
                  nativeConversationHeadRef: threadInput.providerThread.nativeConversationHeadRef,
                  updatedAt: codexTimestamp(response.thread.updatedAt),
                },
                providerTurns: [],
                messages: [],
                runtimeRequests: [],
                providerPayload: response.thread,
              };
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterReadThreadSnapshotError({
                    driver: CODEX_PROVIDER,
                    providerThreadId: threadInput.providerThread.id,
                    cause,
                  }),
              ),
            ),
          rollbackThread: (threadInput) =>
            Effect.gen(function* () {
              const threadId = yield* getNativeThreadId(threadInput.providerThread);
              const numTurns = yield* resolveCodexRollbackTurnCount(threadInput);
              const nativeConversationHeadRef =
                threadInput.target.type === "provider_turn"
                  ? threadInput.target.providerTurn.nativeTurnRef
                  : null;
              if (numTurns === 0) {
                return {
                  providerThread: {
                    ...threadInput.providerThread,
                    nativeConversationHeadRef,
                    status: "idle" as const,
                  },
                  providerTurns: [],
                  messages: [],
                  runtimeRequests: [],
                };
              }
              // Codex 0.156 can revert paginated history at a turn boundary.
              // Legacy history no longer has a rollback endpoint.
              const { historyMode, loaded } = yield* ensureInitialized.pipe(
                Effect.andThen(readCodexThreadHistoryMetadata(client.raw, threadId)),
              );
              if (historyMode !== "paginated") {
                return yield* new ProviderAdapter.ProviderAdapterRollbackThreadError({
                  driver: CODEX_PROVIDER,
                  providerThreadId: threadInput.providerThread.id,
                  cause: `Cannot roll back Codex thread ${threadId}: the thread uses legacy history, which Codex 0.156 cannot revert.`,
                });
              }
              // `thread/revert` only acts on a thread loaded in this app-server
              // process. After a restart or idle release, load it the same way
              // the next turn would before reverting.
              if (!loaded) {
                yield* client.raw.request("thread/resume", {
                  threadId,
                  excludeTurns: true,
                  ...(yield* threadRuntimeParams(
                    threadInput.providerThread.appThreadId,
                    threadLaunchOptions(threadInput),
                  )),
                });
              }
              const boundaryOrdinal =
                threadInput.target.type === "provider_turn"
                  ? threadInput.target.providerTurn.ordinal
                  : 0;
              const discardedTurns = threadInput.providerThreadTurns
                .filter((turn) => isTerminalProviderTurn(turn) && turn.ordinal > boundaryOrdinal)
                .toSorted((left, right) => left.ordinal - right.ordinal);
              const discardedTurnIds = discardedTurns.flatMap((turn) =>
                turn.nativeTurnRef?.nativeId == null ? [] : [turn.nativeTurnRef.nativeId],
              );
              if (discardedTurnIds.length !== numTurns) {
                return yield* new ProviderAdapter.ProviderAdapterRollbackThreadError({
                  driver: CODEX_PROVIDER,
                  providerThreadId: threadInput.providerThread.id,
                  cause: "Cannot safely rewind a Codex Turn without its native identity.",
                });
              }
              const response = yield* ensureInitialized.pipe(
                Effect.andThen(revertCodexThreadTurns(client, threadId, discardedTurnIds)),
              );
              turnTokenUsageByThread.delete(threadId);
              return {
                providerThread: {
                  ...threadInput.providerThread,
                  nativeThreadRef: {
                    driver: CODEX_PROVIDER,
                    nativeId: response.thread.id,
                    strength: "strong" as const,
                  },
                  nativeConversationHeadRef,
                  status: "idle" as const,
                  updatedAt: codexTimestamp(response.thread.updatedAt),
                },
                providerTurns: [],
                messages: [],
                runtimeRequests: [],
                providerPayload: response.thread,
              };
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterRollbackThreadError({
                    driver: CODEX_PROVIDER,
                    providerThreadId: threadInput.providerThread.id,
                    cause: normalizeCodexCause(cause),
                  }),
              ),
            ),
          forkThread: (threadInput) =>
            Effect.gen(function* () {
              const threadId = yield* getNativeThreadId(threadInput.sourceProviderThread);
              const boundary = yield* resolveCodexForkBoundary(threadInput);
              const response = yield* ensureInitialized.pipe(
                Effect.andThen(
                  client.request("thread/fork", {
                    threadId,
                    threadSource: AGENT_RUNTIME_CODEX_THREAD_SOURCE,
                    ...(boundary.lastTurnId === undefined
                      ? {}
                      : { lastTurnId: boundary.lastTurnId }),
                    ...(yield* threadRuntimeParams(
                      threadInput.targetThreadId,
                      threadInput,
                      threadInput.sourceProviderThread.appThreadId ?? undefined,
                    )),
                    // Forks only need identity and live metadata; paginated history stays on demand.
                    excludeTurns: true,
                    ...(threadInput.ephemeral ? { ephemeral: true } : {}),
                  }),
                ),
                Effect.mapError(
                  (cause) =>
                    new ProviderAdapter.ProviderAdapterForkThreadError({
                      driver: CODEX_PROVIDER,
                      providerThreadId: threadInput.sourceProviderThread.id,
                      cause: normalizeCodexCause(cause),
                    }),
                ),
              );
              let forkedThread = response.thread;
              if (boundary.rollbackTurnCount > 0) {
                // Reached only when the selected source turn has no native
                // turn reference, so the fork had to be taken at head and then
                // trimmed with the paginated history API.
                const { historyMode } = yield* ensureInitialized.pipe(
                  Effect.andThen(readCodexThreadHistoryMetadata(client.raw, response.thread.id)),
                );
                if (historyMode !== "paginated") {
                  return yield* new ProviderAdapter.ProviderAdapterForkThreadError({
                    driver: CODEX_PROVIDER,
                    providerThreadId: threadInput.sourceProviderThread.id,
                    cause: `Cannot fork Codex thread ${threadId} at provider turn ${threadInput.providerTurnId}: the source turn has no native Codex turn reference, and the forked thread uses legacy history which Codex 0.156 cannot revert.`,
                  });
                }
                forkedThread = (yield* ensureInitialized.pipe(
                  Effect.andThen(
                    revertCodexThread(client, response.thread.id, boundary.rollbackTurnCount),
                  ),
                  Effect.mapError(
                    (cause) =>
                      new ProviderAdapter.ProviderAdapterForkThreadError({
                        driver: CODEX_PROVIDER,
                        providerThreadId: threadInput.sourceProviderThread.id,
                        cause: normalizeCodexCause(cause),
                      }),
                  ),
                )).thread;
              }
              return providerThreadFromCodexThread({
                appThreadId: threadInput.targetThreadId,
                idAllocator,
                ownerNodeId: threadInput.ownerNodeId ?? null,
                providerSessionId: input.providerSessionId,
                providerInstanceId: adapterOptions.instanceId,
                thread: forkedThread,
                forkedFrom: {
                  providerThreadId: threadInput.sourceProviderThread.id,
                  ...(threadInput.providerTurnId === undefined
                    ? {}
                    : { providerTurnId: threadInput.providerTurnId }),
                },
              });
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderAdapter.ProviderAdapterForkThreadError({
                    driver: CODEX_PROVIDER,
                    providerThreadId: threadInput.sourceProviderThread.id,
                    cause: normalizeCodexCause(cause),
                  }),
              ),
            ),
        };
        return runtime;
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapter.ProviderAdapterOpenSessionError({
              driver: CODEX_PROVIDER,
              providerSessionId: input.providerSessionId,
              cause,
            }),
        ),
      ),
  });
});
