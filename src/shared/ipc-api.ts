import type { GitHubMediaResult } from "./github-media";
import type {
  InstructionFileDocument,
  InstructionFileResult,
  InstructionFileSaveResult,
  InstructionFilesChangedEvent,
  InstructionFilesInput,
  InstructionFilesSnapshot,
} from "./instruction-files";
import type {
  VisualAppearance,
  VisualCaptureResult,
  VisualGrant,
  VisualPageContext,
  VisualPreviewInput,
  VisualPreviewResult,
  VisualQueryRefreshInput,
  VisualQueryRefreshResult,
} from "./visual/bridge";
import type { VisualDiagnostic, VisualFigure, VisualRows } from "./visual/contract";
import type {
  GitHubPullRequestFilesResult,
  GitHubThreadCommand,
  GitHubThreadCommandResult,
  GitHubThreadReadResult,
  GitHubThreadRef,
  GitHubThreadSummariesResult,
} from "./github-thread";
import type { DeepLinkOpenEvents } from "./nodex-deeplink";
import type { AgentProfile, AgentProfilesUpdate } from "./agents/profiles";
import type { ChangelogFeed } from "./changelog-feed";
import type { ProfileAgentDriver } from "./agents/registry";
import type { CodexExecutableSettings } from "./codex-executable-settings";
import type { FindPhase, FindRequest, FindResponse } from "./find";
import type { PluginAppIpcApi, PluginAppViewEvent } from "./agent-plugins/ipc";
import type {
  SkillInput,
  SkillResult,
  SkillDocument,
  SkillSaveResult,
  SkillTransferResult,
  SkillInventorySnapshot,
  SkillsChangedEvent,
} from "./skill-inventory";
import type { SpaceAdministrationIpcApi } from "./space-administration";
import type {
  InsightsContentSnapshot,
  InsightsHistoryAccess,
  InsightsOrigin,
  InsightsUsageSnapshot,
} from "./insights";
import type { SpaceConnectionIpcApi } from "./space-connection";
import type { PluginManagementIpcApi, PluginManagementChanged } from "./codex-plugin-management";
import type { WorkspaceFileSaveDataInput } from "./native-file-save";
import type { NativeResourceData, NativeResourceReadInput } from "./native-resource";
import type { McpAppDataIpcApi } from "./mcp-app/mcp-app-data";
import type { AgentAccountIpcApi } from "./agent-accounts-api";
import type { AcpIpcApi } from "./acp-api";
import type { AgentsMapReadInput, AgentsMapSnapshot } from "./agents-map";
import type { AgentRuntimeIpcApi } from "./agent-runtime-api";
import type { RendererFrameHealth } from "./diagnostics/frame-health";
import type { AgentModelCatalog, AgentModelCatalogInput } from "./agent-model-catalog";
import type {
  CodexVisualizationStateIdentity,
  CodexVisualizationWidgetState,
  CodexVisualizationStateWriteInput,
  CodexVisualizationStateWriteResult,
} from "./codex-visualization-state";
import type {
  CodexHomeSettingsSnapshot,
  CodexHomeSettingsUpdateInput,
} from "./codex-home-settings";
import type { CodexRendererResumePreparation } from "./codex-renderer-resume";
import type {
  CodexRendererRequestCaller,
  CodexRendererNativeRequestInput,
  CodexRendererRequestAbandonment,
} from "./codex-renderer-request";
import type {
  FileSearchEvent,
  FileSearchSessionRef,
  FileSearchStartInput,
  FileSearchUpdateInput,
} from "./file-search";
import type {
  CodexAppHandoffOperation,
  CodexThreadHandoffSnapshot,
  ThreadExecutionHandoffInput,
  ThreadExecutionLocationView,
} from "./codex-thread-handoff";
import type { CodexTurnPresentationCaptureInput } from "./nodex-app-tools/turn-presentation";
import type { CodexTurnPresentationTicket } from "./schemas/agent-runtime-api";
import type {
  WorkbenchAgentCancel,
  WorkbenchAgentReply,
  WorkbenchAgentRequest,
  WorkbenchWindowReference,
} from "./nodex-app-tools/workbench";
import type { DictationTextResult } from "./dictation-diagnostics";
import type { ClaudeDiscoveryInput, ClaudeModelCatalogInput } from "./claude-models";
import type { AgentSessionConfigSelectOption } from "./agent-conversation";
import type { ReadFileBytesInput, SaveFileInput } from "./library-files";
import type { ThreadBackgroundTerminal } from "@nodex/codex-app-server-protocol/v2/ThreadBackgroundTerminal";
import type { CodexPersistedHistorySearchReadPage } from "./codex-persisted-history-search";

import type { GitRepositoryIdentity } from "./git-repository-identity";
import type { ContentRoutingContext } from "./content-routing-context";
import type { LocalPathPresentationContext } from "./local-path-presentation";
import type {
  ManagedAssetImageBytes,
  ManagedAssetUploadInput,
  ManagedCanvasImageMaterializationResult,
  ManagedImageSaveResult,
  ManagedResourceSaveResult,
} from "./managed-assets";
import type {
  DocumentAwarenessPublishAck,
  DocumentAwarenessPublishRequest,
  DocumentSyncApplyCommandResult,
  DocumentSyncApplyRequest,
  DocumentSyncCommandResult,
  DocumentSyncRealtimeEvent,
  DocumentSyncRequest,
  DocumentSyncResponse,
  DocumentSyncSubscribeRequest,
  DocumentSyncSubscriptionAck,
  DocumentSyncUnsubscribeAck,
  ProjectScopedDocumentAwarenessPublishRequest,
  ProjectScopedDocumentSyncApplyRequest,
  ProjectScopedDocumentSyncRequest,
  ProjectScopedDocumentSyncSubscribeRequest,
} from "./block-documents/document-sync";
import type {
  CanvasSceneMutationCommandResult,
  CanvasSceneMutationRequest,
  CanvasSceneSubscribeRequest,
  CanvasSceneSubscriptionCommandResult,
  CanvasSceneSyncCommandResult,
  CanvasSceneSyncRequest,
} from "./block-documents/canvas-scene-sync";
import type {
  CanvasSceneCompactionCommandResult,
  CanvasSceneCompactionReadCommandResult,
  CanvasSceneCompactionReadRequest,
  CanvasSceneCompactionRequest,
} from "./block-documents/canvas-scene-maintenance";
import type {
  CanvasPresenceCommandResult,
  CanvasPresencePublishRequest,
} from "./block-documents/document-presence";
import type {
  LibraryAccessedDocumentDescriptor,
  ProjectAccessedDocumentDescriptor,
} from "./block-documents/contracts";
import type {
  BlockTransferCommandResult,
  BlockTransferPresentationPlanResult,
  BlockTransferUndoCommandResult,
} from "./block-transfer";
import type { ProjectionCursor } from "./projection-stream";
import type {
  PublicBlockTransferIntent,
  PublicBlockTransferUndoIntent,
} from "./block-transfer-transport";
import type {
  DocumentMutationRequest,
  DocumentOperationCommandResult,
} from "./block-documents/document-operations";
import type {
  CreateDocumentVersionCheckpoint,
  CreatedDocumentVersionSummary,
  DocumentVersionDetail,
  DocumentVersionSummary,
  GetDocumentVersion,
  ListDocumentVersions,
} from "./block-documents/document-history";
import type { DocumentHistoryCommandResult } from "./block-documents/document-history-transport";
import type {
  BlockPropertyMutationCommandResultV2,
  BlockPropertyMutationRequestV2,
  LibraryBlockPropertyMutationCommandResultV2,
  LibraryBlockPropertyMutationRequestV2,
} from "./block-property-mutations-v2";
import type {
  SessionSidebarPlacement,
  SidebarSectionItemWindow,
  SidebarSectionItemWindowInput,
  SidebarSectionItemRef,
  SidebarSectionSummary,
  SidebarSectionWindow,
  SidebarSectionWindowInput,
} from "./sidebar-sections";
import type {
  DatabaseApplyResultV2,
  DatabaseApplyV2,
  DatabaseModuleReadRequestV2,
  DatabaseModuleReadResultV2,
  LibraryDatabaseModuleReadRequestV2,
  LibraryDatabaseModuleReadResultV2,
  LibraryDatabaseApplyV2,
  LibraryDatabaseApplyResultV2,
} from "./database-module-v2";
import type {
  LibraryModuleApplyRequest,
  LibraryModuleApplyResult,
  LibraryModuleReadRequest,
  LibraryModuleReadResult,
  LibraryRouteTarget,
} from "./library-module";
import type {
  FileBytes,
  PickFilesInput,
  PickFilesResult,
  PreparedFileBlob,
  PrepareDroppedFilesInput,
  PrepareDroppedFilesResult,
  PrepareFileBlobInput,
  SaveFileResult,
} from "./file-resources";
import type { DatabaseChangeEvent } from "./database-events";
import type {
  PageLifecycleMutationCommandResultV2,
  PageLifecycleMutationRequestV2,
} from "./page-lifecycle-v2";
import type { PageLifecyclePreflightResultV2 } from "./page-lifecycle-v2-runtime";
import type { ListPageHistoryRequest } from "./page-history";
import type { PageHistoryCommandResult } from "./page-history-transport";
import type { LibraryPageDetailResult, PageDetailResult } from "./page-detail";
import type { AdditionalDocumentCommandResult } from "./additional-document-commands";
import type { PublicAdditionalDocumentCommandRequest } from "./additional-document-command-transport";
import type { PageTargetReadModel, ResolvePageTargetInput } from "./page-targets";
import type { ResourceLocationReadModel } from "./resource-locations";
import type { DatabaseViewReadModel, ReadDatabaseViewReferenceInput } from "./database-views";
import type {
  CodexSidebarThreadMoveInput,
  CodexSidebarThreadMoveResult,
} from "./codex-sidebar-thread-move";
import type {
  CodexHooksChangedEvent,
  CodexHooksListInput,
  CodexHooksListResponse,
  CodexHooksStateUpdateInput,
} from "./codex-hooks";
import type {
  AgentImportApplyInput,
  AgentImportResult,
  AgentImportScan,
  AgentImportScanInput,
} from "./agent-import";
import type {
  NativeConversationImportInput,
  NativeConversationImportPreviewResult,
  NativeConversationImportPreviewInput,
  NativeConversationImportOutcome,
  NativeSessionCatalogInput,
  NativeSessionCatalogPage,
} from "./native-session-catalog";
import type { ThirdPartyNotices } from "./third-party-notices";
import type {
  CreatePastedTextAttachmentInput,
  CreatePastedTextAttachmentResult,
  ReadPastedTextAttachmentInput,
  RemovePastedTextAttachmentInput,
} from "./pasted-text-attachments";
import type {
  CodexForkBrowserSidePanelSnapshot,
  CodexForkBrowserTransferConsumeInput,
  CodexForkBrowserSceneContext,
} from "./codex-fork-browser-transfer";
import type {
  CodexUserInputAutoResolutionChange,
  CodexUserInputAutoResolutionEntry,
  CodexUserInputAutoResolutionTarget,
} from "./codex-user-input-auto-resolution";
import type {
  DictationSurface,
  DictationSettings,
  DictationSettingsPatch,
  GlobalDictationPermissionSnapshot,
  MicrophoneAccessResult,
  MicrophoneAccessStatus,
} from "./dictation";
import type {
  DictationRecordingAppendInput,
  DictationRecordingAudio,
  DictationRecordingCreateInput,
  DictationRecordingFinalizeInput,
  DictationRecordingMetadata,
  DictationRecordingSetTranscriptInput,
  DictationRecordingSetDiagnosticsInput,
} from "./dictation-history";

