import type { AutomationFailure } from "./automation-failure";
export type {
  AutomationFailure,
  AutomationFailureCode,
  AutomationFailureFix,
  AutomationFailureStage,
} from "./automation-failure";
import type { CodexMcpServerStatus, CodexMcpServerStatusPage } from "./codex-mcp-server-status";
import type {
  WorkbenchInstructionSurfaceConfig,
  WorkbenchInstructionFileSurfaceConfig,
  WorkbenchAgentInstructionsSurfaceConfig,
  WorkbenchPluginSurfaceConfig,
} from "./schemas/workbench-customize";
import type { GitHubThreadSurfaceConfig } from "./github-thread";
import type { AgentsMapScope } from "./agents-map";
import type { WorkbenchSkillSurfaceConfig } from "./schemas/workbench-skill";
import type { PageTurn } from "./page-turn";
import type { PageAssignee, PageWork, WorkSummary } from "./work-graph";
import type { RemoteSignalBlock } from "./product-analytics/remote-signals";
import type { WorkflowStatusValue } from "./workflow-status";
import type { HomeScopeFilter } from "./home-scope";
import type { components as CoreProtocolComponents } from "@nodex/core-protocol";
import type { CodexTurnPresentationTicket } from "./schemas/agent-runtime-api";
import type {
  ApprovalsReviewer as CodexAppServerApprovalsReviewer,
  AdditionalContextEntry as CodexAppServerAdditionalContextEntry,
  AppInfo as CodexAppServerAppInfo,
  AskForApproval as CodexAppServerAskForApproval,
  CommandAction as CodexAppServerCommandAction,
  ConsumeAccountRateLimitResetCreditOutcome as CodexAppServerRateLimitResetOutcome,
  ConsumeAccountRateLimitResetCreditParams as CodexAppServerRateLimitResetInput,
  DynamicToolCallParams as CodexAppServerDynamicToolCallParams,
  DynamicToolCallResponse as CodexAppServerDynamicToolCallResponse,
  ExecPolicyAmendment as CodexAppServerExecPolicyAmendment,
  ExperimentalFeature as CodexAppServerExperimentalFeature,
  McpResourceReadParams as CodexAppServerMcpResourceReadParams,
  McpResourceReadResponse as CodexAppServerMcpResourceReadResponse,
  McpServerToolCallParams as CodexAppServerMcpServerToolCallParams,
  McpServerToolCallResponse as CodexAppServerMcpServerToolCallResponse,
  McpServerElicitationAction as CodexAppServerMcpServerElicitationAction,
  McpServerElicitationRequestResponse as CodexAppServerMcpServerElicitationRequestResponse,
  McpToolCallError as CodexAppServerMcpToolCallError,
  McpToolCallResult as CodexAppServerMcpToolCallResult,
  ModelSafetyBufferingUpdatedNotification as CodexAppServerModelSafetyBufferingUpdatedNotification,
  NetworkApprovalContext as CodexAppServerNetworkApprovalContext,
  NetworkPolicyAmendment as CodexAppServerNetworkPolicyAmendment,
  Model as CodexAppServerModel,
  PatchChangeKind as CodexAppServerPatchChangeKind,
  PermissionsRequestApprovalParams as CodexAppServerPermissionsRequestApprovalParams,
  PermissionsRequestApprovalResponse as CodexAppServerPermissionsRequestApprovalResponse,
  RateLimitResetCredit as CodexAppServerRateLimitResetCredit,
  RateLimitResetCreditsSummary as CodexAppServerRateLimitResetCreditsSummary,
  SandboxPolicy as CodexAppServerSandboxPolicy,
  SkillScope as CodexAppServerSkillScope,
  ReviewStartParams as CodexAppServerReviewStartParams,
  ReviewStartResponse as CodexAppServerReviewStartResponse,
  ReviewTarget as CodexAppServerReviewTarget,
  ReasoningEffortOption as CodexAppServerReasoningEffortOption,
  ThreadActiveFlag as CodexAppServerThreadActiveFlag,
  ThreadGoal as CodexAppServerThreadGoal,
  ThreadGoalSetParams as CodexAppServerThreadGoalSetParams,
  ThreadBackgroundTerminal as CodexAppServerThreadBackgroundTerminal,
  ThreadStatus as CodexAppServerThreadStatus,
  ThreadSettings as CodexAppServerThreadSettings,
  ThreadSource as CodexAppServerThreadSource,
  ThreadItem as CodexAppServerThreadItem,
  ThreadTokenUsage as CodexAppServerThreadTokenUsage,
  TokenUsageBreakdown as CodexAppServerTokenUsageBreakdown,
  TurnItemsView as CodexAppServerTurnItemsView,
  UserInput as CodexAppServerUserInput,
  ToolRequestUserInputOption as CodexAppServerUserInputOption,
  TurnStatus as CodexAppServerTurnStatus,
  TurnSteerResponse as CodexAppServerTurnSteerResponse,
} from "@nodex/codex-app-server-protocol/v2";
import type { WorkbenchReviewConfig } from "./workbench-review";
import type { AutomationProposal } from "./nodex-app-tools/automation-schema";
import type {
  WorkbenchDbViewSurfaceConfig,
  WorkbenchPageStageSurfaceConfig,
  WorkbenchCanvasStageSurfaceConfig,
  WorkbenchPageFileSurfaceConfig,
  WorkbenchSideChatSurfaceConfig,
} from "./workbench-scene";
import type { WorkbenchImageEditorSurfaceConfig } from "./workbench-image-editor";
import type { BrowserSidebarDeviceToolbarState } from "./browser-sidebar";
import type {
  CollaborationMode as CodexAppServerCollaborationMode,
  ModeKind as CodexAppServerModeKind,
  Personality as CodexAppServerPersonality,
  ReasoningEffort as CodexAppServerReasoningEffort,
  ReasoningSummary as CodexAppServerReasoningSummary,
  RequestId as CodexAppServerRequestId,
  ServerNotification as CodexAppServerServerNotification,
} from "@nodex/codex-app-server-protocol";
import type { CodexExecutionProfile } from "./codex-execution-profile";
import type { WebSource } from "./codex-web-search";
import type { AgentBackendBinding } from "./agent-backend";
import type {
  NodexClipboardEnvelopeV1,
  NodexStructuralClipboardDescriptorV1,
} from "./clipboard-paste";
import type { PortableRichText } from "./block-documents/portable-rich-text";
import type { ProjectLifecycle } from "./library";
import type { ProjectAppearance } from "./project-appearance";

import type {
  CodexCanonicalConversationState,
  CodexCanonicalServerRequest,
} from "./codex-conversation-state/codex-conversation-state";
export type {
  CodexQueuedFollowUp,
  CodexQueuedFollowUpFreshStartResolution,
  CodexQueuedFollowUpPause,
  CodexQueuedFollowUpProjection,
  CodexQueuedFollowUpProjectionStatus,
} from "./codex-queued-follow-up-state";
export type {
  WorkbenchPanelLayout,
  WorkbenchPanelNode,
  WorkbenchPanelSize,
  WorkbenchPanelSplitBranch,
  WorkbenchPanelSplitLeaf,
  WorkbenchPanelSplitSide,
  WorkbenchPanelSide,
  WorkbenchPanelState,
} from "./workbench-session-view";

export type {
  CodexCanonicalConversationState,
  CodexCanonicalHookRun,
  CodexCanonicalHydrationContext,
  CodexCanonicalHydratedAttachment,
  CodexCanonicalHydratedPermissionContext,
  CodexCanonicalPermissionContext,
  CodexCanonicalHydratedProfileTurnParams,
  CodexCanonicalHydratedSandboxTurnParams,
  CodexCanonicalHydratedThreadSettings,
  CodexCanonicalItem,
  CodexCanonicalMcpElicitation,
  CodexCanonicalMcpToolParamDisplay,
  CodexCanonicalOptionPickerRequest,
  CodexCanonicalOptionPickerResponse,
  CodexCanonicalPlanImplementationRequest,
  CodexCanonicalProtocolItem,
  CodexCanonicalProtocolRequest,
  CodexCanonicalRequestSyntheticItem,
  CodexCanonicalResumedProfileTurnParams,
  CodexCanonicalServerRequest,
  CodexCanonicalServerRequestExtension,
  CodexCanonicalConversationMetadata,
  CodexCanonicalTurnContext,
  CodexCanonicalTurnParams,
  CodexCanonicalLiveTurnParams,
  CodexCanonicalTurnHeader,
  CodexCanonicalTurnState,
  CodexCanonicalUserInputAnswers,
  CodexCanonicalUserInputOption,
  CodexCanonicalUserInputQuestion,
  CodexCanonicalWorktreeInitItem,
  CodexCanonicalWorktreeInitSetup,
  CodexCanonicalDelegatedTaskItem,
  CodexDelegatedTaskStatus,
  CodexRuntimeNotice,
  CodexUserMessageInputIntent,
  CodexUserMessageOrigin,
  CodexProtocolRequestId,
  CodexProtocolServerRequest,
  CodexProtocolServerRequestOf,
  CodexProtocolThreadItem,
  CodexProtocolThreadItemOf,
  CreateCodexCanonicalConversationStateOptions,
  CreateCodexCanonicalHydratedConversationStateOptions,
} from "./codex-conversation-state/codex-conversation-state";
export type { Priority } from "./priority";
import type { Priority } from "./priority";

export type Estimate = "xs" | "s" | "m" | "l" | "xl";
export type ResourceBlockKind = "text" | "file" | "folder";

export type PageRunInTarget = "localProject" | "newWorktree" | "cloud";
export type WorktreeStartMode = "autoBranch" | "detachedHead";

export {
  DEFAULT_WORKFLOW_STATUS_COLUMNS,
  DEFAULT_WORKFLOW_STATUS_LABELS,
  WORKFLOW_STATUS_ORDER,
  DEFAULT_WORKFLOW_STATUS,
  type WorkflowStatus,
} from "./workflow-status";
import type { WorkflowStatus } from "./workflow-status";

export type RecurrenceFrequency = "daily" | "weekly" | "monthly" | "yearly";

export type RecurrenceEndCondition = { type: "never" } | { type: "untilDate"; untilDate: string };

export interface RecurrenceConfig {
  frequency: RecurrenceFrequency;
  interval: number;
  byWeekdays?: number[];
  endCondition?: RecurrenceEndCondition;
}

export interface ReminderConfig {
  offsetMinutes: number;
}

export type OccurrenceEditScope = "this" | "this-and-future" | "all";

export interface OccurrenceTimingUpdates {
  scheduledStart?: Date;
  scheduledEnd?: Date;
  isAllDay?: boolean;
  recurrence?: RecurrenceConfig | null;
  reminders?: ReminderConfig[];
  scheduleTimezone?: string | null;
}

export type OccurrenceActionSource = "calendar" | "page-detail" | "notification" | "api";

/** Calendar projection of one scheduled Page occurrence. */
export interface PageOccurrence extends Omit<DatabasePage, "status"> {
  pageId: string;
  status: WorkflowStatus | null;
  statusName: string | null;
  occurrenceStart: Date;
  occurrenceEnd: Date;
  isRecurring: boolean;
  thisAndFutureEquivalentToAll?: boolean;
}

export interface PageOccurrenceActionInput {
  /** Stable logical identity for exact retry across transport/session loss. */
  operationId: string;
  pageId: string;
  occurrenceStart: Date;
  source: OccurrenceActionSource;
}

export interface PageOccurrenceCompleteInput extends PageOccurrenceActionInput {
  /** Preallocated identity for the archived Page created by completion. */
  createdPageId: string;
}

export type PageOccurrenceUpdateInput = PageOccurrenceActionInput &
  (
    | {
        scope: "all";
        createdPageId?: never;
        updates: OccurrenceTimingUpdates;
      }
    | {
        scope: Exclude<OccurrenceEditScope, "all">;
        /** Preallocated identity if this command needs to detach or split a Page. */
        createdPageId: string;
        updates: OccurrenceTimingUpdates;
      }
  );

export interface PageOccurrenceCommitCursor {
  readonly storeEpoch: string;
  readonly commitSeq: number;
}

export type PageOccurrenceMutationResult =
  | {
      readonly success: true;
      readonly commitCursor: PageOccurrenceCommitCursor;
    }
  | {
      readonly success: false;
      readonly error?: string;
    };

/** Compatibility projection for one Page row in a Database View. */
export interface DatabasePage {
  id: string;
  /** Human-readable key from the contextual Database namespace, such as LAB-13. */
  pageKey: string | null;
  status: WorkflowStatus;
  archived: boolean;
  title: string;
  /** Canonical collaborative title authority; title is its plain-text projection. */
  richTitle: PortableRichText;
  description: string;
  priority?: Priority;
  estimate?: Estimate;
  /** Canonical IDs of options owned by the built-in `tags` Property. */
  tags: string[];
  dueDate?: Date;
  scheduledStart?: Date;
  scheduledEnd?: Date;
  isAllDay?: boolean;
  recurrence?: RecurrenceConfig;
  reminders?: ReminderConfig[];
  scheduleTimezone?: string;
  assignee?: PageAssignee | null;
  owner?: string;
  work?: WorkSummary;
  pageWork?: PageWork | null;
  runInTarget?: PageRunInTarget;
  runInLocalPath?: string;
  runInBaseBranch?: string;
  runInWorktreePath?: string;
  runInEnvironmentPath?: string;
  revision?: number;
  created: Date;
  order: number;
}

export interface DatabasePageSummary extends Omit<DatabasePage, "description"> {
  descriptionPreview: string;
  descriptionLength: number;
  hasDescription: boolean;
}

export interface Column {
  id: WorkflowStatus;
  name: string;
  cards: DatabasePage[];
}

export interface Board {
  columns: Column[];
}

export interface BoardSummaryColumn {
  id: WorkflowStatus;
  name: string;
  cards: DatabasePageSummary[];
}

export interface BoardSummary {
  columns: BoardSummaryColumn[];
}

export interface BoardSummarySnapshot {
  readonly projectId: string;
  readonly libraryId: string;
  readonly databaseId: string;
  readonly dataSourceId: string;
  readonly viewId: string;
  readonly storeEpoch: string;
  readonly commitSeq: number;
  readonly board: BoardSummary;
}

export interface PageInput {
  status?: WorkflowStatus;
  title: string;
  description?: string;
  priority?: Priority | null;
  estimate?: Estimate | null;
  /** Canonical IDs of options owned by the built-in `tags` Property. */
  tags?: string[];
  dueDate?: Date | null;
  scheduledStart?: Date | null;
  scheduledEnd?: Date | null;
  isAllDay?: boolean | null;
  recurrence?: RecurrenceConfig | null;
  reminders?: ReminderConfig[];
  scheduleTimezone?: string | null;
  assignee?: PageAssignee | null;
  pageWork?: PageWork;
  runInTarget?: PageRunInTarget;
  runInLocalPath?: string | null;
  runInBaseBranch?: string | null;
  runInWorktreePath?: string | null;
  runInEnvironmentPath?: string | null;
}

export interface PageCreateTagOptionInput {
  readonly optionId: string;
  readonly name: string;
}

export type PageCreateInput = Omit<PageInput, "tags"> & {
  readonly id?: string;
  /**
   * Selected option identities. `name` is metadata only when this exact create
   * also introduces an option; existing selections remain identity-driven.
   */
  readonly tagOptions?: readonly PageCreateTagOptionInput[];
};

export type PageUpdateField = keyof PageInput;

export type PageUpdateResult =
  | {
      status: "updated";
      projectId: string;
      pageId: string;
      /** Present when a post-commit Board projection was available. */
      revision?: number;
      /** A best-effort visual projection, never the durable write receipt. */
      summary?: DatabasePageSummary;
      changedFields: PageUpdateField[];
      didMutate: boolean;
    }
  | {
      status: "conflict";
      page: DatabasePage;
    }
  | {
      status: "not_found";
    };

export interface PageSearchInput {
  /** Optional Project placement filter. Omit to search the readable Library. */
  projectFilterIds?: string[];
  query: string;
  instant?: boolean;
  excludePageIds?: string[];
  dataSourceIds?: string[];
  preferredProjectId?: string;
  recentPageIds?: string[];
  limit?: number;
}

export interface PageSearchTextPart {
  text: string;
  highlighted: boolean;
}

export type PageSearchMatchQuality =
  CoreProtocolComponents["schemas"]["LibraryPageSearchMatchQuality"];

export type PageSearchMatch =
  | {
      source: "page_key";
      quality: PageSearchMatchQuality;
      pageKey: string;
      isCurrent: boolean;
      parts: PageSearchTextPart[];
    }
  | {
      source: "identity" | "title" | "context";
      quality: PageSearchMatchQuality;
      parts: PageSearchTextPart[];
    }
  | {
      source: "property";
      quality: PageSearchMatchQuality;
      propertyId: string;
      propertyName: string;
      parts: PageSearchTextPart[];
    }
  | {
      source: "body";
      quality: PageSearchMatchQuality;
      blockId: string;
      blockType: string;
      parts: PageSearchTextPart[];
    };

export interface PageSearchOptionIdentity {
  dataSourceId: string;
  propertyId: string;
  optionId: string;
}

export interface PageSearchOption extends PageSearchOptionIdentity {
  label: string;
}

export interface PageSearchResult {
  /** Existing Project association for presentation; standalone Library Pages have none. */
  projectId: string | null;
  pageId: string;
  archived?: boolean;
  textRank?: number | null;
  ordered?: boolean;
  pageKey: string | null;
  title: string;
  status: WorkflowStatusValue | null;
  priority: Priority | null;
  tags: PageSearchOption[];
  assignee: PageAssignee | null;
  owner?: string | null;
  locationLabel: string;
  titleParts: PageSearchTextPart[];
  excerpt: string | null;
  excerptParts: PageSearchTextPart[];
  matches: PageSearchMatch[];
  updatedAt: string;
}

export type PageSearchCoverage = "complete" | "indexing";

export interface PageSearchSnapshot {
  libraryId: string;
  storeEpoch: string;
  commitSeq: number;
  results: PageSearchResult[];
  truncated?: boolean;
  coverage?: PageSearchCoverage;
}

export interface PageSearchMetadataProperty {
  propertyId: string;
  propertyName: string;
  text: string;
}

export interface PageSearchMetadataDocument {
  pageId: string;
  pageKey: string | null;
  title: string;
  preview: string;
  status: WorkflowStatusValue | null;
  priority: Priority | null;
  tags: PageSearchOption[];
  assignee: PageAssignee | null;
  owner?: string | null;
  locationLabel: string;
  updatedAt: string;
  properties: PageSearchMetadataProperty[];
  projectIds: string[];
  dataSourceIds: string[];
}

export interface PageSearchMetadataSnapshot {
  libraryId: string;
  storeEpoch: string;
  commitSeq: number;
  documents: PageSearchMetadataDocument[];
}

export type PageCreatePlacement = "top" | "bottom" | { readonly beforePageId: string };

export interface MovePageInput {
  pageId: string;
  fromStatus?: WorkflowStatus;
  toStatus: WorkflowStatus;
  // Insertion index after removing the dragged card from the target column.
  newOrder?: number;
  fieldPatch?: Pick<Partial<PageInput>, "priority" | "estimate">;
  groupId?: string;
}

export interface MovePagesInput {
  pageIds: string[];
  fromStatus?: WorkflowStatus;
  toStatus: WorkflowStatus;
  // Insertion index after removing the dragged cards from the target column.
  newOrder?: number;
  fieldPatch?: Pick<Partial<PageInput>, "priority" | "estimate">;
  groupId?: string;
}

export type ProjectSource = import("./project-sources").ProjectSource;

export interface Project {
  id: string;
  libraryId: string;
  databaseId: string;
  /**
   * Current default View of the Project's primary Database, resolved by Core
   * at read time. Null only when the Database has no active default View.
   */
  defaultDatabaseViewId: string | null;
  lifecycle: ProjectLifecycle;
  bindingRevision: number;
  name: string;
  description: string;
  appearance: ProjectAppearance;
  sources: ProjectSource[];
  /**
   * The first local directory source, for presenting and browsing a personal Project. It is null
   * for repository sources, so it never decides where a host runs work: launches ask the Agent
   * Runtime's `executionWorkspace`, which resolves a hosted repository through its clone mapping.
   */
  primaryWorkspaceRoot: string | null;
  pinned: boolean;
  pinnedOrder: number | null;
  created: Date;
  updated: Date;
}

