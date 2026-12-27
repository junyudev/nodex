import {
  createElectronRendererTransport,
  type ElectronRendererBridge,
} from "./electron-renderer-transport";
import type { CommandKeymapState } from "../../shared/command-keybindings";
import type { MiniSettingsSnapshot } from "../../shared/ipc-api";
import type { DatabaseChangeEvent } from "../../shared/database-events";
import type { ProjectionScope, ProjectionStreamMessage } from "../../shared/projection-stream";
import type { ContentRoutingIdentity } from "../../shared/content-routing-context";

export interface RendererTransport {
  subscribeSpaceConnections?: (
    callback: (
      spaces: readonly import("../../shared/space-connection").SpaceConnectionSummary[],
    ) => void,
  ) => () => void;
  subscribeTerminalShellSettingsChanges?: (
    callback: (
      settings: import("../../shared/terminal-shell-settings").TerminalShellSettings,
    ) => void,
  ) => () => void;
  subscribeLinkOpeningSettingsChanges?: (
    callback: (settings: import("../../shared/link-opening-settings").LinkOpeningSettings) => void,
  ) => () => void;
  subscribeSnoozeOptionsChanges?: (callback: () => void) => () => void;
  subscribeLinkFaviconSettingsChanges?: (callback: (enabled: boolean) => void) => () => void;
  subscribeMiniSettingsChanges?: (callback: (snapshot: MiniSettingsSnapshot) => void) => () => void;
  subscribeLinkOpenRequests?: (
    callback: (request: import("../../shared/link-opening").LinkOpenRequest) => void,
  ) => () => void;
  subscribeBrowserTabOpenRequests?: (
    callback: (
      request: import("../../shared/browser-sidebar").BrowserSidebarOpenNewTabRequest,
    ) => void,
  ) => () => void;
  subscribePageTextRewriteEvents?: (
    callback: (event: import("../../shared/page-text-rewrite").PageTextRewriteEvent) => void,
  ) => () => void;
  subscribeAgentRuntimeSessionEvents?: (
    callback: (event: import("../../shared/agent-runtime-api").AgentRuntimeSessionEvent) => void,
  ) => () => void;
  subscribeAgentsMapChanges?: (callback: (revision: number) => void) => () => void;
  subscribeAgentRuntimeActivityChanges?: (
    callback: (
      change: import("../../shared/agent-runtime-api").AgentRuntimeSessionActivityChange,
    ) => void,
  ) => () => void;
  subscribeAgentRuntimeConnectionChanges?: (
    callback: (state: import("../../shared/agent-runtime-api").AgentRuntimeConnectionState) => void,
  ) => () => void;
  subscribeAgentRuntimeOutgoingSettlements?: (
    callback: (
      settlement: import("../../shared/agent-runtime-api").AgentRuntimeOutgoingSettlement,
    ) => void,
  ) => () => void;
  subscribeSubscriptionUsageChanges?: (
    callback: (
      snapshot: import("../../shared/agent-runtime-api").SubscriptionUsageSnapshot,
    ) => void,
  ) => () => void;
  subscribeModelPolicyChanges: (
    callback: (settings: import("../../shared/model-policy").ModelPolicy) => void,
  ) => () => void;
  subscribeUsageMeterSettingsChanges: (
    callback: (settings: import("../../shared/usage-meter-settings").UsageMeterSettings) => void,
  ) => () => void;
  subscribeComposerPredictionChanges: (callback: (threadId: string) => void) => () => void;
  subscribeComposerPredictionSettingsChanges: (
    callback: (
      settings: import("../../shared/composer-prediction-settings").ComposerPredictionSettings,
    ) => void,
  ) => () => void;
  subscribeAgentRuntimeCatalogChanges: (callback: () => void) => () => void;
  subscribeAgentSettingsChanges: (callback: () => void) => () => void;
  subscribeProviderKeyUsageChanges?: (
    callback: (
      snapshot: import("../../shared/provider-key-usage").ProviderKeyUsageSnapshot,
    ) => void,
  ) => () => void;
  subscribeProviderKeyChanges: (
    callback: (settings: import("../../shared/provider-keys").ProviderKeySettings) => void,
  ) => () => void;
  subscribeAntigravityRuntimeChanges?: (
    callback: (
      state: import("../../shared/antigravity-runtime").AntigravityRuntimeSnapshot,
    ) => void,
  ) => () => void;
  subscribeAppComponentsChanges: (
    callback: (state: import("../../shared/app-components").AppComponentsState) => void,
  ) => () => void;
  subscribeOpenCodeSetupChanges: (
    callback: (state: import("../../shared/opencode-setup").OpenCodeSetupState) => void,
  ) => () => void;
  sendGitWorkerMessage: (
    message: import("../../shared/git-worker-protocol").GitWorkerMessageFromView,
  ) => Promise<void>;
  subscribeGitWorkerMessages: (
    callback: (message: import("../../shared/git-worker-protocol").GitWorkerMessageForView) => void,
  ) => () => void;
  readPageLifecyclePreflight: (
    projectId: string | null,
    pageId: string,
  ) => Promise<import("../../shared/page-lifecycle-v2-runtime").PageLifecyclePreflightResultV2>;
  mutatePageLifecycle: (
    projectId: string | null,
    request: import("../../shared/page-lifecycle-v2").PageLifecycleMutationRequestV2,
  ) => Promise<import("../../shared/page-lifecycle-v2").PageLifecycleMutationCommandResultV2>;
  listPageHistory: (
    request: import("../../shared/page-history").ListPageHistoryRequest,
  ) => Promise<import("../../shared/page-history-transport").PageHistoryCommandResult>;
  getOwnedDocumentDescriptor: (
    projectId: string,
    ownerBlockId: string,
  ) => Promise<import("../../shared/block-documents/contracts").ProjectAccessedDocumentDescriptor>;
  mutateDocument: (
    projectId: string,
    documentId: string,
    request: import("../../shared/block-documents/document-operations").DocumentMutationRequest,
  ) => Promise<
    import("../../shared/block-documents/document-operations").DocumentOperationCommandResult
  >;
  applyAdditionalDocumentCommand: (
    projectId: string,
    request: import("../../shared/additional-document-command-transport").PublicAdditionalDocumentCommandRequest,
  ) => Promise<import("../../shared/additional-document-commands").AdditionalDocumentCommandResult>;
  transferBlocks: (
    projectId: string | null,
    intent: import("../../shared/block-transfer-transport").PublicBlockTransferIntent,
  ) => Promise<import("../../shared/block-transfer").BlockTransferCommandResult>;
  undoBlockTransfer: (
    projectId: string | null,
    intent: import("../../shared/block-transfer-transport").PublicBlockTransferUndoIntent,
  ) => Promise<import("../../shared/block-transfer").BlockTransferUndoCommandResult>;
  listDocumentVersions: (
    request: import("../../shared/block-documents/document-history").ListDocumentVersions,
  ) => Promise<
    import("../../shared/block-documents/document-history-transport").DocumentHistoryCommandResult<
      readonly import("../../shared/block-documents/document-history").DocumentVersionSummary[]
    >
  >;
  getDocumentVersion: (
    request: import("../../shared/block-documents/document-history").GetDocumentVersion,
  ) => Promise<
    import("../../shared/block-documents/document-history-transport").DocumentHistoryCommandResult<
      import("../../shared/block-documents/document-history").DocumentVersionDetail
    >
  >;
  restoreDocumentVersion: (
    projectId: string | null,
    documentId: string,
    request: import("../../shared/block-documents/document-history").PrepareDocumentVersionRestore,
  ) => Promise<
    import("../../shared/block-documents/document-operations").DocumentOperationCommandResult
  >;
  createDocumentSyncAdapter?: (
    projectId: string,
  ) => import("./nodex-y-provider").DocumentSyncAdapter;
  createLibraryDocumentSyncAdapter?: () => import("./nodex-y-provider").DocumentSyncAdapter;
  createCanvasSceneSyncAdapter?: (
    identity: ContentRoutingIdentity,
  ) => import("./canvas-scene-provider").CanvasSceneSyncAdapter;
  subscribeProjectionStream: (
    scope: ProjectionScope,
    listener: (message: ProjectionStreamMessage) => void,
  ) => () => void;
  subscribeDatabaseChanges: (
    projectId: string,
    callback: (event: DatabaseChangeEvent) => void,
  ) => () => void;
  subscribeLibraryChanges?: (
    callback: (event: import("../../shared/library-events").LibraryNavigationChangedEvent) => void,
  ) => () => void;
  subscribeProjectSessionChanges: (
    callback: (event: import("../../shared/ipc-api").ProjectSessionsChangeEvent) => void,
  ) => () => void;
  subscribeInboxChanges?: (
    callback: (event: import("../../shared/inbox").InboxChangedEvent) => void,
  ) => () => void;
  subscribeExecutionHoldChanges?: (
    callback: (change: import("../../shared/work-application").ExecutionHoldInvalidation) => void,
  ) => () => void;
  subscribeProjectChanges: (
    callback: (event: import("../../shared/ipc-api").ProjectsChangeEvent) => void,
  ) => () => void;
  subscribeCodexHostMessages: (
    callback: (message: import("./types").CodexHostMessage) => void,
  ) => () => void;
  subscribeCodexEvents: (callback: (event: import("./types").CodexEvent) => void) => () => void;
  subscribeReadbackEvents: (
    listener: (event: import("../../shared/readback").ReadbackEvent) => void,
  ) => () => void;
  subscribeDesktopNotificationActions: (
    callback: (payload: import("./types").DesktopNotificationActionInvocation) => void,
  ) => () => void;
  subscribeWorkspaceTextSearchEvents: (
    callback: (
      event: import("../../shared/workspace-text-search").WorkspaceTextSearchEvent,
    ) => void,
  ) => () => void;
  subscribeFileSearchEvents: (
    callback: (event: import("../../shared/file-search").FileSearchEvent) => void,
  ) => () => void;
  subscribePluginAppEvents?: (
    callback: (event: import("../../shared/agent-plugins/ipc").PluginAppViewEvent) => void,
  ) => () => void;
  subscribeWorkspaceFileChanges: (
    callback: (event: import("../../shared/types").WorkspaceFileChangedEvent) => void,
  ) => () => void;
  subscribeAppUpdateStatus: (
    callback: (status: import("./types").AppUpdateStatus) => void,
  ) => () => void;
  subscribeCommandKeymapChanges: (callback: (state: CommandKeymapState) => void) => () => void;
  subscribeAutomationChanges: (
    callback: (event: import("../../shared/types").AutomationChangedEvent) => void,
  ) => () => void;
  subscribeAutomationRunsUpdates: (
    callback: (event: import("../../shared/types").AutomationRunsUpdatedEvent) => void,
  ) => () => void;
  subscribeCodexHooksChanged: (
    callback: (event: import("../../shared/codex-hooks").CodexHooksChangedEvent) => void,
  ) => () => void;
  subscribeCodexThreadHandoffsChanged: (
    callback: (
      event: import("../../shared/codex-thread-handoff").CodexThreadHandoffSnapshot,
    ) => void,
  ) => () => void;
  subscribeCodexPendingWorktreesChanged: (
    callback: (
      event: import("../../shared/codex-pending-worktree").CodexPendingWorktreesChangedEvent,
    ) => void,
  ) => () => void;
  subscribeCodexPendingWorktreeWarnings: (
    callback: (
      event: import("../../shared/codex-pending-worktree").CodexPendingWorktreeWarningEvent,
    ) => void,
  ) => () => void;
  subscribePersistedAtomUpdates: (
    callback: (update: import("../../shared/ipc-api").PersistedAtomEvent) => void,
  ) => () => void;
  getWindowFocusState: () => Promise<boolean>;
  subscribeWindowFocusChanges: (callback: (isFocused: boolean) => void) => () => void;
  getUserInputAutoResolutionSnapshot: () => Promise<
    import("../../shared/codex-user-input-auto-resolution").CodexUserInputAutoResolutionEntry[]
  >;
  recordUserInputAutoResolutionActivity: (
    conversation: import("../../shared/codex-user-input-auto-resolution").CodexUserInputAutoResolutionConversation,
  ) => Promise<boolean>;
  snoozeUserInputAutoResolution: (
    target: import("../../shared/codex-user-input-auto-resolution").CodexUserInputAutoResolutionTarget,
  ) => Promise<boolean>;
  subscribeUserInputAutoResolutionChanges: (
    callback: (
      change: import("../../shared/codex-user-input-auto-resolution").CodexUserInputAutoResolutionChange,
    ) => void,
  ) => () => void;
}

function readElectronBridge(): ElectronRendererBridge {
  const bridge = typeof window === "undefined" ? undefined : window.api;
  if (!bridge) {
    throw new Error("Nodex renderer requires the Electron preload bridge");
  }
  return bridge;
}

export function resolveRendererTransport(): RendererTransport {
  return createElectronRendererTransport(readElectronBridge());
}