import type {
  AcpAgentSettings,
  BackupRecord,
  BackupCapacity,
  SnapshotStorageOptimization,
  BackupSettings,
  DiagnosticsSettings,
  HistorySettings,
  AppUpdateSettings,
  AppUpdateStatus,
  CodexAccountSnapshot,
  CodexRateLimitResetInput,
  CodexRateLimitResetResult,
  CodexCanonicalOptionPickerResponse,
  CodexBackgroundProcessRow,
  CodexBackgroundProcessRunActionInput,
  CodexSubagentOverviewReadInput,
  CodexSubagentOverviewWindow,
  CodexSelectedSubagentHydrateInput,
  CodexSelectedSubagentHydrateResult,
  CodexConversationSnapshot,
  CodexConnectionState,
  CodexDeveloperInstructionSettings,
  CodexGitSettings,
  CodexDictationStateSnapshot,
  CodexConversationImageAssetResolveInput,
  CodexConversationImageAssetResolveResult,
  CodexVisualizationReadInput,
  CodexVisualizationReadResult,
  CodexVisualizationOpenExternalInput,
  CodexVisualizationConsumeGestureInput,
  ProtocolDynamicToolCallResponse,
  CodexConversationThreadSettingsPatch,
  CodexPersonality,
  CodexEvent,
  AutomationRunsInboxResponse,
  AutomationRunArchiveInput,
  AutomationRunsUpdatedEvent,
  AutomationRunUnarchiveInput,
  AutomationRunMutationResponse,
  AutomationRunReadStateInput,
  AutomationInboxItem,
  CodexHeartbeatAutomationThreadStateChangedInput,
  CodexHeartbeatAutomationsEnabledChangedInput,
  AutomationChangedEvent,
  AutomationCreateInput,
  AutomationDeleteInput,
  AutomationDeleteResponse,
  AutomationListResponse,
  AutomationMutationResponse,
  AutomationRunNowInput,
  AutomationRunNowResponse,
  AutomationUpdateInput,
  CodexSidebarRefreshPolicy,
  CodexSidebarRefreshReason,
  CodexSidebarSnapshot,
  CodexSidebarSyncResult,
  GitActionCancelInput,
  GitActionCancelResult,
  GitActionMutationResult,
  GitCommitMessageGenerateInput,
  GitCommitMessageGenerateResult,
  GitCommitInput,
  GitPullRequestMessageGenerateInput,
  GitPullRequestMessageGenerateResult,
  GitPushInput,
  GhPrCreateInput,
  GhPrMutationResult,
  GhPrStatusRequest,
  GhPrStatusResult,
  CodexComposerAppshotCaptureInput,
  CodexComposerAppshotContext,
  CodexComposerAppshotTargetResult,
  CodexComposerChatGptConversationListInput,
  CodexComposerChatGptConversationListResult,
  CodexComposerPlugin,
  CodexComposerPluginActivateInput,
  CodexComposerPluginListInput,
  CodexComposerSiteListResult,
  CodexComposerSkill,
  CodexComposerSkillListInput,
  CodexHostMessage,
  CodexMcpServerElicitationResponse,
  CodexProtocolRequestId,
  CodexSteerTurnInput,
  CodexSteerTurnResult,
  CodexSideChatStartInput,
  CodexSideChatStartResult,
  CodexThreadGoalDraftInput,
  CodexThreadGoalMaterializedDraft,
  CodexThreadSummary,
  CodexThreadSummaryWindow,
  CodexThreadSummaryWindowInput,
  ProtocolAppInfo,
  ProtocolExperimentalFeature,
  ProtocolMcpResourceReadParams,
  ProtocolMcpResourceReadResponse,
  ProtocolMcpServerToolCallParams,
  ProtocolMcpServerToolCallResponse,
  ProtocolListMcpServerStatusResponse,
  CodexTurnStartOptions,
  ManagedWorktreeRecord,
  ThreadWorkspaceAvailability,
  ManagedWorktreeRestoreResult,
  ManagedWorktreeSettings,
  CodexExecutionHostSettings,
  WorktreeEnvironmentOption,
  WorktreeEnvironmentConfigRecord,
  WorktreeEnvironmentSaveResult,
  WorktreeEnvironmentSettingsSnapshot,
  UpdateWorktreeEnvironmentConfigInput,
  UpdateManagedWorktreeSettingsInput,
  UpdateCodexExecutionHostSettingsInput,
  UpdateCodexDeveloperInstructionSettingsInput,
  UpdateCodexGitSettingsInput,
  PageOccurrence,
  ClipboardPastePayload,
  PageOccurrenceActionInput,
  PageOccurrenceCompleteInput,
  PageOccurrenceMutationResult,
  PageOccurrenceUpdateInput,
  DatabasePage,
  DatabasePageSummary,
  PageSearchMetadataSnapshot,
  BackupJobStatus,
  BackupStartResult,
  CreateBackupCommandInput,
  Project,
  ProjectActivitySummaryResult,
  SessionLinkedPageSummaryInput,
  SessionLinkedPageSummaryResult,
  PageChatActivitySummaryInput,
  PageChatActivitySummaryResult,
  PageChatLinkInput,
  PageChatWindow,
  PageChatWindowInput,
  ProjectWindow,
  ProjectWindowInput,
  ProjectUpdateCommandInput,
  ProjectSession,
  ProjectSessionSettledResult,
  SessionFolder,
  ProjectSessionForkInput,
  ProjectSessionForkResult,
  ProjectSessionSummaryWindow,
  SessionSideChatWindow,
  SessionSideChatWindowInput,
  ProjectSessionSummaryWindowInput,
  ProjectSessionThreadLink,
  ProjectSessionThreadLinkInput,
  RestoreBackupInput,
  RestoreBackupResult,
  TelemetrySettings,
  TerminalAttachRequest,
  TerminalAttachedEvent,
  TerminalCreateRequest,
  TerminalDataEvent,
  TerminalErrorEvent,
  TerminalExitEvent,
  TerminalInitLogEvent,
  TerminalRunActionRequest,
  TerminalSessionSnapshot,
  TerminalSize,
  TerminalTakeOverViewRequest,
  TerminalViewLeaseRevokedEvent,
  TerminalViewLeaseResult,
  ThreadNotificationSettings,
  UpdateAcpAgentSettingsInput,
  UpdateDiagnosticsSettingsInput,
  UpdateTelemetrySettingsInput,
  UpdateBackupSettingsInput,
  UpdateAppUpdateSettingsInput,
  UpdateHistorySettingsInput,
  UpdateThreadNotificationSettingsInput,
  UpdateWindowRestoreSettingsInput,
  WindowRestoreSettings,
  DesktopNotificationActionInvocation,
  WorkspaceDirectoryEntriesInput,
  WorkspaceDirectoryEntriesResult,
  WorkspaceFileBinaryReadResult,
  WorkspaceFileBinaryReadInput,
  WorkspaceFileMetadataInput,
  WorkspaceFileMetadata,
  WorkspaceFileReadResult,
  WorkspaceFileRequest,
  WorkspaceFileTextReadInput,
  WorkspaceFileWatchStartResult,
  WorkspaceFileWatchStopInput,
  WorkspaceFileWriteInput,
  WorkspaceFileWriteResult,
} from "./types";
import type {
  ProjectCreateCommandInput,
  ProjectLifecycleCommandInput,
  ProjectLifecycleCommandRejected,
  ProjectLifecycleCommittedValue,
  ProjectPinnedCommandInput,
  ProjectPinnedOrderCommandInput,
  ProjectReorderCommandInput,
  ProjectSessionArchiveCommandInput,
  ProjectSessionClaimDraftCommandInput,
  ProjectSessionCreateCommandInput,
  ProjectSessionDeleteCommandInput,
  ProjectSessionEnsureDefaultDraftCommandInput,
  ProjectSessionPinnedCommandInput,
  ProjectSessionRenameCommandInput,
  ProjectSessionPlaceCommandInput,
  ProjectSessionUnreadCommandInput,
  ProjectSessionSettledCommandInput,
  ProjectSessionsSettleIdleCommandInput,
  ProjectSessionSnoozeCommandInput,
  ProjectSessionOpenedCommandInput,
  ProjectSessionUpdateCommandInput,
  SidebarSectionCreateCommandInput,
  SidebarSectionDeleteCommandInput,
  SidebarSectionMoveItemCommandInput,
  SidebarSectionRenameCommandInput,
  SidebarSectionReorderCommandInput,
  SidebarSectionRestoreCommandInput,
  SidebarSectionSessionCreateCommandInput,
  SidebarSectionSessionsArchiveCommandInput,
  SidebarSectionSessionsReorderCommandInput,
} from "./workspace-catalog-commands";
import type {
  DatabaseListWindowInput,
  DatabaseListWindowSnapshot,
  DatabaseViewGroupsInput,
  DatabaseViewGroupsSnapshot,
  DatabaseViewWindowInput,
  DatabaseViewWindowSnapshot,
  LibraryDatabaseListWindowSnapshot,
  LibraryDatabaseViewGroupsSnapshot,
  LibraryDatabaseViewWindowSnapshot,
} from "./database-views";
import type { CoreLocalCommitResult, CoreResult } from "./core-result";
import type { NativeContextMenuItem, NativeContextMenuOptions } from "./native-context-menu";
import type {
  CodexPendingWorktreeCreateInput,
  CodexPendingWorktreeCreateResult,
  CodexPendingWorktreeEntry,
  CodexPendingWorktreeThreadResolution,
  CodexPendingWorktreeWarningEvent,
  CodexPendingWorktreesChangedEvent,
} from "./codex-pending-worktree";
import type {
  RemoteHostedPipHostLayout,
  RemoteHostedPipRevisionEvent,
  RemoteHostedPipTaskStateSnapshot,
  RemoteHostedPipTaskVisibilityInput,
} from "./remote-hosted-pip";
import type {
  WindowSessionBootstrap,
  WindowSessionBounds,
  WindowSessionNewWindowRequest,
  WindowSessionSaveLayoutInput,
} from "./window-session";
import type { FileLinkOpenerId, FileLinkTarget } from "./file-link-openers";
import type {
  CommandKeybindingMutationResult,
  CommandKeybindingUpdate,
  CommandKeymapState,
  KeyboardLayoutSnapshot,
} from "./command-keybindings";
import type { GlobalDictationRendererEvent } from "./global-dictation";
import type {
  BrowserBrowsingDataClearResult,
  BrowserBrowsingDataKind,
  BrowserLocalServerPreferences,
  BrowserLocalServerPreferencesUpdate,
  BrowserSidebarBrowserUseCaptureSurfaceEvent,
  BrowserSidebarBrowserUseViewportEvent,
  BrowserSidebarRuntimeSnapshot,
  BrowserSidebarContextMenuActionEvent,
  BrowserSidebarImageDragStateEvent,
  BrowserSidebarDestroyWebviewRequest,
  BrowserSidebarBrowserUseStateSnapshot,
  BrowserSidebarCommand,
  BrowserSidebarCommandResult,
  BrowserSidebarLocalServersSnapshot,
  BrowserSidebarLocalServerThumbnailRequest,
  BrowserSidebarLocalServerThumbnailResult,
  BrowserSidebarOpenNewTabRequest,
  BrowserSidebarOpenSurfaceRequest,
  BrowserSidebarStateSnapshot,
  BrowserSidebarTabIdentity,
  BrowserUsePageClosedEvent,
  BrowserUsePresentationRequest,
  BrowserSidebarWebviewAttached,
  BrowserSidebarWebviewDestroyed,
  BrowserSidebarWebviewHostCreated,
  BrowserUseCursorState,
} from "./browser-sidebar";
import type {
  BrowserDownloadActionRequest,
  BrowserDownloadActionResult,
  BrowserDownloadsSnapshot,
} from "./browser-download";
import type {
  BrowserContactInfo,
  BrowserContactInfoFillInput,
  BrowserContactInfoUpsertInput,
  BrowserCredentialActionResult,
  BrowserCredentialCandidateActionInput,
  BrowserCredentialFillInput,
  BrowserCredentialGenerateInput,
  BrowserCredentialListInput,
  BrowserCredentialSaveCandidate,
  BrowserCredentialSummary,
  BrowserExtensionSummary,
  BrowserExtensionsSnapshot,
  BrowserHistoryListInput,
  BrowserHistorySnapshot,
  BrowserProfileCapabilities,
  BrowserProfileImportInput,
  BrowserProfileImportResult,
  BrowserSiteInfo,
  ImportableBrowserProfile,
} from "./browser-profile";
import type {
  BrowserAnnotationRoutedAnchorUpdateEvent,
  BrowserAnnotationRoutedSelectionEvent,
} from "./browser-annotation";
import type {
  BrowserUseOriginRuleUpdate,
  BrowserUsePolicyModesUpdate,
  BrowserUsePolicySnapshot,
} from "./browser-use-policy";
import type { ComputerUseSettingsSnapshot, ComputerUseSoundMode } from "./computer-use-settings";
import type {
  ChromeControlRuntimeSnapshot,
  ChromeControlSettingsAction,
} from "./chrome-control-settings";
import type {
  FeedbackUploadParams,
  FeedbackUploadResponse,
  ThreadGoal,
} from "@nodex/codex-app-server-protocol/v2";
import type {
  ClaimedClipboardPresentationWriteInput,
  ClaimedClipboardPresentationWriteResult,
  StructuralClipboardAwaitInput,
  StructuralClipboardBeginInput,
  StructuralClipboardLifecycleResult,
  StructuralClipboardResolution,
  StructuralClipboardSettleInput,
  StructuralClipboardWriteInput,
  StructuralClipboardWriteResult,
} from "./clipboard-paste";

export type ClipboardWriteImageResult = { ok: true } | { ok: false; message: string };

export interface ComposerPickedFile {
  label: string;
  path: string;
  bytes?: number;
  mimeType?: string;
  imageDataUrl?: string;
}

export interface BoardChangeEvent {
  projectId: string;
  storeEpoch?: string;
  commitSeq?: number;
  changeType: string;
  columnId: DatabasePage["status"];
  status: DatabasePage["status"];
  pageId?: string;
  summary?: DatabasePageSummary;
  mutationId?: string;
  metrics?: {
    workerDurationMs?: number;
    queueWaitMs?: number;
    transactionMs?: number;
  };
}

export type ProjectSessionChangeType =
  | "create"
  | "update"
  | "delete"
  | "move"
  | "reorder"
  | "pin"
  | "archive"
  | "unarchive"
  | "unread"
  | "link"
  | "thread";

export type ProjectSessionInvalidationScope =
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "projectless" }
  | { readonly kind: "all" };

export type ProjectSessionDetailInvalidation =
  | { readonly kind: "sessions"; readonly sessionIds: readonly string[] }
  | { readonly kind: "all" };

export interface ProjectSessionsChangeEvent {
  /** Core's commit revision and the catalog surfaces affected by this change. */
  readonly catalog?: {
    readonly kind: "rows" | "observation" | "structure";
    readonly revision: number;
    readonly pageIds: readonly string[];
    readonly threadIds: readonly string[];
  };
  readonly summaryScopes: readonly ProjectSessionInvalidationScope[];
  readonly detailInvalidation: ProjectSessionDetailInvalidation;
  readonly changeType: ProjectSessionChangeType;
}

export interface ProjectsChangeEvent {
  projectId?: string;
  changeType:
    | "create"
    | "update"
    | "metadata"
    | "sources"
    | "lifecycle"
    | "delete"
    | "reorder"
    | "pin";
}

export type PersistedAtomState = Record<string, unknown>;

/** Main-internal compatibility input for values that are not renderer mutations. */
export interface PersistedAtomUpdate {
  key: string;
  value: unknown;
}

export interface PersistedAtomSnapshot {
  revision: number;
  values: PersistedAtomState;
}

export interface PersistedAtomMutation extends PersistedAtomUpdate {
  mutationId: string;
}

export interface PersistedAtomEvent extends PersistedAtomMutation {
  revision: number;
  originRendererId: string | null;
}

export interface WorkspacePickDirectoryInput {
  title?: string;
  createDirectory?: boolean;
}

export interface RendererDiagnosticsLogInput {
  message: string;
  fields?: Record<string, unknown>;
}

import type {
  MiniCompanionEvent,
  MiniIpcApi,
  MiniPresentationEvent,
  MiniPreviews,
  MiniSeen,
  MiniSettings,
} from "./mini";