export interface ProjectCreateInput {
  name?: string;
  description?: string;
  appearance?: ProjectAppearance;
  sources?: string[];
  pageKeyPrefix?: string;
}

export interface ProjectUpdateInput {
  /**
   * Revision observed by the editing surface. Supplying it turns the update
   * into a user-visible optimistic-concurrency fence.
   */
  expectedBindingRevision?: number;
  name?: string;
  description?: string;
  appearance?: ProjectAppearance;
  sources?: string[];
}

/** One retryable Project metadata intent, identified before its first transport attempt. */
export interface ProjectUpdateCommandInput {
  operationId: string;
  projectId: string;
  updates: ProjectUpdateInput & { expectedBindingRevision: number };
}

export interface ProjectLifecycleInput {
  lifecycle: Extract<ProjectLifecycle, "active" | "archived">;
}

export interface ProjectListOptions {
  includeArchived?: boolean;
}

export interface ProjectWindowInput extends ProjectListOptions {
  after?: string | null;
  first?: number;
}

export interface ProjectWindow {
  items: Project[];
  nextCursor: string | null;
  hasMore: boolean;
  storeEpoch: string;
  projectionRevision: number;
}

export interface ChatActivityCounts {
  taskCount: number;
  waitingCount: number;
  unreadCount: number;
  activeCount: number;
}

export interface ProjectActivitySummary extends ChatActivityCounts {
  projectId: string;
}

export interface ProjectActivitySummaryResult {
  summaries: ProjectActivitySummary[];
  projectless: ChatActivityCounts;
  projectionRevision: number;
}

export interface SessionLinkedPage {
  pageId: string;
  pageKey: string | null;
  title: string;
  status: { optionId: string; label: string } | null;
}

export interface SessionLinkedPageSummary {
  sessionId: string;
  page: SessionLinkedPage;
}

export interface SessionLinkedPageSummaryInput {
  sessionIds: string[];
}

export interface SessionLinkedPageSummaryResult {
  summaries: SessionLinkedPageSummary[];
  libraryId: string;
  storeEpoch: string;
  projectionRevision: number;
}

export type PageWorkReport = import("@nodex/core-protocol").components["schemas"]["PageWorkReport"];
export interface PageWorkDescriptor {
  readonly effectiveHold?: readonly import("./work-application").ExecutionHold[];
  activeChat: {
    readonly sessionId: string;
    readonly revision: number;
    readonly setAt: string;
  } | null;
  latestReport: {
    statusMoved: boolean | null;
    sessionId: string;
    outcome: PageWorkReport["outcome"];
    at: string;
    revision: number;
  } | null;
  managedSessionCount: number;
}

export interface PageChatActivitySummary {
  work: PageWorkDescriptor;
  pageId: string;
  relatedCount: number;
  workingCount: number;
  waitingOnApprovalCount: number;
  waitingOnUserInputCount: number;
  errorCount: number;
  unreadCount: number;
  soleSessionId: string | null;
  /** Bounded linked Runtime-bound Sessions; their live status comes from Session activity. */
  runtimeSessionIds: string[];
}

export interface PageChatActivitySummaryInput {
  pageIds: string[];
}

export interface PageChatActivitySummaryResult {
  summaries: PageChatActivitySummary[];
  projectionRevision: number;
}

export interface PageChatItem {
  report: PageWorkReport | null;
  sessionId: string;
  projectId: string | null;
  projectName: string | null;
  displayTitle: string;
  /** The native Thread, or the Runtime root Thread of a Runtime-bound Session. */
  threadId: string | null;
  /** Present for Runtime-bound Sessions, whose status comes from Session activity. */
  executionRef: { readonly runtimeId: string; readonly threadId: string } | null;
  threadPreview: string;
  threadStatus: {
    statusType: CodexThreadStatusType;
    activeFlags: CodexThreadActiveFlag[];
  } | null;
  threadArchived: boolean;
  unread: boolean;
  sessionArchived: boolean;
  conversationRecencyAt: number | null;
  linkedAt: string;
}

export interface PageChatWindowInput {
  pageId: string;
  includeArchived?: boolean;
  after?: string | null;
  first?: number;
}

export interface PageChatWindow {
  items: PageChatItem[];
  nextCursor: string | null;
  hasMore: boolean;
  projectionRevision: number;
}

export interface PageChatLinkInput {
  pageId: string;
}

export type ProjectArchiveBlocker =
  | { kind: "execution-handoff"; threadId: string; operationId: string }
  | { kind: "active-turn"; threadId: string; label: string | null }
  | { kind: "pending-request"; threadId: string; label: string | null }
  | {
      kind: "terminal";
      terminalSessionId: string;
      projectSessionId: string | null;
    }
  | {
      kind: "background-process";
      threadId: string;
      processId: string | null;
      label: string | null;
    };

export type ProjectLifecycleMutationResult =
  | { kind: "updated"; project: Project; changed: boolean }
  | { kind: "blocked"; project: Project; blockers: ProjectArchiveBlocker[] }
  | { kind: "not-found" };

export interface ProjectOrderInput {
  orderedProjectIds: string[];
}

export interface ProjectPinnedInput {
  pinned: boolean;
}

export interface ProjectPinnedOrderInput {
  orderedProjectIds: string[];
}

export type WorkbenchTabKind =
  | "db_view"
  | "page_stage"
  | "page_file"
  | "instruction"
  | "instruction_file"
  | "agent_instructions"
  | "plugin"
  | "skill"
  | "canvas_stage"
  | "terminal"
  | "browser"
  | "review"
  | "files"
  | "plugin_app"
  | "image_editor"
  | "side_chat"
  | "agents"
  | "github_thread";

export const PROJECT_SESSION_SINGLETON_TAB_KINDS = [
  "review",
  "agents",
] as const satisfies readonly WorkbenchTabKind[];

export type WorkbenchProjectionDbViewTabConfig = WorkbenchDbViewSurfaceConfig;
export type WorkbenchProjectionPageStageTabConfig = WorkbenchPageStageSurfaceConfig;
export type WorkbenchProjectionCanvasStageTabConfig = WorkbenchCanvasStageSurfaceConfig;

export interface WorkbenchProjectionTerminalTabConfig {
  terminalSessionId: string;
}

export type TerminalBackendKind = "local" | "remote";

export interface TerminalSize {
  cols: number;
  rows: number;
}

export interface TerminalCreateRequest {
  sessionId: string;
  viewRequestId?: string;
  conversationId?: string | null;
  projectSessionId?: string | null;
  cwd?: string | null;
  size: TerminalSize;
  backendKind?: TerminalBackendKind;
  title?: string | null;
}

export interface TerminalAttachRequest {
  sessionId: string;
  viewRequestId?: string;
  conversationId?: string | null;
  projectSessionId?: string | null;
  cwd?: string | null;
  size: TerminalSize;
}

export interface TerminalRunActionRequest {
  sessionId: string;
  viewRequestId?: string;
  conversationId?: string | null;
  projectSessionId?: string | null;
  cwd?: string | null;
  command: string;
  title?: string | null;
  size?: TerminalSize | null;
}

export interface TerminalSessionSnapshot {
  sessionId: string;
  conversationId: string | null;
  projectSessionId: string | null;
  osPid: number | null;
  cpuPercent: number | null;
  rssKb: bigint | null;
  childProcessCount: number | null;
  processMetricsSampledAtMs: number | null;
  cwd: string | null;
  shell: string | null;
  title: string | null;
  backendKind: TerminalBackendKind;
  buffer: string;
  truncated: boolean;
  exited: boolean;
  exitCode: number | null;
  viewLease: TerminalViewLeaseSnapshot | null;
}

export interface TerminalViewLeaseSnapshot {
  windowSessionId: string;
  generation: number;
  size: TerminalSize;
}

export type TerminalViewLeaseResult =
  | {
      status: "acquired" | "already_owned";
      generation: number;
      snapshot: TerminalSessionSnapshot;
    }
  | {
      status: "conflict";
      generation: number;
      runtimeGeneration: number;
      ownerWindowSessionId: string;
      snapshot: TerminalSessionSnapshot;
    }
  | {
      status: "stale";
      generation: number;
      runtimeGeneration: number;
      ownerWindowSessionId: string;
      snapshot: TerminalSessionSnapshot;
    }
  | { status: "not_found" };

export interface TerminalTakeOverViewRequest {
  sessionId: string;
  viewRequestId?: string;
  expectedGeneration: number;
  size: TerminalSize;
}

export interface TerminalDataEvent {
  sessionId: string;
  generation: number;
  data: string;
}

export interface TerminalInitLogEvent {
  sessionId: string;
  viewRequestId?: string;
  runtimeGeneration: number;
  initialAlternateMode: import("./terminal-screen-mode").AlternateScreenMode | null;
  screenMode: import("./terminal-screen-mode").TerminalScreenMode;
  data: string;
  snapshot: TerminalSessionSnapshot;
}

export interface TerminalAttachedEvent {
  sessionId: string;
  viewRequestId?: string;
  snapshot: TerminalSessionSnapshot;
}

export interface TerminalErrorEvent {
  sessionId: string;
  viewRequestId?: string;
  message: string;
}

export interface TerminalExitEvent {
  sessionId: string;
  runtimeGeneration: number;
  exitCode: number | null;
  reason: "exited" | "killed";
}

export interface TerminalViewLeaseRevokedEvent {
  sessionId: string;
  previousGeneration: number;
  generation: number;
  ownerWindowSessionId: string;
}

export interface WorkbenchProjectionFilesTabConfig {
  projectId: string | null;
  hostId: string;
  workspaceRoot: string | null;
  cwd: string | null;
  path?: string;
}

export interface WorkbenchProjectionBrowserTabConfig {
  projectId: string | null;
  browserUseSource?: {
    codexSessionId: string;
  };
  browserStorageId?: string;
  url?: string;
  title?: string;
  faviconUrl?: string;
  deviceToolbarVisible?: boolean;
  deviceToolbarState?: BrowserSidebarDeviceToolbarState;
}

export interface WorkbenchProjectionTabConfigByKind {
  db_view: WorkbenchProjectionDbViewTabConfig;
  page_stage: WorkbenchProjectionPageStageTabConfig;
  page_file: WorkbenchPageFileSurfaceConfig;
  instruction: WorkbenchInstructionSurfaceConfig;
  instruction_file: WorkbenchInstructionFileSurfaceConfig;
  agent_instructions: WorkbenchAgentInstructionsSurfaceConfig;
  plugin: WorkbenchPluginSurfaceConfig;
  skill: WorkbenchSkillSurfaceConfig;
  canvas_stage: WorkbenchProjectionCanvasStageTabConfig;
  terminal: WorkbenchProjectionTerminalTabConfig;
  browser: WorkbenchProjectionBrowserTabConfig;
  review: WorkbenchReviewConfig;
  files: WorkbenchProjectionFilesTabConfig;
  plugin_app: Exclude<
    import("./agent-plugins/app-entrypoints").PluginAppBinding,
    { kind: "global" }
  >;
  image_editor: WorkbenchImageEditorSurfaceConfig;
  side_chat: WorkbenchSideChatSurfaceConfig;
  agents: AgentsMapScope;
  readonly github_thread: GitHubThreadSurfaceConfig;
}

export type WorkbenchProjectionTabConfig = WorkbenchProjectionTabConfigByKind[WorkbenchTabKind];

export type WorkbenchProjectionTabConfiguration = {
  [Kind in WorkbenchTabKind]: {
    kind: Kind;
    config: WorkbenchProjectionTabConfigByKind[Kind];
  };
}[WorkbenchTabKind];

export type WorkspaceFileHostId = string;

export interface WorkspaceFileDirectoryEntry {
  name: string;
  path: string;
  type: "directory" | "file";
  isSymlink: boolean;
}

export interface WorkspaceDirectoryEntriesInput {
  hostId?: WorkspaceFileHostId;
  workspaceRoot: string;
  directoryPath?: string;
  includeHidden?: boolean;
  directoriesOnly?: boolean;
}

export interface WorkspaceDirectoryEntriesResult {
  /** Canonical root returned when the request used a host-home shortcut. */
  workspaceRoot?: string;
  directoryPath: string;
  parentPath: string | null;
  entries: WorkspaceFileDirectoryEntry[];
}

export interface WorkspaceFileRequest {
  hostId?: WorkspaceFileHostId;
  path: string;
}

export interface WorkspacePathStatesInput {
  hostId?: string;
  cwd?: string | null;
  paths: string[];
}

export interface WorkspacePathState {
  path: string;
  exists: boolean;
  /** null when the execution host cannot establish Git visibility. */
  isGitSourcePath: boolean | null;
}

export interface WorkspacePathStatesResult {
  states: WorkspacePathState[];
}

export interface WorkspaceFileTextReadInput extends WorkspaceFileRequest {
  maxBytes: number;
}

export const WORKSPACE_FILE_PREVIEW_MAX_BYTES = 256 * 1024 * 1024;
export const WORKSPACE_FILE_BINARY_MAX_BYTES = 128 * 1024 * 1024;

/** What a file's leading bytes contain, as sniffed from its content sample. */
export type WorkspaceFileContentKind =
  | "text"
  | "image"
  | "pdf"
  | "audio"
  | "video"
  | "archive"
  | "binary";

export interface WorkspaceFileBinaryReadInput extends WorkspaceFileRequest {
  /** Defaults to WORKSPACE_FILE_BINARY_MAX_BYTES; callers can request a smaller limit. */
  maxBytes?: number;
}

export interface WorkspaceFileMetadataInput extends WorkspaceFileRequest {
  contentSampleByteLimit?: number;
  contentSampleMaxFileBytes?: number;
}

export interface WorkspaceFileReadResult {
  contents: string;
}

export interface WorkspaceFileBinaryReadResult {
  contentsBase64: string | null;
  contentKind?: WorkspaceFileContentKind;
  mimeType?: string;
}

export interface WorkspaceFileMetadata {
  isFile: boolean;
  createdAtMs: number | null;
  mtimeMs: number | null;
  sizeBytes: number | null;
  contentKind?: WorkspaceFileContentKind;
  mimeType?: string;
}

export interface WorkspaceFileWriteInput extends WorkspaceFileRequest {
  content: string;
  expectedMtimeMs: number | null;
}

export interface WorkspaceFileWatchStartResult {
  subscriptionId: string;
}

export interface WorkspaceFileWatchStopInput {
  subscriptionId: string;
}

export interface WorkspaceFileChangedEvent {
  subscriptionId: string;
  path: string;
}

export type WorkspaceFileWriteResult =
  | { outcome: "saved"; mtimeMs: number | null }
  | { outcome: "conflict"; mtimeMs: number | null };

export type PanelId = "right" | "bottom";

interface WorkbenchTabProjectionBase {
  id: string;
  sessionId: string;
  projectId: string | null;
  panelId: PanelId;
  title: string;
  order: number;
  stateKey: number;
  state: unknown;
  createdAt: string;
  updatedAt: string;
}

type PersistedWorkbenchProjectionTabVariant<
  Configuration extends WorkbenchProjectionTabConfiguration = WorkbenchProjectionTabConfiguration,
> = Configuration extends { kind: "browser" }
  ? Configuration & { browserTabId: string }
  : Configuration & { browserTabId: null };

export type WorkbenchProjectionTabVariant = PersistedWorkbenchProjectionTabVariant;

export type WorkbenchTabProjection = WorkbenchTabProjectionBase & WorkbenchProjectionTabVariant;

export interface ProjectSessionThreadLink {
  sessionId: string;
  projectId: string | null;
  threadId: string;
  forkedFromId?: string | null;
  parentThreadId?: string;
  threadSource?: CodexThreadSummary["threadSource"];
  serviceName?: string | null;
  agentNickname?: string | null;
  agentRole?: string | null;
  agentPath?: string | null;
  threadName?: string;
  threadPreview: string;
  executionProfile?: CodexExecutionProfile | null;
  backendBinding: AgentBackendBinding;
  executionHostId: string;
  cwd?: string;
  managedWorktreePath?: string | null;
  projectlessOutputDirectory?: string | null;
  projectlessWorkspaceBrowserRoot?: string | null;
  statusType: CodexThreadStatusType;
  statusActiveFlags: CodexThreadActiveFlag[];
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  recencyAt?: number;
  linkedAt: string;
}

export interface ProjectSessionThreadSummary {
  sessionId: string;
  projectId: string | null;
  threadId: string;
  forkedFromId?: string | null;
  parentThreadId?: string;
  threadSource?: CodexThreadSummary["threadSource"];
  serviceName?: string | null;
  agentNickname?: string | null;
  agentRole?: string | null;
  agentPath?: string | null;
  threadName?: string;
  threadPreview: string;
  executionProfile?: CodexExecutionProfile | null;
  backendBinding: AgentBackendBinding;
  executionHostId: string;
  cwd?: string;
  managedWorktreePath?: string | null;
  projectlessOutputDirectory?: string | null;
  projectlessWorkspaceBrowserRoot?: string | null;
  statusType: CodexThreadStatusType;
  statusActiveFlags: CodexThreadActiveFlag[];
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  recencyAt?: number;
  linkedAt: string;
}

export interface SessionFolder {
  readonly path: string;
  readonly outputDirectory: string | null;
  readonly origin: "generated" | "chosen";
}

export interface ProjectSession {
  id: string;
  /** Read-only Nodex decision history, when this Session was opened from Activity. */
  decisionRun?: { readonly kind: "routing" | "assessment" } | null;
  projectId: string | null;
  noThreadFallbackTitle: string;
  displayTitle: string;
  activityAt: number;
  pinned: boolean;
  managed: boolean;
  pinnedOrder: number | null;
  archived: boolean;
  archivedAt: string | null;
  unread: boolean;
  snoozedUntil: string | null;
  /** Unix milliseconds when this Member set their current snooze. */
  snoozedAt: number | null;
  /** Unix milliseconds when this Member's snooze came due and has yet to be seen. */
  wokeAt: number | null;
  /** This Page Turn currently asks the reader, and this is its Active chat. */
  pageTurn: PageTurn | null;
  /** The chat's earliest live Wait: Nodex will wake it, so it is in progress rather than resting. */
  wait?: import("./chat-wait").ChatWait | null;
  /** When this Member settled the chat, in Unix ms; absent or null while it is open. */
  settledAt?: number | null;
  /** When the chat last came back to a person, in Unix ms: its Agent stopped and asked for them,
   * or its Session activity when that is later. Absent on rows read before Core reported it. */
  attentionAt?: number;
  /** This Member may manage the chat (rename, archive or restore, move, compact or clear it, merge
   * it back): they started it, or they own the Space. Always true in a personal Space. */
  canManage: boolean;
  /** This Member may stop the chat's current work, its subagents and tasks included: they may
   * manage the chat, or they asked for its current Run. */
  canStop: boolean;
  thread: ProjectSessionThreadLink | null;
  executionRef?: { readonly runtimeId: string; readonly threadId: string } | null;
  folder?: SessionFolder | null;
  createdAt: string;
  updatedAt: string;
}

/** How a chat its Inbox decision started is getting on until it runs, read for each chat. */
export interface ProjectSessionStart {
  /** The decision that starts the chat; retrying sends it again. */
  readonly proposalId: string;
  /** The Inbox message it was started from. */
  readonly pageId: string;
  readonly state: "starting" | "uncertain" | "failed";
  readonly failureMessage: string | null;
  /** Core would start it again now; any Member who reads the chat may retry. */
  readonly retryable: boolean;
}

