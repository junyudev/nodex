/** Canonical execution contracts; renderer consumers must use type-only imports. */
export {
  CodexPackageUnavailableReason,
  CodexSettings,
  CHAT_IMAGE_MAX_BYTES,
  ChatImageOriginal,
  ChatImageAttachment,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  getProviderAttachmentLimitError,
  ANTIGRAVITY_DEFAULT_MODEL,
  DEFAULT_RUNTIME_MODE,
  RUNTIME_MODE_RANK,
  isForegroundRunStatus,
  requiresRuntimeMessageAdmission,
} from "@nodex/runtime-contracts";
export type {
  OrchestrationV2AppThread,
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
  OrchestrationV2DomainEvent,
  OrchestrationV2StoredEvent,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadHistoryPage,
  ModelSelection,
  ProviderInstanceId,
  RuntimeMode,
  ProviderApprovalDecision,
  ThreadId,
  RunId,
  ProjectId,
} from "@nodex/runtime-contracts";

export type {
  HostCliShell,
  HostDesktopTools,
  HostTurnPreparation,
} from "@nodex/provider-core/server/ExecutionHost";
export type * from "./Interface.ts";
export {
  EXECUTION_ACTIVITY_MAX_POINT_READS,
  MESSAGE_TURNS_READ_LIMIT,
  SUBAGENT_OVERVIEW_BATCH_LIMIT,
  SUBAGENT_OVERVIEW_MAX_PAGE_SIZE,
} from "./ActivityLimits.ts";
export type { AgentRuntimeBootstrap } from "./Bootstrap.ts";
export {
  AGENT_RUNTIME_CODEX_THREAD_SOURCE,
  isAgentRuntimeCodexThreadSource,
} from "./CodexThreadSource.ts";
export { AGENT_RUNTIME_STRUCTURED_GENERATION_MAX_TIMEOUT_MS } from "./TextGenerationLimits.ts";
export { isAgentRuntimeCancellableRequest, isAgentRuntimeWatchedRead } from "./WatchedReads.ts";
export {
  AGENT_RUNTIME_NATIVE_IMPORT_MAX_TIMEOUT_MS,
  NATIVE_THREAD_IMPORT_OPERATION_PREFIX,
} from "./NativeImportLimits.ts";

export type * from "./AcpManagementContract.ts";
export type * from "./WindowsSandboxContract.ts";
export { decodeAgentAcpFailure } from "./AcpFailureContract.ts";

export {
  asDesktopRecord,
  codexDesktopToolItemActivity,
  parseDesktopIdentifier,
  parseDesktopToolActivity,
  type BrowserUsePipSurface,
  type DesktopToolActivity,
} from "@nodex/provider-core/server/desktopToolActivity";

export {
  isProviderDriverKind,
  isProviderInstanceId,
  PROVIDER_SLUG_MAX_CHARS,
  PROVIDER_SLUG_PATTERN,
  type ProviderInstanceRef,
} from "@nodex/runtime-contracts";
export { isolatedClaudeProbe, type ClaudeCodeReadiness } from "./ClaudeCodeReadiness.ts";