export interface IpcApi
  extends
    MiniIpcApi,
    AgentRuntimeIpcApi,
    AcpIpcApi,
    AgentAccountIpcApi,
    PluginManagementIpcApi,
    PluginAppIpcApi,
    McpAppDataIpcApi,
    SpaceConnectionIpcApi,
    SpaceAdministrationIpcApi {
  "agent-runtime:agents-map:read": {
    args: [input: AgentsMapReadInput];
    result: AgentsMapSnapshot;
  };
  "codex:turn-presentation:capture": {
    args: [input: CodexTurnPresentationCaptureInput];
    result: CodexTurnPresentationTicket | undefined;
  };
  "workbench-agent:register": {
    args: [input: { ownerId: string }];
    result: WorkbenchWindowReference;
  };
  "workbench-agent:release": { args: [reference: WorkbenchWindowReference]; result: void };
  "workbench-agent:reply": { args: [reply: WorkbenchAgentReply]; result: boolean };
  "remote-hosted-pip:host-layout:report": {
    args: [layout: RemoteHostedPipHostLayout | null];
    result: boolean;
  };
  "remote-hosted-pip:snapshot": { args: []; result: RemoteHostedPipTaskStateSnapshot };
  "remote-hosted-pip:task-visibility:set": {
    args: [input: RemoteHostedPipTaskVisibilityInput];
    result: RemoteHostedPipTaskStateSnapshot;
  };
  "settings:open-at-login:get": { args: []; result: import("./open-at-login").OpenAtLoginStatus };
  "settings:open-at-login:set": {
    args: [enabled: boolean];
    result: import("./open-at-login").OpenAtLoginResult;
  };
  "settings:open-at-login:open-system-settings": { args: []; result: void };
  "app:startup-failure-evidence": {
    args: [];
    result: import("./app-startup").AppStartupFailureEvidence | null;
  };
  "app:await-initialization": { args: []; result: import("./app-startup").AppRendererBootstrap };
  "app:get-core-authority-status": {
    args: [];
    result: import("./core-authority-status").CoreAuthorityStatus;
  };
  "app:relaunch-for-core-authority": { args: []; result: void };
  "app:restart": { args: []; result: void };
  "app:retry-core-authority": { args: []; result: void };
  "git-worker:message-from-view": {
    args: [message: import("./git-worker-protocol").GitWorkerMessageFromView];
    result: void;
  };
  "local-commit-audience:subscribe": {
    args: [address: import("./recipient-delivery").DeliveryAddress];
    result: void;
  };
  "local-commit-audience:unsubscribe": {
    args: [address: import("./recipient-delivery").DeliveryAddress];
    result: void;
  };
  "recipient-delivery:admit": {
    args: [result: import("./recipient-delivery").RecipientAdmissionResult];
    result: boolean;
  };
  "pages:detail:get": {
    args: [projectId: string, pageId: string, minimumCommitSeq?: number];
    result: PageDetailResult;
  };
  "pages:history:list": {
    args: [request: ListPageHistoryRequest];
    result: PageHistoryCommandResult;
  };
  "block-documents:mutate": {
    args: [projectId: string, documentId: string, request: DocumentMutationRequest];
    result: DocumentOperationCommandResult;
  };
  "block-documents:command": {
    args: [projectId: string, request: PublicAdditionalDocumentCommandRequest];
    result: AdditionalDocumentCommandResult;
  };
  "block-documents:history:checkpoint": {
    args: [projectId: string, documentId: string, request: CreateDocumentVersionCheckpoint];
    result: DocumentHistoryCommandResult<CreatedDocumentVersionSummary>;
  };
  "document-recovery:export": {
    args: [request: import("./block-documents/document-recovery").RecoveryExportCommand];
    result: import("./block-documents/document-recovery").RecoveryExportResult;
  };
  "document-recovery:read": {
    args: [request: import("./block-documents/document-recovery").DocumentRecoveryReadRequest];
    result: import("./block-documents/document-recovery").DocumentRecoveryReadResult;
  };
  "document-recovery:apply": {
    args: [request: import("./block-documents/document-recovery").DocumentRecoveryCommand];
    result: import("./block-documents/document-recovery").DocumentRecoveryCommandResult;
  };
  "block-documents:history:list": {
    args: [request: ListDocumentVersions];
    result: DocumentHistoryCommandResult<readonly DocumentVersionSummary[]>;
  };
  "block-documents:history:get": {
    args: [request: GetDocumentVersion];
    result: DocumentHistoryCommandResult<DocumentVersionDetail>;
  };
  "block-documents:history:restore": {
    args: [projectId: string | null, documentId: string, request: DocumentMutationRequest];
    result: DocumentOperationCommandResult;
  };
  "block-properties:mutate": {
    args: [projectId: string, request: BlockPropertyMutationRequestV2];
    result: BlockPropertyMutationCommandResultV2;
  };
  "library-block-properties:mutate": {
    args: [request: LibraryBlockPropertyMutationRequestV2];
    result: LibraryBlockPropertyMutationCommandResultV2;
  };
  "pages:lifecycle:preflight": {
    args: [projectId: string | null, pageId: string];
    result: PageLifecyclePreflightResultV2;
  };
  "pages:lifecycle:apply": {
    args: [projectId: string | null, request: PageLifecycleMutationRequestV2];
    result: PageLifecycleMutationCommandResultV2;
  };
  "database-module:read": {
    args: [projectId: string, request: DatabaseModuleReadRequestV2];
    result: DatabaseModuleReadResultV2;
  };
  "database-module:apply": {
    args: [projectId: string, request: DatabaseApplyV2];
    result: DatabaseApplyResultV2;
  };
  "library-module:read": {
    args: [routingContext: ContentRoutingContext, request: LibraryModuleReadRequest];
    result: LibraryModuleReadResult;
  };
  "library-module:apply": {
    args: [routingContext: ContentRoutingContext, request: LibraryModuleApplyRequest];
    result: LibraryModuleApplyResult;
  };
  "files:prepare": {
    args: [routingContext: ContentRoutingContext, input: PrepareFileBlobInput];
    result: PreparedFileBlob;
  };
  "editor-history:release": {
    args: [routingContext: ContentRoutingContext, request: LibraryModuleApplyRequest];
    result: import("./library-module").EditorHistoryReleaseHandoff;
  };
  "editor-history:abandon": {
    args: [ContentRoutingContext, LibraryModuleApplyRequest];
    result: import("./library-module").EditorHistoryReleaseHandoff;
  };
  "editor-history:abandon-transfer": {
    args: [projectId: string | null, intent: PublicBlockTransferIntent];
    result: import("./library-module").EditorHistoryReleaseHandoff;
  };
  "files:pick-and-prepare": {
    args: [routingContext: ContentRoutingContext, input: PickFilesInput];
    result: PickFilesResult;
  };
  "files:prepare-local-drop": {
    args: [routingContext: ContentRoutingContext, input: PrepareDroppedFilesInput];
    result: PrepareDroppedFilesResult;
  };
  "app:visual:admit": { args: []; result: VisualGrant | null };
  "app:visual:release": { args: [grant: string]; result: boolean };
  "app:visual:render": { args: [input: VisualPreviewInput]; result: VisualPreviewResult };
  "visual:capture": {
    args: [source: string, page: VisualPageContext | null, appearances: VisualAppearance[]];
    result: VisualCaptureResult;
  };
  "visual:refresh-query": {
    args: [input: VisualQueryRefreshInput];
    result: VisualQueryRefreshResult;
  };
  "visual:resolve-sources": {
    args: [source: string, page: VisualPageContext | null];
    result:
      | { ok: true; rows: VisualRows; figures: VisualFigure[] }
      | { ok: false; diagnostics: VisualDiagnostic[] };
  };
  "page-file-html:admit": {
    args: [input: import("./page-file-html").PageFileHtmlAdmissionInput];
    result: import("./page-file-html").PageFileHtmlAdmissionResult;
  };
  "page-file-html:release": {
    args: [input: { readonly grant: string }];
    result: boolean;
  };
  "files:read": {
    args: [routingContext: ContentRoutingContext, input: ReadFileBytesInput];
    result: FileBytes;
  };
  "files:materialize": {
    args: [routingContext: ContentRoutingContext, input: SaveFileInput];
    result: string;
  };
  "files:save": {
    args: [routingContext: ContentRoutingContext, input: SaveFileInput];
    result: SaveFileResult;
  };
  "library-database-module:read": {
    args: [request: LibraryDatabaseModuleReadRequestV2];
    result: LibraryDatabaseModuleReadResultV2;
  };
  "library-database-module:apply": {
    args: [request: LibraryDatabaseApplyV2];
    result: LibraryDatabaseApplyResultV2;
  };
  "library-pages:detail:get": {
    args: [pageId: string, minimumCommitSeq?: number];
    result: LibraryPageDetailResult;
  };
  "page-target:resolve": {
    args: [input: ResolvePageTargetInput];
    result: PageTargetReadModel | null;
  };
  "resource-location:resolve": {
    args: [target: LibraryRouteTarget];
    result: ResourceLocationReadModel | null;
  };
  "database-view:reference:get": {
    args: [input: ReadDatabaseViewReferenceInput];
    result: DatabaseViewReadModel | null;
  };
  "block-document:owned:get": {
    args: [projectId: string, ownerBlockId: string];
    result: ProjectAccessedDocumentDescriptor;
  };
  "block-document:owned:prepare": {
    args: [projectId: string, ownerBlockId: string];
    result: DocumentSyncCommandResult<ProjectAccessedDocumentDescriptor>;
  };
  "library-block-document:owned:prepare": {
    args: [ownerBlockId: string];
    result: DocumentSyncCommandResult<LibraryAccessedDocumentDescriptor>;
  };
  "document-sync:subscribe": {
    args: [request: ProjectScopedDocumentSyncSubscribeRequest];
    result: DocumentSyncCommandResult<DocumentSyncSubscriptionAck>;
  };
  "document-sync:unsubscribe": {
    args: [request: ProjectScopedDocumentSyncSubscribeRequest];
    result: DocumentSyncCommandResult<DocumentSyncUnsubscribeAck>;
  };
  "document-sync:sync": {
    args: [request: ProjectScopedDocumentSyncRequest];
    result: DocumentSyncCommandResult<DocumentSyncResponse>;
  };
  "document-sync:apply": {
    args: [request: ProjectScopedDocumentSyncApplyRequest];
    result: DocumentSyncApplyCommandResult;
  };
  "canvas-scene:subscribe": {
    args: [request: CanvasSceneSubscribeRequest];
    result: CanvasSceneSubscriptionCommandResult;
  };
  "canvas-scene:unsubscribe": {
    args: [request: CanvasSceneSubscribeRequest];
    result: CanvasSceneSubscriptionCommandResult;
  };
  "canvas-scene:sync": {
    args: [request: CanvasSceneSyncRequest];
    result: CanvasSceneSyncCommandResult;
  };
  "canvas-scene:apply": {
    args: [request: CanvasSceneMutationRequest];
    result: CanvasSceneMutationCommandResult;
  };
  "canvas-scene:presence:publish": {
    args: [request: CanvasPresencePublishRequest];
    result: CanvasPresenceCommandResult;
  };
  "canvas-scene:compaction:read": {
    args: [request: CanvasSceneCompactionReadRequest];
    result: CanvasSceneCompactionReadCommandResult;
  };
  "canvas-scene:compaction:apply": {
    args: [request: CanvasSceneCompactionRequest];
    result: CanvasSceneCompactionCommandResult;
  };
  "document-sync:awareness:publish": {
    args: [request: ProjectScopedDocumentAwarenessPublishRequest];
    result: DocumentSyncCommandResult<DocumentAwarenessPublishAck>;
  };
  "library-document-sync:subscribe": {
    args: [request: DocumentSyncSubscribeRequest];
    result: DocumentSyncCommandResult<DocumentSyncSubscriptionAck>;
  };
  "library-document-sync:unsubscribe": {
    args: [request: DocumentSyncSubscribeRequest];
    result: DocumentSyncCommandResult<DocumentSyncUnsubscribeAck>;
  };
  "library-document-sync:sync": {
    args: [request: DocumentSyncRequest];
    result: DocumentSyncCommandResult<DocumentSyncResponse>;
  };
  "library-document-sync:apply": {
    args: [request: DocumentSyncApplyRequest];
    result: DocumentSyncApplyCommandResult;
  };
  "library-document-sync:awareness:publish": {
    args: [request: DocumentAwarenessPublishRequest];
    result: DocumentSyncCommandResult<DocumentAwarenessPublishAck>;
  };
  "blocks:transfer": {
    args: [projectId: string | null, intent: PublicBlockTransferIntent];
    result: BlockTransferCommandResult;
  };
  "blocks:transfer:plan": {
    args: [projectId: string | null, intent: PublicBlockTransferIntent];
    result: BlockTransferPresentationPlanResult;
  };
  "blocks:transfer:undo": {
    args: [projectId: string | null, intent: PublicBlockTransferUndoIntent];
    result: BlockTransferUndoCommandResult;
  };
  "diagnostics:renderer-log": {
    args: [input: RendererDiagnosticsLogInput];
    result: void;
  };
  "diagnostics:renderer-frames": {
    args: [input: RendererFrameHealth];
    result: void;
  };
  "persisted-atom:sync-request": { args: []; result: PersistedAtomSnapshot };
  "persisted-atom:update": {
    args: [mutation: PersistedAtomMutation];
    result: PersistedAtomEvent;
  };
  "projects:list": { args: [input?: ProjectWindowInput]; result: ProjectWindow };
  "projects:get": { args: [projectId: string]; result: Project | null };
  "projects:activity-summaries": {
    args: [projectIds: string[]];
    result: ProjectActivitySummaryResult;
  };
  "page-chats:session-linked-pages": {
    args: [input: SessionLinkedPageSummaryInput];
    result: SessionLinkedPageSummaryResult;
  };
  "page-chats:activity-summaries": {
    args: [input: PageChatActivitySummaryInput];
    result: PageChatActivitySummaryResult;
  };
  "page-chats:list": {
    args: [input: PageChatWindowInput];
    result: PageChatWindow;
  };
  "workspace:page:create-for": {
    args: [input: import("./workspace-page-create").CreatePageForCommand];
    result: import("./workspace-page-create").CreatePageForResult;
  };
  "page-chats:link": {
    args: [sessionId: string, input: PageChatLinkInput];
    result: void;
  };
  "page-chats:hand-off": {
    args: [sessionId: string, input: PageChatLinkInput];
    result: void;
  };
  "page-chats:unlink": {
    args: [sessionId: string, input: PageChatLinkInput];
    result: void;
  };
  "inbox:summary": {
    args: [input: import("./inbox").InboxSummaryInput];
    result: import("./inbox").InboxSummary;
  };
  "inbox:counts": { args: []; result: import("./inbox").InboxCounts };
  "inbox:activity": {
    args: [input: import("./inbox").ActivityWindowInput];
    result: import("./inbox").ActivityWindow;
  };
  "inbox:retry-problem": {
    args: [input: import("./inbox").RetryProblemInput];
    result: import("./core-result").CoreLocalCommitResult<void>;
  };
  "inbox:session-follow-ups": {
    args: [input: import("./inbox").SessionFollowUpsInput];
    result: import("./inbox").SessionFollowUps;
  };
  "inbox:window": {
    args: [input: import("./inbox").InboxStreamInput];
    result: import("./inbox").InboxWindow;
  };
  "inbox:skill-availability": {
    args: [input: import("./inbox").InboxSkillAvailabilityInput];
    result: readonly import("./inbox").InboxSkillAvailability[];
  };
  "inbox:prepare-confirmation": {
    args: [input: import("./inbox").InboxConfirmationDraft];
    result: import("./inbox").InboxPreparedConfirmation;
  };
  "inbox:reply-destination": {
    args: [pageId: string, body: string];
    result: import("./inbox").InboxReplyDestination;
  };
  "inbox:entry": { args: [pageId: string]; result: import("./inbox").InboxItem | null };
  "work:holds": { args: []; result: readonly import("./work-application").ExecutionHold[] };
  "work:effective-hold": {
    args: [target: import("./work-application").ExecutionHoldTarget];
    result: readonly import("./work-application").ExecutionHold[];
  };
  "work:set-hold": {
    args: [input: import("./work-application").SetExecutionHoldInput];
    result: CoreLocalCommitResult<void>;
  };
  "work:accept": {
    args: [input: import("./work-application").AcceptWorkInput];
    result: CoreLocalCommitResult<void>;
  };
  "work:host-status": {
    args: [];
    result: import("@nodex/core-protocol").components["schemas"]["HostAvailability"];
  };
  "work:turn": {
    args: [pageId: string];
    result: {
      readonly turn: import("./page-turn").PageTurn;
      readonly activeChat:
        | import("@nodex/core-protocol").components["schemas"]["PageActiveChat"]
        | null;
      readonly storeEpoch: string;
      readonly commitSeq: number;
    };
  };
  "work:workspace": {
    args: [pageId: string];
    result: Extract<
      Extract<
        import("@nodex/core-protocol").components["schemas"]["ProjectWorkspaceReadResponse"],
        { status: "ok" }
      >["payload"]["value"],
      { kind: "page_workspace" }
    >;
  };
  "work:refresh-workspace": { args: [pageId: string]; result: void };
  "work:start": {
    args: [input: import("./work-application").StartWorkInput & { readonly operationId: string }];
    result: CoreLocalCommitResult<import("./work-application").StartWorkResult>;
  };
  "inbox:send": {
    args: [input: import("./inbox").InboxSendInput];
    result: CoreLocalCommitResult<import("./inbox").InboxSendResult>;
  };
  "inbox:edit": {
    args: [input: import("./inbox").InboxEditInput];
    result: CoreLocalCommitResult<void>;
  };
  "inbox:confirm": {
    args: [input: import("./inbox").InboxConfirmInput];
    result: CoreLocalCommitResult<import("./inbox").InboxDecisionResult>;
  };
  "inbox:dispatch": {
    args: [input: import("./inbox").InboxDispatchInput];
    result: CoreLocalCommitResult<import("./inbox").InboxDecisionResult>;
  };
  "inbox:ensure-notes": {
    args: [input: import("./inbox").InboxEnsureNotesInput];
    result: CoreLocalCommitResult<import("./inbox").InboxEnsureNotesResult>;
  };
  "inbox:snooze": {
    args: [input: import("./inbox").InboxSetSnoozeInput];
    result: CoreLocalCommitResult<void>;
  };
  "inbox:wake": {
    args: [input: import("./inbox").InboxPageIdsInput];
    result: CoreLocalCommitResult<void>;
  };
  "inbox:keep": {
    args: [input: import("./inbox").InboxPageIdsInput];
    result: CoreLocalCommitResult<import("./inbox").InboxDecisionResult>;
  };
  "inbox:delete": {
    args: [input: import("./inbox").InboxPageIdsInput];
    result: CoreLocalCommitResult<void>;
  };
  "inbox:mark-done": {
    args: [input: import("./inbox").InboxPageIdsInput];
    result: CoreLocalCommitResult<import("./inbox").InboxDecisionResult>;
  };
  "inbox:return": {
    args: [input: import("./inbox").InboxPageIdsInput];
    result: CoreLocalCommitResult<void>;
  };
  "inbox:set-kind": {
    args: [input: import("./inbox").InboxSetKindInput];
    result: CoreLocalCommitResult<void>;
  };
  "inbox:set-important": {
    args: [input: import("./inbox").InboxSetImportantInput];
    result: CoreLocalCommitResult<void>;
  };
  "inbox:request-suggestion": {
    args: [input: import("./inbox").InboxSuggestionRequestInput];
    result: CoreLocalCommitResult<void>;
  };
  "inbox:stop-suggestion": {
    args: [input: import("./inbox").InboxSuggestionStopInput];
    result: CoreLocalCommitResult<void>;
  };
  "inbox:retry-dispatch": {
    args: [input: import("./inbox").InboxProposalInput];
    result: CoreLocalCommitResult<void>;
  };
  "inbox:undo": {
    args: [input: import("./inbox").InboxUndoInput];
    result: CoreLocalCommitResult<void>;
  };
  "projects:bootstrap": {
    args: [];
    result: { readonly status: "empty" | "ready" };
  };
  "projects:create": {
    args: [command: ProjectCreateCommandInput];
    result: CoreLocalCommitResult<Project>;
  };
  "projects:update": {
    args: [input: ProjectUpdateCommandInput];
    result: CoreLocalCommitResult<Project>;
  };
  "projects:reorder": {
    args: [command: ProjectReorderCommandInput];
    result: CoreLocalCommitResult<void>;
  };
  "projects:set-pinned": {
    args: [command: ProjectPinnedCommandInput];
    result: CoreLocalCommitResult<Project>;
  };
  "projects:set-pinned-order": {
    args: [command: ProjectPinnedOrderCommandInput];
    result: CoreLocalCommitResult<void>;
  };
  "projects:pick-source-roots": { args: []; result: string[] };
  "workspace:pick-directory": {
    args: [input?: WorkspacePickDirectoryInput];
    result: string | null;
  };
  "projects:set-lifecycle": {
    args: [command: ProjectLifecycleCommandInput];
    result: CoreLocalCommitResult<ProjectLifecycleCommittedValue, ProjectLifecycleCommandRejected>;
  };
  "sidebar-sections:list": {
    args: [input?: SidebarSectionWindowInput];
    result: SidebarSectionWindow;
  };
  "sidebar-sections:items:list": {
    args: [sectionId: string, input?: SidebarSectionItemWindowInput];
    result: SidebarSectionItemWindow;
  };
  "sidebar-sections:sessions:placements": {
    args: [sessionIds: readonly string[]];
    result: readonly SessionSidebarPlacement[];
  };
  "sidebar-sections:item:placement": {
    args: [item: SidebarSectionItemRef];
    result: string | null;
  };
  "sidebar-sections:create": {
    args: [command: SidebarSectionCreateCommandInput];
    result: CoreLocalCommitResult<SidebarSectionSummary>;
  };
  "sidebar-sections:rename": {
    args: [command: SidebarSectionRenameCommandInput];
    result: CoreLocalCommitResult<SidebarSectionSummary>;
  };
  "sidebar-sections:delete": {
    args: [command: SidebarSectionDeleteCommandInput];
    result: CoreLocalCommitResult<void>;
  };
  "sidebar-sections:restore": {
    args: [command: SidebarSectionRestoreCommandInput];
    result: CoreLocalCommitResult<SidebarSectionSummary>;
  };
  "sidebar-sections:item:move": {
    args: [command: SidebarSectionMoveItemCommandInput];
    result: CoreLocalCommitResult<void>;
  };
  "sidebar-sections:reorder": {
    args: [command: SidebarSectionReorderCommandInput];
    result: CoreLocalCommitResult<void>;
  };
  "sidebar-sections:sessions:reorder": {
    args: [command: SidebarSectionSessionsReorderCommandInput];
    result: CoreLocalCommitResult<void>;
  };
  "sidebar-sections:sessions:archive-all": {
    args: [command: SidebarSectionSessionsArchiveCommandInput];
    result: CoreLocalCommitResult<ProjectSession | null>;
  };
  "sidebar-sections:sessions:create": {
    args: [command: SidebarSectionSessionCreateCommandInput];
    result: CoreLocalCommitResult<ProjectSession>;
  };
  "workspace:tasks:rows": {
    args: [sessionIds: readonly string[], revision: number];
    result: import("./types").ProjectSessionCatalogRows;
  };
  "workspace:tasks:list": {
    args: [projectId: string | null, input?: ProjectSessionSummaryWindowInput, revision?: number];
    result: ProjectSessionSummaryWindow;
  };
  /** Several lanes of one scope's chat list, in request order, from one Core snapshot. */
  "workspace:tasks:lanes": {
    args: [
      projectId: string | null,
      lanes: readonly ProjectSessionSummaryWindowInput[],
      revision?: number,
    ];
    result: readonly ProjectSessionSummaryWindow[];
  };
  "project-sessions:side-chats": {
    args: [sourceSessionId: string, input?: SessionSideChatWindowInput];
    result: SessionSideChatWindow;
  };
  "project-sessions:get": {
    args: [sessionId: string];
    result: ProjectSession | null;
  };
  "project-sessions:create": {
    args: [command: ProjectSessionCreateCommandInput];
    result: CoreLocalCommitResult<ProjectSession>;
  };
  "project-sessions:ensure-default-draft": {
    args: [command: ProjectSessionEnsureDefaultDraftCommandInput];
    result: CoreLocalCommitResult<ProjectSession>;
  };
  "project-sessions:claim-draft": {
    args: [command: ProjectSessionClaimDraftCommandInput];
    result: CoreLocalCommitResult<ProjectSession>;
  };
  "project-sessions:update": {
    args: [command: ProjectSessionUpdateCommandInput];
    result: CoreLocalCommitResult<ProjectSession>;
  };
  "project-sessions:rename": {
    args: [command: ProjectSessionRenameCommandInput];
    result: CoreLocalCommitResult<ProjectSession>;
  };
  "session-folder:ensure": { args: [sessionId: string]; result: SessionFolder };
  "session-folder:choose": { args: [sessionId: string, path: string]; result: SessionFolder };
  "session-folder:reset": { args: [sessionId: string]; result: void };
  "session-folder:preview-sort": {
    args: [];
    result: import("./folder-placement").SortChatsPreview;
  };
  "session-folder:sort": {
    args: [planId: string];
    result: import("./folder-placement").SortChatsResult;
  };
  "session-folder:turn-into-project": {
    args: [sessionId: string, input: { name?: string }];
    result: { projectId: string };
  };
  "project-sessions:delete": {
    args: [command: ProjectSessionDeleteCommandInput];
    result: CoreLocalCommitResult<boolean>;
  };
  "project-sessions:place": {
    args: [command: ProjectSessionPlaceCommandInput];
    result: CoreLocalCommitResult<void>;
  };
  "project-sessions:set-pinned": {
    args: [command: ProjectSessionPinnedCommandInput];
    result: CoreLocalCommitResult<ProjectSession>;
  };
  "project-sessions:archive": {
    args: [command: ProjectSessionArchiveCommandInput];
    result: CoreLocalCommitResult<ProjectSession>;
  };
  "project-sessions:unarchive": {
    args: [command: ProjectSessionArchiveCommandInput];
    result: CoreLocalCommitResult<ProjectSession>;
  };
  "project-sessions:record-opened": {
    args: [command: ProjectSessionOpenedCommandInput];
    result: CoreLocalCommitResult<void>;
  };
  "project-sessions:start": {
    args: [sessionId: string];
    result: import("./types").ProjectSessionStart | null;
  };
  "project-sessions:set-snooze": {
    args: [command: ProjectSessionSnoozeCommandInput];
    result: CoreLocalCommitResult<ProjectSession>;
  };
  "project-sessions:mark-unread": {
    args: [command: ProjectSessionUnreadCommandInput];
    result: CoreLocalCommitResult<ProjectSession>;
  };
  "project-sessions:set-settled": {
    args: [command: ProjectSessionSettledCommandInput];
    result: CoreLocalCommitResult<ProjectSessionSettledResult>;
  };
  "project-sessions:settle-idle": {
    args: [command: ProjectSessionsSettleIdleCommandInput];
    result: CoreLocalCommitResult<null>;
  };
  "project-sessions:fork": {
    args: [
      sessionId: string,
      input: ProjectSessionForkInput,
      sourceSceneContext?: CodexForkBrowserSceneContext,
    ];
    result: ProjectSessionForkResult;
  };
  "project-session-threads:attach": {
    args: [input: ProjectSessionThreadLinkInput];
    result: ProjectSessionThreadLink;
  };
  "project-session-threads:detach": {
    args: [sessionId: string];
    result: boolean;
  };
  "database:view-window:get": {
    args: [projectId: string, input: DatabaseViewWindowInput];
    result: CoreResult<DatabaseViewWindowSnapshot>;
  };
  "database:list-window:get": {
    args: [projectId: string, input: DatabaseListWindowInput];
    result: CoreResult<DatabaseListWindowSnapshot>;
  };
  "database:view-groups:get": {
    args: [projectId: string, input: DatabaseViewGroupsInput];
    result: CoreResult<DatabaseViewGroupsSnapshot>;
  };
  "library-database:view-window:get": {
    args: [
      input: DatabaseViewWindowInput &
        ({ readonly databaseViewId: string } | { readonly databaseId: string }),
    ];
    result: CoreResult<LibraryDatabaseViewWindowSnapshot>;
  };
  "library-database:list-window:get": {
    args: [
      input: DatabaseListWindowInput &
        ({ readonly databaseViewId: string } | { readonly databaseId: string }),
    ];
    result: CoreResult<LibraryDatabaseListWindowSnapshot>;
  };
  "library-database:view-groups:get": {
    args: [
      input: DatabaseViewGroupsInput &
        ({ readonly databaseViewId: string } | { readonly databaseId: string }),
    ];
    result: CoreResult<LibraryDatabaseViewGroupsSnapshot>;
  };
  "find:search": {
    args: [request: FindRequest, phase: FindPhase, requestId?: string];
    result: FindResponse;
  };
  "find:cancel": {
    args: [requestId: string];
    result: boolean;
  };
  "pages:search-metadata": {
    args: [projectFilterIds: string[] | undefined, pageIds?: string[]];
    result: PageSearchMetadataSnapshot;
  };
  "database-row:get": {
    args: [
      projectId: string,
      pageId: string,
      status?: DatabasePage["status"],
      minimumCommitCursor?: ProjectionCursor,
    ];
    result: DatabasePage | null;
  };
  "calendar:occurrences": {
    args: [
      projectId: string,
      windowStart: Date,
      windowEnd: Date,
      searchQuery?: string,
      after?: string | null,
    ];
    result: {
      occurrences: PageOccurrence[];
      nextCursor: string | null;
    };
  };
  "page:occurrence:complete": {
    args: [projectId: string | null, input: PageOccurrenceCompleteInput, sessionId?: string];
    result: PageOccurrenceMutationResult;
  };
  "page:occurrence:skip": {
    args: [projectId: string | null, input: PageOccurrenceActionInput, sessionId?: string];
    result: PageOccurrenceMutationResult;
  };
  "page:occurrence:update": {
    args: [projectId: string, input: PageOccurrenceUpdateInput, sessionId?: string];
    result: PageOccurrenceMutationResult;
  };
  "backup:list": { args: []; result: BackupRecord[] };
  "backup:capacity:get": { args: []; result: BackupCapacity };
  "backup:storage-optimization:get": { args: []; result: SnapshotStorageOptimization };
  "backup:create": { args: [command: CreateBackupCommandInput]; result: BackupStartResult };
  "backup:job:get": { args: [jobId?: string]; result: BackupJobStatus | null };
  "backup:cancel": { args: [jobId: string]; result: BackupJobStatus };
  "backup:delete": {
    args: [backupId: string];
    result: { success: true; deletedBackupId: string };
  };
  "backup:restore": {
    args: [input: RestoreBackupInput];
    result: RestoreBackupResult;
  };
  "settings:backup:get": { args: []; result: BackupSettings };
  "settings:backup:update": {
    args: [input: UpdateBackupSettingsInput];
    result: BackupSettings;
  };
  "settings:codex-executable:get": { args: []; result: CodexExecutableSettings };
  "settings:codex-executable:update": {
    args: [executable: string];
    result: CodexExecutableSettings;
  };
  "settings:codex-home:get": { args: []; result: CodexHomeSettingsSnapshot };
  "settings:codex-home:update": {
    args: [input: CodexHomeSettingsUpdateInput];
    result: CodexHomeSettingsSnapshot;
  };
  "nodex-account:read": { args: []; result: import("./nodex-account").NodexAccountSnapshot };
  "nodex-account:sign-in": { args: []; result: import("./nodex-account").NodexAccountSnapshot };
  "nodex-account:cancel-sign-in": {
    args: [];
    result: import("./nodex-account").NodexAccountSnapshot;
  };
  "nodex-account:sign-out": { args: []; result: import("./nodex-account").NodexAccountSnapshot };
  "nodex-account:refresh-models": {
    args: [];
    result: import("./nodex-account").NodexAccountSnapshot;
  };
  "nodex-account:open-top-up": {
    args: [amount: number];
    result: import("./nodex-account").NodexAccountSnapshot;
  };
  "nodex-account:refresh": { args: []; result: import("./nodex-account").NodexAccountSnapshot };
  "provider-keys:usage:read": {
    args: [];
    result: import("./provider-key-usage").ProviderKeyUsageSnapshot;
  };
  "provider-keys:usage:refresh": {
    args: [connectionId?: string];
    result: import("./provider-key-usage").ProviderKeyUsageSnapshot;
  };
  "provider-keys:read": {
    args: [];
    result: import("./provider-keys").ProviderKeySettings;
  };
  "provider-keys:connect": {
    args: [input: import("./provider-keys").ProviderKeyConnectInput];
    result: import("./provider-keys").ProviderKeyResult;
  };
  "provider-keys:update": {
    args: [input: import("./provider-keys").ProviderKeyUpdateInput];
    result: import("./provider-keys").ProviderKeyResult;
  };
  "provider-keys:refresh-models": {
    args: [input: { readonly id: string }];
    result: import("./provider-keys").ProviderKeyResult;
  };
  "provider-keys:remove": {
    args: [input: { readonly id: string }];
    result: import("./provider-keys").ProviderKeySettings;
  };
  "antigravity-runtime:read": {
    args: [];
    result: import("./antigravity-runtime").AntigravityRuntimeSnapshot;
  };
  "antigravity-runtime:check": {
    args: [];
    result: import("./antigravity-runtime").AntigravityRuntimeSnapshot;
  };
  "antigravity-runtime:start": {
    args: [];
    result: import("./antigravity-runtime").AntigravityRuntimeSnapshot;
  };
  "antigravity-runtime:remove": {
    args: [];
    result: import("./antigravity-runtime").AntigravityRuntimeSnapshot;
  };
  "antigravity-runtime:operation:read": {
    args: [operationId: string];
    result: import("./antigravity-runtime").AntigravityRuntimeSnapshot;
  };
  "antigravity-runtime:operation:cancel": {
    args: [operationId: string];
    result: import("./antigravity-runtime").AntigravityRuntimeSnapshot;
  };
  "app-components:read": {
    args: [];
    result: import("./app-components").AppComponentsState;
  };
  "app-components:set-enabled": {
    args: [input: import("./app-components").SetAppComponentEnabledInput];
    result: import("./app-components").AppComponentsState;
  };
  "app-components:request": {
    args: [id: import("./app-components").AppComponentId];
    result: import("./app-components").AppComponentsState;
  };
  "app-components:retry": {
    args: [id: import("./app-components").AppComponentId];
    result: import("./app-components").AppComponentsState;
  };
  "opencode-setup:read": {
    args: [];
    result: import("./opencode-setup").OpenCodeSetupState;
  };
  "opencode-setup:install": {
    args: [];
    result: import("./opencode-setup").OpenCodeSetupState;
  };
  "opencode-setup:cancel": {
    args: [];
    result: import("./opencode-setup").OpenCodeSetupState;
  };
  "settings:agent-profiles:get": {
    args: [driver: ProfileAgentDriver];
    result: { instances: AgentProfile[] };
  };
  "settings:agent-profiles:update": {
    args: [input: AgentProfilesUpdate];
    result: { instances: AgentProfile[] };
  };
  "settings:acp-agents:get": { args: []; result: AcpAgentSettings };
  "settings:acp-agents:configuration-status": {
    args: [];
    result: import("./acp-agent-settings").AcpAgentConfigurationStatus;
  };
  "settings:acp-agents:update": {
    args: [input: UpdateAcpAgentSettingsInput];
    result: import("./acp-agent-settings").AcpAgentSettingsUpdateResult;
  };
  "agent-backend:model-catalog:read": {
    args: [input: AgentModelCatalogInput];
    result: AgentModelCatalog;
  };
  "agent-backend:model-catalog:cancel": {
    args: [input: { readonly requestId: string }];
    result: void;
  };
  "agent-backend:claude:models": {
    args: [input: ClaudeModelCatalogInput];
    result: readonly AgentSessionConfigSelectOption[];
  };
  "agent-backend:claude:discover": {
    args: [input: ClaudeDiscoveryInput];
    result: import("./claude-models").ClaudeDiscovery;
  };
  "agent-backend:claude:cancel-discovery": {
    args: [input: { readonly requestId: string }];
    result: void;
  };
  "agent-backend:session:history": {
    args: [input: import("./agent-backend-api").AgentBackendHistoryReadInput];
    result: import("./agent-conversation").AgentConversationSnapshot;
  };
  "agent-backend:session:inspect": {
    args: [threadId: string];
    result: import("./agent-backend-api").AgentNativeHistoryInspection;
  };
  "agent-backend:session:history-image": {
    args: [input: import("./agent-backend-api").AgentBackendHistoryImageInput];
    result: string;
  };
  "agent-backend:session:tool-output": {
    args: [input: import("./agent-backend-api").AgentBackendToolOutputInput];
    result: import("./agent-tool-output").AgentToolOutput;
  };
  "settings:history:get": { args: []; result: HistorySettings };
  "settings:history:update": {
    args: [input: UpdateHistorySettingsInput];
    result: HistorySettings;
  };
  "settings:diagnostics:get": { args: []; result: DiagnosticsSettings };
  "settings:diagnostics:update": {
    args: [input: UpdateDiagnosticsSettingsInput];
    result: DiagnosticsSettings;
  };
  "product-analytics:record": { args: [event: unknown]; result: void };
  "product-analytics:notice:read": {
    args: [];
    result: import("./product-analytics/activity").ProductAnalyticsNotice;
  };
  "product-analytics:notice:presented": { args: []; result: void };
  "product-analytics:notice:acknowledge": { args: []; result: void };
  "product-analytics:activity:read": {
    args: [];
    result: import("./product-analytics/activity").ProductAnalyticsActivity;
  };
  "settings:telemetry:get": { args: []; result: TelemetrySettings };
  "settings:telemetry:update": {
    args: [input: UpdateTelemetrySettingsInput];
    result: TelemetrySettings;
  };
  "settings:notification-authorization:read": {
    args: [];
    result: import("./desktop-notification-authorization").DesktopNotificationAuthorization;
  };
  "settings:notification-authorization:request": {
    args: [];
    result: import("./desktop-notification-authorization").DesktopNotificationAuthorization;
  };
  "settings:notification-authorization:open-settings": {
    args: [];
    result: void;
  };
  "settings:thread-notifications:get": {
    args: [];
    result: ThreadNotificationSettings;
  };
  "settings:thread-notifications:update": {
    args: [input: UpdateThreadNotificationSettingsInput];
    result: ThreadNotificationSettings;
  };
  "application-menu:snapshot": {
    args: [];
    result: import("./application-menu").ApplicationMenuSnapshot;
  };
  "application-menu:invoke": { args: [itemId: string]; result: boolean };
  "window:appearance:sync": {
    args: [input: import("./application-menu").WindowAppearanceInput];
    result: void;
  };
  "electron-window:fullscreen:get": { args: []; result: boolean };
  "electron-window:focus:get": { args: []; result: boolean };
  "surface-history:bind": { args: []; result: number };
  "surface-history:publish": {
    args: [publication: import("./surface-history").FocusedHistoryPublication];
    result: void;
  };
  "native-context-menu:show": {
    args: [items: NativeContextMenuItem[], options?: NativeContextMenuOptions];
    result: string | null;
  };
  "shell:file-link-openers:list-available": { args: []; result: FileLinkOpenerId[] };
  "shell:default-browser:get": {
    args: [];
    result: import("./system-default-browser").SystemDefaultBrowser | null;
  };
  "file-open-applications": {
    args: [input: import("./file-open-applications").FileOpenApplicationsInput];
    result: import("./file-open-applications").FileOpenApplicationsResult;
  };
  "settings:app-updates:get": { args: []; result: AppUpdateSettings };
  "settings:app-updates:update": {
    args: [input: UpdateAppUpdateSettingsInput];
    result: AppUpdateSettings;
  };
  "links:favicon": { args: [host: string]; result: import("./link-site").LinkFaviconResult };
  "settings:link-favicons:get": { args: []; result: boolean };
  "settings:link-favicons:update": { args: [enabled: boolean]; result: boolean };
  "settings:link-opening:effective": {
    args: [];
    result: import("./link-opening-settings").EffectiveLinkOpeningSettings;
  };
  "settings:link-opening:get": {
    args: [];
    result: import("./link-opening-settings").LinkOpeningSettings;
  };
  "settings:link-opening:update": {
    args: [input: import("./link-opening-settings").LinkOpeningSettings];
    result: import("./link-opening-settings").LinkOpeningSettings;
  };
  "settings:model-policy:get": { args: []; result: import("./model-policy").ModelPolicy };
  "settings:model-policy:update": {
    args: [input: import("./model-policy").ModelPolicy];
    result: import("./model-policy").ModelPolicy;
  };
  "settings:usage-meters:get": {
    args: [];
    result: import("./usage-meter-settings").UsageMeterSettings;
  };
  "settings:usage-meters:update": {
    args: [input: import("./usage-meter-settings").UsageMeterSettings];
    result: import("./usage-meter-settings").UsageMeterSettings;
  };
  "settings:agent-runtime:get": {
    args: [];
    result: import("./agent-runtime-settings").AgentRuntimeSettings;
  };
  "settings:agent-runtime:update": {
    args: [input: import("./agent-runtime-settings").UpdateAgentRuntimeSettingsInput];
    result: import("./agent-runtime-settings").AgentRuntimeSettings;
  };
  "settings:composer-predictions:get": {
    args: [];
    result: import("./composer-prediction-settings").ComposerPredictionSettings;
  };
  "settings:composer-predictions:update": {
    args: [input: import("./composer-prediction-settings").ComposerPredictionSettings];
    result: import("./composer-prediction-settings").ComposerPredictionSettings;
  };
  "terminal-shells:list": {
    args: [];
    result: readonly import("./terminal-shell-settings").WindowsTerminalShell[];
  };
  "settings:terminal-shell:get": {
    args: [];
    result: import("./terminal-shell-settings").TerminalShellSettings;
  };
  "settings:terminal-shell:update": {
    args: [input: import("./terminal-shell-settings").TerminalShellSettings];
    result: import("./terminal-shell-settings").TerminalShellSettings;
  };
  "settings:mini:get": { args: []; result: MiniSettingsSnapshot };
  "settings:mini:update": { args: [change: Partial<MiniSettings>]; result: MiniSettingsSnapshot };
  "settings:window-restore:get": { args: []; result: WindowRestoreSettings };
  "settings:language:get": { args: []; result: import("./i18n/locales").LanguageSettings };
  "settings:language:update": {
    args: [preference: import("./i18n/locales").AppLocalePreference];
    result: import("./i18n/locales").LanguageSettings;
  };
  "sources:automation-options": { args: []; result: readonly import("./sources").SourceOption[] };
  "sources:settings": { args: []; result: import("./sources").SourcesSettingsSnapshot };
  "github:thread-links": {
    args: [ref: import("./github-thread").GitHubThreadRef];
    result: import("./github-thread").GitHubThreadLinks;
  };
  "sources:connect": { args: []; result: import("./core-result").CoreLocalCommitResult<void> };
  "sources:update": {
    args: [input: import("./sources").UpdateSourceSettingsInput];
    result: import("./core-result").CoreLocalCommitResult<void>;
  };
  "sources:retry": { args: [sourceId: string]; result: void };
  "settings:inbox:get": { args: []; result: import("./inbox").InboxSettings };
  "settings:inbox:update": {
    args: [input: import("./inbox").UpdateInboxSettingsInput];
    result: import("./inbox").InboxSettings;
  };
  "settings:window-restore:update": {
    args: [input: UpdateWindowRestoreSettingsInput];
    result: WindowRestoreSettings;
  };
  "settings:codex-developer:update": {
    args: [input: UpdateCodexDeveloperInstructionSettingsInput];
    result: CodexDeveloperInstructionSettings;
  };
  "settings:git:get": { args: []; result: CodexGitSettings };
  "settings:git:update": {
    args: [input: UpdateCodexGitSettingsInput];
    result: CodexGitSettings;
  };
  "settings:third-party-notices:get": {
    args: [];
    result: ThirdPartyNotices;
  };
  "codex-command-keymap-state": { args: []; result: CommandKeymapState };
  "set-codex-command-keybinding": {
    args: [commandId: string, update: CommandKeybindingUpdate];
    result: CommandKeybindingMutationResult;
  };
  "reset-codex-command-keybindings": { args: []; result: CommandKeybindingMutationResult };
  "global-dictation:keyboard-layout:update": {
    args: [snapshot: KeyboardLayoutSnapshot];
    result: boolean;
  };
  "global-dictation-capture-bare-modifier-hotkey": {
    args: [allowsBareModifiers: boolean];
    result: string | null;
  };
  "global-dictation-hotkey-capture:cancel": { args: []; result: boolean };
  "global-dictation:event": { args: [event: GlobalDictationRendererEvent]; result: boolean };
  "global-dictation:context-menu": {
    args: [];
    result: import("./global-dictation").GlobalDictationContextMenuAction;
  };
  "app:update:status": { args: []; result: AppUpdateStatus };
  "app:changelog:read": { args: []; result: ChangelogFeed };
  "app:update:check": { args: []; result: AppUpdateStatus };
  "app:update:install": { args: []; result: boolean };
  "shell:open-file-link": {
    args: [target: FileLinkTarget, openerId: FileLinkOpenerId];
    result: boolean;
  };
  "shell:open-file-with-application": {
    args: [input: import("./file-open-applications").OpenFileWithApplicationInput];
    result: boolean;
  };
  "shell:open-external-url": {
    args: [url: string];
    result: boolean;
  };
  "shell:open-path-default": {
    args: [path: string];
    result: boolean;
  };
  "shell:path-context:get": {
    args: [];
    result: LocalPathPresentationContext;
  };
  "workspace-directory-entries": {
    args: [input: WorkspaceDirectoryEntriesInput];
    result: WorkspaceDirectoryEntriesResult;
  };
  "workspace-path-states": {
    args: [import("./types").WorkspacePathStatesInput];
    result: import("./types").WorkspacePathStatesResult;
  };
  "workspace-text-search:start": {
    args: [input: import("./workspace-text-search").WorkspaceTextSearchRequest];
    result: void;
  };
  "workspace-text-search:stop": {
    args: [input: { requestId: string }];
    result: void;
  };
  "page-text-rewrite:start": {
    args: [input: import("./page-text-rewrite").PageTextRewriteStart];
    result: import("./page-text-rewrite").PageTextRewriteStartResult;
  };
  "page-text-rewrite:cancel": {
    args: [requestId: string];
    result: void;
  };
  "file-search:start": {
    args: [input: FileSearchStartInput];
    result: void;
  };
  "file-search:update": {
    args: [input: FileSearchUpdateInput];
    result: void;
  };
  "file-search:stop": {
    args: [input: FileSearchSessionRef];
    result: void;
  };
  "read-file": {
    args: [input: WorkspaceFileTextReadInput];
    result: WorkspaceFileReadResult;
  };
  "read-file-metadata": {
    args: [input: WorkspaceFileMetadataInput];
    result: WorkspaceFileMetadata;
  };
  "read-file-binary": {
    args: [input: WorkspaceFileBinaryReadInput];
    result: WorkspaceFileBinaryReadResult;
  };
  "write-file": {
    args: [input: WorkspaceFileWriteInput];
    result: WorkspaceFileWriteResult;
  };
  "workspace-file:save-copy": {
    args: [input: WorkspaceFileRequest];
    result: { path: string | null };
  };
  "workspace-file:save-data": {
    args: [input: WorkspaceFileSaveDataInput];
    result: { path: string | null };
  };
  "workspace-file:github-url": {
    args: [input: WorkspaceFileRequest & { line?: number }];
    result: string | null;
  };
  "native-resource:read": {
    args: [input: NativeResourceReadInput];
    result: NativeResourceData;
  };
  "browser-link:save": {
    args: [input: { url: string; conversationId?: string }];
    result: boolean;
  };
  "workspace-file-watch:start": {
    args: [input: WorkspaceFileRequest];
    result: WorkspaceFileWatchStartResult;
  };
  "workspace-file-watch:stop": {
    args: [input: WorkspaceFileWatchStopInput];
    result: void;
  };
  "open-file": {
    args: [target: FileLinkTarget, openerId: FileLinkOpenerId];
    result: boolean;
  };
  "asset:resolve-path": { args: [source: string]; result: string | null };
  "asset:image:save": {
    args: [input: ManagedAssetUploadInput];
    result: ManagedImageSaveResult;
  };
  "asset:canvas-image:materialize": {
    args: [input: ManagedAssetUploadInput];
    result: ManagedCanvasImageMaterializationResult;
  };
  "asset:image:read": {
    args: [source: string];
    result: ManagedAssetImageBytes;
  };
  "asset:resource:save": {
    args: [input: ManagedAssetUploadInput];
    result: ManagedResourceSaveResult;
  };
  "asset:resource:materialize": {
    args: [localPath: string];
    result: ManagedResourceSaveResult;
  };
  "clipboard:write-image": {
    args: [input: { source: string }];
    result: ClipboardWriteImageResult;
  };
  "clipboard:structural-begin": {
    args: [input: StructuralClipboardBeginInput];
    result: StructuralClipboardLifecycleResult;
  };
  "clipboard:structural-publish": {
    args: [input: StructuralClipboardWriteInput];
    result: StructuralClipboardWriteResult;
  };
  "clipboard:structural-settle": {
    args: [input: StructuralClipboardSettleInput];
    result: StructuralClipboardLifecycleResult;
  };
  "clipboard:structural-await": {
    args: [input: StructuralClipboardAwaitInput];
    result: StructuralClipboardResolution;
  };
  "clipboard:write-claimed-presentation": {
    args: [input: ClaimedClipboardPresentationWriteInput];
    result: ClaimedClipboardPresentationWriteResult;
  };
  "clipboard:read-paste": {
    args: [];
    result: ClipboardPastePayload;
  };
  "composer:pick-files": {
    args: [input: { imagesOnly: boolean; title: string }];
    result: ComposerPickedFile[];
  };
  "window:new": { args: [request?: WindowSessionNewWindowRequest]; result: boolean };
  "window-sessions:save-layout": {
    args: [input: WindowSessionSaveLayoutInput];
    result: WindowSessionBootstrap;
  };
  "window-sessions:update-bounds": {
    args: [bounds: WindowSessionBounds];
    result: void;
  };
  // Internal app lifecycle handshake used to flush renderer state before window close.
  "app:flush-before-close:done": {
    args: [webContentsId: number];
    result: void;
  };

  // Browser sidebar
  "browser-sidebar-command": {
    args: [command: BrowserSidebarCommand];
    result: BrowserSidebarCommandResult;
  };
  "browser-sidebar-runtime-snapshot": {
    args: [];
    result: BrowserSidebarRuntimeSnapshot;
  };
  "browser-browsing-data-clear": {
    args: [kind: BrowserBrowsingDataKind];
    result: BrowserBrowsingDataClearResult;
  };
  "browser-sidebar-webview-host-created": {
    args: [event: BrowserSidebarWebviewHostCreated];
    result: BrowserSidebarCommandResult;
  };
  "browser-sidebar-webview-destroyed": {
    args: [event: BrowserSidebarWebviewDestroyed];
    result: BrowserSidebarCommandResult;
  };
  "browser-downloads-list": {
    args: [];
    result: BrowserDownloadsSnapshot;
  };
  "browser-download-action": {
    args: [request: BrowserDownloadActionRequest];
    result: BrowserDownloadActionResult;
  };
  "browser-download-history-clear": {
    args: [];
    result: BrowserDownloadActionResult;
  };
  "browser-profile-capabilities": {
    args: [];
    result: BrowserProfileCapabilities;
  };
  "browser-profile-import-profiles": {
    args: [];
    result: ImportableBrowserProfile[];
  };
  "browser-profile-import": {
    args: [input: BrowserProfileImportInput];
    result: BrowserProfileImportResult;
  };
  "browser-credentials-list": {
    args: [input: BrowserCredentialListInput];
    result: BrowserCredentialSummary[];
  };
  "browser-credentials-list-all": {
    args: [];
    result: BrowserCredentialSummary[];
  };
  "browser-credential-fill": {
    args: [input: BrowserCredentialFillInput];
    result: BrowserCredentialActionResult;
  };
  "browser-credential-generate-fill": {
    args: [input: BrowserCredentialGenerateInput];
    result: BrowserCredentialActionResult;
  };
  "browser-credential-candidate-action": {
    args: [input: BrowserCredentialCandidateActionInput];
    result: BrowserCredentialActionResult;
  };
  "browser-credential-remove": {
    args: [credentialId: string];
    result: BrowserCredentialActionResult;
  };
  "browser-contact-info-list": {
    args: [];
    result: BrowserContactInfo[];
  };
  "browser-contact-info-upsert": {
    args: [input: BrowserContactInfoUpsertInput];
    result: BrowserContactInfo;
  };
  "browser-contact-info-remove": {
    args: [contactInfoId: string];
    result: BrowserCredentialActionResult;
  };
  "browser-contact-info-fill": {
    args: [input: BrowserContactInfoFillInput];
    result: BrowserCredentialActionResult;
  };
  "browser-history-list": {
    args: [input?: BrowserHistoryListInput];
    result: BrowserHistorySnapshot;
  };
  "browser-history-delete": {
    args: [historyId: string];
    result: BrowserCredentialActionResult;
  };
  "browser-site-info": {
    args: [input: BrowserSidebarTabIdentity];
    result: BrowserSiteInfo;
  };
  "browser-extensions-list": {
    args: [];
    result: BrowserExtensionsSnapshot;
  };
  "browser-extension-load": {
    args: [];
    result: BrowserExtensionSummary | null;
  };
  "browser-extension-remove": {
    args: [extensionId: string];
    result: BrowserCredentialActionResult;
  };
  "browser-use-policy-get": {
    args: [];
    result: BrowserUsePolicySnapshot;
  };
  "browser-use-policy-update-modes": {
    args: [input: BrowserUsePolicyModesUpdate];
    result: BrowserUsePolicySnapshot;
  };
  "browser-use-policy-update-origin-rule": {
    args: [input: BrowserUseOriginRuleUpdate];
    result: BrowserUsePolicySnapshot;
  };
  "computer-use-settings-get": {
    args: [];
    result: ComputerUseSettingsSnapshot;
  };
  "chrome-control-settings-get": {
    args: [];
    result: ChromeControlRuntimeSnapshot;
  };
  "chrome-control-settings-update": {
    args: [action: ChromeControlSettingsAction];
    result: ChromeControlRuntimeSnapshot;
  };
  "computer-use-settings-remove-app-approval": {
    args: [bundleIdentifier: string];
    result: ComputerUseSettingsSnapshot;
  };
  "computer-use-settings-remove-message-approval": {
    args: [chatGuid: string];
    result: ComputerUseSettingsSnapshot;
  };
  "computer-use-settings-set-always-hide-pip": {
    args: [alwaysHide: boolean];
    result: ComputerUseSettingsSnapshot;
  };
  "computer-use-settings-set-enabled": {
    args: [enabled: boolean];
    result: ComputerUseSettingsSnapshot;
  };
  "computer-use-settings-set-locked-use": {
    args: [enabled: boolean];
    result: ComputerUseSettingsSnapshot;
  };
  "computer-use-settings-set-sound-mode": {
    args: [soundMode: ComputerUseSoundMode];
    result: ComputerUseSettingsSnapshot;
  };
  "browser-local-server-thumbnail": {
    args: [input: BrowserSidebarLocalServerThumbnailRequest];
    result: BrowserSidebarLocalServerThumbnailResult;
  };
  "browser-local-server-preferences-get": {
    args: [];
    result: BrowserLocalServerPreferences;
  };
  "browser-local-server-preferences-update": {
    args: [input: BrowserLocalServerPreferencesUpdate];
    result: BrowserLocalServerPreferences;
  };

  // Git repository identity and orchestrated actions
  "git:repository:identity": {
    args: [cwd: string];
    result: GitRepositoryIdentity | null;
  };
  "git:action:commit-message:generate": {
    args: [input: GitCommitMessageGenerateInput];
    result: GitCommitMessageGenerateResult;
  };
  "git:action:pull-request-message:generate": {
    args: [input: GitPullRequestMessageGenerateInput];
    result: GitPullRequestMessageGenerateResult;
  };
  "git:action:commit": {
    args: [input: GitCommitInput];
    result: GitActionMutationResult;
  };
  "git:action:push": {
    args: [input: GitPushInput];
    result: GitActionMutationResult;
  };
  "git:action:cancel": {
    args: [input: GitActionCancelInput];
    result: GitActionCancelResult;
  };

  // GitHub tabs
  "github:thread": { args: [ref: GitHubThreadRef]; result: GitHubThreadReadResult };
  "github:thread-summaries": {
    args: [refs: readonly GitHubThreadRef[]];
    result: GitHubThreadSummariesResult;
  };
  "github:thread-media": {
    args: [input: { ref: GitHubThreadRef; url: string }];
    result: GitHubMediaResult;
  };
  "github:thread-files": { args: [ref: GitHubThreadRef]; result: GitHubPullRequestFilesResult };
  "github:thread-command": {
    args: [ref: GitHubThreadRef, command: GitHubThreadCommand];
    result: GitHubThreadCommandResult;
  };

  // Checkout-bound pull request operations
  "gh-pr-status": {
    args: [input: GhPrStatusRequest];
    result: GhPrStatusResult;
  };
  "gh-pr-create": {
    args: [input: GhPrCreateInput];
    result: GhPrMutationResult;
  };

  // Terminal
  "terminal-create": {
    args: [input: TerminalCreateRequest];
    result: TerminalViewLeaseResult;
  };
  "terminal-acquire-view": {
    args: [input: TerminalAttachRequest];
    result: TerminalViewLeaseResult;
  };
  "terminal-take-over-view": {
    args: [input: TerminalTakeOverViewRequest];
    result: TerminalViewLeaseResult;
  };
  "terminal-release-view": { args: [sessionId: string]; result: void };
  "terminal-write": {
    args: [sessionId: string, data: string, viewRequestId?: string];
    result: void;
  };
  "terminal-run-action": {
    args: [input: TerminalRunActionRequest];
    result: void;
  };
  "terminal-session:snapshot": {
    args: [sessionId: string];
    result: TerminalSessionSnapshot | null;
  };
  "terminal-resize": {
    args: [sessionId: string, size: TerminalSize, repaint?: boolean, viewRequestId?: string];
    result: void;
  };
  "terminal-kill": { args: [sessionId: string]; result: void };
  "thread-terminal-snapshot": {
    args: [threadId: string];
    result: TerminalSessionSnapshot | null;
  };

  // Codex
  "codex:realtime-voice:read": {
    args: [target: import("./codex-realtime-voice").CodexRealtimeVoiceTarget];
    result: import("./codex-realtime-voice").CodexRealtimeVoiceReadResult;
  };
  "codex:realtime-voice:prepare": {
    args: [target: import("./codex-realtime-voice").CodexRealtimeVoiceTarget];
    result: import("./codex-realtime-voice").CodexRealtimeVoiceGrant;
  };
  "codex:realtime-voice:start": {
    args: [input: import("./codex-realtime-voice").CodexRealtimeVoiceStartInput];
    result: void;
  };
  "codex:realtime-voice:report-media": {
    args: [input: import("./codex-realtime-voice").CodexRealtimeVoiceMediaInput];
    result: void;
  };
  "codex:realtime-voice:set-muted": {
    args: [input: import("./codex-realtime-voice").CodexRealtimeVoiceMuteInput];
    result: void;
  };
  "codex:realtime-voice:stop": {
    args: [input: import("./codex-realtime-voice").CodexRealtimeVoiceClaimInput];
    result: void;
  };
  "codex:realtime-voice:release": {
    args: [input: import("./codex-realtime-voice").CodexRealtimeVoiceClaimInput];
    result: boolean;
  };
  "codex:realtime-voice:append-text": {
    args: [input: import("./codex-realtime-voice").CodexRealtimeVoiceAppendTextInput];
    result: void;
  };
  "codex:realtime-voice:append-speech": {
    args: [input: import("./codex-realtime-voice").CodexRealtimeVoiceAppendSpeechInput];
    result: void;
  };
  "codex:realtime-voice:inject-context": {
    args: [input: import("./codex-realtime-voice").CodexRealtimeVoiceInjectContextInput];
    result: void;
  };
  "codex:connection:status": { args: [hostId?: string]; result: CodexConnectionState };
  /** Reads the account again from the native endpoint. */
  "codex:account:read": { args: []; result: CodexAccountSnapshot };
  /** What Main currently knows about the account, without contacting the native endpoint. */
  "codex:account:snapshot": { args: []; result: CodexAccountSnapshot };
  "codex:visualization:capture-image": {
    args: [input: import("./visualization-image-capture").VisualizationImageCaptureInput];
    result: Uint8Array;
  };
  "codex:visualization:copy-image": {
    args: [input: import("./visualization-image-capture").VisualizationImageCaptureInput];
    result: void;
  };
  "codex:visualization:read": {
    args: [input: CodexVisualizationReadInput];
    result: CodexVisualizationReadResult;
  };
  "codex:visualization:state:read": {
    args: [identity: CodexVisualizationStateIdentity];
    result: CodexVisualizationWidgetState | null;
  };
  "codex:visualization:state:write": {
    args: [input: CodexVisualizationStateWriteInput];
    result: CodexVisualizationStateWriteResult;
  };
  "codex:visualization:interaction:write": {
    args: [input: import("./codex-visualization-state").CodexVisualizationInteractionWriteInput];
    result: import("./codex-visualization-state").CodexVisualizationInteractionWriteResult;
  };
  "codex:visualization:open-external": {
    args: [input: CodexVisualizationOpenExternalInput];
    result: boolean;
  };
  "codex:visualization:consume-gesture": {
    args: [input: CodexVisualizationConsumeGestureInput];
    result: boolean;
  };
  "codex:visualization:release": {
    args: [input: { readonly sandboxId: string; readonly initId: string }];
    result: boolean;
  };
  "codex:visualization:set-presentation": {
    args: [input: import("./mcp-app/mcp-app-sandbox-contract").McpAppSandboxPresentationInput];
    result: boolean;
  };
  "codex:account:rate-limit-reset:consume": {
    args: [input: CodexRateLimitResetInput];
    result: CodexRateLimitResetResult;
  };
  "codex:dictation:state:read": {
    args: [];
    result: CodexDictationStateSnapshot;
  };
  "codex:dictation:microphone-access:read": {
    args: [];
    result: MicrophoneAccessStatus;
  };
  "codex:dictation:microphone-access:request": {
    args: [];
    result: MicrophoneAccessResult;
  };
  "codex:dictation:microphone-lease:acquire": {
    args: [input: { readonly sessionId: string; readonly surface: DictationSurface }];
    result: boolean;
  };
  "codex:dictation:microphone-lease:release": {
    args: [sessionId: string];
    result: boolean;
  };
  "codex:dictation:microphone-access:open-settings": {
    args: [];
    result: void;
  };
  "codex:dictation:microphone-route-hint:read": {
    args: [];
    result: string | null;
  };
  "codex:dictation:global-permissions:read": {
    args: [];
    result: GlobalDictationPermissionSnapshot;
  };
  "codex:dictation:global-permissions:request-input-monitoring": {
    args: [];
    result: GlobalDictationPermissionSnapshot;
  };
  "codex:dictation:global-permissions:request-accessibility": {
    args: [];
    result: GlobalDictationPermissionSnapshot;
  };
  "codex:dictation:global-permissions:open-input-monitoring-settings": {
    args: [];
    result: void;
  };
  "codex:dictation:global-permissions:open-accessibility-settings": {
    args: [];
    result: void;
  };
  "codex:dictation:settings:read": {
    args: [];
    result: DictationSettings;
  };
  "codex:dictation:voice-language:read": {
    args: [];
    result: string;
  };
  "codex:dictation:voice-language:update": {
    args: [language: string];
    result: string;
  };
  "codex:dictation:dictionary:read": {
    args: [input: import("./dictation-dictionary").DictationDictionaryReadInput];
    result: import("./dictation-dictionary").DictationDictionarySnapshot;
  };
  "codex:dictation:dictionary:add": {
    args: [input: import("./dictation-dictionary").DictationDictionaryAddInput];
    result: void;
  };
  "codex:dictation:dictionary:remove": {
    args: [input: import("./dictation-dictionary").DictationDictionaryRemoveInput];
    result: void;
  };
  "codex:dictation:dictionary:import": {
    args: [input: import("./dictation-dictionary").DictationDictionaryImportInput];
    result: void;
  };
  "codex:dictation:dictionary:cancel": { args: [operationId: string]; result: boolean };
  "codex:dictation:settings:update": {
    args: [patch: DictationSettingsPatch];
    result: DictationSettings;
  };
  "codex:dictation:settings:consume-global-shortcut-nudge": {
    args: [];
    result: boolean;
  };
  "codex:dictation:history:create": {
    args: [input: DictationRecordingCreateInput];
    result: DictationRecordingMetadata;
  };
  "codex:dictation:history:import-file": {
    args: [];
    result: DictationRecordingMetadata | null;
  };
  "codex:dictation:history:append": {
    args: [input: DictationRecordingAppendInput];
    result: DictationRecordingMetadata;
  };
  "codex:dictation:history:finalize": {
    args: [input: DictationRecordingFinalizeInput];
    result: DictationRecordingMetadata;
  };
  "codex:dictation:history:set-diagnostics": {
    args: [input: DictationRecordingSetDiagnosticsInput];
    result: DictationRecordingMetadata;
  };
  "codex:dictation:history:set-transcript": {
    args: [input: DictationRecordingSetTranscriptInput];
    result: DictationRecordingMetadata;
  };
  "codex:dictation:history:list": {
    args: [];
    result: DictationRecordingMetadata[];
  };
  "codex:dictation:history:read-audio": {
    args: [id: string];
    result: DictationRecordingAudio;
  };
  "codex:dictation:history:download": {
    args: [id: string];
    result: { readonly status: "cancelled" | "saved" };
  };
  "codex:dictation:history:delete": {
    args: [id: string];
    result: void;
  };
  "codex:dictation:transcribe": {
    args: [input: { contentType: string; base64Payload: string; requestId: string }];
    result: DictationTextResult;
  };
  "codex:dictation:cleanup": {
    args: [
      input: {
        transcript: string;
        surroundingText: string | null;
        requestId: string;
      },
    ];
    result: DictationTextResult;
  };
  "codex:dictation:transcribe:cancel": {
    args: [requestId: string];
    result: boolean;
  };
  "codex:conversation-image-asset:resolve": {
    args: [input: CodexConversationImageAssetResolveInput];
    result: CodexConversationImageAssetResolveResult;
  };
  "codex:account:login:start": {
    args: [input: { type: "chatgpt" } | { type: "apiKey"; apiKey: string }];
    result: { type: "apiKey" } | { type: "chatgpt"; loginId: string; authUrl: string };
  };
  "codex:account:login:cancel": {
    args: [loginId: string];
    result: { status: "canceled" | "notFound" };
  };
  "codex:account:logout": { args: []; result: boolean };
  "codex:threads:list": {
    args: [projectId: string, input?: CodexThreadSummaryWindowInput];
    result: CodexThreadSummaryWindow;
  };
  "codex:sidebar:snapshot": {
    args: [input?: { includeArchived?: boolean; refresh?: boolean }];
    result: CodexSidebarSnapshot;
  };
  "codex:sidebar:sync": {
    args: [
      input?: {
        includeArchived?: boolean;
        policy?: CodexSidebarRefreshPolicy;
        reason?: CodexSidebarRefreshReason;
      },
    ];
    result: CodexSidebarSyncResult;
  };
  "codex:sidebar:thread:move": {
    args: [input: CodexSidebarThreadMoveInput];
    result: CodexSidebarThreadMoveResult;
  };
  "codex:threads:pinned:set": {
    args: [threadId: string, input: { pinned: boolean }];
    result: CodexSidebarSnapshot;
  };
  "codex:thread:ensure-session": {
    args: [threadId: string];
    result: ProjectSession | null;
  };
  "codex:thread:ensure-open": {
    args: [input: import("./codex-child-thread-summary").CodexChildThreadSummaryInput];
    result: ProjectSession | null;
  };
  "codex:thread:child-summary": {
    args: [input: import("./codex-child-thread-summary").CodexChildThreadSummaryInput];
    result: import("./codex-child-thread-summary").CodexChildThreadSummary;
  };
  "codex:created-thread:resolve": {
    args: [input: import("./codex-child-thread-summary").CodexCreatedThreadResolveInput];
    result: import("./codex-child-thread-summary").CodexCreatedThreadResolution | null;
  };
  "insights:usage": {
    args: [input: { readonly timeZone: string; readonly origin: InsightsOrigin }];
    result: InsightsUsageSnapshot;
  };
  "insights:content": {
    args: [input: { readonly timeZone: string }];
    result: InsightsContentSnapshot | null;
  };
  "insights:access": {
    args: [input: { readonly granted: boolean }];
    result: { readonly access: InsightsHistoryAccess };
  };
  "insights:card:save": {
    args: [input: { readonly pngDataUrl: string; readonly suggestedName: string }];
    result: { readonly status: "saved" | "cancelled" };
  };

  "codex:thread:summary:get": {
    args: [threadId: string];
    result: CodexThreadSummary | null;
  };
  "automations:list": {
    args: [];
    result: AutomationListResponse;
  };
  "automations:decisions:list": {
    args: [input: import("./types").AutomationDecisionsInput];
    result: import("./types").AutomationDecisionsResponse;
  };
  "automations:create": {
    args: [input: AutomationCreateInput];
    result: AutomationMutationResponse;
  };
  "automations:update": {
    args: [input: AutomationUpdateInput];
    result: AutomationMutationResponse;
  };
  "automations:delete": {
    args: [input: AutomationDeleteInput];
    result: AutomationDeleteResponse;
  };
  "automations:run-now": {
    args: [input: AutomationRunNowInput];
    result: AutomationRunNowResponse;
  };
  "automations:heartbeat-enabled-changed": {
    args: [input: CodexHeartbeatAutomationsEnabledChangedInput];
    result: { success: boolean };
  };
  "automations:heartbeat-thread-state-changed": {
    args: [input: CodexHeartbeatAutomationThreadStateChangedInput];
    result: { success: boolean };
  };
  "automations:runs:archive": {
    args: [input: AutomationRunArchiveInput];
    result: AutomationRunMutationResponse;
  };
  "automations:runs:unarchive": {
    args: [input: AutomationRunUnarchiveInput];
    result: AutomationRunMutationResponse;
  };
  "automations:runs:inbox-items": {
    args: [limit?: number];
    result: AutomationRunsInboxResponse;
  };
  "automations:runs:set-read-state": {
    args: [input: AutomationRunReadStateInput];
    result: AutomationInboxItem | null;
  };
  "codex:composer-plugins:activate": {
    args: [input: CodexComposerPluginActivateInput];
    result: void;
  };
  "codex:composer-plugins:list": {
    args: [input: CodexComposerPluginListInput];
    result: CodexComposerPlugin[];
  };
  "instructions:inventory:list": {
    args: [input: InstructionFilesInput<"list">];
    result: InstructionFileResult<InstructionFilesSnapshot>;
  };
  "instructions:document:read": {
    args: [input: InstructionFilesInput<"readDocument">];
    result: InstructionFileResult<InstructionFileDocument>;
  };
  "instructions:document:write": {
    args: [input: InstructionFilesInput<"writeDocument">];
    result: InstructionFileSaveResult;
  };
  "instructions:watch:start": {
    args: [input: InstructionFilesInput<"watchStart">];
    result: InstructionFileResult<{ readonly subscriptionId: string }>;
  };
  "instructions:watch:stop": {
    args: [input: InstructionFilesInput<"watchStop">];
    result: InstructionFileResult<void>;
  };
  "skills:inventory:list": {
    args: [input: SkillInput<"list">];
    result: SkillResult<SkillInventorySnapshot>;
  };
  "skills:document:read": {
    args: [input: SkillInput<"readDocument">];
    result: SkillResult<SkillDocument>;
  };
  "skills:document:write": {
    args: [input: SkillInput<"writeDocument">];
    result: SkillSaveResult;
  };
  "skills:create": {
    args: [input: SkillInput<"createBlank">];
    result: SkillResult<SkillDocument>;
  };
  "skills:rename": {
    args: [input: SkillInput<"rename">];
    result: SkillSaveResult;
  };
  "skills:transfer": {
    args: [input: SkillInput<"transfer">];
    result: SkillTransferResult;
  };
  "skills:trash": {
    args: [input: SkillInput<"trash">];
    result: SkillResult<void>;
  };
  "skills:set-enabled": {
    args: [input: SkillInput<"setEnabled">];
    result: SkillResult<void>;
  };
  "skills:watch:start": {
    args: [input: SkillInput<"watchStart">];
    result: SkillResult<{ readonly subscriptionId: string }>;
  };
  "skills:watch:stop": {
    args: [input: SkillInput<"watchStop">];
    result: SkillResult<void>;
  };
  "codex:composer-skills:list": {
    args: [input: CodexComposerSkillListInput];
    result: CodexComposerSkill[];
  };
  "codex:composer-sites:list": {
    args: [];
    result: CodexComposerSiteListResult;
  };
  "codex:composer-chatgpt-conversations:list": {
    args: [input: CodexComposerChatGptConversationListInput];
    result: CodexComposerChatGptConversationListResult;
  };
  "codex:composer-appshot:target": {
    args: [];
    result: CodexComposerAppshotTargetResult;
  };
  "codex:composer-appshot:capture": {
    args: [input: CodexComposerAppshotCaptureInput];
    result: CodexComposerAppshotContext;
  };
  "agent-import:scan": {
    args: [input: AgentImportScanInput];
    result: AgentImportScan;
  };
  "agent-import:scan-picked-home": {
    args: [input: AgentImportScanInput];
    result: AgentImportScan | null;
  };
  "agent-import:apply": {
    args: [input: AgentImportApplyInput];
    result: AgentImportResult;
  };
  "native-sessions:list": {
    args: [input: NativeSessionCatalogInput];
    result: NativeSessionCatalogPage;
  };
  "native-sessions:discover-projects": {
    args: [];
    result: import("./project-discovery").ProjectDiscoveryResult;
  };
  "native-automations:list": {
    args: [];
    result: import("./native-automation-import").NativeAutomationCatalogResult;
  };
  "native-automations:import": {
    args: [selection: import("./native-automation-import").NativeAutomationSelection];
    result: import("./native-automation-import").NativeAutomationImportResult;
  };
  "native-sessions:preview-import": {
    args: [input: NativeConversationImportPreviewInput];
    result: NativeConversationImportPreviewResult;
  };
  "native-sessions:preview-placement": {
    args: [folders: readonly string[]];
    result: readonly import("./folder-placement").FolderPlacement[];
  };
  "projects:ensure-folder": {
    args: [folder: string];
    result: Exclude<import("./folder-placement").FolderPlacement, { kind: "new-project" }>;
  };
  "native-sessions:import": {
    args: [input: NativeConversationImportInput];
    result: NativeConversationImportOutcome;
  };
  "library-import:pick-source": {
    args: [kind: import("./library-import").LibraryImportSourceKind];
    result: string | null;
  };
  "library-import:preview": {
    args: [sourcePath: string];
    result: import("./library-import").LibraryImportPreviewResult;
  };
  "library-import:list": {
    args: [];
    result: readonly import("./library-import").LibraryImportSummary[];
  };
  "library-import:read": {
    args: [importId: string];
    result: import("./library-import").LibraryImportDetail | null;
  };
  "library-import:start": {
    args: [input: import("./library-import").LibraryImportStartInput];
    result: import("./library-import").LibraryImportSummary;
  };
  "library-import:cancel": {
    args: [importId: string];
    result: import("./library-import").LibraryImportSummary;
  };
  "library-import:retry": {
    args: [importId: string];
    result: import("./library-import").LibraryImportSummary;
  };
  "codex:hooks:list": {
    args: [input: CodexHooksListInput];
    result: CodexHooksListResponse;
  };
  "codex:hooks:state:update": {
    args: [input: CodexHooksStateUpdateInput];
    result: void;
  };
  "codex:thread:side-chat:start": {
    args: [CodexSideChatStartInput];
    result: CodexSideChatStartResult;
  };
  "codex:thread:side-chat:discard": {
    args: [threadId: string];
    result: boolean;
  };
  "codex:thread:history-hydration:prepare": {
    args: [threadId: string];
    result: {
      summary: CodexThreadSummary;
      context: import("./codex-conversation-state/codex-conversation-state").CreateCodexCanonicalHydratedConversationStateOptions;
    };
  };
  "codex:composer-prediction:availability": {
    args: [hostId: string];
    result: import("./composer-prediction").CodexComposerPredictionAvailability;
  };
  "codex:composer-prediction:request": {
    args: [input: import("./composer-prediction").CodexComposerPredictionInput];
    result: import("./composer-prediction").ComposerPredictionResult | null;
  };
  "composer-prediction:dismiss": {
    args: [input: import("./composer-prediction").ComposerPredictionDismissal];
    result: void;
  };
  "codex:composer-prediction:clear": {
    args: [input?: import("./composer-prediction").CodexComposerPredictionClearInput];
    result: void;
  };
  "codex:app-server:host-context": {
    args: [hostId: string];
    result: import("./codex-renderer-resume").CodexRendererHostContext;
  };
  "codex:thread:native-fork:prepare": {
    args: [sourceThreadId: string, lastTurnId: string];
    result: import("./codex-native-fork").CodexNativeForkPreparation;
  };
  "codex:thread:native-fork:execute": {
    args: [
      input: {
        hostId: string;
        receiptId: string;
        caller: import("./codex-renderer-request").CodexRendererRequestCaller;
        trace?: import("./codex-request-lifecycle").CodexRequestTraceContext | null;
      },
    ];
    result: import("./codex-native-request-outcome").CodexNativeRequestOutcome<
      import("@nodex/codex-app-server-protocol/v2").ThreadForkResponse
    >;
  };
  "codex:thread:native-fork:accept": {
    args: [receiptId: string];
    result: import("./codex-native-fork").CodexNativeForkAcceptance;
  };
  "codex:thread:native-fork:release": { args: [receiptId: string]; result: void };
  "codex:turn:native:inject": {
    args: [
      input: {
        hostId: string;
        operation: import("./codex-thread-follower-request").ConversationFollowerTurnStart;
        passiveContextKey?: string;
        caller: import("./codex-renderer-request").CodexRendererRequestCaller;
        trace?: import("./codex-request-lifecycle").CodexRequestTraceContext | null;
      },
    ];
    result: import("./codex-native-request-outcome").CodexNativeRequestOutcome<
      import("./codex-visualization-passive-context").CodexVisualizationInjectionReceipt
    >;
  };
  "codex:turn:native-steer:prepare": {
    args: [input: CodexSteerTurnInput];
    result: import("./codex-conversation-state/codex-owner-steer").CanonicalOwnerSteerInput;
  };
  "codex:turn:native-steer:inspect": {
    args: [clientUserMessageId: string];
    result: import("./codex-conversation-state/codex-owner-steer").CanonicalOwnerSteerInput;
  };
  "codex:turn:native-steer:execute": {
    args: [
      input: {
        hostId: string;
        request: import("./codex-conversation-state/codex-owner-steer").CanonicalSteerNativeRequest;
        clientUserMessageId: string;
        caller: CodexRendererRequestCaller;
        trace?: import("./codex-request-lifecycle").CodexRequestTraceContext | null;
      },
    ];
    result: import("./codex-native-request-outcome").CodexNativeRequestOutcome<
      import("@nodex/codex-app-server-protocol/v2/TurnSteerResponse").TurnSteerResponse
    >;
  };
  "codex:turn:native-steer:release": { args: [clientUserMessageId: string]; result: void };
  "codex:turn:native:prepare": {
    args: [
      input: {
        threadId: string;
        prompt: string;
        opts?: CodexTurnStartOptions;
        presentationTicket?: CodexTurnPresentationTicket;
        clientUserMessageId: string;
        preparedPrompt: import("./types").CodexPreparedPrompt;
        passiveContextIntent?: "ordinary";
        originalRequest?: import("@nodex/codex-app-server-protocol/v2/TurnStartParams").TurnStartParams;
        sourceContext?: import("./codex-thread-follower-request").ConversationFollowerTurnStart["context"];
      },
    ];
    result: import("./codex-thread-follower-request").ConversationFollowerTurnStart;
  };
  "codex:turn:native:inspect": {
    args: [turnStart: import("./codex-thread-follower-request").ConversationFollowerTurnStart];
    result: import("./codex-conversation-state/codex-turn-execution").CodexInspectedTurnStart;
  };
  "codex:turn:native:execute": {
    args: [
      input: {
        hostId: string;
        request: import("@nodex/codex-app-server-protocol/v2/TurnStartParams").TurnStartParams;
        caller: CodexRendererRequestCaller;
        trace?: import("./codex-request-lifecycle").CodexRequestTraceContext | null;
      },
    ];
    result: import("./codex-native-request-outcome").CodexNativeRequestOutcome<
      import("@nodex/codex-app-server-protocol/v2/TurnStartResponse").TurnStartResponse
    >;
  };
  "codex:turn:native:release": { args: [clientUserMessageId: string]; result: void };
  "codex:app-server:respond": {
    args: [input: import("./codex-native-server-response").CodexNativeServerResponseInput];
    result: boolean;
  };
  "codex:app-server:request": {
    args: [input: CodexRendererNativeRequestInput];
    result: import("./codex-native-request-outcome").CodexNativeRequestOutcome<unknown>;
  };
  "codex:app-server:request:abandon": {
    args: [input: CodexRendererRequestAbandonment];
    result: void;
  };

  "codex:dynamic-tool-call:respond": {
    args: [
      conversationId: string,
      requestId: CodexProtocolRequestId,
      context: {
        nativeOccurrence: import("./types").CodexNativeIngressIdentity;
        serviceTierSelector: { type: "standard" } | { type: "custom"; serviceTier: string };
      },
    ];
    result: ProtocolDynamicToolCallResponse | null;
  };
  "worktrees:list": { args: [hostId: string]; result: ManagedWorktreeRecord[] };
  "worktrees:settings:get": { args: []; result: ManagedWorktreeSettings };
  "worktrees:settings:update": {
    args: [input: UpdateManagedWorktreeSettingsInput];
    result: ManagedWorktreeSettings;
  };
  "worktrees:execution-hosts:get": { args: []; result: CodexExecutionHostSettings };
  "worktrees:execution-hosts:update": {
    args: [input: UpdateCodexExecutionHostSettingsInput];
    result: CodexExecutionHostSettings;
  };
  "worktrees:environments:list": {
    args: [projectId: string];
    result: WorktreeEnvironmentOption[];
  };
  "worktrees:environments:configs:list": {
    args: [projectId: string];
    result: WorktreeEnvironmentConfigRecord[];
  };
  "worktrees:environments:configs:list-for-workspace": {
    args: [hostId: string, workspaceRoot: string];
    result: WorktreeEnvironmentConfigRecord[];
  };
  "worktrees:environments:config:read": {
    args: [projectId: string, configPath?: string | null];
    result: WorktreeEnvironmentSettingsSnapshot;
  };
  "worktrees:environments:config:save": {
    args: [input: UpdateWorktreeEnvironmentConfigInput];
    result: WorktreeEnvironmentSaveResult;
  };
  "worktrees:delete": {
    args: [hostId: string, worktreePath: string];
    result: boolean;
  };
  "worktrees:thread:availability": {
    args: [threadId: string];
    result: ThreadWorkspaceAvailability;
  };
  "worktrees:thread:restore": {
    args: [threadId: string];
    result: ManagedWorktreeRestoreResult;
  };
  "codex:thread-handoffs:list": {
    args: [];
    result: CodexThreadHandoffSnapshot;
  };
  "thread-execution:handoff": {
    args: [input: ThreadExecutionHandoffInput];
    result: CodexAppHandoffOperation;
  };
  "thread-execution:location": {
    args: [input: { readonly threadId: string }];
    result: ThreadExecutionLocationView;
  };
  "codex:pending-worktrees:list": {
    args: [];
    result: CodexPendingWorktreeEntry[];
  };
  "codex:pending-worktree:create": {
    args: [input: CodexPendingWorktreeCreateInput];
    result: CodexPendingWorktreeCreateResult;
  };
  "codex:pending-worktree:auto-fix": {
    args: [hostId: string, pendingWorktreeId: string];
    result: CodexPendingWorktreeCreateResult;
  };
  "codex:pending-worktree:retry": {
    args: [hostId: string, pendingWorktreeId: string];
    result: void;
  };
  "codex:pending-worktree:work-locally": {
    args: [hostId: string, pendingWorktreeId: string];
    result: { readonly threadId: string };
  };
  "codex:pending-worktree:continue": {
    args: [hostId: string, pendingWorktreeId: string];
    result: void;
  };
  "codex:pending-worktree:cancel": {
    args: [hostId: string, pendingWorktreeId: string];
    result: void;
  };
  "codex:pending-worktree:rename": {
    args: [hostId: string, pendingWorktreeId: string, label: string];
    result: void;
  };
  "codex:pending-worktree:set-pinned": {
    args: [hostId: string, pendingWorktreeId: string, isPinned: boolean];
    result: void;
  };
  "codex:pending-worktree:clear-attention": {
    args: [hostId: string, pendingWorktreeId: string];
    result: void;
  };
  "codex:pending-worktree:discard-fork-side-panel-transfer": {
    args: [pendingWorktreeId: string];
    result: void;
  };
  "codex:pending-worktree:resolve-thread": {
    args: [clientThreadId: string];
    result: CodexPendingWorktreeThreadResolution | null;
  };
  "codex:fork-side-panel-transfer:consume": {
    args: [input: CodexForkBrowserTransferConsumeInput];
    result: CodexForkBrowserSidePanelSnapshot | null;
  };
  "codex:thread:snapshot:request": {
    args: [threadId: string];
    result: CodexConversationSnapshot | null;
  };
  "codex:thread:resume:prepare": {
    args: [
      threadId: string,
      metadata?: import("@nodex/codex-app-server-protocol/v2/Thread").Thread | null,
      overrides?: import("./codex-conversation-state/codex-resume-permissions").CanonicalResumeOverrides,
      options?: import("./codex-conversation-state/codex-resume-request").ConversationResumePreparationOptions,
    ];
    result: CodexRendererResumePreparation;
  };
  "codex:thread:resume:retry": { args: [receiptId: string]; result: string };
  "codex:thread:resume:accept": { args: [receiptId: string]; result: CodexThreadSummary };
  "codex:thread:resume:release": { args: [receiptId: string]; result: void };

  "codex:subagents:overview:read": {
    args: [input: CodexSubagentOverviewReadInput];
    result: CodexSubagentOverviewWindow;
  };
  "codex:subagents:selected:hydrate": {
    args: [input: CodexSelectedSubagentHydrateInput];
    result: CodexSelectedSubagentHydrateResult;
  };
  "codex:thread:view-active:set": {
    args: [input: { threadId: string; active: boolean }];
    result: boolean;
  };
  "codex:thread:presentation:set": {
    args: [input: { hostId: string; threadId: string; surfaceId: string; presented: boolean }];
    result: boolean;
  };
  "codex:user-input:auto-resolution:snapshot": {
    args: [];
    result: CodexUserInputAutoResolutionEntry[];
  };
  "codex:user-input:auto-resolution:activity": {
    args: [input: { hostId: string; conversationId: string }];
    result: boolean;
  };
  "codex:user-input:auto-resolution:snooze": {
    args: [input: CodexUserInputAutoResolutionTarget];
    result: boolean;
  };
  "codex:thread:history-search": {
    args: [threadId: string, query: string];
    result: CodexPersistedHistorySearchReadPage;
  };
  "codex:thread:history-timeline": {
    args: [input: import("./codex-history-timeline-read").CodexHistoryTimelineReadInput];
    result: import("./codex-history-timeline-read").CodexHistoryTimelineReadPage;
  };
  "codex:thread:history-export:start": {
    args: [threadId: string];
    result: import("./types").CodexConversationHistoryExportStartResult;
  };
  "codex:thread:history-export:next": {
    args: [jobId: string];
    result: import("./types").CodexConversationHistoryExportNextResult;
  };
  "codex:thread:history-export:cancel": {
    args: [jobId: string];
    result: boolean;
  };
  "codex:thread:name:set": {
    args: [threadId: string, name: string];
    result: boolean;
  };
  "codex:thread:archive": { args: [threadId: string]; result: boolean };
  "codex:thread:delete-archived": { args: [threadId: string]; result: boolean };
  "codex:thread:unarchive": {
    args: [threadId: string];
    result: CodexThreadSummary | null;
  };
  "codex:personality:get": { args: []; result: CodexPersonality };
  "codex:personality:set": { args: [personality: CodexPersonality]; result: void };
  "codex:thread:interrupt-effects": {
    args: [hostId: string, threadId: string, effect: "started" | "descendants" | "steered"];
    result: void;
  };
  "codex:thread:node-repl:cleanup": {
    args: [hostId: string, threadId: string, turnId: string];
    result: void;
  };
  "codex:thread:settings:prepare-profile": {
    args: [
      threadId: string,
      requested: import("./codex-execution-profile").CodexExecutionProfile,
      change: CodexConversationThreadSettingsPatch["executionProfileChange"],
    ];
    result: import("./codex-execution-profile").CodexExecutionProfile;
  };
  "codex:queued-messages:prepare-native": {
    args: [
      threadId: string,
      message: import("./codex-queued-message").CodexQueuedMessage,
      mode: "start" | "steer",
      preparation: import("./codex-queued-message").CodexQueuedNativePreparationContext,
    ];
    result: {
      start?: import("./codex-thread-follower-request").ConversationFollowerTurnStart;
      steer: import("./codex-conversation-state/codex-owner-steer").CanonicalOwnerSteerInput;
      requiresIdle: boolean;
    };
  };
  "codex:queued-messages:read": {
    args: [];
    result: import("./codex-queued-message").CodexQueuedMessageState;
  };
  "codex:queued-messages:write": {
    args: [state: import("./codex-queued-message").CodexQueuedMessageState];
    result: void;
  };
  "codex:queued-messages:prepare": {
    args: [
      threadId: string,
      prompt: string,
      opts?: import("./codex-queued-message").CodexQueuedMessagePrepareOptions,
      presentationTicket?: CodexTurnPresentationTicket,
    ];
    result: import("./codex-queued-message").CodexQueuedMessage;
  };
  "codex:queued-messages:acquire-send": {
    args: [identity: { conversationId: string; messageId: string; lockId: string }];
    result: boolean;
  };
  "codex:queued-messages:release-send": {
    args: [identity: { conversationId: string; messageId: string; lockId: string; sent: boolean }];
    result: void;
  };
  "codex:thread:goal:get": {
    args: [threadId: string];
    result: ThreadGoal | null;
  };
  "codex:thread:goal:materialize-draft": {
    args: [hostId: string, draft: CodexThreadGoalDraftInput];
    result: CodexThreadGoalMaterializedDraft;
  };
  "codex:thread:goal:materialized-cleanup": {
    args: [hostId: string, attachmentDirectory: string | null];
    result: void;
  };
  "codex:thread:goal:editable-objective:read": {
    args: [hostId: string, objective: string];
    result: string;
  };
  "codex:pasted-text:create": {
    args: [input: CreatePastedTextAttachmentInput];
    result: CreatePastedTextAttachmentResult;
  };
  "codex:pasted-text:read": {
    args: [input: ReadPastedTextAttachmentInput];
    result: string;
  };
  "codex:pasted-text:remove": {
    args: [input: RemovePastedTextAttachmentInput];
    result: void;
  };
  "codex:feedback:upload": {
    args: [params: FeedbackUploadParams];
    result: FeedbackUploadResponse | void;
  };
  "codex:turn:steer": {
    args: [input: CodexSteerTurnInput];
    result: CodexSteerTurnResult | null;
  };
  "codex:turn:question-reply": {
    args: [input: import("./codex-async-user-input").CodexAsyncQuestionResponseInput];
    result: { turnId: string } | null;
  };
  "codex:turn:interrupt": {
    args: [threadId: string, turnId?: string];
    result: boolean;
  };
  "codex:thread:background-terminals:clean": {
    args: [threadId: string];
    result: boolean;
  };
  "codex:thread:background-terminals:clean-silent": {
    args: [threadId: string];
    result: boolean;
  };
  "codex:thread:background-terminals:list": {
    args: [threadId: string];
    result: ThreadBackgroundTerminal[];
  };
  "codex:thread:background-processes:list": {
    args: [
      input: {
        threadId: string;
        observedTerminals?: ThreadBackgroundTerminal[];
      },
    ];
    result: CodexBackgroundProcessRow[];
  };
  "codex:thread:background-processes:run-action": {
    args: [input: CodexBackgroundProcessRunActionInput];
    result: CodexBackgroundProcessRow[];
  };
  "codex:thread:background-terminals:terminate": {
    args: [input: { threadId: string; processId: string }];
    result: boolean;
  };
  "codex:mcp-resource:read": {
    args: [params: ProtocolMcpResourceReadParams];
    result: ProtocolMcpResourceReadResponse;
  };
  "codex:mcp-tool:call": {
    args: [params: ProtocolMcpServerToolCallParams];
    result: ProtocolMcpServerToolCallResponse;
  };
  "mcp-app:open-external": {
    args: [url: string];
    result: void;
  };
  "codex:mcp-apps:list": {
    args: [];
    result: ProtocolAppInfo[];
  };
  "codex:experimental-features:list": {
    args: [];
    result: ProtocolExperimentalFeature[];
  };
  "codex:mcp-server-statuses:list": {
    args: [threadId?: string];
    result: ProtocolListMcpServerStatusResponse;
  };
  "codex:user-input:respond": {
    args: [
      conversationId: string,
      requestId: CodexProtocolRequestId,
      answers: Record<string, string[]>,
    ];
    result: boolean;
  };
  "codex:mcp-elicitation:respond": {
    args: [
      conversationId: string,
      requestId: CodexProtocolRequestId,
      response: CodexMcpServerElicitationResponse,
    ];
    result: boolean;
  };
  "codex:option-picker:respond": {
    args: [
      conversationId: string,
      requestId: CodexProtocolRequestId,
      response: CodexCanonicalOptionPickerResponse,
    ];
    result: boolean;
  };
  "codex:conversation-unread:set": {
    args: [conversationId: string, hasUnreadTurn: boolean];
    result: boolean;
  };
}