export interface ProjectSessionSummary {
  manualRank?: number | null;
  id: string;
  projectId: string | null;
  noThreadFallbackTitle: string;
  displayTitle: string;
  activityAt: number;
  pinned: boolean;
  managed: boolean;
  pinnedOrder: number | null;
  archived: boolean;
  archivedAt: string | null;
  unread: boolean;
  snoozedUntil: string | null;
  /** Unix milliseconds when this Member set their current snooze. */
  snoozedAt: number | null;
  /** Unix milliseconds when this Member's snooze came due and has yet to be seen. */
  wokeAt: number | null;
  /** This Page Turn currently asks the reader, and this is its Active chat. */
  pageTurn: PageTurn | null;
  /** The chat's earliest live Wait: Nodex will wake it, so it is in progress rather than resting. */
  wait?: import("./chat-wait").ChatWait | null;
  settledAt?: number | null;
  attentionAt?: number;
  canManage: boolean;
  canStop: boolean;
  thread: ProjectSessionThreadSummary | null;
  executionRef?: { readonly runtimeId: string; readonly threadId: string } | null;
  folder?: SessionFolder | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSessionCreateInput {
  projectId: string | null;
  noThreadFallbackTitle: string;
  initialPageIds: string[];
}

export interface ProjectSessionListOptions {
  includeArchived?: boolean;
}

export type ProjectSessionPlacement = {
  readonly kind: "before" | "after";
  readonly sessionId: string;
};

/** Which chats a list holds: the ones still open for the reader, the ones they settled, or both. */
export type ProjectSessionLifecycle = "all" | "open" | "settled";

/**
 * How a chat list is ordered. `attention` keeps pins first, then the chat that came back to a
 * person most recently; `settlement` lists settled chats, most recently settled first.
 */
export type ProjectSessionSummaryOrder = "activity" | "manual" | "attention" | "settlement";

export interface ProjectSessionSummaryWindowInput extends ProjectSessionListOptions {
  order?: ProjectSessionSummaryOrder;
  /** Builtin sidebar lanes exclude direct custom Section placements before pagination. */
  placementScope?: CoreProtocolComponents["schemas"]["ProjectWorkspaceTaskPlacementScope"];
  lifecycle?: ProjectSessionLifecycle;
  /** Explicit Library selection; the separate Project coordinate must be null. */
  libraryScope?: HomeScopeFilter;
  /** A substring of the displayed chat title or preview. */
  query?: string;
  after?: string | null;
  first?: number;
}

/** Direct attached side chats, including archived chats, newest creation first. */
export interface SessionSideChatSummary {
  readonly sessionId: string;
  readonly displayTitle: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archived: boolean;
  /** The reader has not seen its latest reply; its tab and summary row show the unread dot. */
  readonly unread: boolean;
}

export interface SessionSideChatWindowInput {
  readonly after?: string | null;
  readonly first?: number;
}

export interface SessionSideChatWindow {
  readonly items: readonly SessionSideChatSummary[];
  readonly nextCursor: string | null;
  readonly projectionRevision: number;
}

/** Catalog point reads also address Page and side-chat lists that contain the chat. */
export interface ProjectSessionCatalogRows {
  readonly projectionRevision: number;
  readonly rows: readonly {
    readonly summary: ProjectSessionSummary;
    readonly listed: boolean;
    readonly builtin: boolean;
    readonly sideChat: { readonly sourceId: string; readonly title: string } | null;
    readonly pageIds: readonly string[];
    readonly hasMorePages: boolean;
  }[];
}

export interface ProjectSessionSummaryWindow {
  items: ProjectSessionSummary[];
  /** A renderer window that already includes the result of a continuation read. */
  hasLoadedContinuation?: true;
  /** The original last row's sort coordinate after a point patch changes the loaded prefix. */
  continuation?: readonly [bucket: number, order: number, sessionId: string];
  /** The continuation must see every point update applied to this prefix. */
  minimumContinuationRevision?: number;
  /** All chats in the listing, including the ones beyond this window. */
  totalCount: number;
  nextCursor: string | null;
  hasMore: boolean;
  projectionRevision: number;
}

export interface CodexThreadSummaryWindowInput {
  includeArchived?: boolean;
  after?: string | null;
  first?: number;
}

export interface CodexThreadSummaryWindow {
  items: CodexThreadSummary[];
  nextCursor: string | null;
  hasMore: boolean;
  projectionRevision: number;
}

export interface ProjectSessionUpdateInput {
  noThreadFallbackTitle?: string;
}

export interface ProjectSessionRenameInput {
  title: string;
}

export interface ProjectSessionPinnedInput {
  pinned: boolean;
}

export interface ProjectSessionSnoozeInput {
  snoozedUntil: string | null;
}

export interface ProjectSessionUnreadInput {
  unread: boolean;
}

export interface ProjectSessionSettledInput {
  sessionIds: readonly string[];
  settled: boolean;
}

export interface ProjectSessionSettledResult {
  changedSessionIds: readonly string[];
}

export type ProjectSessionForkTarget = "local" | "newWorktree";

export interface ProjectSessionForkInput {
  target: ProjectSessionForkTarget;
  localEnvironmentConfigPath?: string | null;
  turnId?: string;
  message?: string;
  collaborationMode?: CodexCollaborationModeKind;
}

export interface ProjectSessionReadyForkResult {
  session: ProjectSession;
  threadId: string;
  composerIntent?: CodexComposerIntent;
}

export interface ProjectSessionPendingForkResult {
  pendingWorktreeId: string;
  clientThreadId: string;
}

export type ProjectSessionForkResult =
  | ProjectSessionReadyForkResult
  | ProjectSessionPendingForkResult;

interface WorkbenchTabProjectionCreateBase {
  sessionId: string;
  panelId: PanelId;
  presentation?: "activate" | "background";
  targetLeafId?: string;
  targetIndex?: number;
  openerTabId?: string;
  clientTabId?: string;
  title: string;
}

type WorkbenchTabProjectionCreateVariant<
  Configuration extends WorkbenchProjectionTabConfiguration = WorkbenchProjectionTabConfiguration,
> = Configuration extends { kind: "browser" }
  ? Configuration & { browserTabId?: string }
  : Configuration & { browserTabId?: never };

export type WorkbenchTabCreateInput = WorkbenchTabProjectionCreateBase &
  WorkbenchTabProjectionCreateVariant;

export interface WorkbenchTabUpdateInput {
  title?: string;
  config?: WorkbenchProjectionTabConfig;
  stateKey?: number;
  state?: unknown;
}

export interface WorkbenchTabDeleteInput {
  tabId: string;
  preserveEmptyLeafIds?: string[];
  preferredActiveLeafId?: string | null;
  preferredActiveTabId?: string | null;
}

export interface WorkbenchPanelEnsureRightLeafResult {
  session: ProjectSession;
  leafId: string;
  created: boolean;
}

export interface ProjectSessionThreadLinkInput {
  sessionId: string;
  projectId: string | null;
  threadId: string;
  forkedFromId?: string | null;
  parentThreadId?: string | null;
  threadSource?: CodexAppServerThreadSource | null;
  serviceName?: string | null;
  agentNickname?: string | null;
  agentRole?: string | null;
  agentPath?: string | null;
  threadName?: string | null;
  threadPreview?: string;
  executionProfile?: CodexExecutionProfile | null;
  backendBinding?: AgentBackendBinding;
  executionHostId?: string;
  runtimeWorkspaceRoots?: string[];
  cwd?: string | null;
  managedWorktreePath?: string | null;
  projectlessOutputDirectory?: string | null;
  projectlessWorkspaceBrowserRoot?: string | null;
  statusType?: CodexThreadStatusType;
  statusActiveFlags?: CodexThreadActiveFlag[];
  archived?: boolean;
  createdAt?: number;
  updatedAt?: number;
  recencyAt?: number;
}

export type CodexSidebarThreadKind = "local" | "remote" | "pending-worktree";

export type CodexSidebarRunLocation =
  | { readonly kind: "local-checkout" }
  | {
      readonly kind: "local-worktree";
      readonly path: string | null;
      readonly phase: "pending" | "ready";
    }
  | {
      readonly kind: "remote-checkout";
      readonly hostId: string;
      readonly hostDisplayName?: string;
    }
  | {
      readonly kind: "remote-worktree";
      readonly hostId: string;
      readonly hostDisplayName?: string;
      readonly path: string | null;
      readonly phase: "pending" | "ready";
    };

export interface CodexSidebarThreadItem {
  key: string;
  kind: CodexSidebarThreadKind;
  backendBinding: AgentBackendBinding;
  /** The Agent Runtime owns this conversation, so its lifecycle runs through the Session. */
  runtimeBound?: boolean;
  runLocation: CodexSidebarRunLocation;
  pendingWorktreeId?: string;
  clientThreadId?: string;
  hostId: string;
  threadId: string;
  parentThreadId: string | null;
  sessionId: string | null;
  projectId: string | null;
  title: string;
  preview: string;
  cwd: string | null;
  updatedAt: number;
  recencyAt?: number | null;
  createdAt: number;
  pinned: boolean;
  pinnedOrder: number | null;
  unread: boolean;
  snoozedUntil: string | null;
  /** Unix milliseconds when this Member set their current snooze. */
  snoozedAt: number | null;
  /** Unix milliseconds when this Member's snooze came due and has yet to be seen. */
  wokeAt: number | null;
  /** When this Member settled the chat, in Unix ms. */
  settledAt?: number | null;
  /** When the chat last came back to a person, in Unix ms. */
  attentionAt?: number;
  needsAttention?: boolean;
  /** The chat's earliest live Wait, which keeps it in progress while nothing runs. */
  wait?: import("./chat-wait").ChatWait | null;
  archived: boolean;
  statusType: CodexThreadStatusType;
  statusActiveFlags: CodexThreadActiveFlag[];
  projectless: boolean;
  disabled: boolean;
}

export interface CodexSidebarSnapshot {
  items: CodexSidebarThreadItem[];
  pinnedThreadIds: string[];
  projectAssignments: Record<string, string>;
  projectlessThreadIds: string[];
  revision?: number;
  generatedAt: number;
}

export type CodexSidebarRefreshReason =
  | "mount"
  | "focus"
  | "heartbeat"
  | "host-message"
  | "project-change"
  | "session-change"
  | "manual"
  | "app-server-reconnect";

export type CodexSidebarRefreshPolicy = "read" | "stale" | "force";

export interface CodexSidebarSyncResult {
  snapshot: CodexSidebarSnapshot;
  source: "core" | "app-server" | "stale-last-known";
  refreshed: boolean;
  refreshedAt: number;
  changedProjectIds: string[];
  projectlessChanged: boolean;
  materializedSessionIds: string[];
  failedThreadIds: string[];
}

export interface UploadedResourceAsset {
  source: string;
  name: string;
  mimeType: string;
  bytes: number;
}

export interface ClipboardPasteInspectionItem {
  path: string;
  kind: Exclude<ResourceBlockKind, "text">;
  name: string;
  mimeType?: string;
  bytes?: number;
}

export interface ClipboardPasteInspectionResult {
  items: ClipboardPasteInspectionItem[];
  structuralDescriptor?: NodexStructuralClipboardDescriptorV1;
  structuralEnvelope?: NodexClipboardEnvelopeV1;
  structuralWriteClaim?: string;
}

export interface ClipboardPastePayload {
  items?: ClipboardPasteInspectionItem[];
  blocknoteHtml?: string;
  html?: string;
  markdown?: string;
  text?: string;
  structuralDescriptor?: NodexStructuralClipboardDescriptorV1;
  structuralEnvelope?: NodexClipboardEnvelopeV1;
  structuralWriteClaim?: string;
}

export type BackupTrigger = "manual" | "auto" | "pre-restore";

export interface BackupRecord {
  version: number;
  id: string;
  createdAt: string;
  trigger: BackupTrigger;
  label: string | null;
  includesAssets: boolean;
  dbBytes: number;
  assetsBytes: number;
  totalBytes: number;
}

export interface BackupCapacity {
  availableBytes: number;
  estimatedNextBackupBytes: number;
  safetyMarginBytes: number;
  totalReadyBytes: number;
  manualReadyBytes: number;
  automaticReadyBytes: number;
  canCreate: boolean;
}

export interface SnapshotStorageOptimization {
  optimizing: boolean;
  commitHead: number;
  replayFloor: number;
  pendingCommitMetadata: number;
  pendingReceiptMetadata: number;
  retainedCommitCount: number;
  retainedDeliveryBytes: number;
  retainedReceiptCount: number;
  retainedReceiptBytes: number;
  receiptFloorAt: string | null;
  lastPrunedCommit: number;
  freelistPages: number;
  reclaimableBytes: number;
}

export interface CreateBackupInput {
  trigger?: BackupTrigger;
  label?: string;
}

/** Renderer-owned identity for admitting or reconnecting to one manual Backup job. */
export interface CreateBackupCommandInput {
  operationId: string;
  label?: string;
}

export type BackupStartResult =
  | {
      readonly kind: "submitted";
      readonly operationId: string;
      readonly job: BackupJobStatus;
    }
  | {
      readonly kind: "already_running";
      readonly operationId: string;
      readonly activeJobId: string;
    };

export type BackupJobState = "queued" | "running" | "cancelled" | "completed" | "failed";

export type BackupJobPhase =
  | "queued"
  | "preparing"
  | "cancellation_requested"
  | "cancelled"
  | "database_snapshot"
  | "asset_copy"
  | "validation"
  | "digest"
  | "commit"
  | "publishing"
  | "ready"
  | "failed";

export interface BackupJobProgress {
  databaseCopiedPages: number;
  databaseTotalPages: number;
  databaseBusyRetries: number;
  assetBytesCopied: number;
  databaseCopyMs: number;
  assetCopyMs: number;
  validationMs: number;
  digestMs: number;
  publishMs: number;
  writerHeldMs: number;
}

export interface BackupJobStatus {
  jobId: string;
  state: BackupJobState;
  phase: BackupJobPhase;
  completedUnits: number;
  totalUnits: number;
  startedAt: number;
  updatedAt: number;
  backup: BackupRecord | null;
  error: string | null;
  progress: BackupJobProgress;
}

export interface BackupSettingsEnvOverrides {
  autoEnabled: boolean;
  intervalHours: boolean;
  retentionCount: boolean;
  retentionGiB: boolean;
}

export interface HistorySettingsEnvOverrides {
  retentionCount: boolean;
}

export interface DiagnosticsSettingsEnvOverrides {
  enabled: boolean;
  dsn: boolean;
  environment: boolean;
  release: boolean;
  tracesSampleRate: boolean;
  replayEnabled: boolean;
  replaysSessionSampleRate: boolean;
  replaysOnErrorSampleRate: boolean;
}

export interface ManagedWorktreeConversationRecord {
  threadId: string;
  projectId: string | null;
  projectName: string | null;
  sessionId: string | null;
  sessionTitle: string | null;
  threadName: string | null;
  archived: boolean;
  updatedAt: number;
}

export interface ManagedWorktreeRecord {
  hostId: string;
  path: string;
  exists: boolean;
  repositoryPath: string | null;
  createdAtMs: number | null;
  conversations: ManagedWorktreeConversationRecord[];
}

export interface ManagedWorktreeSettings {
  worktreeRoot: string | null;
  autoDeleteEnabled: boolean;
  autoDeleteLimit: number;
}

export interface UpdateManagedWorktreeSettingsInput {
  worktreeRoot?: string | null;
  autoDeleteEnabled?: boolean;
  autoDeleteLimit?: number;
}

export interface CodexSshExecutionHostConfig {
  id: string;
  displayName: string;
  kind: "ssh";
  sshAlias: string;
  port: number | null;
  managedRoot: string;
  repositoryRoots: string[];
  codexBinary: string | null;
  codexHome: string | null;
  enabled: boolean;
}

export interface CodexExecutionHostSettings {
  sshHosts: CodexSshExecutionHostConfig[];
}

export interface UpdateCodexExecutionHostSettingsInput {
  sshHosts: CodexSshExecutionHostConfig[];
}

export type {
  CodexHomeSettings,
  CodexHomeSettingsSnapshot,
  CodexHomeSettingsUpdateInput,
} from "./codex-home-settings";

export type {
  AcpAgentInstanceConfig,
  AcpAgentSettings,
  UpdateAcpAgentSettingsInput,
} from "./acp-agent-settings";

export type ThreadWorkspaceAvailability =
  | { state: "available" }
  | {
      state: "restorable";
      repositoryPath: string;
      snapshotRef: string;
      projectCheckout: string | null;
    }
  | { state: "gone"; worktree: boolean; projectCheckout: string | null }
  | {
      state: "unavailable";
      reason: "inspection-failed" | "no-candidate-roots";
      message: string;
    };

export interface ManagedWorktreeRestoreResult {
  availability: Extract<ThreadWorkspaceAvailability, { state: "available" }>;
  ownerWarning: string | null;
}

export type WorktreeEnvironmentPlatform = "darwin" | "linux" | "win32";

export type WorktreeEnvironmentActionIcon = "tool" | "run" | "debug" | "test";

export interface WorktreeEnvironmentOption {
  path: string;
  name: string;
  hasSetupScript: boolean;
  hasCleanupScript: boolean;
  actionCount: number;
}

export interface WorktreeEnvironmentActionDefinition {
  name: string;
  icon: WorktreeEnvironmentActionIcon | null;
  command: string;
  platform: WorktreeEnvironmentPlatform | null;
}

export interface WorktreeEnvironmentScriptDefinition {
  script: string | null;
  platformScripts: Partial<Record<WorktreeEnvironmentPlatform, string>>;
}

export interface WorktreeEnvironmentDefinition {
  version: number;
  name: string;
  setup: WorktreeEnvironmentScriptDefinition;
  cleanup: WorktreeEnvironmentScriptDefinition;
  actions: WorktreeEnvironmentActionDefinition[];
}

export type WorktreeEnvironmentConfigState = "success" | "parseError" | "readError" | "tooLarge";

export interface WorktreeEnvironmentConfigRecord {
  configPath: string;
  fileName: string;
  state: WorktreeEnvironmentConfigState;
  exists: boolean;
  name: string;
  hasSetupScript: boolean;
  hasCleanupScript: boolean;
  actionCount: number;
  parseErrorMessage: string | null;
  readErrorMessage: string | null;
  tooLargeMessage?: string | null;
  environment: WorktreeEnvironmentDefinition | null;
}

export interface WorktreeEnvironmentSettingsSnapshot {
  projectId: string;
  projectName: string;
  workspacePath: string;
  configPath: string;
  nextConfigPath: string;
  configExists: boolean;
  revision: string | null;
  configs: WorktreeEnvironmentConfigRecord[];
  environment: WorktreeEnvironmentDefinition | null;
  parseErrorMessage: string | null;
  readErrorMessage: string | null;
  tooLargeMessage?: string | null;
}

export interface UpdateWorktreeEnvironmentConfigInput {
  projectId: string;
  configPath: string;
  expectedRevision: string | null;
  environment: WorktreeEnvironmentDefinition;
}

export type WorktreeEnvironmentSaveResult = { type: "success" } | { type: "conflict" };

export interface BackupSettings {
  autoEnabled: boolean;
  intervalHours: number;
  retentionCount: number;
  retentionGiB: number;
  envOverrides: BackupSettingsEnvOverrides;
}

export interface UpdateBackupSettingsInput {
  autoEnabled: boolean;
  intervalHours: number;
  retentionCount: number;
  retentionGiB: number;
}

export interface HistorySettings {
  retentionCount: number;
  envOverrides: HistorySettingsEnvOverrides;
}

export interface UpdateHistorySettingsInput {
  retentionCount: number;
}

export interface DiagnosticsSettings {
  enabled: boolean;
  dsn: string;
  environment: string;
  release: string | null;
  tracesSampleRate: number;
  replayEnabled: boolean;
  replaysSessionSampleRate: number;
  replaysOnErrorSampleRate: number;
  envOverrides: DiagnosticsSettingsEnvOverrides;
  /** Whether crash reports actually leave this process. */
  active: boolean;
  blockedBy: RemoteSignalBlock | null;
}

export interface UpdateDiagnosticsSettingsInput {
  enabled: boolean;
  dsn: string;
  environment: string;
  release: string | null;
  tracesSampleRate: number;
  replayEnabled: boolean;
  replaysSessionSampleRate: number;
  replaysOnErrorSampleRate: number;
}

export interface TelemetrySettings {
  /** The saved preference, or its environment override. */
  enabled: boolean;
  /** Whether usage analytics actually leave this process. */
  active: boolean;
  blockedBy: RemoteSignalBlock | null;
  /** An environment variable decides, so the switch cannot change anything. */
  managed: boolean;
}

export interface UpdateTelemetrySettingsInput {
  enabled: boolean;
}

/**
 * `background` stays quiet while any Nodex window is focused; `unseen` only while the chat
 * itself is in front of the person.
 */
export const THREAD_NOTIFICATION_TURN_MODES = ["off", "background", "unseen", "always"] as const;
export type ThreadNotificationTurnMode = (typeof THREAD_NOTIFICATION_TURN_MODES)[number];
export const isThreadNotificationTurnMode = (value: unknown): value is ThreadNotificationTurnMode =>
  THREAD_NOTIFICATION_TURN_MODES.includes(value as ThreadNotificationTurnMode);

export interface ThreadNotificationSettings {
  turnMode: ThreadNotificationTurnMode;
  questionsEnabled: boolean;
  readbackEnabled: boolean;
}

export interface UpdateThreadNotificationSettingsInput {
  turnMode: ThreadNotificationTurnMode;
  questionsEnabled: boolean;
  /** Omission preserves the saved Readback preference. */
  readbackEnabled?: boolean;
}

export type DesktopNotificationKind =
  | "turn-complete"
  | "question"
  | "chat-snooze"
  | "chat-wake"
  | "nodex"
  | "automation-problem";

export interface DesktopNotificationAction {
  id: string;
  title: string;
  actionType: "open";
}

export interface DesktopNotificationPayload {
  id: string;
  /** Process-local strict identity; the public Codex-compatible ID remains `id`. */
  occurrenceId?: string;
  kind: DesktopNotificationKind;
  title: string;
  body: string;
  hostId?: string;
  conversationId?: string;
  navigationPath?: string;
  activateTabId?: string | null;
  requestId?: CodexAppServerRequestId;
  actions?: DesktopNotificationAction[];
  replyPlaceholder?: string;
  asyncQuestion?: { turnId: string; questionId: string };
}

export type DesktopNotificationHideSelector =
  | {
      occurrenceId: string;
      notificationId?: never;
      conversationId?: never;
      navigationPath?: never;
    }
  | {
      occurrenceId?: never;
      notificationId: string;
      conversationId?: never;
      navigationPath?: never;
    }
  | {
      occurrenceId?: never;
      notificationId?: never;
      conversationId?: string | null;
      navigationPath?: string | null;
    };

export interface DesktopNotificationActionPayload {
  notificationId: string;
  actionId: string | null;
  actionType: "open" | "reply";
  reply?: string;
}

export interface DesktopNotificationActionInvocation extends DesktopNotificationActionPayload {
  readonly spaceId?: string;
  automationId?: string;
  inboxEntry?: {
    readonly pageId: string;
    readonly scope: import("./inbox").InboxScope;
    readonly turnEpisode?: string;
  };
  asyncQuestion?: { turnId: string; questionId: string };
  hostId: string;
  conversationId: string | null;
  navigationPath: string | null;
  activateTabId: string | null;
  requestId: CodexAppServerRequestId | null;
}

export type AppUpdateChannel = "stable" | "nightly";

export interface AppUpdateSettings {
  automaticChecksEnabled: boolean;
  channel: AppUpdateChannel;
}

export interface UpdateAppUpdateSettingsInput {
  automaticChecksEnabled?: boolean;
  channel?: AppUpdateChannel;
}

export type {
  UpdateWindowRestoreSettingsInput,
  WindowRestorePolicy,
  WindowRestoreSettings,
} from "./window-session";

export type AppUpdateStatusKind =
  | "unsupported"
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "installing"
  | "upToDate"
  | "error";

export interface AppUpdateStatus {
  status: AppUpdateStatusKind;
  supported: boolean;
  unavailableReason?:
    | "unpackaged"
    | "outsideApplications"
    | "disabledBuild"
    | "unsupportedPlatform";
  /** Installed version label, including the build ordinal when available. */
  currentVersion: string;
  /** Update version label, including the build ordinal on Nightly. */
  availableVersion: string | null;
  releaseName: string | null;
  releaseDate: string | null;
  releaseNotes: string | null;
  progressPercent: number | null;
  transferredBytes: number | null;
  totalBytes: number | null;
  checkedAt: string | null;
  /** Updater error detail, as reported by the updater. */
  message: string | null;
  channel: AppUpdateChannel;
  channelChangeAllowed: boolean;
}

export interface RestoreBackupInput {
  backupId: string;
  confirm: boolean;
  createSafetyBackup?: boolean;
}

export interface RestoreBackupResult {
  success: boolean;
  restoredBackupId: string;
  safetyBackupId?: string;
}

export type CodexThreadStatusType = CodexAppServerThreadStatus["type"];
export type CodexThreadActiveFlag = CodexAppServerThreadActiveFlag;
export type CodexThreadRuntimeStatus = CodexAppServerThreadStatus;

export interface CodexConnectionState {
  status: "starting" | "connected" | "disconnected" | "missingBinary" | "error";
  message?: string;
  /** Business-level connection failure independent of the physical endpoint transport. */
  error?: {
    readonly code: "login-required";
  };
  retries: number;
  /** Connected, but what this chat waits for is moving slowly, as on a busy computer. */
  busy?: true;
  lastConnectedAt?: number;
  /** Physical connection identity, present on native endpoint projections. */
  native?: {
    readonly sourceEpoch: string;
    readonly transportKind: "stdio" | "websocket";
    readonly generation: number;
  };
}

export interface CodexRateLimitWindow {
  usedPercent: number;
  windowDurationMins?: number;
  resetsAt?: number;
}

export interface CodexRateLimitCredits {
  hasCredits: boolean;
  unlimited: boolean;
  balance?: string;
}

export interface CodexRateLimitsSnapshot {
  limitId?: string;
  limitName?: string;
  primary?: CodexRateLimitWindow;
  secondary?: CodexRateLimitWindow;
  credits?: CodexRateLimitCredits;
  planType?: string;
}

export type CodexRateLimitResetCredit = CodexAppServerRateLimitResetCredit;
export type CodexRateLimitResetInput = CodexAppServerRateLimitResetInput;
export type CodexRateLimitResetOutcome = CodexAppServerRateLimitResetOutcome;

export type CodexRateLimitResetCreditsSummary = Omit<
  CodexAppServerRateLimitResetCreditsSummary,
  "availableCount" | "credits"
> & {
  /** JSON-RPC transports expose the protocol's integer count as a JavaScript number. */
  availableCount: number;
  credits: CodexRateLimitResetCredit[] | null;
};

export type CodexAccountIdentity =
  | { type: "apiKey" }
  | { type: "chatgpt"; email: string; planType: string };

/**
 * What Nodex knows about the native account: `loading` until the first answer, `ready` once an
 * answer (signed in or signed out) arrived, `unavailable` after a read failed.
 */
export type CodexAccountStatus = "loading" | "ready" | "unavailable";

export interface CodexAccountSnapshot {
  status: CodexAccountStatus;
  account: CodexAccountIdentity | null;
  requiresOpenAiAuth: boolean;
  /**
   * Present while the account's managed Codex Component cannot run. Absent for external
   * executables, staged or bundled builds, and remote hosts.
   */
  componentUnavailableReason?: import("./app-components").CodexComponentUnavailableReason;
  pendingLogin?: {
    loginId: string;
    authUrl: string;
  } | null;
  rateLimits?: CodexRateLimitsSnapshot | null;
  rateLimitResetCredits?: CodexRateLimitResetCreditsSummary | null;
  /** Epoch milliseconds when `rateLimits` was last read or pushed; null before any reading. */
  rateLimitsUpdatedAt?: number | null;
  /** The latest read failed; the previous reading, if any, is kept rather than cleared. */
  rateLimitsReadFailed?: boolean;
}

export interface CodexRateLimitResetResult {
  outcome: CodexRateLimitResetOutcome;
  account: CodexAccountSnapshot;
}

export interface CodexDictationStateSnapshot {
  readonly componentUnavailableReason?: import("./app-components").CodexComponentUnavailableReason;
  isEnabled: boolean;
  authMethod: "chatgpt" | "apiKey" | null;
  shortcutLabel: string;
  capabilities: import("./dictation").DictationCapabilitySnapshot;
}

export interface CodexConversationImageAssetResolveInput {
  hostId: string;
  pointer: string;
}

export interface CodexVisualizationReadInput {
  readonly preserve?: boolean;
  readonly hostId: string;
  readonly sourceThreadId: string;
  readonly file: string;
  readonly turnId?: string;
}

export interface CodexVisualizationReadResult {
  readonly revisionKey?: string;
  readonly contents: string | null;
  readonly path: string | null;
}

export interface CodexVisualizationConsumeGestureInput {
  readonly sandboxId: string;
  readonly initId?: string;
}

export interface CodexVisualizationOpenExternalInput extends CodexVisualizationConsumeGestureInput {
  readonly href: string;
  /** Main validates the request and consumes the gesture; the Workbench opens the reference. */
  readonly openNodexInRenderer?: boolean;
}

export type CodexConversationImageAssetResolveResult =
  | {
      ok: true;
      dataBase64: string;
      mimeType: string | null;
    }
  | {
      ok: false;
      message: string;
      status: number | null;
    };

export interface CodexThreadSummary {
  threadId: string;
  projectId: string | null;
  /** Present when Agent execution runs the chat: its Session is what opens it. */
  sessionId?: string;
  /** Durable execution host for routing the first resume before renderer ownership is hydrated. */
  executionHostId?: string;
  forkedFromId?: string | null;
  source: CodexConversationSource | null;
  ephemeral?: boolean;
  threadSource?: CodexAppServerThreadSource | null;
  serviceName?: string | null;
  agentNickname?: string | null;
  agentRole?: string | null;
  /** Source-derived AgentControl path used to distinguish modern inline subagents. */
  agentPath?: string | null;
  threadName: string | null;
  threadPreview: string;
  /** Read-only app-server diagnostic; backend selection never derives from this field. */
  modelProvider?: string | null;
  executionProfile?: CodexExecutionProfile | null;
  cwd: string | null;
  managedWorktreePath?: string | null;
  projectlessOutputDirectory?: string | null;
  projectlessWorkspaceBrowserRoot?: string | null;
  approvalPolicy?: CodexApprovalPolicy | null;
  approvalsReviewer?: CodexApprovalsReviewer | null;
  sandbox?: CodexSandboxPolicy | null;
  latestTokenUsageInfo?: CodexThreadTokenUsage | null;
  statusType: CodexThreadStatusType;
  statusActiveFlags: CodexThreadActiveFlag[];
  threadRuntimeStatus?: CodexThreadRuntimeStatus | null;
  archived: boolean;
  pinned?: boolean;
  hasUnreadTurn?: boolean;
  createdAt: number;
  updatedAt: number;
  recencyAt?: number;
  linkedAt: string;
}

export type AutomationExecutionKind = "cron" | "heartbeat";
export type AutomationStatus = "ACTIVE" | "PAUSED" | "DELETED";
export type AutomationExecutionEnvironment = "local" | "worktree";
export type AutomationReasoningEffort = string;
export type AutomationScope =
  | { readonly kind: "space" }
  | { readonly kind: "project"; readonly projectId: string };

export type AutomationNotificationPolicy =
  CoreProtocolComponents["schemas"]["AutomationNotificationPolicy"];

/** Dry run records a decision; Ask first waits in the Inbox; Run starts under the Owner’s grant. */
export type AutomationMode = CoreProtocolComponents["schemas"]["AutomationMode"];

/** The Ask decision waiting in the Inbox. At most one waits per Automation. */
export interface AutomationHeldDecision {
  dispatchId: string;
  /** The Inbox message that holds the decision. */
  pageId: string;
  /** The Project whose Inbox holds it; null for the Library Inbox. */
  inboxProjectId: string | null;
  firstScheduledFor: number;
  lastScheduledFor: number;
  /** Later clock occurrences recorded while this decision waited. */
  missedCount: number;
}

export type AutomationEventKind = CoreProtocolComponents["schemas"]["AutomationSourceEventKind"];
export type AutomationActorClass = CoreProtocolComponents["schemas"]["AutomationActorFilter"];

/** Selects GitHub Source Triggers. It never authorizes work or replaces the written condition. */
export interface AutomationEventFilter {
  /** null selects every Source in the Space. */
  sourceId: string | null;
  /** Empty selects every watched repository. */
  repositories: string[];
  events: AutomationEventKind[];
  /** Empty leaves label evidence unfiltered. */
  labels: string[];
  /** `person` admits people only; `any` also admits bots and CI. */
  actorClass: AutomationActorClass;
}

/** The clock of a clock Automation: an RRULE in an explicit IANA timezone. */
export interface AutomationClockTrigger {
  kind: "clock";
  rrule: string;
  timezone: string;
  /** The next due instant; null while paused or deleted. */
  nextRunAt: number | null;
}

/** The GitHub events an event Automation assesses. It has no schedule. */
export interface AutomationEventTrigger {
  kind: "event";
  filter: AutomationEventFilter;
}

/**
 * A command the Host runs every interval in a folder of the execution Project. Each record it
 * prints that this trigger has not seen starts one decision.
 */
export interface AutomationScriptTrigger {
  kind: "script";
  command: string;
  intervalMs: number;
  /** A source root of the Automation's execution Project. */
  workingDirectory: string;
  /** When the Host next runs the command; null while paused or deleted. */
  nextCheckAt: number | null;
}

/** What starts an Automation: its clock, matching GitHub events, or a script's records. */
export type AutomationTrigger =
  | AutomationClockTrigger
  | AutomationEventTrigger
  | AutomationScriptTrigger;

export type AutomationTriggerInput =
  | {
      kind: "clock";
      rrule: string;
      /** Omitted keeps a saved clock's timezone on update, and otherwise uses the Host's. */
      timezone?: string;
    }
  | AutomationEventTrigger
  | {
      kind: "script";
      command: string;
      intervalMs: number;
      /** Omitted keeps a saved script's folder, and otherwise uses the first folder. */
      workingDirectory?: string;
    };

export interface Automation {
  id: string;
  importOrigin?: NonNullable<
    import("./core-modules/automation-module").AutomationInput["import_origin"]
  >;
  scope: AutomationScope;
  automationRevision: number;
  kind: AutomationExecutionKind;
  status: AutomationStatus;
  projectId: string | null;
  targetSessionId: string | null;
  /** When a finished run asks for attention: only when it reports, or every time. */
  notificationPolicy: AutomationNotificationPolicy;
  mode: AutomationMode;
  ownerMemberId: string;
  conditionText: string;
  trigger: AutomationTrigger;
  /** A Page every run follows as standing instructions, and which each run's chat links to. */
  runbookPageId: string | null;
  /** The runbook Page's current title; null without a runbook or when the Page is gone. */
  runbookTitle: string | null;
  heldDecision: AutomationHeldDecision | null;
  name: string;
  prompt: string;
  model: string | null;
  reasoningEffort: AutomationReasoningEffort | null;
  serviceTier: string | null;
  backendBinding: AgentBackendBinding;
  cwds: string[];
  executionEnvironment: AutomationExecutionEnvironment;
  localEnvironmentConfigPath: string | null;
  lastRunAt: number | null;
  /**
   * Why this Automation cannot start right now, from the same checks a run makes before it
   * starts; null when it can. A prediction shown on the Automation, never a Problem.
   */
  readiness: AutomationFailure | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * How an occurrence began: its schedule, Run now, its Ask first message, a matched event, or a
 * script record.
 */
export type AutomationTriggerKind = "schedule" | "manual" | "inbox" | "event" | "script";

/** The record a script-triggered occurrence began with. Its text is untrusted. */
export interface AutomationOccurrenceRecord {
  id: string;
  title: string | null;
  url: string | null;
}

/**
 * What became of one occurrence, derived by Core from its decision, mode and runs.
 * `did_not_start` failed before a chat began; `failed` failed in its chat.
 */
export type AutomationOccurrenceOutcome =
  | "waiting"
  | "starting"
  | "running"
  | "reported"
  | "quiet"
  | "stopped"
  | "did_not_start"
  | "failed"
  | "skipped"
  | "withdrawn"
  | "matched"
  | "not_matched"
  | "dry_run";

/** One folder execution inside an occurrence. Only `reported` runs can be unread. */
export type AutomationRunState =
  | "starting"
  | "running"
  | "reported"
  | "quiet"
  | "stopped"
  | "failed";

export interface AutomationOccurrenceRun {
  runId: string;
  sessionId: string | null;
  pageId: string | null;
  sourceCwd: string | null;
  state: AutomationRunState;
  /** The run's report, or its final reply when it reported without one. */
  summary: string | null;
  readAt: number | null;
  createdAt: number;
  settledAt: number | null;
}

/** One trigger's account, shown to people as one run in the Automation's history. */
export interface AutomationOccurrence {
  /** The dispatch identity, stable from the moment the trigger fired. */
  id: string;
  automationId: string;
  trigger: AutomationTriggerKind;
  mode: AutomationMode;
  /** The first due instant for a schedule, the request for Run now or an Inbox start. */
  occurredAt: number;
  firstDueAt: number | null;
  lastDueAt: number | null;
  /** Due times coalesced into this one while Nodex was closed or a decision waited. */
  missedCount: number;
  outcome: AutomationOccurrenceOutcome;
  failure: AutomationFailure | null;
  attempts: number;
  /** An event assessment's written judgement. */
  reason: string | null;
  matched: boolean | null;
  /** The first record of a script-triggered occurrence; `missedCount` counts the rest. */
  record: AutomationOccurrenceRecord | null;
  /** The waiting Inbox message, or the first run's work Page. */
  pageId: string | null;
  runs: AutomationOccurrenceRun[];
  archivedAt: number | null;
  createdAt: number;
  settledAt: number | null;
}

export interface AutomationHistoryInput {
  automationId: string;
  limit?: number;
  cursor?: string | null;
  includeArchived?: boolean;
}

export interface AutomationHistoryResponse {
  items: AutomationOccurrence[];
  nextCursor: string | null;
}

/** The open Problem of an Automation that is failing. */
export interface AutomationProblemSummary {
  problemId: string;
  failure: AutomationFailure;
  consecutiveFailures: number;
  lastFailureAt: number;
}

/** A reported run nobody has read yet; showing its chat reads it. */
export interface AutomationUnreadRun {
  runId: string;
  sessionId: string | null;
}

export interface AutomationAttention {
  automationId: string;
  unreadRuns: AutomationUnreadRun[];
  running: boolean;
  problem: AutomationProblemSummary | null;
}

export interface AutomationAttentionResponse {
  items: AutomationAttention[];
  unreadTotal: number;
}

export interface AutomationOccurrenceArchiveInput {
  dispatchId: string;
}

export interface AutomationDecision {
  matched?: boolean;
  id: string;
  dispatchId: string;
  automationId: string;
  status: "held" | "admitted" | "completed" | "failed" | "skipped" | "withdrawn";
  mode: AutomationMode;
  reason: string;
  occurredAt: number;
  pageId: string | null;
  sessionId: string | null;
}

export interface AutomationDecisionsInput {
  automationId: string;
  limit?: number;
}

export interface AutomationDecisionsResponse {
  items: AutomationDecision[];
}

export interface AutomationCreateInput {
  trigger: AutomationTriggerInput;
  scope?: AutomationScope;
  kind: AutomationExecutionKind;
  projectId?: string | null;
  targetSessionId?: string | null;
  notificationPolicy?: AutomationNotificationPolicy;
  /** Omitted preserves the current mode; desktop creation defaults to Run and Agent creation to Ask first. */
  mode?: AutomationMode;
  ownerMemberId?: string;
  conditionText?: string;
  runbookPageId?: string | null;
  name: string;
  prompt?: string | null;
  model?: string | null;
  reasoningEffort?: AutomationReasoningEffort | null;
  serviceTier?: string | null;
  backendBinding?: AgentBackendBinding;
  cwds?: string[];
  executionEnvironment?: AutomationExecutionEnvironment | null;
  localEnvironmentConfigPath?: string | null;
}

export interface AutomationUpdateInput extends AutomationCreateInput {
  id: string;
  status: AutomationStatus;
  expectedRevision?: number;
}

export interface AutomationListResponse {
  items: Automation[];
}

export type AutomationDeleteStatus =
  | "store_unavailable"
  | "invalid_id"
  | "state_cleanup_failed"
  | "remove_failed"
  | "deleted"
  | "not_found";

export interface AutomationDeleteInput {
  id: string;
}

export interface AutomationDeleteResponse {
  item: Automation | null;
  success: boolean;
  status: AutomationDeleteStatus;
}

export interface AutomationMutationResponse {
  item: Automation;
}

export interface AutomationRunNowInput {
  id: string;
  collaborationMode?: CodexHeartbeatAutomationCollaborationMode | null;
}

export interface AutomationRunNowResponse {
  /** The new occurrence, already visible in the Automation's history. */
  dispatchId: string;
}

export interface CodexHeartbeatAutomationsEnabledChangedInput {
  enabled: boolean;
}

export interface CodexHeartbeatAutomationThreadStateChangedInput {
  sessionId: string;
  streamRole: "owner" | "follower" | null;
  isEligible: boolean;
  reason?: string | null;
  collaborationMode?: CodexHeartbeatAutomationCollaborationMode | null;
}

export interface AutomationRunArchiveInput {
  runId: string;
  archivedAssistantMessage?: string | null;
  archivedUserMessage?: string | null;
  archivedReason?: string | null;
}

export interface AutomationRunDeleteInput {
  runId: string;
}

export interface AutomationRunUnarchiveInput {
  runId: string;
}

export interface AutomationRunMutationResponse {
  success: boolean;
}

export type AutomationRunStatus = "IN_PROGRESS" | "PENDING_REVIEW" | "ACCEPTED" | "ARCHIVED";

export interface AutomationRun {
  runId: string;
  agentSelection: import("./work-graph").AgentSelection | null;
  pageId: string | null;
  sessionId: string | null;
  automationId: string;
  status: AutomationRunStatus;
  /** The run settled without asking for attention. */
  quiet: boolean;
  readAt: number | null;
  sessionTitle: string | null;
  sourceCwd: string | null;
  inboxTitle: string | null;
  inboxSummary: string | null;
  archivedUserMessage: string | null;
  archivedAssistantMessage: string | null;
  archivedReason: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface AutomationInboxItem {
  id: string;
  automationId: string;
  automationName: string | null;
  title: string | null;
  description: string | null;
  archivedAssistantMessage: string | null;
  archivedUserMessage: string | null;
  archivedReason: string | null;
  sourceCwd: string | null;
  runId: string;
  sessionId: string | null;
  /** The run settled without asking for attention. */
  quiet: boolean;
  readAt: number | null;
  createdAt: number;
  status: AutomationRunStatus;
}

export interface AutomationRunUnreadCounts {
  total: number;
  automationIds: string[];
  unreadRuns: Array<{
    automationId: string;
    runId: string;
  }>;
}

export interface AutomationRunsInboxResponse {
  items: AutomationInboxItem[];
  unreadRunCounts: AutomationRunUnreadCounts;
}

export interface AutomationRunReadStateInput {
  runId: string;
  readAt: number | null;
}

export interface AutomationRunMarkAllReadInput {
  readAt: number;
}

export interface AutomationRunMarkAllReadResponse {
  changedCount: number;
}

export interface AutomationChangedEvent {
  automationId: string;
  sessionId: string | null;
  reason: "upsert" | "delete";
}

export interface AutomationRunsUpdatedEvent {
  automationId?: string | null;
  runId?: string | null;
  sessionId?: string | null;
  reason:
    | "archive"
    | "accepted"
    | "delete"
    | "mark-all-read"
    | "pending-insert"
    | "pending-replace"
    | "read-state"
    | "settle"
    | "turn-completed"
    | "unarchive";
}

export type CodexConversationResumeState = "needs_resume" | "resuming" | "resumed";

export interface CodexConversationSource {
  parentThreadId: string | null;
  sideConversation?: boolean;
  sideConversationParentNavigationPath?: string | null;
}

export type CodexReasoningEffort = CodexAppServerReasoningEffort;
export type CodexThreadDetailLevel = "STEPS_PROSE" | "STEPS_COMMANDS" | "STEPS_EXECUTION";
export interface CodexDeveloperInstructionSettings {
  detailLevel: CodexThreadDetailLevel;
  /** Local preference may suppress the remotely enabled default-mode question tool. */
  defaultModeRequestUserInput: boolean;
}
export interface UpdateCodexDeveloperInstructionSettingsInput {
  detailLevel?: CodexThreadDetailLevel;
  defaultModeRequestUserInput?: boolean;
}
export interface CodexGitSettings {
  branchPrefix: string;
  commitInstructions: string;
  pullRequestInstructions: string;
}
export interface UpdateCodexGitSettingsInput {
  branchPrefix?: string;
  commitInstructions?: string;
  pullRequestInstructions?: string;
}
export type CodexServiceTier = CodexAppServerThreadSettings["serviceTier"];
export type CodexApprovalPolicy = CodexAppServerAskForApproval;
export type CodexApprovalsReviewer = CodexAppServerApprovalsReviewer;
export type CodexSandboxPolicy = CodexAppServerSandboxPolicy;

export type CodexCollaborationModeKind = CodexAppServerModeKind;

export type CodexCollaborationModeState = CodexAppServerCollaborationMode;

export interface CodexCollaborationModePreset {
  name: string;
  mode: CodexCollaborationModeKind;
  model: string | null;
  reasoningEffort?: CodexReasoningEffort | null;
}

export type CodexHeartbeatAutomationCollaborationMode =
  | CodexCollaborationModeKind
  | CodexCollaborationModeState;

export interface CodexConversationThreadSettings {
  model: CodexAppServerThreadSettings["model"];
  modelProvider?: CodexAppServerThreadSettings["modelProvider"] | null;
  serviceTier?: CodexAppServerThreadSettings["serviceTier"];
  reasoningEffort: CodexReasoningEffort | null;
  summary?: CodexAppServerThreadSettings["summary"];
  collaborationMode: CodexCollaborationModeState | null;
  personality: CodexPersonality | null;
}

export interface CodexConversationThreadSettingsPatch {
  model?: string | null;
  serviceTier?: CodexServiceTier;
  reasoningEffort?: CodexReasoningEffort | null;
  summary?: CodexAppServerReasoningSummary | null;
  collaborationMode?: CodexCollaborationModeKind | null;
  personality?: CodexPersonality | null;
  /** A validated compound update for a task's mutable Codex intelligence settings. */
  executionProfile?: CodexExecutionProfile;
  executionProfileChange?: import("./codex-execution-profile").CodexExecutionProfileChange;
}

export type CodexPersonality = CodexAppServerPersonality;

export interface CodexThreadGoalSetActionInput extends CodexAppServerThreadGoalSetParams {
  appendTranscriptItem?: boolean;
  threadSettings?: CodexConversationThreadSettingsPatch;
}

export type CodexReasoningEffortOption = CodexAppServerReasoningEffortOption;

export type CodexModelOption = Pick<
  CodexAppServerModel,
  | "id"
  | "model"
  | "displayName"
  | "description"
  | "hidden"
  | "supportedReasoningEfforts"
  | "defaultReasoningEffort"
  | "inputModalities"
  | "multiAgentVersion"
  | "serviceTiers"
  | "defaultServiceTier"
  | "isDefault"
>;

export interface CodexThreadSettings {
  detailLevel?: CodexThreadDetailLevel;
}

/** Composer-owned goal sources before pasted text is materialized to owned files. */
export interface CodexThreadGoalDraftInput {
  readonly objective: string;
  readonly pastedTextAttachments: readonly CodexThreadGoalPastedTextAttachmentInput[];
  readonly imageAttachments: readonly CodexThreadGoalImageAttachmentInput[];
}

export type CodexThreadGoalPastedTextAttachmentInput = CodexPromptTextAttachmentInput;

export interface CodexThreadGoalImageAttachmentInput {
  readonly src: string;
  readonly localPath?: string | null;
  readonly filename?: string | null;
}

/** Storage-safe pending goal whose pasted-text sources are fully materialized. */
export interface CodexThreadGoalFrozenDraft {
  readonly objective: string;
  readonly pastedTextAttachments: readonly CodexPastedTextAttachment[];
  readonly imageAttachments: readonly CodexThreadGoalImageAttachmentInput[];
}

export interface CodexThreadGoalMaterializedDraft {
  readonly objective: string;
  readonly attachmentDirectory: string | null;
}

export interface CodexThreadStartMemoryPreferences {
  generateMemories: boolean;
  useMemories: boolean;
}

export interface CodexProjectlessWorkspace {
  cwd: string;
  outputDirectory: string;
  workspaceRoot: string;
}

/** Renderer-allocated identity for one user-visible pre-Thread submission attempt. */
export interface ConversationFirstSubmissionIdentity {
  readonly launchId: string;
  readonly clientUserMessageId: string;
}

export interface CodexSideChatStartInput {
  presentationTicket?: CodexTurnPresentationTicket;
  clientUserMessageId?: string;
  parentThreadId: string;
  parentNavigationPath?: string | null;
  prompt?: string;
  promptInput?: CodexPromptInput;
  model?: string;
  serviceTier?: CodexServiceTier;

  reasoningEffort?: CodexReasoningEffort;
  collaborationMode?: CodexCollaborationModeKind;
}

export interface CodexSideChatStartResult {
  parentThreadId: string;
  threadId: string;
  conversation: CodexConversationSnapshot;
}

export interface CodexTurnStartOptions {
  untrustedAppMessage?: import("./codex-untrusted-app-input").CodexUntrustedAppMessage;
  model?: string;
  serviceTier?: CodexServiceTier;
  reasoningEffort?: CodexReasoningEffort;
  summary?: CodexAppServerReasoningSummary | null;

  collaborationMode?: CodexCollaborationModeKind;
  promptInput?: CodexPromptInput;
}

export interface CodexPromptImageInput {
  source: string;
  caption?: string;
}

export interface CodexPromptMentionInput {
  name: string;
  path: string;
}

export interface CodexPromptSkillInput {
  name: string;
  path: string;
}

export type CodexPromptDocumentInput =
  | {
      type: "text";
      text: string;
    }
  | ({
      type: "mention";
    } & CodexPromptMentionInput)
  | ({
      type: "skill";
    } & CodexPromptSkillInput);

/**
 * Renderer-safe projection of an installed Codex plugin for composer mention
 * surfaces. Local package paths stay in main; the renderer receives only
 * catalog metadata and the canonical plugin mention URI.
 */
export interface CodexComposerPlugin {
  id: string;
  name: string;
  displayName: string;
  description: string | null;
  defaultPrompt: string | null;
  installed: boolean;
  enabled: boolean;
  path: string;
  iconUrl: string | null;
  iconUrlDark: string | null;
  brandColor: string | null;
}

export interface CodexComposerPluginListInput {
  hostId: string;
  cwds: string[];
}

export interface CodexComposerPluginActivateInput {
  hostId: string;
  id: string;
  cwds: string[];
}

/** Renderer-safe projection of an enabled Codex skill for composer suggestions. */
export interface CodexComposerSkill {
  name: string;
  displayName: string;
  description: string;
  iconUrl: string | null;
  brandColor: string | null;
  path: string;
  scope: CodexAppServerSkillScope;
  /** Plugin that supplies the skill, by its plugin ID. */
  pluginId?: string | null;
  /** False when only the Agent may start the skill, so `/` does not offer it. */
  userInvocable?: boolean;
}

export type CodexComposerSkillListInput = { hostId: string; cwds: string[] } & Pick<
  import("@nodex/codex-app-server-protocol/v2").SkillsListParams,
  "forceReload"
>;

/** Renderer-safe projection of one Sites project for composer suggestions. */
export interface CodexComposerSite {
  id: string;
  title: string;
  slug: string;
  currentLiveUrl: string | null;
  path: string;
}

export interface CodexComposerSiteListResult {
  available: boolean;
  sites: CodexComposerSite[];
}

/** Renderer-safe projection of one ChatGPT conversation for composer suggestions. */
export interface CodexComposerChatGptConversation {
  conversationId: string;
  title: string;
  path: string;
}

export interface CodexComposerChatGptConversationListInput {
  query: string;
}

export interface CodexComposerChatGptConversationListResult {
  available: boolean;
  conversations: CodexComposerChatGptConversation[];
}

/** Opaque, renderer-safe handle for the most recent foreground macOS window. */
export interface CodexComposerAppshotTarget {
  id: string;
  appName: string;
  bundleIdentifier: string;
  windowTitle: string | null;
  iconSmallDataUrl: string | null;
}

export interface CodexComposerAppshotTargetResult {
  available: boolean;
  target: CodexComposerAppshotTarget | null;
}

export interface CodexComposerAppshotCaptureInput {
  targetId: string;
}

/** Screenshot plus application context attached by the composer Appshot flow. */
export interface CodexComposerAppshotContext {
  id: string;
  appName: string;
  bundleIdentifier: string;
  windowTitle: string | null;
  axTree: string;
  imageName: string;
  imageDataUrl: string;
  appIconDataUrl: string | null;
}

export interface CodexRawPromptTextAttachmentInput {
  text: string;
  file?: CodexLiveFileAttachment;
  preview?: string;
  hostId?: string;
  characterCount?: number;
}

/** Exact app-side file attachment retained beside raw app-server turn input. */
export interface CodexLiveFileAttachment {
  [key: string]: unknown;
  label: string;
  path: string;
  fsPath: string;
  startLine?: number | null;
  endLine?: number | null;
  hostId?: string;
}

/** Exact pasted-text wrapper used to derive a display attachment from its owned source file. */
export interface CodexPastedTextAttachment {
  file: CodexLiveFileAttachment;
  preview: string;
  hostId?: string;
  characterCount?: number;
}

export type CodexPromptTextAttachmentInput =
  | CodexRawPromptTextAttachmentInput
  | CodexPastedTextAttachment;

export type ReviewDiffAnnotationSide = "additions" | "deletions";

export type ReviewDiffCommentPositionSide = "left" | "right";

export interface ReviewDiffLineRange {
  side: ReviewDiffAnnotationSide;
  line: number;
  startSide?: ReviewDiffAnnotationSide;
  startLine?: number;
}

export interface ReviewDiffCommentPosition {
  side: ReviewDiffCommentPositionSide;
  path: string;
  line: number;
  start_line?: number;
  start_side?: ReviewDiffCommentPositionSide;
}

export interface CodexReviewDiffCommentAttachment {
  id: string;
  type: "comment";
  content: Array<{
    content_type: "text";
    text: string;
  }>;
  position: ReviewDiffCommentPosition;
  localDiffHunk?: string;
  source?: {
    kind: "review-diff";
    label?: string;
    sessionKey?: string;
  };
  createdAt: number;
}

export interface CodexPromptAgentConfigInput {
  mode?: string;
  provider?: string;
  model?: string;
  reasoning?: string;
  speed?: string;
  unknownAttributes?: string[];
}

export interface CodexPromptInput {
  pageReferences?: readonly import("./page-reference").PageReference[];
  text: string;
  mcpAppModelContextAttachments?: readonly import("./codex-untrusted-app-input").CodexAppModelContextAttachment[];
  /** Retained app provenance survives queued-message editing and recovery. */
  untrustedAppMessage?: import("./codex-untrusted-app-input").CodexUntrustedAppMessage;
  documentItems?: CodexPromptDocumentInput[];
  textAttachments?: CodexPromptTextAttachmentInput[];
  fileAttachments?: CodexLiveFileAttachment[];
  addedFiles?: CodexLiveFileAttachment[];
  images?: CodexPromptImageInput[];
  appshots?: CodexComposerAppshotContext[];
  mentions?: CodexPromptMentionInput[];
  skills?: CodexPromptSkillInput[];
  commentAttachments?: CodexReviewDiffCommentAttachment[];
  browserAnnotationAttachments?: import("./browser-annotation").BrowserAnnotationAttachment[];
  responseTextAnnotations?: import("./thread-text-selection").ResponseTextAnnotation[];
  selectedTextAttachments?: import("./thread-text-selection").ThreadTextSelection[];
  agentConfigs?: CodexPromptAgentConfigInput[];
}

/** One renderer-owned prompt compilation shared by optimistic state and RPC. */
export interface CodexPreparedPrompt {
  promptText: string;
  inputItems: CodexAppServerUserInput[];
  pendingInputItems: CodexAppServerUserInput[];
  fileAttachments: CodexLiveFileAttachment[];
  addedFiles: CodexLiveFileAttachment[];
  pastedTextAttachments: CodexPromptTextAttachmentInput[];
  additionalContext?: Record<string, CodexAppServerAdditionalContextEntry>;
  commentAttachments: CodexReviewDiffCommentAttachment[];
  agentConfigs: CodexPromptAgentConfigInput[];
}

export type CodexSteeringStatus = "pending" | "accepted";

export type CodexSteeringUserInput = CodexAppServerUserInput;

export interface CodexSteeringRestoreMessage {
  prompt: string;
  promptInput?: CodexPromptInput;
  collaborationMode?: CodexCollaborationModeKind | null;
  serviceTier?: CodexServiceTier;
  summary?: CodexAppServerReasoningSummary | null;
}

/** Only accepted steering returns a native response; uncertain delivery rejects. */
export type CodexSteerTurnResult = CodexAppServerTurnSteerResponse;

export interface CodexSteerTurnInput {
  presentationTicket?: CodexTurnPresentationTicket;
  threadId: string;
  expectedTurnId?: string;
  /** An opening submission can identify the intended Turn before the native ID is assigned. */
  expectedOpeningMessageId?: string;