/** The endpoint table guarantees argument tuples. */
export type IpcArgs<Channel extends keyof IpcApi> = IpcApi[Channel]["args"];

/** Mini preferences and their order within the current Main process. */
export interface MiniSettingsSnapshot {
  readonly settings: MiniSettings;
  readonly revision: number;
}

export interface IpcEvents extends DeepLinkOpenEvents {
  "mini:presentation": MiniPresentationEvent;
  "mini:previews": MiniPreviews;
  "mini:seen": MiniSeen;
  "mini:companion:event": MiniCompanionEvent;
  "settings:language:changed": import("./i18n/locales").LanguageSettings;
  "agent-plugins:app-event": PluginAppViewEvent;
  "instructions:changed": InstructionFilesChangedEvent;
  "skills:changed": SkillsChangedEvent;
  "skills:composer-invalidated": { readonly hostId: string };
  "codex:plugins:changed": [PluginManagementChanged];
  "nodex-account:changed": import("./nodex-account").NodexAccountSnapshot;
  "provider-keys:usage-changed": import("./provider-key-usage").ProviderKeyUsageSnapshot;
  "provider-keys:changed": import("./provider-keys").ProviderKeySettings;
  "antigravity-runtime:changed": import("./antigravity-runtime").AntigravityRuntimeSnapshot;
  "app-components:changed": import("./app-components").AppComponentsState;
  "opencode-setup:changed": import("./opencode-setup").OpenCodeSetupState;
  "codex:realtime-voice:event": import("./codex-realtime-voice").CodexRealtimeVoiceEvent;
  "dictation:microphone-relinquish": { readonly sessionId: string };
  "workbench-agent:request": WorkbenchAgentRequest;
  "workbench-agent:cancel": WorkbenchAgentCancel;
  "global-dictation:command": import("./global-dictation").GlobalDictationRendererCommand;
  "dictation:open-recording": { readonly recordingId: string };
  "agent-runtime:session-event": import("./agent-runtime-api").AgentRuntimeSessionEvent;
  "agent-runtime:agents-map:changed": number;
  "agent-runtime:activity-changed": import("./agent-runtime-api").AgentRuntimeSessionActivityChange;
  "agent-runtime:providers:changed": void;
  "agent-runtime:connection-changed": import("./agent-runtime-api").AgentRuntimeConnectionState;
  "agent-runtime:subscription-usage-changed": import("./agent-runtime-api").SubscriptionUsageSnapshot;
  "workspace-file:changed": import("./types").WorkspaceFileChangedEvent;
  "document-sync:event": DocumentSyncRealtimeEvent;
  "persisted-atom:updated": PersistedAtomEvent;
  "recipient-delivery:message": import("./recipient-delivery").RecipientDeliveryEnvelope;
  "board-changed": BoardChangeEvent;
  "database-changed": DatabaseChangeEvent;
  "space-members-changed": string;
  "library-navigation-changed": import("./library-events").LibraryNavigationChangedEvent;
  "projects-changed": ProjectsChangeEvent;
  "project-sessions-changed": ProjectSessionsChangeEvent;
  "inbox-changed": import("./inbox").InboxChangedEvent;
  "reminder:open": {
    spaceId?: string;
    projectId: string;
    pageId: string;
    occurrenceStart: string;
  };
  "terminal-data": TerminalDataEvent;
  "terminal-init-log": TerminalInitLogEvent;
  "terminal-attached": TerminalAttachedEvent;
  "terminal-error": TerminalErrorEvent;
  "terminal-exit": TerminalExitEvent;
  "terminal-view-lease-revoked": TerminalViewLeaseRevokedEvent;
  "file-search:event": FileSearchEvent;
  "page-text-rewrite:event": import("./page-text-rewrite").PageTextRewriteEvent;
  "workspace-text-search:event": import("./workspace-text-search").WorkspaceTextSearchEvent;
  "codex:event": CodexEvent;
  "codex:host-message": CodexHostMessage;
  "codex:user-input:auto-resolution:changed": CodexUserInputAutoResolutionChange;
  "automations:changed": AutomationChangedEvent;
  "automations:runs:updated": AutomationRunsUpdatedEvent;
  "codex:hooks:changed": CodexHooksChangedEvent;
  "codex:thread-handoffs:changed": CodexThreadHandoffSnapshot;
  "codex:pending-worktrees:changed": CodexPendingWorktreesChangedEvent;
  "codex:pending-worktree:warning": CodexPendingWorktreeWarningEvent;
  "browser-sidebar-state": BrowserSidebarStateSnapshot;
  "browser-sidebar-local-servers": BrowserSidebarLocalServersSnapshot;
  "browser-sidebar-browser-use-state": BrowserSidebarBrowserUseStateSnapshot;
  "browser-sidebar-browser-use-viewport": BrowserSidebarBrowserUseViewportEvent;
  "browser-sidebar-browser-use-capture-surface": BrowserSidebarBrowserUseCaptureSurfaceEvent;
  "browser-sidebar-browser-use-cursor-state": BrowserUseCursorState;
  "browser-sidebar-browser-use-page-released": BrowserSidebarTabIdentity;
  "browser-sidebar-browser-use-page-closed": BrowserUsePageClosedEvent;
  "browser-sidebar-browser-use-presentation-request": BrowserUsePresentationRequest;
  "browser-sidebar-open-new-tab": BrowserSidebarOpenNewTabRequest;
  "browser-sidebar-open-surface": BrowserSidebarOpenSurfaceRequest;
  "browser-sidebar-context-menu-action": BrowserSidebarContextMenuActionEvent;
  "browser-sidebar-image-drag-state": BrowserSidebarImageDragStateEvent;
  "browser-sidebar-webview-attached": BrowserSidebarWebviewAttached;
  "browser-sidebar-destroy-webview": BrowserSidebarDestroyWebviewRequest;
  "browser-downloads-state": BrowserDownloadsSnapshot;
  "browser-credential-save-candidate": BrowserCredentialSaveCandidate;
  "browser-annotations": import("./browser-annotation").BrowserSavedAnnotation[];
  "browser-annotation-open": import("./browser-sidebar").BrowserSidebarTabIdentity & {
    annotationId: string;
    anchor?: import("./browser-annotation").BrowserAnnotationAnchor;
  };
  "browser-annotation-toggle": import("./browser-sidebar").BrowserSidebarTabIdentity;
  "browser-annotation-cancel": import("./browser-sidebar").BrowserSidebarTabIdentity;
  "browser-annotation-selection": BrowserAnnotationRoutedSelectionEvent;
  "browser-annotation-anchor-update": BrowserAnnotationRoutedAnchorUpdateEvent;
  "browser-local-server-preferences-changed": BrowserLocalServerPreferences;
  "remote-hosted-pip:revision": RemoteHostedPipRevisionEvent;
  "chrome-control-settings-changed": ChromeControlRuntimeSnapshot;
  "agent-settings-changed": void;
  "terminal-shell-settings-changed": import("./terminal-shell-settings").TerminalShellSettings;
  "link-opening-settings-changed": import("./link-opening-settings").LinkOpeningSettings;
  "link-favicon-settings-changed": boolean;
  "mini-settings-changed": MiniSettingsSnapshot;
  "link:open-requested": import("./link-opening").LinkOpenRequest;
  "model-policy-changed": import("./model-policy").ModelPolicy;
  "usage-meter-settings-changed": import("./usage-meter-settings").UsageMeterSettings;
  "composer-prediction-changed": string;
  "composer-prediction-settings-changed": import("./composer-prediction-settings").ComposerPredictionSettings;
  "desktop-notification:action": DesktopNotificationActionInvocation;
  "readback:event": import("./readback").ReadbackEvent & { readonly spaceId: string };
  "electron-window:fullscreen-changed": { fullscreen: boolean };
  "electron-window:focus-changed": { isFocused: boolean };
  "electron-window-opaque-surface-changed": {
    opaqueWindowSurfaceEnabled: boolean;
  };
}