  /** A composer steer may open a fresh Turn after a definite miss. */
  freshTurnFallback?: import("./codex-conversation-state/codex-owner-steer").CanonicalOwnerSteerInput["freshTurnFallback"];
  /** Optional answers may originate in older completed Turns of this same Thread. */
  questionSourceTurnIds?: readonly string[];
  expectedExecution?: { readonly hostId: string; readonly generation: number };
  questionResponse?: import("./codex-question-response").CodexQuestionResponseMetadata;
  prompt: string;
  promptInput?: CodexPromptInput;
  collaborationMode?: CodexCollaborationModeKind | null;
  serviceTier?: CodexServiceTier;
  summary?: CodexAppServerReasoningSummary | null;
  /** Visible-renderer submission identity allocated at the user-submit boundary. */
  clientUserMessageId?: string;
  /** Stable semantic identity allocated by the visible owner before Main admits the steer. */
  intent?: CodexSteerIntent;
}

export interface CodexSteerIntent {
  steerId: string;
  recoveryRow: import("./codex-queued-follow-up-state").CodexQueuedFollowUp;
}

export interface CodexComposerIntent {
  prompt: string;
  focusNonce: number;
  promptInput?: CodexPromptInput;
  clearText?: boolean;
  attachmentMode?: "append" | "replace";
  queuedFollowUpEdit?: {
    followUpId: string;
    ledgerRevision: number;
    /** A Runtime queue edit keeps the queued Run's Agent rather than the next draft's choice. */
    modelSelection?: NonNullable<
      import("./agent-runtime-api").AgentRuntimeMessage["modelSelection"]
    >;
  };
}

export interface CodexThreadActionResult {
  threadId: string;
  composerIntent?: CodexComposerIntent;
  streamRevision?: number;
}

export type CodexTurnStatus = CodexAppServerTurnStatus;

export type CodexTokenUsageBreakdown = CodexAppServerTokenUsageBreakdown;

export type CodexThreadTokenUsage = CodexAppServerThreadTokenUsage;

export type CodexSafetyBufferingState = Pick<
  CodexAppServerModelSafetyBufferingUpdatedNotification,
  "useCases" | "reasons" | "showBufferingUi" | "fasterModel"
>;

export interface CodexTurnSummary {
  threadId: string;
  turnId: string | null;
  /** Renderer submission identity used to correlate latency/visibility telemetry with this turn. */
  clientUserMessageId?: string | null;
  runtimeModelSelection?: import("./codex-conversation-state/codex-conversation-state").CodexCanonicalTurnState["runtimeModelSelection"];
  /** Stable local occurrence identity while a nullable optimistic Turn binds to a server id. */
  entityKey?: string;
  status: CodexTurnStatus;
  errorMessage?: string;
  diff?: string;
  itemIds: string[];
  turnStartedAtMs?: number | null;
  firstTurnWorkItemStartedAtMs?: number | null;
  finalAssistantStartedAtMs?: number | null;
  /** Execution-host elapsed work before the selected response, without observer-clock skew. */
  assistantResponseWorkDurationMs?: number | null;
  assistantMessageStartedAtMsById?: Record<string, number>;
  startedAt?: number | null;
  completedAt?: number | null;
  durationMs?: number | null;
  commandExecutionStartedAtMsById?: Record<string, number>;
  interruptedCommandExecutionItemIds?: string[];
  hookRuns?: Array<
    import("./codex-conversation-state/codex-conversation-state").CodexCanonicalHookRun
  >;
  tokenUsage?: CodexThreadTokenUsage;
  safetyBuffering?: CodexSafetyBufferingState;
}

export type CodexItemNormalizedKind =
  | "userMessage"
  | "assistantMessage"
  | "reasoning"
  | "plan"
  | "userInputRequest"
  | "userInputResponse"
  | "commandExecution"
  | "fileChange"
  | "toolCall"
  | "hook"
  | "planImplementation"
  | "systemEvent";

export type CodexSemanticItemKind =
  | "userMessage"
  | "assistantMessage"
  | "reasoning"
  | "todoList"
  | "proposedPlan"
  | "exec"
  | "patch"
  | "diff"
  | "toolCall"
  | "mcpToolCall"
  | "dynamicToolCall"
  | "automationUpdate"
  | "webSearch"
  | "imageView"
  | "generatedImage"
  | "subAgentActivity"
  | "delegatedTask"
  | "runtimeNotice"
  | "workedFor"
  | "mcpServerElicitation"
  | "permissionRequest"
  | "streamError"
  | "systemError"
  | "remoteTaskCreated"
  | "personalityChanged"
  | "forkedFromConversation"
  | "modelChanged"
  | "modelRerouted"
  | "contextCompaction"
  | "worktreeInit"
  | "automaticApprovalReview"
  | "autoReviewInterruptionWarning"
  | "multiAgentAction"
  | "steered"
  | "userInputResponse"
  | "hook"
  | "planImplementation"
  | "systemEvent";

export type CodexToolCallSubtype =
  | "mcp"
  | "dynamic"
  | "webSearch"
  | "generic"
  | "command"
  | "fileChange";
export type CodexItemStatus = "inProgress" | "completed" | "failed" | "declined" | "interrupted";
export type CodexTranscriptEntryKind = CodexItemNormalizedKind;
export type CodexTranscriptEntryStatus = CodexItemStatus;
export type CodexTranscriptEntrySource = "live" | "bootstrap" | "replay";
export type CodexFileChangeKind = CodexAppServerPatchChangeKind["type"];
export type ReviewSkipReason = "binary" | "tooLarge" | "invalidText" | "unsupported";

export interface ReviewFileSafety {
  binary: boolean;
  tooLarge: boolean;
  invalidText: boolean;
  renderable: boolean;
  sizeBytes: number | null;
  mimeType: string | null;
  skipReason: ReviewSkipReason | null;
}

export interface CodexUserFileAttachment {
  type: "file";
  id: string;
  label: string;
  path: string;
  sourceKind: "mention" | "skill";
}

export interface CodexUserImageAttachment {
  type: "image";
  id: string;
  source: string;
  /** Separate original for a fitted Runtime image. */
  originalSource?: string;
  sourceKind: "inline-image" | "local-image" | "remote-pointer";
  caption?: string;
}

export type CodexUserAttachment = CodexUserFileAttachment | CodexUserImageAttachment;

/** An imported picture whose file was already gone; it is a record, never a loadable source. */
export interface CodexUnavailableImage {
  readonly name: string;
  readonly sourcePath: string;
}

/**
 * A picture a step brought back for its Agent: a file it inspected, or an image its tool returned.
 * Every step shows its pictures the same way, whichever tool brought them.
 */
export interface CodexStepImage {
  /** Where the picture's bytes are read from when it shows. */
  readonly source: string;
  /** The file's name, when the step inspected a named file. */
  readonly name?: string;
}

/** An imported Markdown image destination and the owned copy that replaces it. */
export interface CodexImportedMarkdownImage {
  /** The mdast URL: Markdown entities decoded, percent encoding and `file:` kept. */
  readonly sourcePath: string;
  readonly name: string;
  /** The owned copy, or null when the original file was missing at import. */
  readonly source: string | null;
}

export type ProtocolThreadItem = CodexAppServerThreadItem;
export type ProtocolCommandExecutionItem = Extract<
  ProtocolThreadItem,
  { type: "commandExecution" }
>;
export type ProtocolMcpToolCallItem = Extract<ProtocolThreadItem, { type: "mcpToolCall" }>;
export type ProtocolDynamicToolCallItem = Extract<ProtocolThreadItem, { type: "dynamicToolCall" }>;
export type ProtocolDynamicToolCallParams = CodexAppServerDynamicToolCallParams;
export type ProtocolDynamicToolCallResponse = CodexAppServerDynamicToolCallResponse;
export type ProtocolCommandAction = CodexAppServerCommandAction;
export type ProtocolMcpToolCallResult = CodexAppServerMcpToolCallResult;
export type ProtocolMcpToolCallError = CodexAppServerMcpToolCallError;
export type ProtocolMcpResourceReadParams = CodexAppServerMcpResourceReadParams;
export type ProtocolMcpResourceReadResponse = CodexAppServerMcpResourceReadResponse;
export type ProtocolMcpServerToolCallParams = CodexAppServerMcpServerToolCallParams;
export type ProtocolMcpServerToolCallResponse = CodexAppServerMcpServerToolCallResponse;
export type ProtocolMcpServerStatus = CodexMcpServerStatus;
export type ProtocolListMcpServerStatusResponse = CodexMcpServerStatusPage;
export type ProtocolAppInfo = CodexAppServerAppInfo;
export type ProtocolExperimentalFeature = CodexAppServerExperimentalFeature;
export type ProtocolExecPolicyAmendment = CodexAppServerExecPolicyAmendment;
export type ProtocolNetworkApprovalContext = CodexAppServerNetworkApprovalContext;

export type CodexCommandAction = ProtocolCommandAction;

export type CodexParsedCommand = (
  | { type: "read"; cmd: string; name: string; path: string }
  | { type: "list_files"; cmd: string; path: string | null }
  | { type: "search"; cmd: string; query: string | null; path: string | null }
  | { type: "unknown"; cmd: string }
) & { isFinished: boolean };

export interface CodexCommandExecutionAttachmentFields {
  /** Projected exec identity; split actions use `<raw item id>:<action index>`. */
  callId?: string;
  /** Raw commandExecution owner ID, present only when one raw item expands to multiple exec rows. */
  commandExecutionItemId?: string;
  command?: ProtocolCommandExecutionItem["command"] | null;
  cmd?: string[];
  cwd?: ProtocolCommandExecutionItem["cwd"] | null;
  processId?: ProtocolCommandExecutionItem["processId"];
  commandActions?: ProtocolCommandExecutionItem["commandActions"];
  aggregatedOutput?: ProtocolCommandExecutionItem["aggregatedOutput"];
  exitCode?: ProtocolCommandExecutionItem["exitCode"];
  durationMs?: ProtocolCommandExecutionItem["durationMs"];
  startedAtMs?: number;
  executionStatus?: CodexItemStatus;
  parsedCmd?: CodexParsedCommand;
  approvalRequestId?: CodexAppServerRequestId | null;
  approvalReason?: string | null;
  networkApprovalContext?: ProtocolNetworkApprovalContext | null;
  proposedExecpolicyAmendment?: ProtocolExecPolicyAmendment | null;
  proposedNetworkPolicyAmendments?: CodexNetworkPolicyAmendment[] | null;
  grantRoot?: string | null;
}

export type CodexFileChange = (
  | {
      path: string;
      type: "add";
      content: string;
    }
  | {
      path: string;
      type: "delete";
      content: string;
    }
  | {
      path: string;
      type: "update";
      unifiedDiff: string;
      movePath: string | null;
    }
  | {
      path: string;
      type: "nonRenderable";
      originalType: CodexFileChangeKind;
      movePath: string | null;
      safety: ReviewFileSafety;
    }
) & {
  /** Changed lines its execution owner measured from the complete diff. */
  lineCounts?: CodexFileChangeLineCounts;
};

export interface CodexFileChangeLineCounts {
  additions: number;
  deletions: number;
}

export type CodexFileChangePatch = (
  | {
      type: "add";
      content: string;
    }
  | {
      type: "delete";
      content: string;
    }
  | {
      type: "update";
      unifiedDiff: string;
      movePath: string | null;
    }
  | {
      type: "nonRenderable";
      originalType: CodexFileChangeKind;
      movePath: string | null;
      safety: ReviewFileSafety;
    }
) & {
  lineCounts?: CodexFileChangeLineCounts;
};

export type CodexFileChangeMap = Record<string, CodexFileChangePatch>;

export interface CodexVisualizationActivity {
  path: string;
  kind: "create" | "update";
}

export interface CodexFileChangeView {
  label?: string;
  changes: CodexFileChangeMap;
  visualizationActivities?: CodexVisualizationActivity[];
  success?: boolean | null;
  /** Its execution owner withheld the diffs; reading the item supplies them. */
  outputOmitted?: boolean;
}

export interface CodexTurnDiffPatchBatch {
  cwd: string | null;
  changes: unknown[];
}

export type CodexTurnDiffReviewSource = "last-turn" | "selected-turn";

export interface CodexToolCallView {
  toolName: string;
  server?: string;
  args?: unknown;
  result?: unknown;
  error?: string;
  subtype: CodexToolCallSubtype;
}

export interface CodexMcpToolCallInvocation {
  server: ProtocolMcpToolCallItem["server"];
  tool: ProtocolMcpToolCallItem["tool"];
  arguments: ProtocolMcpToolCallItem["arguments"];
}

export type CodexMcpToolCallSource =
  | {
      kind: "browserUse";
      backend: "chrome" | "iab" | "cdp";
    }
  | {
      kind: "computerUse";
      app: null | { kind: "appId"; appId: string } | { kind: "displayName"; displayName: string };
    };

export interface CodexMcpToolCallAnnotations {
  audience?: Array<"assistant" | "user">;
  priority?: number;
  lastModified?: string;
}

type ProtocolDynamicToolOutputContent = NonNullable<
  ProtocolDynamicToolCallItem["contentItems"]
>[number];

/** A transcript audio block can defer its bytes to the owning Runtime attachment. */
export type CodexDynamicToolOutputContent =
  | Exclude<ProtocolDynamicToolOutputContent, { type: "inputAudio" }>
  | (Extract<ProtocolDynamicToolOutputContent, { type: "inputAudio" }> & {
      readonly source?: string;
    });

export interface CodexDynamicToolCallView {
  callId: ProtocolDynamicToolCallItem["id"];
  namespace: ProtocolDynamicToolCallItem["namespace"];
  tool: ProtocolDynamicToolCallItem["tool"];
  arguments: ProtocolDynamicToolCallItem["arguments"];
  status?: ProtocolDynamicToolCallItem["status"];
  contentItems?: CodexDynamicToolOutputContent[] | null;
  success?: ProtocolDynamicToolCallItem["success"];
  durationMs?: ProtocolDynamicToolCallItem["durationMs"];
  displayTitle?: string | null;
  cwd?: string;
  outputOmitted?: boolean;
  completed: boolean;
}

export interface AutomationUpdateView {
  callId: string;
  arguments: Record<string, unknown>;
  source?: "nativeMcp";
  proposal?: AutomationProposal;
  result: {
    automationId: string;
    operation: "create" | "update" | "delete" | null;
    deleteStatus?: "deleted" | "not_found";
    snapshot?: {
      kind: "cron" | "heartbeat";
      name: string;
      trigger: AutomationTrigger;
      mode?: AutomationMode;
      runbookPageId?: string | null;
    } | null;
  } | null;
}

export interface CodexWebSearchView {
  query: string;
  action: unknown;
  completed: boolean;
  /** Pages the search returned, in result order; empty when the provider reported none. */
  sources: readonly WebSource[];
}

export interface CodexGeneratedImageView {
  src: string | null;
  status: string;
}

export interface CodexSubagentActivityView {
  agentThreadId: string;
  displayName: string | null;
  displayStatus: "active" | "updated" | "interrupted" | "completed";
  isMessage: boolean;
}

export type CodexDelegatedTaskView = Omit<
  import("./codex-conversation-state/codex-conversation-state").CodexCanonicalDelegatedTaskItem,
  "type" | "id"
>;

/** Timing an execution owner reports for one Thought; native reasoning history has none. */
export interface CodexThoughtView {
  startedAtMs: number | null;
  durationMs: number | null;
}

export interface CodexContextCompactionView {
  status: import("./codex-context-compaction-presentation").CodexContextCompactionStatus;
  source: import("./codex-context-compaction-presentation").CodexContextCompactionSource;
  /** Present only while a live compaction was observed starting; history has no start time. */
  startedAtMs: number | null;
}

export type CodexMcpToolCallContentBlock =
  | {
      type: "text";
      text: string;
      annotations?: CodexMcpToolCallAnnotations;
    }
  | {
      type: "image";
      data: string;
      mimeType: string;
      /** Scoped runtime image descriptor; bytes resolve only while its output is visible. */
      source?: string;
      annotations?: CodexMcpToolCallAnnotations;
    }
  | {
      type: "audio";
      data: string;
      mimeType: string;
      /** Scoped Runtime attachment for tool-result audio. */
      source?: string;
      annotations?: CodexMcpToolCallAnnotations;
    }
  | {
      type: "resource_link";
      uri: string;
      name?: string;
      title?: string;
      description?: string;
      mimeType?: string;
      annotations?: CodexMcpToolCallAnnotations;
    }
  | {
      type: "embedded_resource";
      resource: {
        uri: string;
        name?: string;
        title?: string;
        description?: string;
        mimeType?: string;
        text?: string;
        blob?: string;
        annotations?: CodexMcpToolCallAnnotations;
      };
    }
  | {
      type: "unknown";
      raw: unknown;
    };

export type CodexMcpToolCallNormalizedResult =
  | null
  | {
      type: "success";
      content: CodexMcpToolCallContentBlock[];
      structuredContent: ProtocolMcpToolCallResult["structuredContent"];
      raw: ProtocolMcpToolCallResult;
    }
  | {
      type: "error";
      kind: "protocol";
      error: string;
      rawError: ProtocolMcpToolCallError;
    };

// Renderer-facing normalized MCP state derived from protocol-owned raw tool-call payloads.
export interface CodexMcpToolCallView {
  outputOmitted?: boolean;
  callId: ProtocolMcpToolCallItem["id"];
  functionName: string;
  pluginId: ProtocolMcpToolCallItem["pluginId"];
  readOnlyHint: ProtocolMcpToolCallItem["readOnlyHint"];
  mcpAppResourceUri: ProtocolMcpToolCallItem["mcpAppResourceUri"];
  mcpAppUi?: ProtocolMcpToolCallItem["mcpAppUi"];
  source: CodexMcpToolCallSource | null;
  invocation: CodexMcpToolCallInvocation;
  result: CodexMcpToolCallNormalizedResult;
  durationMs: ProtocolMcpToolCallItem["durationMs"];
  completed: boolean;
}

export interface CodexItemView extends CodexCommandExecutionAttachmentFields {
  /** Execution-owned detail revision; independent of display time. */
  outputVersion?: string;
  threadId: string;
  turnId: string | null;
  itemId: string;
  /** Canonical raw owner or proven native opening alias; absent for uncorrelated app-owned overlays. */
  rawItemId?: string;
  /** Canonical raw discriminant used to stabilize aliased display rows without reparsing raw payloads. */
  rawItemType?: string;
  type: string;
  normalizedKind: CodexItemNormalizedKind;
  semanticKind?: CodexSemanticItemKind;
  assistantPhase?: string;
  timeLabel?: string;
  status?: CodexItemStatus;
  role?: "user" | "assistant";
  toolCall?: CodexToolCallView;
  mcpToolCall?: CodexMcpToolCallView;
  dynamicToolCall?: CodexDynamicToolCallView;
  automationUpdate?: AutomationUpdateView;
  webSearch?: CodexWebSearchView;
  generatedImage?: CodexGeneratedImageView;
  subagentActivity?: CodexSubagentActivityView;
  delegatedTask?: CodexDelegatedTaskView;
  runtimeNotice?: import("./codex-conversation-state/codex-conversation-state").CodexRuntimeNotice;
  userMessageOrigin?: import("./codex-conversation-state/codex-conversation-state").CodexUserMessageOrigin;
  heartbeatPrompt?: true;
  heartbeatReply?: import("./automation-heartbeat").AutomationHeartbeatReply;
  /** The provider moderated this final answer; it decides what replaces or follows the text. */
  answerModeration?: import("./codex-answer-moderation").CodexAnswerModerationNotice;
  userInputIntent?: import("./codex-conversation-state/codex-conversation-state").CodexUserMessageInputIntent;
  contextCompaction?: CodexContextCompactionView;
  thought?: CodexThoughtView;
  requestId?: CodexAppServerRequestId;
  fileChange?: CodexFileChangeView;
  markdownText?: string;
  goal?: boolean;
  hookFeedback?: boolean;
  /** Pictures the step brought back, in the order its tool returned them. */
  stepImages?: readonly CodexStepImage[];
  userAttachments?: CodexUserAttachment[];
  unavailableImages?: readonly CodexUnavailableImage[];
  importedImages?: readonly CodexImportedMarkdownImage[];
  commentAttachments?: CodexReviewDiffCommentAttachment[];
  textSelections?: import("./thread-text-selection").ThreadTextSelectionContext;
  pageReferences?: readonly import("./page-reference").PageReference[];
  deliveryStatus?: "not-sent" | "pending" | "unknown";
  steeringStatus?: CodexSteeringStatus;
  steeringInput?: CodexSteeringUserInput[];
  steeringCompareKey?: string;
  steeringRestoreMessage?: CodexSteeringRestoreMessage;
  steeringTargetTurnId?: string | null;
  steeringTargetTurnStartedAtMs?: number | null;
  acceptedUserMessageItemId?: string;
  additionalDetails?: string | null;
  recovery?: import("./conversation-recovery").ConversationRecovery;
  asyncQuestion?: import("./codex-async-user-input").CodexAsyncQuestion;
  questionReplies?: import("./codex-async-user-input").CodexAsyncQuestionReply[];
  userInputQuestions?: CodexUserInputQuestion[];
  userInputAnswers?: Record<string, string[]>;
  /** The Agent conversation that answered this question or question reply. */
  respondedBy?: import("./codex-question-response").CodexQuestionResponder;
  rawItem?: unknown;
  createdAt: number;
  updatedAt: number;
}

export interface CodexTranscriptEntry extends CodexCommandExecutionAttachmentFields {
  /** Execution-owned detail revision; independent of display time. */
  outputVersion?: string;
  /** Owner-bound lazy output, separate from the resident transcript and its byte budget. */
  toolOutputReference?: import("./agent-tool-output").AgentToolOutputReference;
  threadId: string;
  turnId: string | null;
  entryId?: string;
  itemId: string;
  /** Canonical raw owner or proven native opening alias; absent for uncorrelated app-owned overlays. */
  rawItemId?: string;
  /** Canonical raw discriminant used to stabilize aliased display rows without reparsing raw payloads. */
  rawItemType?: string;
  type: string;
  kind: CodexTranscriptEntryKind;
  semanticKind?: CodexSemanticItemKind;
  assistantPhase?: string;
  timeLabel?: string;
  status?: CodexTranscriptEntryStatus;
  role?: "user" | "assistant";
  source?: CodexTranscriptEntrySource;
  sequence?: number;
  toolCall?: CodexToolCallView;
  mcpToolCall?: CodexMcpToolCallView;
  dynamicToolCall?: CodexDynamicToolCallView;
  automationUpdate?: AutomationUpdateView;
  webSearch?: CodexWebSearchView;
  generatedImage?: CodexGeneratedImageView;
  subagentActivity?: CodexSubagentActivityView;
  delegatedTask?: CodexDelegatedTaskView;
  runtimeNotice?: import("./codex-conversation-state/codex-conversation-state").CodexRuntimeNotice;
  userMessageOrigin?: import("./codex-conversation-state/codex-conversation-state").CodexUserMessageOrigin;
  heartbeatPrompt?: true;
  heartbeatReply?: import("./automation-heartbeat").AutomationHeartbeatReply;
  /** The provider moderated this final answer; it decides what replaces or follows the text. */
  answerModeration?: import("./codex-answer-moderation").CodexAnswerModerationNotice;
  userInputIntent?: import("./codex-conversation-state/codex-conversation-state").CodexUserMessageInputIntent;
  contextCompaction?: CodexContextCompactionView;
  thought?: CodexThoughtView;
  requestId?: CodexAppServerRequestId;
  fileChange?: CodexFileChangeView;
  markdownText?: string;
  goal?: boolean;
  hookFeedback?: boolean;
  /** Pictures the step brought back, in the order its tool returned them. */
  stepImages?: readonly CodexStepImage[];
  userAttachments?: CodexUserAttachment[];
  unavailableImages?: readonly CodexUnavailableImage[];
  importedImages?: readonly CodexImportedMarkdownImage[];
  commentAttachments?: CodexReviewDiffCommentAttachment[];
  textSelections?: import("./thread-text-selection").ThreadTextSelectionContext;
  pageReferences?: readonly import("./page-reference").PageReference[];
  deliveryStatus?: "not-sent" | "pending" | "unknown";
  steeringStatus?: CodexSteeringStatus;
  steeringInput?: CodexSteeringUserInput[];
  steeringCompareKey?: string;
  steeringRestoreMessage?: CodexSteeringRestoreMessage;
  steeringTargetTurnId?: string | null;
  steeringTargetTurnStartedAtMs?: number | null;
  acceptedUserMessageItemId?: string;
  additionalDetails?: string | null;
  recovery?: import("./conversation-recovery").ConversationRecovery;
  asyncQuestion?: import("./codex-async-user-input").CodexAsyncQuestion;
  questionReplies?: import("./codex-async-user-input").CodexAsyncQuestionReply[];
  userInputQuestions?: CodexUserInputQuestion[];
  userInputAnswers?: Record<string, string[]>;
  /** The Agent conversation that answered this question or question reply. */
  respondedBy?: import("./codex-question-response").CodexQuestionResponder;
  rawItem?: unknown;
  createdAt: number;
  updatedAt: number;
}

export interface CodexThreadDetail extends CodexThreadSummary {
  latestCollaborationMode?: CodexCollaborationModeState;
  latestThreadSettings?: CodexConversationThreadSettings | null;
  turns: CodexTurnSummary[];
  transcript: CodexTranscriptEntry[];
}

export interface CodexConversationItem extends CodexTranscriptEntry {
  requestId?: CodexAppServerRequestId;
}

export interface CodexConversationTurn extends CodexTurnSummary {
  /** Historical content is available, but its native terminal outcome was never observed. */
  outcomeUnknown?: true;
  items: CodexConversationItem[];
}

export interface CodexConversationTurnPagination {
  source?: NonNullable<CodexCanonicalConversationState["turnsPagination"]>["source"];
  olderCursor: string | null;
  backwardsCursor: string | null;
  oldestLoadedTurnId: string | null;
  isLoadingOlder: boolean;
  hasLoadedOldest: boolean;
  loadedTurnCount: number;
  itemsView: CodexAppServerTurnItemsView;
}

export type CodexApprovalKind = "command" | "file";
export type CodexNetworkApprovalContext = ProtocolNetworkApprovalContext;

export type CodexNetworkPolicyAmendment = CodexAppServerNetworkPolicyAmendment;

export interface CodexApprovalRequest {
  type: "approval";
  requestId: CodexAppServerRequestId;
  kind: CodexApprovalKind;
  projectId: string | null;
  threadId: string;
  turnId: string;
  itemId: string;
  approvalId?: string | null;
  approvalRequestId?: CodexAppServerRequestId | null;
  callId?: string | null;
  reason?: string;
  command?: string;
  cwd?: string;
  approvalReason?: string;
  cmd?: string[];
  networkApprovalContext?: CodexNetworkApprovalContext | null;
  proposedExecpolicyAmendment?: ProtocolExecPolicyAmendment | null;
  proposedNetworkPolicyAmendments?: CodexNetworkPolicyAmendment[] | null;
  availableDecisions?: string[] | null;
  defaultToNo?: boolean;
  suppressAlwaysAllowRule?: boolean;
  grantRoot?: string | null;
  commandActions?: CodexCommandAction[] | null;
  createdAt: number;
}

export type CodexUserInputOption = CodexAppServerUserInputOption;

export interface CodexUserInputQuestion {
  /** A provider may ask for several choices in one question. */
  multiSelect?: boolean;
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret?: boolean;
  otherPlaceholder?: string;
  initialAnswer?: string;
  required?: boolean;
  options?: CodexUserInputOption[];
}

export interface CodexUserInputRequest {
  type: "userInput";
  /** The execution owner determines which request controls may be used. */
  executionOwner?: "agent-runtime";
  requestId: CodexAppServerRequestId;
  projectId: string | null;
  threadId: string;
  /** Session-origin questions retain unknown Turn attribution. */
  turnId: string | null;
  itemId: string;
  questions: CodexUserInputQuestion[];
  isBlocking: boolean;
  autoResolutionMs?: number | null;
  createdAt: number;
}

export interface CodexOptionPickerOption {
  label: string;
  description: string | null;
}

/** Renderer view model projected from the canonical raw request plane. */
export interface CodexOptionPickerRequest {
  type: "optionPicker";
  requestId: CodexAppServerRequestId;
  projectId: string | null;
  threadId: string;
  turnId: string;
  itemId: string;
  question: string;
  options: CodexOptionPickerOption[];
  allowMultiple: boolean;
  submitLabel: string | null;
  skipLabel: string | null;
  createdAt: number;
}

export type CodexCanonicalInteractivePendingRequest =
  | CodexUserInputRequest
  | CodexOptionPickerRequest;

export interface CodexPlanImplementationServerRequest {
  type: "implementPlan";
  requestId: CodexAppServerRequestId;
  projectId: string | null;
  threadId: string;
  turnId: string;
  itemId: string;
  planContent: string;
  createdAt: number;
}

export type CodexPlanImplementationRequest = CodexPlanImplementationServerRequest;

export interface CodexMcpServerElicitationRequest {
  type: "mcpServerElicitation";
  requestId: CodexAppServerRequestId;
  projectId: string | null;
  threadId: string;
  turnId: string;
  itemId: string;
  kind: "generic" | "mcpToolCall" | "toolSuggestion";
  mode: "form" | "openai/form" | "url";
  serverName: string;
  message: string;
  url?: string;
  elicitationId?: string;
  requestedSchema?: unknown;
  meta?: unknown;
  createdAt: number;
}

export type CodexMcpServerElicitationAction = CodexAppServerMcpServerElicitationAction;
export type CodexMcpServerElicitationResponse = CodexAppServerMcpServerElicitationRequestResponse;

export interface CodexPermissionRequest {
  type: "permissionRequest";
  requestId: CodexAppServerRequestId;
  projectId: string | null;
  threadId: string;
  turnId: string;
  itemId: string;
  cwd: string;
  reason: string | null;
  permissions: CodexAppServerPermissionsRequestApprovalParams["permissions"];
  response: CodexAppServerPermissionsRequestApprovalResponse | null;
  completed: boolean;
  createdAt: number;
}

export interface CodexPendingSteer {
  steerId: string;
  threadId: string;
  turnId: string;
  prompt: string;
  createdAt: number;
}

export interface CodexBackgroundTerminalRow {
  id: string;
  turnId: string;
  command: string;
  cwd: string | null;
  processId?: number | string | null;
  previewLine: string | null;
}

export type CodexBackgroundProcessRecordSource = "app-server" | "terminal-action";

export type CodexBackgroundProcessStatus = "running" | "not-found";

export interface CodexBackgroundProcessRecord {
  id: string;
  threadId: string;
  threadTitle: string | null;
  itemId: string;
  turnId: string | null;
  command: string;
  cwd: string | null;
  processId: string | null;
  osPid: number | null;
  terminalSessionId: string | null;
  source: CodexBackgroundProcessRecordSource;
  startedAtMs: number;
  updatedAtMs: number;
}

export interface CodexBackgroundProcessRow extends CodexBackgroundProcessRecord {
  status: CodexBackgroundProcessStatus;
  terminal: CodexAppServerThreadBackgroundTerminal | null;
  terminalSession: TerminalSessionSnapshot | null;
}

export interface CodexBackgroundProcessRunActionInput {
  threadId: string;
  threadTitle?: string | null;
  itemId: string;
  turnId?: string | null;
  command: string;
  cwd: string;
  terminalSessionId: string;
}

export type ReviewDiffSourceKind =
  | "last-turn"
  | "unstaged"
  | "staged"
  | "branch"
  | "commit"
  | "pull-request";

export type GitReviewSource = "unstaged" | "staged" | "branch" | "commit";

export interface GitReviewSnapshotRequest {
  cwd: string;
  source: GitReviewSource;
  baseRef?: string | null;
  commitSha?: string | null;
  hideWhitespace?: boolean;
  operationSource?: string | null;
  requestId?: string | null;
  snapshotGeneration?: number | null;
  includeUntrackedFiles?: boolean;
}

export interface GitReviewBranchCommitsRequest {
  cwd: string;
  baseBranch?: string | null;
  operationSource?: string | null;
  requestId?: string | null;
}

export interface GitReviewBranchCommit {
  sha: string;
  committedAt: string;
  subject: string;
}

export interface GitReviewBranchCommitsResult {
  cwd: string;
  baseBranch: string | null;
  commits: GitReviewBranchCommit[];
  errorMessage: string | null;
}

export type ReviewDiffFilter = "last-turn" | GitReviewSource | "pull-request";

export type ReviewDiffSourceDescriptor =
  | { kind: "last-turn" }
  | { kind: "unstaged" }
  | { kind: "staged" }
  | { kind: "branch"; baseBranch?: string | null }
  | { kind: "commit"; commitSha: string; title?: string | null }
  | { kind: "pull-request"; prNumber: number; baseBranch?: string | null };

export interface ReviewPanelTabStateV1 {
  version: 1;
  source: ReviewDiffSourceDescriptor;
  diffMode: "unified" | "split";
  fileTreeOpen: boolean;
  sidePaneWidth: number;
  hideWhitespace: boolean;
  wrap: boolean;
  richPreview: boolean;
  fullFile: boolean;
  selectedPath: string | null;
  filter: string;
  expandedPaths: string[];
}

export type GitReviewFileStatus =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "type-changed"
  | "unmerged"
  | "untracked";

export type ReviewDiffLoadStatus =
  | "loading"
  | "loaded"
  | "load-failed"
  | "timed-out"
  | "diff-too-large"
  | "binary"
  | "unsupported";

export type GitApplyPatchTarget = "staged" | "unstaged";

export type GitApplyPatchStatus = "success" | "partial-success" | "error";

export interface GitReviewFileSummary {
  path: string;
  previousPath: string | null;
  status: GitReviewFileStatus;
  rawStatus: string | null;
  oldOid: string | null;
  newOid: string | null;
  revision: string | null;
  additions: number | null;
  deletions: number | null;
  safety: ReviewFileSafety;
  /** null means repository attributes could not be resolved safely. */
  generated?: boolean | null;
}

export interface GitReviewSnapshot {
  cwd: string;
  source: GitReviewSource;
  patch: string;
  files: GitReviewFileSummary[];
  isGitRepository: boolean;
  baseRef: string | null;
  currentBranch: string | null;
  defaultBranch: string | null;
  errorMessage: string | null;
  snapshotGeneration: number;
}

export interface ReviewDiffEntry extends GitReviewFileSummary {
  diff: string;
  loadStatus: ReviewDiffLoadStatus;
  renderKey: string;
  diffBytes: number;
  diffError: string | null;
  canApplyPatchActions: boolean;
  changedBytes: number;
  tooLarge: boolean;
  tooLargeReason: string | null;
}

export interface ReviewDiffRequest {
  cwd: string;
  source: GitReviewSource;
  sourceDescriptor?: ReviewDiffSourceDescriptor;
  files?: GitReviewDiffFileRequest[];
  baseRef?: string | null;
  baseBranch?: string | null;
  commitSha?: string | null;
  hideWhitespace?: boolean;
  hostConfig?: Record<string, unknown> | null;
  operationSource?: string | null;
  requestId?: string | null;
  snapshotGeneration: number;
}

export interface GitReviewDiffFileRequest {
  path: string;
  previousPath?: string | null;
  status: GitReviewFileStatus;
  revision?: string | null;
}

export interface ReviewDiffSuccessResult {
  type: "success";
  cwd: string;
  source: GitReviewSource;
  patch: string;
  files: ReviewDiffEntry[];
  isGitRepository: boolean;
  baseRef: string | null;
  currentBranch: string | null;
  defaultBranch: string | null;
  errorMessage: string | null;
  snapshotGeneration: number;
}

export type ReviewDiffResult =
  | ReviewDiffSuccessResult
  | {
      type: "stale-snapshot";
      source: GitReviewSource;
    };

export interface GitReviewPatchRequest {
  cwd: string;
  source: GitReviewSource;
  baseRef?: string | null;
  baseBranch?: string | null;
  commitSha?: string | null;
  hostConfig?: Record<string, unknown> | null;
  operationSource?: string | null;
  requestId?: string | null;
}

export type GitReviewPatchDiff =
  | {
      type: "success";
      unifiedDiff: string;
      unifiedDiffBytes: number;
    }
  | {
      type: "error";
      errorMessage: string | null;
      outputLimitExceeded: boolean;
    };

export interface GitReviewPatchResult {
  cwd: string;
  source: GitReviewSource;
  diff: GitReviewPatchDiff;
  isGitRepository: boolean;
  baseRef: string | null;
  currentBranch: string | null;
  defaultBranch: string | null;
  errorMessage: string | null;
}

export interface BranchDiffStatsRequest {
  cwd: string;
  baseRef?: string | null;
  baseBranch?: string | null;
  commitSha?: string | null;
  hideWhitespace?: boolean;
  includeUntrackedFiles?: boolean;
  requestId?: string | null;
}

export interface BranchDiffStatsResult {
  cwd: string;
  baseRef: string | null;
  files: GitReviewFileSummary[];
  fileCount: number;
  additions: number;
  deletions: number;
  untrackedFilesOmitted: number;
  isGitRepository: boolean;
  currentBranch: string | null;
  defaultBranch: string | null;
  errorMessage: string | null;
}

export interface GitReviewSummaryRequest {
  cwd: string;
  source: GitReviewSource;
  baseRef?: string | null;
  baseBranch?: string | null;
  commitSha?: string | null;
  hideWhitespace?: boolean;
  requestId?: string | null;
  includeUntrackedFiles?: boolean;
}

export interface GitReviewStageCounts {
  stagedFileCount: number;
  unstagedFileCount: number;
  untrackedFileCount: number;
}

export type GitReviewSummaryResult =
  | {
      type: "success";
      source: GitReviewSource;
      files: GitReviewFileSummary[];
      snapshotGeneration: number;
      stageCounts: GitReviewStageCounts;
      untrackedFilesOmitted: number;
    }
  | {
      type: "error";
      source: GitReviewSource;
      errorMessage: string | null;
    };

export interface GitReviewRepositoryMetadataRequest {
  cwd: string;
  requestId?: string | null;
}

export interface GitReviewRepositoryMetadataResult {
  cwd: string;
  root: string | null;
  gitDir: string | null;
  commonDir: string | null;
  isGitRepository: boolean;
  currentBranch: string | null;
  defaultBranch: string | null;
  originUrl: string | null;
  errorMessage: string | null;
}

export interface GitReviewBaseBranchRequest {
  cwd: string;
  requestId?: string | null;
}

export interface GitReviewBaseBranchResult {
  cwd: string;
  local: string | null;
  remote: string | null;
  errorMessage: string | null;
}

export interface GitBranchMetadataRequest {
  cwd: string;
}

export interface GitBranchMutationInput {
  cwd: string;
  branch: string;
}

export interface GitBranchMetadataResult {
  currentBranch: string | null;
  defaultBranch: string | null;
  branches: string[];
  /** Full refs, for example refs/remotes/origin/main. */
  remoteBranchRefs?: string[];
}

export type GitReviewLiveQuery =
  | {
      method: "stable-metadata";
      params: GitReviewRepositoryMetadataRequest;
    }
  | {
      method: "status-summary";
      params: import("./git-review").GitStatusSummaryRequest;
    }
  | {
      method: "review-summary";
      params: GitReviewSummaryRequest;
    }
  | {
      method: "branch-diff-stats";
      params: BranchDiffStatsRequest;
    }
  | {
      method: "branch-commits";
      params: GitReviewBranchCommitsRequest;
    }
  | {
      method: "base-branch";
      params: GitReviewBaseBranchRequest;
    }
  | {
      method: "branch-metadata";
      params: GitBranchMetadataRequest;
    };

export type GitReviewLiveQueryMethod = GitReviewLiveQuery["method"];

export interface GitReviewLiveSubscriptionInput {
  subscriptionId: string;
  query: GitReviewLiveQuery;
}

export interface GitReviewLiveSubscriptionStopInput {
  subscriptionId: string;
}

export type GitReviewLiveQueryResult =
  | {
      method: "stable-metadata";
      result: GitReviewRepositoryMetadataResult;
    }
  | {
      method: "status-summary";
      result: import("./git-review").GitStatusSummaryResult;
    }
  | {
      method: "review-summary";
      result: GitReviewSummaryResult;
    }
  | {
      method: "branch-diff-stats";
      result: BranchDiffStatsResult;
    }
  | {
      method: "branch-commits";
      result: GitReviewBranchCommitsResult;
    }
  | {
      method: "base-branch";
      result: GitReviewBaseBranchResult;
    }
  | {
      method: "branch-metadata";
      result: GitBranchMetadataResult;
    };

export type GitReviewLiveEvent =
  | ({
      type: "git-live-query-updated";
      subscriptionId: string;
      generation: number;
      requiresRecovery: boolean;
      phase: "tracked" | "complete";
    } & GitReviewLiveQueryResult)
  | {
      type: "git-live-query-failed";
      subscriptionId: string;
      generation: number;
      requiresRecovery: boolean;
      method: GitReviewLiveQueryMethod;
      errorMessage: string;
    };

export interface GitActionStatusRequest {
  cwd: string;
}

export interface GitActionStatusResult {
  cwd: string;
  isGitRepository: boolean;
  currentBranch: string | null;
  defaultBranch: string | null;
  upstreamBranch: string | null;
  remotes: string[];
  hasHeadCommit: boolean;
  hasStagedChanges: boolean;
  hasUnstagedChanges: boolean;
  hasUntrackedFiles: boolean;
  hasUncommittedChanges: boolean;
  commitsAhead: number;
  canCommit: boolean;
  canPush: boolean;
  pushNeedsUpstream: boolean;
  errorMessage: string | null;
}

export type GitCommitNextStep = "commit" | "commit-and-push";

export interface GitCommitMessageGenerateInput {
  cwd: string;
  chatThreadId?: string;
  draftMessage?: string;
  includeUnstaged?: boolean;
  operationId?: string;
}

export interface GitCommitMessageGenerateResult {
  cwd: string;
  status: "success" | "error";
  message: string | null;
  stderr: string;
  errorMessage: string | null;
  errorCode?: import("@nodex/agent-runtime/git-draft").GitDraftFailureCode;
}

export interface GitPullRequestMessageGenerateInput {
  cwd: string;
  chatThreadId?: string;
  title?: string | null;
  body?: string | null;
  headBranch?: string | null;
  baseBranch?: string | null;
  operationId?: string;
}

export interface GitPullRequestMessageGenerateResult {
  cwd: string;
  status: "success" | "error";
  title: string | null;
  body: string | null;
  stderr: string;
  errorMessage: string | null;
  errorCode?: import("@nodex/agent-runtime/git-draft").GitDraftFailureCode;
}

export interface GitCommitInput {
  cwd: string;
  chatThreadId?: string;
  message: string;
  includeUnstaged?: boolean;
  nextStep?: GitCommitNextStep;
  operationId?: string;
}

export interface GitPushInput {
  cwd: string;
  force?: boolean;
  operationId?: string;
}

export interface GitActionCancelInput {
  operationId: string;
}

export interface GitActionCancelResult {
  canceled: boolean;
}

export interface GitActionMutationResult {
  cwd: string;
  status: "success" | "error";
  branch: string | null;
  stdout: string;
  stderr: string;
  errorMessage: string | null;
  errorCode?: import("@nodex/agent-runtime/git-draft").GitDraftFailureCode;
}

export interface GitMergeBaseRequest {
  cwd: string;
  gitRoot?: string | null;
  baseBranch: string;
}

export interface GitMergeBaseResult {
  cwd: string;
  baseBranch: string;
  mergeBaseSha: string | null;
  errorMessage: string | null;
}

export type CodexReviewTarget = CodexAppServerReviewTarget;
export type CodexReviewStartParams = CodexAppServerReviewStartParams;
export type CodexReviewStartResponse = CodexAppServerReviewStartResponse;

export interface GitReviewCatFileRequest {
  oid: string | null;
  path: string;
  fallbackToDisk?: boolean;
}

export type GitCatFileResult =
  | { type: "success"; lines: readonly string[] }
  | { type: "error"; error: { type: "not-found" | "unknown" } }
  | {
      type: "error";
      error: { type: "too-large"; limitBytes: number };
    };

export interface GitReviewCatFileInput {
  cwd: string;
  snapshotGeneration: number;
  requests: GitReviewCatFileRequest[];
}

export interface GitReviewCatFileOutput {
  snapshotGeneration: number;
  results: GitCatFileResult[];
}

export interface GitReviewSearchInput {
  cwd: string;
  source: GitReviewSource;
  query: string;
  baseBranch?: string | null;
  commitSha?: string | null;
  requestId?: string | null;
}

export interface GitReviewSearchSnippet {
  before: string;
  match: string;
  after: string;
}

export interface GitReviewSearchMatch {
  path: string;
  hunkId: "path" | `${number}`;
  lineStart: number;
  lineEnd: number;
  start: number;
  end: number;
  snippet: GitReviewSearchSnippet;
}

export type GitReviewSearchResult =
  | {
      type: "success";
      source: GitReviewSource;
      query: string;
      matches: GitReviewSearchMatch[];
      totalMatches: number;
      isCapped: boolean;
    }
  | {
      type: "error";
      source: GitReviewSource;
      query: string;
    };

export interface GitApplyPatchInput {
  cwd: string;
  diff: string;
  target: GitApplyPatchTarget;
  revert?: boolean;
  operationSource?: "thread_diff" | "review";
}

export interface GitApplyPatchResult {
  status: GitApplyPatchStatus;
  appliedPaths: string[];
  skippedPaths: string[];
  conflictedPaths: string[];
  errorCode: string | null;
  errorMessage: string | null;
}

export interface GitReviewCancelInput {
  requestId: string;
}

export interface GitReviewBlameInput {
  cwd: string;
  path: string;
  ref?: string | null;
}

export interface GitReviewBlameLine {
  line: number;
  commitSha: string;
  author: string | null;
  authorTime: number | null;
  summary: string | null;
}

export interface GitReviewBlameResult {
  cwd: string;
  path: string;
  ref: string | null;
  lines: GitReviewBlameLine[];
  errorMessage: string | null;
}

export type GhCliAvailability =
  | "available"
  | "missing-gh"
  | "not-authenticated"
  | "missing-remote"
  | "error";

export interface GhPrStatusRequest {
  cwd: string;
  headBranch?: string;
  prNumber?: number | null;
}

export interface GhPrStatusResult {
  headBranch?: string | null;
  headRepositoryUrl?: string | null;
  cwd: string;
  available: boolean;
  status: "ready" | "disabled" | "error";
  disabledReason: GhCliAvailability | null;
  prNumber: number | null;
  title: string | null;
  url: string | null;
  state: string | null;
  mergeStateStatus: string | null;
  message: string | null;
}

export interface GhPrCreateInput {
  cwd: string;
  title: string;
  body?: string | null;
  base?: string | null;
  head?: string | null;
  draft?: boolean;
}

export interface GhPrMutationResult {
  cwd: string;
  available: boolean;
  disabledReason: GhCliAvailability | null;
  url: string | null;
  message: string | null;
}

export interface CodexConversationChildThreadMetadata {
  nickname?: string | null;
  displayName?: string | null;
  name?: string | null;
  model?: string | null;
  agentRole?: string | null;
}

export interface CodexConversationChildMembership {
  /** Native task observation; this ID does not acquire Core Thread authority. */
  task?: import("./agent-conversation").AgentConversationTask;
  /** The delegated task carrying this child's current turn, where its execution owner tracks tasks. */
  taskId?: string;
  /** Every resident task that carried one of this child's turns, in arrival order. */
  taskIds?: readonly string[];
  /** The Agent that runs this child, where its execution owner reports it. */
  agent?: import("./conversation-identity").ConversationAgent | null;
  /** Undefined means unavailable; null authoritatively clears the selected pending request. */
  pendingRequest?: {
    request: CodexConversationLiveRequest;
    requestItem: CodexConversationItem | null;
  } | null;
  threadId: string;
  parentThreadId: string;
  role: "childApproval" | "backgroundChild";
  actorName?: string;
  displayName?: string | null;
  thread?: CodexConversationChildThreadMetadata | null;
  agentRole?: string | null;
  agentPath?: string | null;
  createdAtMs?: number | null;
  updatedAtMs?: number | null;
  statusType?: CodexThreadStatusType;
  showInlineActivity?: boolean;
}

export interface CodexConversationCapabilityFlags {
  /** Runtime exact rewind eligibility. Native Codex Turns use their native turn boundary. */
  editableUserTurnIds?: readonly string[];
  /** Why a person's own message cannot be edited, by its Turn, where an edit is refused. */
  userTurnEditRefusals?: Readonly<Record<string, string>>;
  canEditUserTurns: boolean;
  canForkFromTurn: boolean;
  canSearch: boolean;
  canCollapseTurns: boolean;
}

export type CodexConversationServerRequest =
  | CodexApprovalRequest
  | CodexUserInputRequest
  | CodexMcpServerElicitationRequest
  | CodexPermissionRequest
  | CodexPlanImplementationServerRequest;

export type CodexConversationLiveRequest =
  | CodexConversationServerRequest
  | CodexOptionPickerRequest;

export interface CodexConversationSnapshot extends CodexThreadSummary {
  /** Current context occupancy is distinct from token billing totals. */
  contextUsage?: {
    used: number;
    size: number;
    cost?: { amount: number; currency: string } | null;
  } | null;
  latestCollaborationMode?: CodexCollaborationModeState;
  latestThreadSettings?: CodexConversationThreadSettings | null;
  latestTokenUsageInfo?: CodexThreadTokenUsage | null;
  /**
   * The goal as every Agent reports it. Runtime chats set it; native Codex conversations keep
   * theirs in `threadGoal`, and `selectConversationGoal` reads either.
   */
  goal?: import("./conversation-goal").ConversationGoal | null;
  threadGoal?: CodexAppServerThreadGoal | null;
  completedThreadGoal?: CodexAppServerThreadGoal | null;
  threadGoalResumeConfirmation?: CodexAppServerThreadGoal | null;
  resumeState: CodexConversationResumeState;
  turnPagination?: CodexConversationTurnPagination;
  /** Per-Turn item residency; absent means the legacy all-items-loaded projection. */
  turnItemsPaginationById?: Readonly<
    Record<
      string,
      import("./codex-conversation-state/codex-history-topology").CodexHistoryTurnItemsPagination
    >
  >;
  /** Sparse resident-history ordering; content keys address `turns`, gaps address boundaries. */
  historyRows?: readonly import("./codex-conversation-state/codex-history-topology").CodexHistoryRow[];
  /** Main-owned Conversation Entity generation; prevents delayed renderer writes from ABA reuse. */
  conversationEntityGeneration?: number;
  /** Fences page requests against replacement history topology. */
  historyTopologyGeneration?: number;
  /** Monotonic acknowledgement fence for bounded history mutations within one topology. */
  historyMutationRevision?: number;
  turns: CodexConversationTurn[];
  /** Lossless event document for owner/no-owner canonical reducer handoff. */
  canonicalState?: CodexCanonicalConversationState | null;
  /**
   * Ordered raw request authority. `requests` remains the temporary UI
   * projection until the request projection milestone removes that adapter.
   */
  canonicalRequests?: CodexCanonicalServerRequest[];
  /** App-side unread state is independent from the protocol thread snapshot. */
  hasUnreadTurn?: boolean;
  /** Exact explicit-read side effect; absent hydrated values read as zero. */
  unreadMessageCount?: number;
  requests: CodexConversationServerRequest[];
  queuedFollowUps: import("./codex-queued-follow-up-state").CodexQueuedFollowUpProjection;
  pendingSteers: CodexPendingSteer[];
  backgroundTerminalRows: CodexBackgroundTerminalRow[];
  capabilityFlags: CodexConversationCapabilityFlags;
}

/** Renderer-owned handle for an explicit, generation-fenced complete-history export. */
export interface CodexConversationHistoryExportStartResult {
  jobId: string;
  mode: "paginated" | "resident";
  completedTurnCount: number;
  /** Paginated app-server history does not currently expose an exact total. */
  totalTurnCount: number | null;
}

/** One bounded export page. Pages are never installed into the resident conversation snapshot. */
export interface CodexConversationHistoryExportNextResult {
  jobId: string;
  turn: CodexConversationTurn | null;
  completedTurnCount: number;
  totalTurnCount: number | null;
  done: boolean;
}

/** Status evidence accepted by the Directory; shared visible rows narrow away unknown. */
export type CodexSubagentOverviewStatus = "active" | "waiting" | "done" | "unknown";

/**
 * Metadata-only child row. Transcript text is intentionally absent: opening a
 * selected child is the sole boundary that may attach its sparse history.
 */
export interface CodexSubagentOverviewRow {
  /** Durable child identity; null for task observations without a child Thread. */
  identityThreadId: string | null;
  parentTurnKey?: string | null;
  conversationId?: string;
  parentConversationId?: string;
  showInlineActivity?: boolean;
  lastAssistantMessageAtMs?: number | null;
  recencyAtMs?: number;
  isCurrentParentTurn?: boolean;
  threadId: string;
  parentThreadId: string | null;
  displayName: string;
  actorName: string | null;
  agentRole: string | null;
  /** The Agent running this subagent, when the execution owner reports it. */
  agent?: import("./conversation-identity").ConversationAgent | null;
  spawnModel: string | null;
  objective: string | null;
  status: CodexSubagentOverviewStatus;
  statusSummary: string | null;
  startedAtMs: number | null;
  lastActivityAtMs: number | null;
  completedAtMs: number | null;
  diffStats: {
    linesAdded: number;
    linesRemoved: number;
  } | null;
  canOpen: boolean;
  canStop?: boolean;
  canInteract: boolean;
}

export interface CodexSubagentOverviewSection {
  rows: CodexSubagentOverviewRow[];
  /** Number of positive facts currently indexed for this section. */
  knownCount: number;
  /** Null until discovery is complete; never infer a total from an incomplete pass. */
  totalCount: number | null;
  continuation: string | null;
}

/** One generation-fenced, revisioned and bounded root overview projection. */
export interface CodexSubagentOverviewWindow {
  /** Complete source-order shared rows; display sections have independent recency ordering. */
  rows?: CodexSubagentOverviewRow[];
  rootThreadId: string;
  revision: number;
  generation: number;
  completeness: "complete" | "incomplete";
  active: CodexSubagentOverviewSection;
  done: CodexSubagentOverviewSection;
}

export interface CodexSubagentOverviewReadInput {
  rootThreadId: string;
  mode: "initial" | "expanded";
  expectedHostId?: string;
}

export interface CodexSelectedSubagentHydrateInput {
  rootThreadId: string;
  threadId: string;
  expectedHostId?: string;
}

export interface CodexSelectedSubagentHydrateResult {
  rootThreadId: string;
  threadId: string;
  revision: number;
  fidelity: "residentSparse" | "attachedSparse" | "metadata";
  checkpoint: string | null;
  canInteract: boolean;
  outcome: "ready" | "unavailable" | "failed";
  errorMessage: string | null;
}

export type CodexConversationPatchPathSegment = string | number;

export interface CodexConversationStateUpdate {
  op: "add" | "replace" | "remove";
  path: CodexConversationPatchPathSegment[];
  value?: unknown;
}

export type CodexThreadStartProgressPhase =
  | "creatingWorktree"
  | "runningSetup"
  | "startingThread"
  | "ready"
  | "failed";

export type CodexThreadStartProgressStream = "info" | "stdout" | "stderr";

export type CodexEvent =
  | {
      type: "createdThreadTargetChanged";
      hostId: string;
      threadId: string;
      clientThreadId?: string;
    }
  | { type: "queuedMessageStateChanged" }
  | { type: "connection"; connection: CodexConnectionState }
  | { type: "account"; account: CodexAccountSnapshot }
  | { type: "dictationState"; state: CodexDictationStateSnapshot }
  | { type: "rateLimits"; rateLimits: CodexRateLimitsSnapshot | null }
  | { type: "skillsChanged" }
  | { type: "appsUpdated"; apps: ProtocolAppInfo[] }
  | { type: "threadSummary"; thread: CodexThreadSummary }
  | { type: "subagentOverviewInvalidated"; rootThreadId: string }
  | { type: "threadDeleted"; hostId: string; threadId: string }
  | { type: "threadArchivedState"; threadId: string; archived: boolean }
  | { type: "automationChanged"; event: AutomationChangedEvent }
  | { type: "automationRunsUpdated"; event: AutomationRunsUpdatedEvent }
  | {
      type: "threadStatus";
      threadId: string;
      statusType: CodexThreadStatusType;
      statusActiveFlags: CodexThreadActiveFlag[];
    }
  | { type: "turn"; turn: CodexTurnSummary }
  | { type: "approvalRequested"; request: CodexApprovalRequest }
  | { type: "userInputRequested"; request: CodexUserInputRequest }
  | { type: "userInputResolved"; requestId: CodexAppServerRequestId }
  | {
      type: "threadStartProgress";
      launchId: string;
      projectId: string | null;
      sessionId: string | null;
      runInTarget: PageRunInTarget;
      threadId?: string | null;
      phase: CodexThreadStartProgressPhase;
      message: string;
      stream?: CodexThreadStartProgressStream;
      outputDelta?: string;
      clearOutput?: boolean;
      updatedAt: number;
    }
  | { type: "error"; message: string; detail?: string };

export type CodexPendingThreadRequest =
  | CodexApprovalRequest
  | CodexUserInputRequest
  | CodexPlanImplementationRequest;

export type CodexSharedObject =
  | {
      objectType: "connection";
      objectId: "connection";
      value: CodexConnectionState;
    }
  | {
      objectType: "account";
      objectId: "account";
      value: CodexAccountSnapshot;
    }
  | {
      objectType: "rateLimits";
      objectId: "rateLimits";
      value: CodexRateLimitsSnapshot | null;
    }
  | {
      objectType: "threadSummary";
      objectId: string;
      value: CodexThreadSummary;
    }
  | {
      objectType: "conversationChildMemberships";
      objectId: string;
      value: {
        parentThreadId: string;
        childMemberships: CodexConversationChildMembership[];
      };
    }
  | {
      objectType: "threadStartProgress";
      objectId: string;
      value: {
        launchId: string;
        projectId: string | null;
        sessionId: string | null;
        runInTarget: PageRunInTarget;
        threadId?: string | null;
        phase: CodexThreadStartProgressPhase;
        message: string;
        stream?: CodexThreadStartProgressStream;
        outputDelta?: string;
        clearOutput?: boolean;
        updatedAt: number;
      };
    };

export const CODEX_THREAD_OWNER_NOTIFICATION_METHODS = [
  "thread/started",
  "thread/name/updated",
  "thread/settings/updated",
  "thread/status/changed",
  "thread/tokenUsage/updated",
  "thread/goal/updated",
  "thread/goal/cleared",
  "turn/started",
  "turn/completed",
  "turn/diff/updated",
  "turn/plan/updated",
  "model/safetyBuffering/updated",
  "hook/started",
  "hook/completed",
  "item/autoApprovalReview/started",
  "item/autoApprovalReview/completed",
  "guardianWarning",
  "item/started",
  "item/completed",
  "item/agentMessage/delta",
  "item/plan/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/summaryPartAdded",
  "item/reasoning/textDelta",
  "item/commandExecution/outputDelta",
  "item/commandExecution/terminalInteraction",
  "item/fileChange/outputDelta",
  "item/fileChange/patchUpdated",
  "item/mcpToolCall/progress",
  "serverRequest/resolved",
  "model/rerouted",
  "error",
] as const satisfies readonly CodexAppServerServerNotification["method"][];

export type CodexThreadOwnerNotificationMethod =
  (typeof CODEX_THREAD_OWNER_NOTIFICATION_METHODS)[number];

export type CodexThreadOwnerNotification = Extract<
  CodexAppServerServerNotification,
  { method: CodexThreadOwnerNotificationMethod }
>;

const CODEX_THREAD_OWNER_NOTIFICATION_METHOD_SET: ReadonlySet<
  CodexAppServerServerNotification["method"]
> = new Set(CODEX_THREAD_OWNER_NOTIFICATION_METHODS);

export function isCodexThreadOwnerNotification(
  notification: CodexAppServerServerNotification,
): notification is CodexThreadOwnerNotification {
  return CODEX_THREAD_OWNER_NOTIFICATION_METHOD_SET.has(notification.method);
}

export function getCodexThreadOwnerNotificationThreadId(
  notification: CodexThreadOwnerNotification,
): string {
  if (notification.method === "thread/started") return notification.params.thread.id;
  return notification.params.threadId;
}

export type CodexMcpNotificationMessage = {
  type: "mcpNotification";
  hostId: string;
  notification: Extract<
    CodexAppServerServerNotification,
    { method: "item/commandExecution/outputDelta" }
  >;
};

export interface CodexNativeIngressIdentity {
  readonly hostId: string;
  readonly generation: number;
  readonly occurrenceId: string;
  readonly occurrenceToken: number;
}
export type CodexNativeNotificationMessage = CodexNativeIngressIdentity & {
  readonly type: "nativeNotification";
  readonly receivedAtMs?: number;
  readonly trace?: import("./codex-request-lifecycle").CodexRequestTraceContext | null;
  readonly notification: CodexAppServerServerNotification;
};
export type CodexNativeRequestMessage = CodexNativeIngressIdentity & {
  readonly type: "nativeRequest";
  readonly request: CodexCanonicalServerRequest;
};

export type CodexHostMessage =
  | CodexNativeNotificationMessage
  | CodexNativeRequestMessage
  | import("./codex-native-request-outcome").CodexNativeResponseMessage
  | import("./codex-native-request-outcome").CodexNativeDeliveryMessage
  | {
      type: "sharedObjectUpdated";
      hostId: string;
      object: CodexSharedObject;
    }
  | {
      type: "threadTitleUpdated";
      hostId: string;
      conversationId: string;
      title: string;
    }
  | {
      type: "threadReadStateChanged";
      hostId: string;
      conversationId: string;
      hasUnreadTurn: boolean;
    }
  | {
      /** Accepted read activity, independent of loaded history and status projections. */
      type: "threadReadActivity";
      hostId: string;
      conversationId: string;
      activity: { type: "turn-completed"; turnId: string } | { type: "request" };
    }
  | {
      type: "threadArchived";
      hostId: string;
      conversationId: string;
    }
  | {
      type: "threadDeleted";
      hostId: string;
      threadId: string;
    }
  | {
      type: "sidebarSyncUpdated";
      hostId: string;
      result: CodexSidebarSyncResult;
      reason: CodexSidebarRefreshReason;
    }
  | CodexMcpNotificationMessage
  | { type: "error"; hostId: string; message: string; detail?: string };

export type { AgentModelOption } from "./agent-model";
