use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::agent::AgentBackendBinding;
use crate::collection::{CollectionWindow, CollectionWindowAuthority, CollectionWindowRequest};
use crate::inbox::{
    ProjectWorkspaceInboxCounts, ProjectWorkspaceInboxDispatchAction,
    ProjectWorkspaceInboxDispatchContext, ProjectWorkspaceInboxDispatchWork,
    ProjectWorkspaceInboxEntryKind, ProjectWorkspaceInboxExecutionSelection,
    ProjectWorkspaceInboxFailureKind, ProjectWorkspaceInboxItem, ProjectWorkspaceInboxMessageEdit,
    ProjectWorkspaceInboxPageBasis, ProjectWorkspaceInboxScope, ProjectWorkspaceInboxStartRequest,
    ProjectWorkspaceInboxSuggestedDispatch, ProjectWorkspaceInboxSuggestionInput,
    ProjectWorkspaceInboxSuggestionMode, ProjectWorkspaceInboxSuggestionRequest,
    ProjectWorkspaceInboxSuggestionTitle, ProjectWorkspaceInboxSummary,
    ProjectWorkspaceInboxWindowFilter, SessionFollowUp,
};
use crate::{ModuleMutationReceipt, ModuleName, VersionedModuleContract};

pub const PROJECT_WORKSPACE_CONTRACT_VERSION: u32 = 100;

/// Retry-key admission shared by the application tools and native CLI.
pub const RETRY_KEY_MAX_SCALARS: usize = 128;

/// Application tools supply Host-verified provenance; CLI admission uses the bound Actor.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AppToolOperationRequest {
    pub provenance: Option<crate::agent::AgentTurnProvenance>,
    pub tool_name: String,
    pub idempotency_key: String,
    pub request_hash: String,
    /// CLI commands with state-dependent preflights can replay before resolving current state.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replay_module: Option<ModuleName>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AppToolOperationReplay {
    pub result: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document_owner: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AppToolOperationIdentity {
    pub operation_id: String,
    pub accepted_at_ms: i64,
    pub expires_at_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replay: Option<AppToolOperationReplay>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceSessionOrder {
    #[default]
    Conversation,
    Identity,
    /// Most recently settled first, within the requesting Member’s settled chats.
    Settlement,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceTaskPlacementScope {
    #[default]
    All,
    Builtin,
}

/// An explicit Library selection for a task window.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProjectWorkspaceTaskLibraryScope {
    All,
    Chosen {
        project_ids: Vec<String>,
        projectless: bool,
    },
    /// Every place except these Projects and, if requested, chats without a Project.
    Except {
        project_ids: Vec<String>,
        projectless: bool,
    },
}

/// Which chats a task list shows by the reader's own settlement state.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceTaskLifecycle {
    /// Open and settled chats.
    #[default]
    All,
    /// Chats still open for the reader.
    Open,
    /// Chats the reader settled.
    Settled,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AgentRuntimeBindingScope {
    All,
    Project { project_id: Option<String> },
    Temporary,
}

/// Person-owned durable execution policy. Space names the current Library.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ExecutionHoldScope {
    Page { page_id: String },
    Project { project_id: String },
    Space,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ExecutionHoldTarget {
    Page { page_id: String },
    Session { session_id: String },
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ExecutionHold {
    pub scope: ExecutionHoldScope,
    pub actor: String,
    pub revision: i64,
    pub paused_at: String,
}

/// The Member-relative reads used during an Agent's Inbox decision.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AgentInboxRead {
    Window {
        scope: ProjectWorkspaceInboxScope,
        filter: ProjectWorkspaceInboxWindowFilter,
        window: CollectionWindowRequest,
    },
    Entry {
        page_id: String,
    },
    DispatchContext {
        page_ids: Vec<String>,
    },
    DecisionReceipt {
        operation_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceRead {
    InboxRoutingConsent,
    AutomationAssessments {
        read: crate::automation_assessment::AutomationAssessmentRead,
    },
    ActivityWindow {
        scope: ProjectWorkspaceInboxScope,
        filter: crate::sources::ActivityFilter,
        window: CollectionWindowRequest,
    },
    Sources {
        read: crate::sources::SourceRead,
    },
    Waits {
        read: crate::waits::WaitRead,
    },
    HeldSessionWindow {
        after_session_id: Option<String>,
        limit: u32,
    },
    EffectiveExecutionHold {
        target: ExecutionHoldTarget,
    },
    ExecutionHolds {
        after_key: Option<String>,
        limit: u32,
    },
    PageTurn {
        page_id: String,
    },
    PageTurns {
        page_ids: Vec<String>,
    },
    SessionExecutionObserver {
        session_id: String,
    },
    SessionExecutionObservers {
        after_session_id: Option<String>,
        limit: u32,
    },
    PageWorkspace {
        page_id: String,
    },
    SessionWorkspace {
        session_id: String,
    },
    /// Existing Workspace owner, otherwise the Session's sole active work Page.
    /// Ordinary related Pages never select a work directory.
    SessionWorkPage {
        session_id: String,
    },
    PageWorkspaceWindow {
        after_workspace_id: Option<String>,
        limit: u32,
    },
    PageWorkspaceConsumers {
        workspace_id: String,
        after_session_id: Option<String>,
        limit: u32,
    },
    PageWorkLaunch {
        launch_id: String,
    },
    PageWorkOutbox {
        limit: u32,
    },
    DecisionRun {
        session_id: String,
    },
    DecisionRunReservations,
    RetiredDecisionRuns {
        after_session_id: Option<String>,
    },
    ManagedChat {
        session_id: String,
    },
    /// The earliest chat snooze or unfinished delivery, at most one item.
    NextSessionSnooze,
    /// How many chats the chat list shows as unread, across every Project.
    UnreadChatCount,
    QueuedMessageState,
    ThreadReadState {
        identity_key: String,
        window: CollectionWindowRequest,
    },
    ProjectBootstrap,
    ProjectWindow {
        include_archived: Option<bool>,
        window: CollectionWindowRequest,
    },
    Project {
        project_id: String,
    },
    ProjectActivitySummaries {
        project_ids: Vec<String>,
    },
    SessionLinkedPageSummaries {
        session_ids: Vec<String>,
    },
    /// At most 500 Session identities; missing and archived Sessions are omitted.
    SessionSidebarPlacements {
        session_ids: Vec<String>,
    },
    PageChatActivitySummaries {
        page_ids: Vec<String>,
    },
    PageChatWindow {
        page_id: String,
        include_archived: Option<bool>,
        window: CollectionWindowRequest,
    },
    SessionWindow {
        archived: bool,
        /// A calling Agent reads the attention of the Member its current Turn represents.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provenance: Option<Box<crate::agent::AgentTurnProvenance>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        order: Option<ProjectWorkspaceSessionOrder>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        lifecycle: Option<ProjectWorkspaceTaskLifecycle>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        projectless_only: Option<bool>,
        /// Leave out each Member's new chat until its first message starts it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exclude_drafts: Option<bool>,
        /// Apply ordinary chat-list visibility to Automation run chats.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        chat_list_only: Option<bool>,
        project_id: Option<String>,
        query: Option<String>,
        native_only: Option<bool>,
        execution_refs: Option<Vec<ProjectWorkspaceSessionExecutionRef>>,
        session_ids: Option<Vec<String>>,
        window: CollectionWindowRequest,
    },
    /// The current catalog projection and related surfaces of up to 64 named chats.
    TaskRows {
        session_ids: Vec<String>,
    },
    TaskWindow {
        project_id: Option<String>,
        /// A Library selection. `project_id` must be absent when supplied.
        #[serde(skip_serializing_if = "Option::is_none")]
        library_scope: Option<ProjectWorkspaceTaskLibraryScope>,
        include_archived: Option<bool>,
        #[serde(default)]
        placement_scope: ProjectWorkspaceTaskPlacementScope,
        #[serde(default)]
        lifecycle: ProjectWorkspaceTaskLifecycle,
        #[serde(default)]
        order: ProjectWorkspaceTaskOrder,
        /// Case-insensitive substring of the chat title or preview.
        #[schema(max_length = 200)]
        query: Option<String>,
        window: CollectionWindowRequest,
    },
    /// Up to [`MAX_PROJECT_WORKSPACE_TASK_LANES`] lanes of one scope's task list, in request
    /// order, from one snapshot.
    TaskWindows {
        project_id: Option<String>,
        /// A Library selection, as in a task window read.
        #[serde(skip_serializing_if = "Option::is_none")]
        library_scope: Option<ProjectWorkspaceTaskLibraryScope>,
        lanes: Vec<ProjectWorkspaceTaskLane>,
    },
    SidebarOverview {
        include_archived: Option<bool>,
        pinned_window: CollectionWindowRequest,
    },
    SidebarSectionWindow {
        include_deleted: Option<bool>,
        window: CollectionWindowRequest,
    },
    SidebarSectionItemWindow {
        section_id: String,
        include_archived: Option<bool>,
        window: CollectionWindowRequest,
    },
    BuiltinSidebarOrder {
        lane: ProjectWorkspaceBuiltinSidebarLane,
        window: CollectionWindowRequest,
    },
    SidebarSectionPlacement {
        item: ProjectWorkspaceSidebarSectionItemRef,
    },
    SidebarSectionHostLinkWindow {
        host_id: String,
        window: CollectionWindowRequest,
    },
    Session {
        session_id: String,
    },
    /// One Session and its linked Thread, read in one transaction.
    SessionDetail {
        session_id: String,
    },
    /// How a chat started from an Inbox decision is getting on: starting, or why it could not.
    SessionStart {
        session_id: String,
    },
    /// Direct attached children, including archived chats, newest creation first.
    SessionSideChats {
        source_session_id: String,
        window: CollectionWindowRequest,
    },
    /// The external runtime identity reserved for one Session; execution remains runtime-owned.
    AgentRuntimeSessionBinding {
        session_id: String,
    },
    /// Resolves one root execution identity through the unique binding index.
    AgentRuntimeSessionBindingByExecution {
        runtime_id: String,
        runtime_thread_id: String,
    },
    /// Resolves at most 100 root execution identities in the current Library.
    AgentRuntimeSessionIdsByExecution {
        runtime_id: String,
        runtime_thread_ids: Vec<String>,
    },
    /// Resolves a chat reference, which names only the execution root Thread, to its Session.
    /// Absent unless exactly one Session is bound to that Thread.
    AgentRuntimeSessionBindingByThread {
        runtime_thread_id: String,
    },
    /// Bounded execution placement metadata, including archived Sessions and Projects.
    AgentRuntimeSessionBindingWindow {
        runtime_id: String,
        scope: AgentRuntimeBindingScope,
        window: CollectionWindowRequest,
    },
    /// Host-owned durable cleanup after a product Session has been deleted.
    AgentRuntimeExecutionCleanupWindow {
        runtime_id: String,
        window: CollectionWindowRequest,
    },
    /// Authenticates current Turn credentials before creating a new execution root.
    AgentAuthority {
        provenance: crate::agent::AgentTurnProvenance,
    },
    AgentSession {
        provenance: crate::agent::AgentTurnProvenance,
        session_id: String,
    },
    /// One live root Thread/Session binding, confirmed within the read transaction.
    CodexThreadSession {
        thread_id: String,
        expected_execution_host_id: String,
    },
    Thread {
        thread_id: String,
    },
    ThreadBackendSession {
        thread_id: String,
    },
    NativeSessionBindings {
        backend_kind: ProjectWorkspaceNativeBackendKind,
        native_home: String,
        native_session_ids: Vec<String>,
    },
    ChildThreadWindow {
        parent_thread_id: String,
        include_archived: Option<bool>,
        window: CollectionWindowRequest,
    },
    SubagentOverviewWindow {
        universe: ProjectWorkspaceSubagentUniverse,
        active_window: CollectionWindowRequest,
        done_window: CollectionWindowRequest,
    },
    SubagentOverviewItem {
        universe: ProjectWorkspaceSubagentUniverse,
        thread_id: String,
    },
    ExecutionContext {
        thread_id: String,
    },
    TurnAuthority {
        thread_id: String,
        turn_id: String,
        root_thread_id: String,
        actor_project_id: Option<String>,
    },
    BackgroundProcessWindow {
        thread_id: Option<String>,
        window: CollectionWindowRequest,
    },
    ManagedWorktreeWindow {
        project_id: Option<String>,
        window: CollectionWindowRequest,
    },
    ManagedWorktreeLifecycleSnapshot,
    ChatMessageInbound {
        session_id: String,
        run_id: String,
    },
    InboxTurnNotifications,
    NextInboxSnooze,
    InboxSnoozeNotifications {
        for_push: bool,
    },
    /// Every Member's current notifying Page Turns, claimed by a desktop or not, for the local
    /// Host's phone notifications.
    CurrentTurnNotifications,
    InboxEntry {
        page_id: String,
    },
    InboxSummary {
        scope: ProjectWorkspaceInboxScope,
    },
    /// Messages still waiting in the Library Inbox and in each Project's Inbox.
    InboxCounts,
    InboxMessage {
        page_id: String,
    },
    InboxWindow {
        scope: ProjectWorkspaceInboxScope,
        filter: ProjectWorkspaceInboxWindowFilter,
        window: CollectionWindowRequest,
    },
    /// Host read of the Inbox belonging to a proved Agent's Member.
    AgentInbox {
        provenance: Box<crate::agent::AgentTurnProvenance>,
        read: AgentInboxRead,
    },
    /// The newest 50 active Agent messages from this Session that the requesting Member can see.
    SessionFollowUps {
        session_id: String,
    },
    /// Entries the suggestion Agent should consider, oldest first. One read never
    /// mixes Inboxes: it returns the oldest waiting entry's Inbox only.
    InboxChatTargets {
        scope: ProjectWorkspaceInboxScope,
        query: String,
        window: CollectionWindowRequest,
    },
    InboxAutomaticDispatches {
        limit: u32,
    },
    InboxSuggestionRequest {
        request_id: String,
    },
    InboxSuggestionRequests {
        limit: u32,
    },
    /// The supplied request IDs still eligible for generation, without their inputs.
    InboxPendingSuggestionRequestIds {
        request_ids: Vec<String>,
    },
    InboxPendingSuggestions {
        limit: u32,
    },
    /// Bounded routing context for exactly these entries.
    InboxDispatchContext {
        page_ids: Vec<String>,
    },
    /// Confirmed dispatches that still need host delivery, oldest first.
    InboxDispatchOutbox {
        limit: u32,
    },
    /// Prepares the user's rewrite of a message still waiting in its Inbox.
    /// `original_body` is the stored Nodex Markdown body the user started from, and `body`
    /// the rewrite as message text; a message that changed since, or no longer has the
    /// message shape, cannot be rewritten.
    InboxMessageEdit {
        page_id: String,
        original_body: String,
        body: String,
    },
    /// What the reading Member may do with each named Run of a chat: edit its opening message and
    /// stop its work, decided by the rules Core applies when the Space host carries either out.
    SessionMemberActions {
        session_id: String,
        /// Runs the reader might edit or stop, such as a subagent's or a task's own Run; at most 200.
        #[serde(default)]
        run_ids: Vec<String>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceReadValue {
    InboxRoutingConsent {
        auto_handle: Vec<crate::inbox::InboxAutoHandle>,
    },
    AutomationAssessments {
        value: crate::automation_assessment::AutomationAssessmentReadValue,
    },
    ActivityWindow {
        rows: crate::collection::CollectionWindow<crate::sources::ActivityRow>,
    },
    Sources {
        value: crate::sources::SourceReadValue,
    },
    Waits {
        value: crate::waits::WaitReadValue,
    },
    HeldSessionWindow {
        session_ids: Vec<String>,
    },
    EffectiveExecutionHold {
        holds: Vec<ExecutionHold>,
    },
    ExecutionHolds {
        holds: Vec<ExecutionHold>,
        next_key: Option<String>,
    },
    PageTurn {
        turn: PageTurn,
        active_chat: Option<PageActiveChat>,
    },
    PageTurns {
        turns: Vec<PageTurn>,
    },
    SessionExecutionObserver {
        observer: Option<SessionExecutionObserver>,
    },
    SessionExecutionObservers {
        observers: Vec<SessionExecutionObserver>,
    },
    PageWorkspace {
        #[serde(default)]
        follows: Vec<crate::sources::PageThreadFollow>,
        workspace: Option<PageWorkspace>,
        pull_request: Option<PagePullRequest>,
        page: crate::database::DatabaseWorkPage,
        has_agent_work: bool,
    },
    SessionWorkspace {
        workspace: Option<PageWorkspace>,
    },
    SessionWorkPage {
        page_id: Option<String>,
    },
    PageWorkspaceWindow {
        workspaces: Vec<PageWorkspace>,
    },
    PageWorkspaceConsumers {
        session_ids: Vec<String>,
    },
    PageWorkLaunch {
        launch: Option<PageWorkLaunch>,
    },
    PageWorkOutbox {
        launches: Vec<PageWorkLaunch>,
    },
    DecisionRun {
        decision_run: Option<NodexDecisionRun>,
        #[serde(default)]
        pending: bool,
    },
    DecisionRunReservations {
        routing: u32,
        assessment: u32,
    },
    RetiredDecisionRuns {
        runs: Vec<NodexDecisionRun>,
    },
    ManagedChat {
        managed: Option<ManagedChat>,
    },
    /// The earliest snooze any Member is owed, with the chat as that Member reads it.
    NextSessionSnooze {
        session: Option<ProjectWorkspaceSessionSummary>,
        member_id: Option<String>,
        delivery: Option<ProjectWorkspaceSessionSnoozeDelivery>,
        next_wake_at: Option<String>,
    },
    UnreadChatCount {
        count: u32,
    },
    CodexThreadSession {
        thread: Box<ProjectWorkspaceThread>,
        session: ProjectWorkspaceSessionSummary,
    },
    QueuedMessageState {
        state: std::collections::BTreeMap<String, Vec<serde_json::Value>>,
    },
    ThreadReadState {
        entries: CollectionWindow<ThreadUnreadEntry>,
    },
    ProjectBootstrap {
        bootstrap: ProjectWorkspaceBootstrap,
    },
    ProjectWindow {
        projects: CollectionWindow<ProjectWorkspaceProject>,
    },
    Project {
        project: ProjectWorkspaceProject,
    },
    ProjectActivitySummaries {
        summaries: Vec<ProjectWorkspaceProjectActivitySummary>,
        projectless: ProjectWorkspaceActivityCounts,
        projection_revision: i64,
    },
    SessionSidebarPlacements {
        placements: Vec<ProjectWorkspaceSessionSidebarPlacement>,
        projection_revision: i64,
    },
    SessionLinkedPageSummaries {
        library_id: String,
        summaries: Vec<ProjectWorkspaceSessionLinkedPageSummary>,
        projection_revision: i64,
    },
    PageChatActivitySummaries {
        summaries: Vec<ProjectWorkspacePageChatActivitySummary>,
        projection_revision: i64,
    },
    PageChatWindow {
        chats: CollectionWindow<ProjectWorkspacePageChatItem>,
    },
    SessionWindow {
        sessions: CollectionWindow<ProjectWorkspaceSessionListingItem>,
        search_revision: i64,
    },
    TaskRows {
        rows: Vec<ProjectWorkspaceTaskRow>,
        projection_revision: i64,
    },
    TaskWindow {
        tasks: ProjectWorkspaceTaskWindow,
    },
    TaskWindows {
        lanes: Vec<ProjectWorkspaceTaskWindow>,
    },
    SidebarOverview {
        pinned_tasks: ProjectWorkspaceTaskWindow,
    },
    SidebarSectionWindow {
        sections: CollectionWindow<ProjectWorkspaceSidebarSectionSummary>,
    },
    SidebarSectionItemWindow {
        items: CollectionWindow<ProjectWorkspaceSidebarSectionItem>,
    },
    BuiltinSidebarOrder {
        order_revision: String,
        items: CollectionWindow<ProjectWorkspaceSidebarOrderEntry>,
    },
    SidebarSectionPlacement {
        section_id: Option<String>,
    },
    SidebarSectionHostLinkWindow {
        links: CollectionWindow<ProjectWorkspaceSidebarSectionHostLink>,
    },
    Session {
        session: ProjectWorkspaceSessionSummary,
    },
    /// The Thread is absent for a Session without one.
    SessionDetail {
        session: ProjectWorkspaceSessionSummary,
        thread: Option<Box<ProjectWorkspaceThread>>,
    },
    /// Absent once the chat has started, or when no Inbox decision started it.
    SessionStart {
        start: Option<ProjectWorkspaceSessionStart>,
    },
    SessionSideChats {
        side_chats: CollectionWindow<ProjectWorkspaceSessionSideChatSummary>,
    },
    AgentRuntimeSessionBinding {
        binding: Option<ProjectWorkspaceAgentRuntimeSessionBinding>,
    },
    /// Keyed by root execution Thread.
    AgentRuntimeSessionIdsByExecution {
        sessions: std::collections::BTreeMap<String, ProjectWorkspaceAgentRuntimeRootSession>,
    },
    AgentRuntimeSessionBindingWindow {
        bindings: CollectionWindow<ProjectWorkspaceAgentRuntimeSessionBinding>,
    },
    AgentRuntimeExecutionCleanupWindow {
        cleanups: CollectionWindow<ProjectWorkspaceAgentRuntimeExecutionCleanup>,
    },
    AgentAuthority {
        resolution: ProjectWorkspaceTurnAuthorityResolution,
    },
    AgentSession {
        session: ProjectWorkspaceSessionSummary,
        member_requests: AgentSessionMemberRequests,
        thread: Option<Box<ProjectWorkspaceThread>>,
    },
    Thread {
        thread: Box<ProjectWorkspaceThread>,
    },
    ThreadBackendSession {
        session: Option<ProjectWorkspaceThreadBackendSession>,
    },
    NativeSessionBindings {
        bindings: Vec<ProjectWorkspaceNativeSessionBinding>,
    },
    ChildThreadWindow {
        threads: CollectionWindow<ProjectWorkspaceThreadSummary>,
    },
    SubagentOverviewWindow {
        overview: ProjectWorkspaceSubagentOverview,
    },
    SubagentOverviewItem {
        item: Option<Box<ProjectWorkspaceSubagentOverviewItem>>,
        projection_revision: i64,
    },
    ExecutionContext {
        context: Box<ProjectWorkspaceExecutionContext>,
    },
    TurnAuthority {
        resolution: ProjectWorkspaceTurnAuthorityResolution,
    },
    BackgroundProcessWindow {
        processes: CollectionWindow<ProjectWorkspaceBackgroundProcess>,
    },
    ManagedWorktreeWindow {
        worktrees: CollectionWindow<ProjectWorkspaceManagedWorktreeSummary>,
    },
    ManagedWorktreeLifecycleSnapshot {
        snapshot: ProjectWorkspaceManagedWorktreeLifecycleSnapshot,
    },
    ChatMessageInbound {
        inbound: Option<crate::inbox::ChatMessageInbound>,
    },
    NextInboxSnooze {
        snoozed_until: Option<String>,
    },
    InboxSnoozeNotifications {
        intents: Vec<crate::inbox::InboxSnoozeNotification>,
    },
    InboxTurnNotifications {
        intents: Vec<crate::inbox::InboxTurnNotification>,
    },
    CurrentTurnNotifications {
        turns: Vec<crate::inbox::CurrentTurnNotification>,
    },
    InboxEntry {
        item: Option<Box<ProjectWorkspaceInboxItem>>,
    },
    InboxSummary {
        summary: ProjectWorkspaceInboxSummary,
    },
    InboxCounts {
        counts: ProjectWorkspaceInboxCounts,
    },
    InboxMessage {
        item: Box<ProjectWorkspaceInboxItem>,
    },
    InboxWindow {
        items: CollectionWindow<ProjectWorkspaceInboxItem>,
    },
    InboxDecisionReceipt {
        value: Option<Box<ProjectWorkspaceCommitValue>>,
    },
    /// Newest first, using the Store epoch of the enclosing read snapshot.
    SessionFollowUps {
        items: Vec<SessionFollowUp>,
    },
    InboxChatTargets {
        window: CollectionWindow<crate::inbox::ProjectWorkspaceInboxChat>,
    },
    InboxAutomaticDispatches {
        proposals: Vec<crate::inbox::ProjectWorkspaceInboxProposal>,
        /// Turn advice its Member lets Nodex take without asking, still current for its episode.
        #[serde(default)]
        turn_advice: Vec<crate::inbox::InboxDueTurnAdvice>,
    },
    InboxSuggestionRequest {
        request: Option<ProjectWorkspaceInboxSuggestionRequest>,
    },
    InboxSuggestionRequests {
        requests: Vec<ProjectWorkspaceInboxSuggestionRequest>,
    },
    InboxPendingSuggestionRequestIds {
        request_ids: Vec<String>,
    },
    InboxPendingSuggestions {
        entries: Vec<ProjectWorkspaceInboxSuggestionInput>,
    },
    InboxDispatchContext {
        context: ProjectWorkspaceInboxDispatchContext,
    },
    InboxDispatchOutbox {
        dispatches: Vec<ProjectWorkspaceInboxDispatchWork>,
    },
    InboxMessageEdit {
        edit: ProjectWorkspaceInboxMessageEdit,
    },
    SessionMemberActions {
        actions: SessionMemberActions,
    },
}

/// A chat's Runs as the reading Member may act on them, from Core's own records. Whether they may
/// manage the chat or interrupt its current Run comes with every session read.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct SessionMemberActions {
    pub runs: Vec<SessionRunActions>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct SessionRunActions {
    pub run_id: String,
    /// Whether the reader may edit the message that opened this Run.
    pub edit: SessionMessageEdit,
    /// Whether the reader may stop this Run's work, its subagents and tasks: they asked for the
    /// Run, they own the chat, or they own the Space.
    pub can_stop: bool,
}

/// A Member edits only their own message, and only while no other Member has posted after it.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SessionMessageEdit {
    Available,
    /// The reader sent it, and someone else has replied since.
    RepliedSince,
    /// Another Member or an Agent sent it, or Core has no record of who did.
    Unavailable,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceBootstrapStatus {
    /// The Library has no Project, active or archived, no Session and no Page.
    Empty,
    Ready,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceBootstrap {
    pub status: ProjectWorkspaceBootstrapStatus,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceThreadPlacement {
    Start,
    End,
    Default,
    Before { thread_id: String },
    After { thread_id: String },
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceTaskOrder {
    #[default]
    Activity,
    Manual,
    /// The reader's pins first, then the chat that most recently came back to a person.
    Attention,
    /// The chat the reader most recently settled first. Only for settled chats.
    Settlement,
}

/// Lanes one task lane read may carry.
pub const MAX_PROJECT_WORKSPACE_TASK_LANES: usize = 4;

/// One lane of a scope's task list, as a single task window read would ask for it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceTaskLane {
    pub include_archived: Option<bool>,
    #[serde(default)]
    pub placement_scope: ProjectWorkspaceTaskPlacementScope,
    #[serde(default)]
    pub lifecycle: ProjectWorkspaceTaskLifecycle,
    #[serde(default)]
    pub order: ProjectWorkspaceTaskOrder,
    /// Case-insensitive substring of the chat title or preview.
    #[schema(max_length = 200)]
    pub query: Option<String>,
    pub window: CollectionWindowRequest,
}

/// One page of a task listing, with its count before applying the cursor or page size.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceTaskWindow {
    pub items: Vec<ProjectWorkspaceTaskSummary>,
    pub next_cursor: Option<String>,
    pub authority: CollectionWindowAuthority,
    pub total_count: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceSessionPlacement {
    Before { session_id: String },
    After { session_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSessionActivityEntry {
    pub session_id: String,
    pub at_ms: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceThreadLane {
    Project { project_id: String },
    Projectless,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceSidebarSectionKind {
    Pinned,
    Pages,
    Projects,
    Chats,
    Custom,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceSidebarSectionLifecycle {
    Active,
    Deleted,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSidebarSectionSummary {
    pub section_id: String,
    pub kind: ProjectWorkspaceSidebarSectionKind,
    pub name: Option<String>,
    pub rank_key: i64,
    pub revision: i64,
    pub lifecycle: ProjectWorkspaceSidebarSectionLifecycle,
    pub direct_item_count: u32,
    pub effective_session_count: u32,
    pub has_waiting: bool,
    pub has_running: bool,
    pub has_unread: bool,
}

/// Durable placement for joining bounded live activity without loading Session rows.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSessionSidebarPlacement {
    pub hidden: bool,
    pub managed: bool,
    pub active_page_id: Option<String>,
    pub active_page_key: Option<String>,
    pub session_id: String,
    pub project_id: Option<String>,
    pub section_id: Option<String>,
    pub unread: bool,
    #[schema(required = true)]
    pub snooze: Option<SessionSnooze>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceSidebarSectionItemRef {
    Project { project_id: String },
    Session { session_id: String },
}

/// An observed direct placement, supplied in its requested final order.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSidebarSectionOrderItem {
    pub placement_id: String,
    pub expected_revision: i64,
    pub expected_rank_key: i64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceBuiltinSidebarLane {
    Projects,
    PinnedProjects,
    PinnedSessions,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSidebarOrderEntry {
    pub item: ProjectWorkspaceSidebarSectionItemRef,
    pub title: String,
}

impl ProjectWorkspaceSidebarSectionItemRef {
    pub fn stable_key(&self) -> String {
        match self {
            Self::Project { project_id } => format!("project:{project_id}"),
            Self::Session { session_id } => format!("session:{session_id}"),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceSidebarSectionItemPlacement {
    Start,
    End,
    Before {
        item: ProjectWorkspaceSidebarSectionItemRef,
    },
    After {
        item: ProjectWorkspaceSidebarSectionItemRef,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSidebarProjectItem {
    pub project_id: String,
    pub name: String,
    pub lifecycle: ProjectLifecycle,
    pub appearance: ProjectAppearance,
    pub pinned: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceSidebarSectionItemValue {
    Project {
        project: ProjectWorkspaceSidebarProjectItem,
    },
    Session {
        task: Box<ProjectWorkspaceTaskSummary>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSidebarSectionItem {
    pub placement_id: String,
    pub rank_key: i64,
    pub revision: i64,
    pub value: ProjectWorkspaceSidebarSectionItemValue,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceSidebarSectionHostSyncState {
    Pending,
    Ready,
    DeletePending,
    Conflict,
    Unsupported,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSidebarSectionHostLink {
    pub section_id: String,
    pub host_id: String,
    pub remote_section_id: Option<String>,
    pub sync_state: ProjectWorkspaceSidebarSectionHostSyncState,
    pub observed_generation: i64,
    pub last_error: Option<String>,
    pub updated_at: String,
    /// Counts the local changes to this lane. A sync sends back the count it read, and Core keeps
    /// the link waiting when a later change means the host copy is already behind.
    pub local_revision: i64,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceThreadMoveMetadataPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_host_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub cwd: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub managed_worktree_path: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub projectless_output_directory: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub projectless_workspace_browser_root: Option<Option<String>>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceExecutionContext {
    pub thread: ProjectWorkspaceThread,
    pub project: Option<ProjectWorkspaceProject>,
    pub workspace_state: Option<ProjectWorkspaceThreadWorkspaceState>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceThreadWorkspace {
    pub project_sources: Vec<String>,
    pub cwd: String,
    pub runtime_workspace_roots: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceThreadWorkspaceState {
    pub revision: String,
    pub applied: Option<ProjectWorkspaceThreadWorkspace>,
    pub pending: Option<ProjectWorkspaceThreadWorkspace>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceThreadWorkspaceTransition {
    pub revision: String,
    pub pending: Option<ProjectWorkspaceThreadWorkspace>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceThread {
    pub thread_id: String,
    pub project_id: Option<String>,
    pub session_id: Option<String>,
    pub forked_from_id: Option<String>,
    pub parent_thread_id: Option<String>,
    pub thread_name: Option<String>,
    pub thread_source: Option<String>,
    pub service_name: Option<String>,
    pub agent_nickname: Option<String>,
    pub agent_role: Option<String>,
    pub agent_path: Option<String>,
    pub thread_preview: String,
    pub model_id: Option<String>,
    pub reasoning_effort: Option<String>,
    pub service_tier: Option<String>,
    pub backend_binding: AgentBackendBinding,
    pub execution_host_id: String,
    pub cwd: Option<String>,
    pub managed_worktree_path: Option<String>,
    pub projectless_output_directory: Option<String>,
    pub projectless_workspace_browser_root: Option<String>,
    pub status: ProjectWorkspaceThreadStatus,
    pub archived: bool,
    pub pinned_order: Option<i64>,
    pub has_unread_turn: bool,
    pub dynamic_tool_catalogs: Vec<ProjectWorkspaceDynamicToolCatalog>,
    pub writable_roots: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub recency_at: i64,
    pub linked_at: String,
}

impl ProjectWorkspaceThread {
    /// The Thread as a remote Member reads it: which Agent runs it and how it is going, without
    /// the host's folders, writable roots and tool catalogs, which only the host's execution uses.
    #[must_use]
    pub fn without_host_execution(self) -> Self {
        Self {
            cwd: None,
            managed_worktree_path: None,
            projectless_output_directory: None,
            projectless_workspace_browser_root: None,
            dynamic_tool_catalogs: Vec::new(),
            writable_roots: Vec::new(),
            ..self
        }
    }
}

/// Durable Agent session identity, separate from backend instance settings.
/// Transcript content remains owned by the Agent runtime.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceThreadBackendSession {
    pub thread_id: String,
    pub backend_binding: AgentBackendBinding,
    pub backend_session_id: String,
    /// Runtime-owned history scope: a native Profile or an external server identity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_home: Option<String>,
    pub updated_at: i64,
    /// Host-observed native facts; transcript content remains owned by the Agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_state: Option<ProjectWorkspaceNativeAgentState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime_options: Option<ProjectWorkspaceAgentRuntimeOptions>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceAgentRuntimeOptions {
    pub model: Option<String>,
    pub mode_id: Option<String>,
    pub config_options: Vec<ProjectWorkspaceAgentConfigOption>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceAgentConfigOption {
    pub id: String,
    pub value: ProjectWorkspaceAgentConfigValue,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(untagged)]
pub enum ProjectWorkspaceAgentConfigValue {
    String(String),
    Boolean(bool),
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceNativeSessionBinding {
    pub native_session_id: String,
    pub thread_id: String,
    pub session_id: Option<String>,
    pub project_id: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceNativeBackendKind {
    Codex,
    Claude,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceNativeAgentPreferences {
    pub model: String,
    pub effort: String,
    pub interaction_mode: ProjectWorkspaceNativeInteractionMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fast: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceNativeInteractionMode {
    Default,
    Plan,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceNativeAgentState {
    /// Claude preferences; other native runtimes retain their options separately.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferences: Option<ProjectWorkspaceNativeAgentPreferences>,
    #[serde(default)]
    pub ever_saved: bool,
    #[serde(default)]
    pub turns: Vec<ProjectWorkspaceNativeTurnFact>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceNativeTurnFact {
    pub client_user_message_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_user_message_id: Option<String>,
    pub stop_reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<ProjectWorkspaceNativeUsageFact>,
    #[serde(default)]
    pub compactions: Vec<ProjectWorkspaceNativeCompactionFact>,
    #[serde(default)]
    pub artifacts: Vec<ProjectWorkspaceNativeArtifactFact>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceNativeUsageFact {
    pub used: u64,
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_micros: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<ProjectWorkspaceNativeTokenFact>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cumulative_tokens: Option<ProjectWorkspaceNativeTokenFact>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_estimated: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceNativeTokenFact {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceNativeCompactionFact {
    pub id: String,
    pub status: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trigger: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pre_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub post_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceNativeArtifactFact {
    pub filename: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceThreadStatus {
    pub status_type: CodexThreadStatusType,
    pub active_flags: Vec<CodexThreadActiveFlag>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub enum CodexThreadStatusType {
    NotLoaded,
    Idle,
    SystemError,
    Active,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub enum CodexThreadActiveFlag {
    WaitingOnApproval,
    WaitingOnUserInput,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSubagentUniverse {
    pub host_id: String,
    pub source_epoch: String,
    pub generation: i64,
    pub root_thread_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSubagentObservation {
    pub thread_id: String,
    pub parent_thread_id: String,
    pub patch: Box<ProjectWorkspaceThreadPatch>,
    pub source_revision: i64,
    pub observed_at_ms: i64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceSubagentStatus {
    Active,
    Waiting,
    Done,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceSubagentStatusEvidenceKind {
    Metadata,
    Notification,
    Completion,
    Reconciliation,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSubagentStatusEvidence {
    pub kind: ProjectWorkspaceSubagentStatusEvidenceKind,
    pub source_revision: i64,
    pub observed_at_ms: i64,
}

/// Optional compare-and-set guard for observations derived from an asynchronous remote read.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum ProjectWorkspaceSubagentStatusEvidencePrecondition {
    Absent,
    Exact {
        evidence_kind: ProjectWorkspaceSubagentStatusEvidenceKind,
        source_revision: i64,
        observed_at_ms: i64,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSubagentOverviewItem {
    pub thread: ProjectWorkspaceThreadSummary,
    pub status: ProjectWorkspaceSubagentStatus,
    pub evidence: Option<ProjectWorkspaceSubagentStatusEvidence>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSubagentOverview {
    pub universe: ProjectWorkspaceSubagentUniverse,
    pub active: CollectionWindow<ProjectWorkspaceSubagentOverviewItem>,
    pub done: CollectionWindow<ProjectWorkspaceSubagentOverviewItem>,
    pub known_active_count: u32,
    pub known_done_count: u32,
    pub discovery_complete: bool,
    pub discovery_continuation: Option<String>,
    pub projection_revision: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceDynamicToolCatalog {
    pub namespace: String,
    pub toolset_revision: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceTurnAuthority {
    pub thread_id: String,
    pub turn_id: String,
    pub root_thread_id: String,
    pub actor_project_id: Option<String>,
    pub library_id: String,
    pub store_epoch: String,
    /// Present for Agent Runtime executions, whose engine coordinates are used verbatim.
    /// Core validates them against the bound Session on every use and persists nothing per Run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime: Option<ProjectWorkspaceAgentRuntimeAuthority>,
}

/// The bound Session of one Agent Runtime execution. `thread_id` and `root_thread_id` are engine
/// Thread ids; `turn_id` is the Run, or the native connection when the caller names no Run.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceAgentRuntimeAuthority {
    pub session_id: String,
    pub runtime_id: String,
    pub turn_kind: ProjectWorkspaceAgentRuntimeTurnKind,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceAgentRuntimeTurnKind {
    Run,
    NativeConnection,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceTurnAuthorityResolution {
    pub authority: Option<ProjectWorkspaceTurnAuthority>,
    /// Core holds a durable record of this Turn. Agent Runtime authorities are derived from their
    /// Session binding and never persisted.
    pub persisted: bool,
    /// Stable admission timestamp; execution identity carries no content permissions.
    pub admitted_at_ms: Option<i64>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ProjectWorkspaceBackgroundProcessSource {
    AppServer,
    TerminalAction,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceBackgroundProcess {
    pub id: String,
    pub thread_id: String,
    pub thread_title: Option<String>,
    pub item_id: String,
    pub turn_id: Option<String>,
    pub command: String,
    pub cwd: Option<String>,
    pub process_id: Option<String>,
    pub os_pid: Option<i64>,
    pub terminal_session_id: Option<String>,
    pub source: ProjectWorkspaceBackgroundProcessSource,
    pub started_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceManagedWorktreeSummary {
    pub thread_id: String,
    pub project_id: String,
    pub session_id: Option<String>,
    pub session_title: Option<String>,
    pub thread_name: Option<String>,
    pub path: String,
    pub linked_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceThreadExecutionLocation {
    pub execution_host_id: String,
    pub cwd: Option<String>,
    pub managed_worktree_path: Option<String>,
    pub runtime_workspace_roots: Vec<String>,
    pub projectless_output_directory: Option<String>,
    pub projectless_workspace_browser_root: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceManagedWorktreeConsumer {
    pub thread_id: String,
    pub project_id: Option<String>,
    pub session_id: Option<String>,
    pub execution_host_id: String,
    pub cwd: Option<String>,
    pub managed_worktree_path: String,
    pub runtime_workspace_roots: Vec<String>,
    pub archived: bool,
    pub pinned_order: Option<i64>,
    pub status: ProjectWorkspaceThreadStatus,
    pub created_at: i64,
    pub updated_at: i64,
    pub linked_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceManagedWorktreeProjectProtection {
    pub project_id: String,
    pub lifecycle: ProjectLifecycle,
    pub sources: Vec<ProjectSource>,
    pub primary_workspace_root: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceManagedWorktreeLifecycleSnapshot {
    pub projection_revision: i64,
    pub consumers: Vec<ProjectWorkspaceManagedWorktreeConsumer>,
    pub projects: Vec<ProjectWorkspaceManagedWorktreeProjectProtection>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceThreadPatch {
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub project_id: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub forked_from_id: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub parent_thread_id: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub thread_name: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub thread_source: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub service_name: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub agent_nickname: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub agent_role: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub agent_path: Option<Option<String>>,
    pub thread_preview: Option<String>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub model_id: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub reasoning_effort: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub service_tier: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backend_binding: Option<AgentBackendBinding>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_host_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub cwd: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub managed_worktree_path: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub projectless_output_directory: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::deserialize_present",
        skip_serializing_if = "Option::is_none"
    )]
    pub projectless_workspace_browser_root: Option<Option<String>>,
    pub status: Option<ProjectWorkspaceThreadStatus>,
    pub archived: Option<bool>,
    pub created_at: Option<i64>,
    pub updated_at: Option<i64>,
    pub recency_at: Option<i64>,
    pub linked_at: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceProject {
    pub id: String,
    pub library_id: String,
    pub database_id: String,
    /// Current default View of the Project's primary Database, resolved from
    /// Database authority at read time. `None` only when the Database has no
    /// active default View.
    pub default_database_view_id: Option<String>,
    pub lifecycle: ProjectLifecycle,
    pub binding_revision: i64,
    pub name: String,
    pub description: String,
    pub appearance: ProjectAppearance,
    pub sources: Vec<ProjectSource>,
    pub primary_workspace_root: Option<String>,
    pub pinned: bool,
    pub pinned_order: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectMarkerColor {
    Black,
    Red,
    Orange,
    Yellow,
    Green,
    Blue,
    Purple,
    Pink,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ProjectMarkerIcon {
    Folder,
    CurrencyDollar,
    Book,
    GraduationCap,
    Edit,
    Writing,
    Function,
    Terminal,
    Music,
    Popcorn,
    Customize,
    Palette,
    Stethoscope,
    Health,
    Lotus,
    Suitcase,
    BarChart,
    Kettlebell,
    Dumbbell,
    Logs,
    Scale,
    DeskGlobe,
    Plane,
    Globe,
    Wrench,
    Paw,
    Flask,
    Brain,
    Heart,
    Plant,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectMarker {
    Icon { icon: ProjectMarkerIcon },
    Emoji { emoji: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectAppearance {
    pub color: ProjectMarkerColor,
    pub marker: ProjectMarker,
}

impl Default for ProjectAppearance {
    fn default() -> Self {
        Self {
            color: ProjectMarkerColor::Black,
            marker: ProjectMarker::Icon {
                icon: ProjectMarkerIcon::Folder,
            },
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceProjectActivitySummary {
    pub project_id: String,
    #[serde(flatten)]
    pub counts: ProjectWorkspaceActivityCounts,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceActivityCounts {
    pub task_count: u32,
    pub waiting_count: u32,
    pub unread_count: u32,
    pub active_count: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSessionLinkedPageSummary {
    pub session_id: String,
    pub page: ProjectWorkspaceSessionLinkedPage,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSessionLinkedPage {
    pub page_id: String,
    pub page_key: Option<String>,
    pub title: String,
    pub status: Option<ProjectWorkspaceSessionLinkedPageStatus>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSessionLinkedPageStatus {
    pub option_id: String,
    pub label: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum WorkReportOutcome {
    Ready,
    Blocked,
    Failed,
    Dropped,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageWorkReport {
    pub status_moved: Option<bool>,
    pub outcome: WorkReportOutcome,
    pub summary: String,
    pub at: String,
    pub revision: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageLatestWorkReport {
    pub status_moved: Option<bool>,
    pub session_id: String,
    pub outcome: WorkReportOutcome,
    pub at: String,
    pub revision: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageActiveChat {
    pub session_id: String,
    pub revision: i64,
    pub set_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageWorkDescriptor {
    #[serde(default)]
    pub effective_hold: Vec<ExecutionHold>,
    pub active_chat: Option<PageActiveChat>,
    pub latest_report: Option<PageLatestWorkReport>,
    pub managed_session_count: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum NodexDecisionRunKind {
    Routing,
    Assessment,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct NodexDecisionRunInput {
    pub kind: NodexDecisionRunKind,
    pub request_id: String,
    pub generation: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ManagedChat {
    pub session_id: String,
    pub since: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct NodexDecisionRun {
    pub session_id: String,
    pub kind: NodexDecisionRunKind,
    pub request_id: String,
    pub generation: i64,
    pub created_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspacePageChatActivitySummary {
    pub work: PageWorkDescriptor,
    pub page_id: String,
    pub related_count: u32,
    /// Native thread status only; Runtime-bound Sessions report live status outside Core.
    pub working_count: u32,
    pub waiting_on_approval_count: u32,
    pub waiting_on_user_input_count: u32,
    pub error_count: u32,
    pub unread_count: u32,
    pub sole_session_id: Option<String>,
    /// The most recently updated linked Runtime-bound Sessions, bounded, for live status.
    pub runtime_session_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspacePageChatItem {
    pub report: Option<PageWorkReport>,
    pub session_id: String,
    pub project_id: Option<String>,
    pub project_name: Option<String>,
    pub display_title: String,
    /// The native Thread, or the Runtime root Thread of a Runtime-bound Session.
    pub thread_id: Option<String>,
    /// Present for Runtime-bound Sessions; their status comes from execution, not `status`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_ref: Option<ProjectWorkspaceSessionExecutionRef>,
    pub thread_preview: String,
    pub status: Option<ProjectWorkspaceThreadStatus>,
    pub thread_archived: bool,
    pub unread: bool,
    pub session_archived: bool,
    pub conversation_recency_at: Option<i64>,
    pub linked_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectSource {
    Directory { path: String, order: i64 },
    Repository { remote: String, order: i64 },
}
impl ProjectSource {
    pub fn from_identity(identity: String, order: i64) -> Self {
        if identity.starts_with("https://") {
            return Self::Repository {
                remote: identity,
                order,
            };
        }
        Self::Directory {
            path: identity,
            order,
        }
    }
    pub fn local_path(&self) -> Option<&str> {
        match self {
            Self::Directory { path, .. } => Some(path),
            Self::Repository { .. } => None,
        }
    }
}

/// Canonical identities contain no credentials, filesystem spelling or transport aliases.
pub fn is_canonical_repository_remote(value: &str) -> bool {
    let Some(tail) = value.strip_prefix("https://") else {
        return false;
    };
    let Some((host, path)) = tail.split_once('/') else {
        return false;
    };
    if value.len() > 2048
        || host.is_empty()
        || path.is_empty()
        || value
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '\\' | '?' | '#'))
        || host.contains('@')
        || host != host.to_ascii_lowercase()
        || host.ends_with(":443")
        || host.ends_with('.')
        || path.ends_with('/')
        || path.ends_with(".git")
        || path
            .split('/')
            .any(|segment| segment.is_empty() || matches!(segment, "." | ".."))
    {
        return false;
    }
    let (name, port) = host
        .rsplit_once(':')
        .map_or((host, None), |(name, port)| (name, Some(port)));
    if port.is_some_and(|port| port.parse::<u16>().ok().is_none_or(|port| port == 0)) {
        return false;
    }
    !name
        .split('.')
        .any(|label| label.is_empty() || label.starts_with('-') || label.ends_with('-'))
        && name
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'.' | b'-'))
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectLifecycle {
    Active,
    Inactive,
    Archived,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ChatFolderOrigin {
    Generated,
    Chosen,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ChatFolder {
    pub execution_host_id: String,
    pub path: String,
    pub output_directory: Option<String>,
    pub origin: ChatFolderOrigin,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSessionSummary {
    pub id: String,
    pub project_id: Option<String>,
    pub no_thread_fallback_title: String,
    pub display_title: String,
    pub activity_at: i64,
    pub pinned: bool,
    pub managed: bool,
    pub pinned_order: Option<i64>,
    pub archived: bool,
    pub archived_at: Option<String>,
    /// Something here is new to the reader: in the chat's own conversation or in a side chat of it.
    pub unread: bool,
    /// The chat is unread only to lead the reader to a side chat that replied or asked. Its own
    /// conversation has nothing new, so nothing may present its last reply as news.
    pub unread_from_side_chat: bool,
    /// The reader's own snooze.
    #[schema(required = true)]
    pub snooze: Option<SessionSnooze>,
    /// When the reader's snooze came due and has yet to be seen, in Unix milliseconds.
    pub woke_at: Option<i64>,
    /// The current Page Turn that asks this reader, when this is its Active chat.
    #[schema(required = true)]
    pub page_turn: Option<PageTurn>,
    /// When the reader settled this chat, in Unix milliseconds, or null while it is open for
    /// them. A chat that went idle and was finished for them carries when it last came back.
    pub settled_at: Option<i64>,
    /// When the chat last came back to a person, in Unix milliseconds: the later of its activity
    /// and its Agent last stopping to ask for someone. Open chats order by it.
    pub attention_at: i64,
    /// The reader may manage this chat: rename, archive or restore it, move it, compact or clear
    /// its context and merge it back. They started it, or they own the Space.
    pub can_manage: bool,
    /// The reader may stop the chat's current work, its subagents and tasks included: they may
    /// manage it, or they asked for its current Run.
    pub can_stop: bool,
    pub thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision_run_kind: Option<NodexDecisionRunKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_ref: Option<ProjectWorkspaceSessionExecutionRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<ChatFolder>,
    /// The chat's earliest live Wait.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait: Option<crate::waits::SessionWait>,
    pub created_at: String,
    pub updated_at: String,
}

/// A chat its Inbox decision has not started yet, with the reason it could not.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSessionStart {
    /// The decision that starts this chat; retrying sends it again.
    pub proposal_id: String,
    /// The Inbox message the chat was started from.
    pub page_id: String,
    pub state: ProjectWorkspaceSessionStartState,
    pub failure_message: Option<String>,
    /// Core would start it again now; any Member who reads the chat may retry it.
    pub retryable: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceSessionStartState {
    Starting,
    /// The host may have started it; only its transcript can tell.
    Uncertain,
    Failed,
}

/// One Member's snooze of a chat.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct SessionSnooze {
    /// When the chat comes back, or null while it stays away until someone wakes it.
    #[schema(required = true)]
    pub until: Option<String>,
    /// When the Member set it, in Unix milliseconds.
    #[schema(required = true)]
    pub set_at: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSessionSnoozeDelivery {
    pub delivery_id: String,
    pub snoozed_until: String,
}

/// Immutable execution coordinates; presentation and execution state come from the runtime.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSessionExecutionRef {
    pub runtime_id: String,
    pub thread_id: String,
}

/// Presentation metadata for one attached side chat; execution stays runtime-owned.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSessionSideChatSummary {
    pub session_id: String,
    pub display_title: String,
    pub created_at: String,
    pub updated_at: String,
    pub archived: bool,
    /// The reading Member has not seen the side chat's latest reply.
    pub unread: bool,
}

/// The Session an execution root is bound to. A side chat also names the chat it belongs to,
/// since its live work is presented through that chat.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceAgentRuntimeRootSession {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side_chat_source_session_id: Option<String>,
}

/// A stable Session-to-runtime link, without provider, Run, or transcript projections.
/// The host retries an interrupted launch with the same request and Thread identities.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceAgentRuntimeSessionBinding {
    pub session_id: String,
    pub project_id: Option<String>,
    pub runtime_id: String,
    pub runtime_thread_id: String,
    pub launch_request_id: String,
    pub bound_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side_chat_source_session_id: Option<String>,
}

/// Deleting a Session retains only the exact execution identity needed for idempotent cleanup.
/// It is never a tool credential or a live Session binding.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceAgentRuntimeExecutionCleanup {
    pub cleanup_id: String,
    pub session_id: String,
    pub project_id: Option<String>,
    pub runtime_id: String,
    pub runtime_thread_id: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceTaskSummary {
    pub manual_rank: Option<i64>,
    pub session: ProjectWorkspaceSessionSummary,
    pub thread: Option<ProjectWorkspaceTaskThreadSummary>,
}

/// One bounded point read. Rows hidden from the catalog can still update related chat lists.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceTaskRow {
    pub task: ProjectWorkspaceTaskSummary,
    pub listed: bool,
    pub builtin: bool,
    pub side_chat_source_id: Option<String>,
    pub side_chat_title: Option<String>,
    pub page_ids: Vec<String>,
    pub has_more_pages: bool,
}

/// Profile-wide Session discovery metadata; conversation history uses the same Profile identity.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSessionListingItem {
    /// Continue after this item when a consumer merges or shortens the window.
    pub cursor: String,
    pub task: ProjectWorkspaceTaskSummary,
    pub project_name: Option<String>,
    pub direct_section_id: Option<String>,
    pub project_section_id: Option<String>,
    pub project_pinned: bool,
    pub opens: Option<ProjectWorkspaceSessionOpenStats>,
    /// Present only for a verified Agent's discovery request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub member_requests: Option<AgentSessionMemberRequests>,
}

/// Core's answer entitlement for the Agent's Member, without request contents or other Members' IDs.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct AgentSessionMemberRequests {
    pub personal: bool,
    pub pending: Vec<AgentSessionPendingRequest>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct AgentSessionPendingRequest {
    pub id: String,
    pub kind: SessionExecutionRequestKind,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceSessionOpenStats {
    pub opened_at: i64,
    pub score: f64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceTaskThreadSummary {
    pub thread_id: String,
    pub project_id: Option<String>,
    pub session_id: Option<String>,
    pub forked_from_id: Option<String>,
    pub parent_thread_id: Option<String>,
    pub thread_name: Option<String>,
    pub thread_source: Option<String>,
    pub service_name: Option<String>,
    pub agent_nickname: Option<String>,
    pub agent_role: Option<String>,
    pub agent_path: Option<String>,
    pub thread_preview: String,
    pub model_id: Option<String>,
    pub reasoning_effort: Option<String>,
    pub service_tier: Option<String>,
    pub backend_binding: AgentBackendBinding,
    pub execution_host_id: String,
    pub cwd: Option<String>,
    pub managed_worktree_path: Option<String>,
    pub projectless_output_directory: Option<String>,
    pub projectless_workspace_browser_root: Option<String>,
    pub status: ProjectWorkspaceThreadStatus,
    pub archived: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub recency_at: i64,
    pub linked_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceThreadSummary {
    pub thread_id: String,
    pub project_id: Option<String>,
    pub session_id: Option<String>,
    pub forked_from_id: Option<String>,
    pub parent_thread_id: Option<String>,
    pub thread_name: Option<String>,
    pub thread_source: Option<String>,
    pub service_name: Option<String>,
    pub agent_nickname: Option<String>,
    pub agent_role: Option<String>,
    pub agent_path: Option<String>,
    pub thread_preview: String,
    pub model_id: Option<String>,
    pub reasoning_effort: Option<String>,
    pub service_tier: Option<String>,
    pub backend_binding: AgentBackendBinding,
    pub execution_host_id: String,
    pub cwd: Option<String>,
    pub managed_worktree_path: Option<String>,
    pub projectless_output_directory: Option<String>,
    pub projectless_workspace_browser_root: Option<String>,
    pub status: ProjectWorkspaceThreadStatus,
    pub archived: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub recency_at: i64,
    pub linked_at: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspacePageCreationTarget {
    Project { project_id: String },
    Session { session_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceCreatedPagePlacement {
    Library {
        library_id: String,
    },
    DataSource {
        database_id: String,
        data_source_id: String,
        view_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceCreatedPage {
    pub page_id: String,
    pub project_id: Option<String>,
    pub placement: ProjectWorkspaceCreatedPagePlacement,
    pub page_key: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceIntent {
    /// Sets the kinds of decisions the requesting Member lets Nodex make without asking.
    SetInboxRoutingConsent {
        auto_handle: Vec<crate::inbox::InboxAutoHandle>,
    },
    AutomationAssessment {
        command: crate::automation_assessment::AutomationAssessmentCommand,
    },
    Source {
        command: crate::sources::SourceCommand,
    },
    Wait {
        command: crate::waits::WaitCommand,
    },
    PauseWork {
        scope: ExecutionHoldScope,
    },
    ResumeWork {
        scope: ExecutionHoldScope,
    },
    RecordSessionExecution {
        session_id: String,
        expected_revision: i64,
        observation: SessionExecutionObservation,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        scoped_observations: Vec<SessionScopedObservation>,
    },
    ClaimPageWorkspace {
        workspace_id: String,
        page_id: String,
        project_id: String,
        session_id: String,
        repository_url: Option<String>,
        repository_root: String,
        branch_name: String,
        base_commit_oid: String,
        worktree_path: String,
    },
    BindPageWorkspace {
        workspace_id: String,
        session_id: String,
    },
    RecordPageWorkspaceReady {
        workspace_id: String,
        allocation_operation_id: String,
        branch_name: String,
        worktree_path: String,
    },
    RecordPageWorkspaceFailed {
        workspace_id: String,
        allocation_operation_id: String,
        failure: String,
    },
    RequestPageWorkspaceCleanup {
        workspace_id: String,
    },
    MarkPageWorkspaceRemoved {
        workspace_id: String,
        expected_revision: i64,
    },
    UpsertPagePullRequest {
        workspace_id: String,
        head_branch: String,
        repository: String,
        number: i64,
        url: String,
        state: String,
        observed_at: String,
    },
    /// Host renders and freezes the brief. Automatic admission also fences the current ready epoch.
    StartPageWork {
        page_id: String,
        selection: Option<crate::library::AgentWorkSelection>,
        session_id: String,
        launch_id: String,
        message_id: String,
        brief: String,
        again: bool,
        expected_readiness_epoch: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expected_turn_episode: Option<String>,
    },
    SettlePageWorkLaunch {
        launch_id: String,
        accepted_at: Option<String>,
        rejection: Option<String>,
        /// Structured rejection of a matched Automation's Page launch.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        failure: Option<crate::automation::AutomationFailure>,
    },
    /// Accepts reviewed work for a Member: the person, or the Member an Agent acts for.
    AcceptPageWork {
        page_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expected_turn_episode: Option<String>,
        /// The Turn advice this acceptance confirms, which must still be current for the episode.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        advice_id: Option<String>,
    },
    ReportPageWork {
        page_id: Option<String>,
        outcome: WorkReportOutcome,
        summary: String,
    },
    CreatePageFor {
        #[serde(rename = "for")]
        target: ProjectWorkspacePageCreationTarget,
        page_id: String,
        document_id: String,
        title: String,
    },
    SetQueuedMessageState {
        state: std::collections::BTreeMap<String, Vec<serde_json::Value>>,
    },
    SelectThreadReadStateIdentity {
        identity_key: Option<String>,
        execution_host_keys: std::collections::BTreeMap<String, String>,
    },
    SetIdentityThreadUnread {
        identity_key: String,
        execution_host_key: String,
        thread_id: String,
        unread: bool,
    },
    ClearIdentityThreadReadState {
        identity_key: String,
    },
    /// An application command retaining its authenticated execution provenance.
    AgentCommand {
        provenance: Box<crate::agent::AgentTurnProvenance>,
        #[schema(no_recursion)]
        intent: Box<ProjectWorkspaceIntent>,
    },
    CreateProject {
        project_id: String,
        name: String,
        description: String,
        appearance: Option<ProjectAppearance>,
        source_roots: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page_key_prefix: Option<String>,
    },
    UpdateProject {
        project_id: String,
        expected_binding_revision: i64,
        name: Option<String>,
        description: Option<String>,
        appearance: Option<ProjectAppearance>,
        source_roots: Option<Vec<String>>,
    },
    SetProjectLifecycle {
        project_id: String,
        lifecycle: ProjectLifecycle,
    },
    ReorderProjects {
        project_ids: Vec<String>,
    },
    ReorderPinnedProjects {
        project_ids: Vec<String>,
    },
    SetProjectPinned {
        project_id: String,
        pinned: bool,
    },
    CreateSidebarSection {
        section_id: String,
        name: String,
        initial_item: Option<ProjectWorkspaceSidebarSectionItemRef>,
    },
    RenameSidebarSection {
        section_id: String,
        name: String,
        expected_revision: i64,
    },
    DeleteSidebarSection {
        section_id: String,
        expected_revision: i64,
    },
    RestoreSidebarSection {
        section_id: String,
        expected_revision: i64,
    },
    MoveSidebarSectionItem {
        item: ProjectWorkspaceSidebarSectionItemRef,
        section_id: Option<String>,
        placement: ProjectWorkspaceSidebarSectionItemPlacement,
    },
    ReorderSidebarSectionItems {
        section_id: String,
        items: Vec<ProjectWorkspaceSidebarSectionOrderItem>,
    },
    ReorderBuiltinSidebarItems {
        lane: ProjectWorkspaceBuiltinSidebarLane,
        expected_order_revision: String,
        item_ids: Vec<String>,
    },
    PrioritizeBuiltinSidebarProjects {
        lane: ProjectWorkspaceBuiltinSidebarLane,
        expected_order_revision: String,
        project_ids: Vec<String>,
    },
    ReorderSidebarSectionSessions {
        section_id: String,
        session_ids: Vec<String>,
    },
    ReorderSidebarSections {
        section_ids: Vec<String>,
    },
    ArchiveSidebarSectionSessions {
        section_id: String,
        replacement_session_id: Option<String>,
    },
    /// Settle or reopen 1–200 distinct chats for the requesting Member.
    /// The affected Session ids are exactly the chats whose settlement changed.
    SetSessionsSettled {
        session_ids: Vec<String>,
        settled: bool,
    },
    /// Settles, for the requesting Member, every chat that has gone quiet for them: a started
    /// chat whose Agent is not working, that last came back to a person before `idle_before_ms`
    /// (Unix milliseconds), and that they have not pinned, kept unread or snoozed.
    /// Repeating it changes nothing; it invalidates every chat list rather than each chat.
    SettleIdleSessions {
        idle_before_ms: i64,
    },
    UpsertSidebarSectionHostLink {
        link: ProjectWorkspaceSidebarSectionHostLink,
    },
    DeleteSidebarSectionHostLink {
        section_id: String,
        host_id: String,
    },
    CreateSession {
        session_id: String,
        project_id: Option<String>,
        title: String,
        /// Explicit Page hand-offs: link atomically and advance Triage/Plan to in progress.
        initial_page_ids: Vec<String>,
    },
    /// Atomically binds an unstarted Session (or creates one), authorized Linked chats, and runtime launch identity.
    /// Core does not execute the launch or persist the external Thread's mutable state.
    CreateAgentRuntimeSession {
        /// A new historical run copy is hidden from chat lists until its history settles.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pending_historical_run_id: Option<String>,
        /// Host-only role binding, atomic with Session/execution admission.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        decision_run: Option<NodexDecisionRunInput>,
        session_id: String,
        project_id: Option<String>,
        title: String,
        /// Explicit Page hand-offs: link atomically and advance Triage/Plan to in progress.
        initial_page_ids: Vec<String>,
        /// The admitted Agent choice; execution remains unavailable until the Host observes it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent_selection: Option<crate::library::AgentWorkSelection>,
        runtime_id: String,
        runtime_thread_id: String,
        launch_request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        side_chat_source_session_id: Option<String>,
    },
    /// Detaches an idle Runtime side chat while keeping its current execution binding.
    PromoteSideChat {
        session_id: String,
        runtime_id: String,
        runtime_thread_id: String,
        request_id: String,
    },
    /// The Host confirmed that execution stopped while retaining the decision transcript.
    AcknowledgeDecisionRunStopped {
        session_id: String,
    },
    /// Replaces one exact Native root relation after its history is durably imported.
    /// The product Session, placement and Page links retain their identity.
    AdoptNativeSessionExecution {
        session_id: String,
        project_id: Option<String>,
        expected_native_thread_id: String,
        expected_native_host_id: String,
        runtime_id: String,
        runtime_thread_id: String,
        launch_request_id: String,
    },
    /// Reserves one handoff of an exact existing Session binding.
    /// Replays observe the retained operation and never toggle the location again.
    AdmitSessionHandoff {
        session_id: String,
        thread_id: String,
        handoff_request_hash: String,
    },
    CreateSessionInSidebarSection {
        session_id: String,
        section_id: String,
        title: String,
        /// Explicit Page hand-offs: link atomically and advance Triage/Plan to in progress.
        initial_page_ids: Vec<String>,
    },
    EnsureDefaultDraftSession {
        session_id: String,
        project_id: Option<String>,
        title: String,
    },
    /// A draft that receives its first message releases the New chat slot and takes that message as its name.
    ClaimDraftSession {
        session_id: String,
        title: String,
    },
    BindChatFolder {
        session_id: String,
        folder: ChatFolder,
    },
    ResetChatFolder {
        session_id: String,
    },
    DeleteSession {
        session_id: String,
    },
    MoveSession {
        session_id: String,
        project_id: Option<String>,
        /// The host may place the chat at a boundary in the destination's manual order.
        #[serde(default)]
        placement: Option<ProjectWorkspaceSessionPlacement>,
    },
    /// Places a pinned chat in its Member's pin order or any other chat in its lane's manual order.
    /// Remote Members may place their own pins.
    PlaceSession {
        session_id: String,
        placement: ProjectWorkspaceSessionPlacement,
    },
    RecordSessionActivity {
        entries: Vec<ProjectWorkspaceSessionActivityEntry>,
    },
    UpsertThread {
        thread_id: String,
        patch: Box<ProjectWorkspaceThreadPatch>,
    },
    UpdateThread {
        thread_id: String,
        patch: Box<ProjectWorkspaceThreadPatch>,
    },
    SetThreadExecutionLocation {
        thread_id: String,
        location: ProjectWorkspaceThreadExecutionLocation,
    },
    /// Opens a root Codex conversation without transferring execution ownership.
    EnsureCodexThreadSession {
        thread_id: String,
        expected_execution_host_id: String,
        expected_binding: ProjectWorkspaceCodexThreadBinding,
        session_id: String,
        title: String,
        observation: Option<Box<ProjectWorkspaceCodexThreadObservation>>,
    },
    /// Applies metadata only while the observed native conversation binding remains current.
    ObserveCodexThreadMetadata {
        thread_id: String,
        expected_execution_host_id: String,
        expected_binding: ProjectWorkspaceCodexThreadBinding,
        expected_parent_thread_id: Option<String>,
        observation: Box<ProjectWorkspaceCodexThreadObservation>,
    },
    /// Admits one existing native conversation without creating or replaying Agent messages.
    AttachNativeSession {
        session_id: String,
        thread_id: String,
        project_id: Option<String>,
        backend_binding: AgentBackendBinding,
        native_session_id: String,
        native_home: String,
        title: String,
        cwd: String,
        created_at: i64,
        updated_at: i64,
    },
    BindThreadBackendSession {
        thread_id: String,
        backend_binding: AgentBackendBinding,
        backend_session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        native_home: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expected_backend_session_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        native_state: Option<ProjectWorkspaceNativeAgentState>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        runtime_options: Option<ProjectWorkspaceAgentRuntimeOptions>,
    },
    ClearThreadBackendSession {
        thread_id: String,
        backend_binding: AgentBackendBinding,
    },
    DeleteThread {
        thread_id: String,
    },
    RetainThreadAssets {
        thread_id: String,
        prepared_blob_receipt_ids: Vec<String>,
    },
    ObserveAppServerThreadWindow {
        sweep_id: String,
        thread_ids: Vec<String>,
    },
    ReconcileAppServerThreadSweep {
        sweep_id: String,
        limit: Option<u32>,
    },
    ObserveSubagentDiscoveryPage {
        universe: ProjectWorkspaceSubagentUniverse,
        page_identity: String,
        observations: Vec<ProjectWorkspaceSubagentObservation>,
        continuation: Option<String>,
        complete: bool,
    },
    ObserveSubagentStatusEvidence {
        universe: ProjectWorkspaceSubagentUniverse,
        thread_id: String,
        status: ProjectWorkspaceSubagentStatus,
        evidence_kind: ProjectWorkspaceSubagentStatusEvidenceKind,
        source_revision: i64,
        observed_at_ms: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        precondition: Option<ProjectWorkspaceSubagentStatusEvidencePrecondition>,
    },
    BufferSubagentStatusEvidence {
        host_id: String,
        source_epoch: String,
        generation: i64,
        thread_id: String,
        status: ProjectWorkspaceSubagentStatus,
        evidence_kind: ProjectWorkspaceSubagentStatusEvidenceKind,
        source_revision: i64,
        observed_at_ms: i64,
    },
    SetThreadArchived {
        thread_id: String,
        archived: bool,
    },
    SetThreadPinned {
        thread_id: String,
        pinned: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        placement: Option<ProjectWorkspaceThreadPlacement>,
    },
    ReorderPinnedThreads {
        thread_ids: Vec<String>,
    },
    MoveThread {
        thread_id: String,
        source: ProjectWorkspaceThreadLane,
        target: ProjectWorkspaceThreadLane,
        placement: ProjectWorkspaceThreadPlacement,
        metadata: ProjectWorkspaceThreadMoveMetadataPatch,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        workspace_transition: Option<ProjectWorkspaceThreadWorkspaceTransition>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        runtime_workspace_roots: Option<Vec<String>>,
    },
    CommitThreadWorkspaceTransition {
        thread_id: String,
        revision: String,
        workspace: ProjectWorkspaceThreadWorkspace,
    },
    SetThreadUnread {
        thread_id: String,
        unread: bool,
    },
    ReplaceThreadDynamicToolCatalogs {
        thread_id: String,
        catalogs: Vec<ProjectWorkspaceDynamicToolCatalog>,
    },
    MergeThreadWritableRoots {
        thread_id: String,
        roots: Vec<String>,
    },
    ReplaceThreadWritableRoots {
        thread_id: String,
        roots: Vec<String>,
    },
    AdmitTurnAuthority {
        thread_id: String,
        turn_id: String,
        root_thread_id: String,
        actor_project_id: Option<String>,
    },
    /// Host acknowledges execution settlement only for the exact durable cleanup identity.
    AcknowledgeAgentRuntimeExecutionCleanup {
        cleanup_id: String,
        runtime_id: String,
        runtime_thread_id: String,
    },
    UpsertBackgroundProcess {
        process: ProjectWorkspaceBackgroundProcess,
        preserve_started_at: Option<bool>,
    },
    MutateSession {
        session_id: String,
        intent: ProjectSessionIntent,
    },
    /// Answers a message that belongs to the calling routing run’s current request.
    AnswerInboxQuestion {
        request_id: String,
        generation: i64,
        question_page_id: String,
        page_id: String,
        document_id: String,
        body: String,
    },
    ReplyToPageTurn {
        page_id: String,
        episode: String,
        body: String,
        dispatch: Option<crate::inbox::InboxReplyDispatch>,
        /// The Turn advice this reply confirms, which must still be current for the episode.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        advice_id: Option<String>,
        /// Host-only automatic confirmation of the exact advised reply.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        confirmed_by: Option<crate::inbox::InboxConfirmedBy>,
    },
    ClaimTurnNotification {
        page_id: String,
        episode: String,
    },
    RecordChatDelivery {
        session_id: String,
        delivery_id: String,
        body_hash: String,
        author: crate::inbox::ProjectWorkspaceInboxSource,
        attachment_count: u32,
        question_answer_run_id: Option<String>,
        /// Identifies the pending question on a Member's live response invocation.
        #[serde(skip_serializing_if = "Option::is_none")]
        question_answer_request_id: Option<String>,
    },
    BindChatInbound {
        session_id: String,
        run_id: String,
        delivery_id: String,
        body_hash: String,
        attachment_count: u32,
        author: crate::inbox::ProjectWorkspaceInboxSource,
    },
    HandBackMessage {
        reason: String,
        page_id: String,
        document_id: String,
        message: Option<crate::inbox::HandbackMessage>,
    },

    BeginInboxRouting {
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        skill_offers: Vec<crate::inbox::InboxSkillOffer>,
        request_id: String,
        generation: i64,
        decision_session_id: String,
    },
    RecordInboxRoutingRefusal {
        request_id: String,
        generation: i64,
        decision_session_id: String,
        reason: String,
    },
    StartInboxRoutingRun {
        request_id: String,
        generation: i64,
        decision_session_id: String,
        run_started_at_ms: i64,
    },
    /// Captures one message as a Page. A Library Inbox message becomes a Page in the
    /// Inbox Database, created on first use; a Project Inbox message becomes a Page in
    /// that Project's Database. Agent provenance, when present, becomes immutable source.
    /// The body is message text with the message shape, text followed by images, and
    /// becomes the Page body as canonical Nodex Markdown. Without a sender title, Core gives the Page a provisional
    /// title that the suggestion Agent may later replace.
    SendInboxMessage {
        /// The sender saved this for later. Standing consent cannot decide it for them.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        require_confirmation: bool,
        /// Nodex reads this message for a suggestion only when a person asks for one.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        suggest_on_request: bool,
        /// The Agent Assignee of this new message Page.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent: Option<crate::library::AgentWorkSelection>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        start: Option<Box<ProjectWorkspaceInboxStartRequest>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reply_to_page_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expected_store_epoch: Option<String>,
        page_id: String,
        document_id: String,
        body: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        /// The Project whose Inbox receives the message. Only the Desktop Host chooses;
        /// an Agent Turn uses its own Project and the command line its bound Project.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        project_id: Option<String>,
    },
    /// Erases messages the user wants gone. Their entries and every suggestion naming them
    /// leave now; each Page is tombstoned with all its revisions so Store maintenance
    /// collects what remains. Only Pages still in their own Inbox's Database qualify.
    DeleteInboxMessages {
        page_ids: Vec<String>,
    },
    /// The user authorizes one exact proposal revision, optionally with edits.
    ConfirmInboxDispatch {
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        skill_invocations: Vec<crate::inbox::InboxSkillInvocation>,
        #[serde(default)]
        confirmed_by: crate::inbox::InboxConfirmedBy,
        expected_store_epoch: String,
        basis: Vec<ProjectWorkspaceInboxPageBasis>,
        execution_selection: Option<ProjectWorkspaceInboxExecutionSelection>,
        proposal_id: String,
        expected_revision: i64,
        action: Option<ProjectWorkspaceInboxDispatchAction>,
        session_id: Option<String>,
    },
    /// The user authors and authorizes a dispatch without a suggestion.
    DispatchInboxEntries {
        expected_store_epoch: String,
        basis: Vec<ProjectWorkspaceInboxPageBasis>,
        execution_selection: Option<ProjectWorkspaceInboxExecutionSelection>,
        proposal_id: String,
        page_ids: Vec<String>,
        action: ProjectWorkspaceInboxDispatchAction,
        session_id: Option<String>,
    },
    /// Open the Inbox's Notes Page, creating it when the Inbox has no binding.
    EnsureInboxNotes {
        scope: ProjectWorkspaceInboxScope,
    },
    /// Keeps entries open without acting on their current suggestions.
    KeepInboxEntries {
        page_ids: Vec<String>,
    },
    SetInboxSnooze {
        page_ids: Vec<String>,
        until: String,
    },
    /// Snooze the Member's intake or the exact Turn they reviewed.
    SnoozeInboxRow {
        page_id: String,
        episode: Option<String>,
        /// Null keeps it away until someone wakes it, which only the Page's chat can hold.
        #[serde(deserialize_with = "Option::deserialize")]
        #[schema(required = true)]
        until: Option<String>,
    },
    /// Settle, for the requesting Member, the Active chat whose finished or failed Run is the exact
    /// Turn they reviewed. The Turn leaves their Inbox until the chat asks for them again.
    SettleInboxTurn {
        page_id: String,
        episode: String,
        /// The Turn advice this settlement confirms, which must still be current for the episode.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        advice_id: Option<String>,
    },
    WakeInboxEntries {
        page_ids: Vec<String>,
    },
    PublishDueInboxSnooze {
        wake_at: String,
    },
    ClaimInboxSnoozeNotification {
        id: String,
        for_push: bool,
    },
    MarkInboxMessagesDone {
        page_ids: Vec<String>,
    },
    ReturnInboxMessages {
        page_ids: Vec<String>,
    },
    SetInboxEntryKind {
        page_id: String,
        entry_kind: Option<ProjectWorkspaceInboxEntryKind>,
    },
    /// Only the user marks a message important; a suggestion never does.
    SetInboxEntryImportant {
        page_id: String,
        important: bool,
    },
    /// Puts follow-ups where the person wants them: in a batch, out of one, or in the Inbox.
    ArrangeInboxFollowUps {
        page_ids: Vec<String>,
        destination: crate::inbox::InboxFollowUpDestination,
    },
    RenameInboxBatch {
        batch_id: String,
        name: String,
    },
    /// Reconciles advice lifecycle and admits or clears sends awaiting automatic advice. Follow-ups
    /// wait until enough have gathered, then one request groups them. A batch the Member lets Nodex
    /// start is offered as an automatic dispatch.
    PrepareInboxSuggestions {
        automatic: bool,
        request_id: String,
        limit: u32,
    },
    RequestInboxSuggestion {
        request_id: String,
        mode: ProjectWorkspaceInboxSuggestionMode,
        page_ids: Vec<String>,
        basis: Vec<ProjectWorkspaceInboxPageBasis>,
        proposal_id: Option<String>,
        expected_revision: Option<i64>,
        correction: Option<String>,
    },
    StopInboxSuggestion {
        page_id: String,
    },
    /// Asks Nodex to advise the requesting Member's rows of one Inbox: every row it can decide, or
    /// the given ones. Messages and Turns are advised alike, each on its own, following the
    /// person's instruction for this tidy. Without an instruction, rows whose advice is still
    /// current keep it.
    RequestInboxTidy {
        /// Prefix for the identities of the requests this tidy creates.
        request_id: String,
        scope: ProjectWorkspaceInboxScope,
        instruction: Option<String>,
        page_ids: Option<Vec<String>>,
    },
    /// Records advice for current Inbox content; work still requires separate confirmation.
    SettleInboxSuggestion {
        /// Required for a successful settlement. Host failures may have no decision run.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        decision_session_id: Option<String>,
        #[serde(default)]
        automatic_dispatch: bool,
        request_id: String,
        generation: i64,
        titles: Vec<ProjectWorkspaceInboxSuggestionTitle>,
        suggestions: Vec<ProjectWorkspaceInboxSuggestedDispatch>,
        /// The batches a grouping run made or added to. Every message is in one batch or suggestion.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        batches: Vec<crate::inbox::InboxSettledBatch>,
        /// Advice for the request's Turns, one per Turn.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        turn_advice: Vec<crate::inbox::InboxSettledTurnAdvice>,
        produced_by: Option<String>,
        error: Option<String>,
    },
    EditInboxMessage {
        page_id: String,
        basis: ProjectWorkspaceInboxPageBasis,
        original_body: String,
        body: String,
    },
    UndoInboxDecision {
        undo_token: String,
    },
    BeginInboxDispatch {
        proposal_id: String,
        expected_revision: i64,
        message_id: String,
    },
    /// Records that the user rewrote a message. Suggestions made for the old text are
    /// withdrawn and every message they covered waits for a new one; a provisional
    /// title follows the new opening words.
    ReviseInboxMessage {
        page_id: String,
    },
    RecordInboxStartPreparationFailure {
        expected_store_epoch: String,
        proposal_id: String,
        expected_revision: i64,
        message: String,
    },
    RecordInboxSuggestionFailure {
        page_ids: Vec<String>,
        message: String,
    },
    /// Records successful host delivery of a confirmed chat dispatch.
    CompleteInboxDispatch {
        expected_revision: i64,
        message_id: String,
        proposal_id: String,
        dispatched_thread_id: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        unavailable_skill_names: Vec<String>,
    },
    FailInboxDispatch {
        expected_revision: i64,
        message_id: String,
        failure_kind: ProjectWorkspaceInboxFailureKind,
        proposal_id: String,
        message: String,
    },
    RetryInboxDispatch {
        proposal_id: String,
    },
    /// Places a held Ask first decision in the Inbox with its editable action text and a generic
    /// `ExecuteDecision` proposal. Later occurrences append to the waiting decision.
    /// The hold lease settles in the same commit. Only the Desktop Host produces decisions.
    HoldAutomationDecision {
        lease_id: String,
        page_id: String,
        document_id: String,
        /// The message title, formatted by the Host in the user's time zone.
        title: String,
    },
    /// Refreshes the waiting decision's message while its text remains unedited.
    RefreshAutomationDecision {
        dispatch_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum RuntimeMessageRequester {
    Member,
    Agent {
        session_id: String,
        run_id: Option<String>,
    },
    Continuation {
        run_id: String,
    },
    Automation,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectSessionIntent {
    /// Record a foreground user opening; the Store supplies the clock.
    RecordOpened,
    Rename {
        title: String,
    },
    /// The requesting Member's own pin; every Member keeps their own. Pinning reopens a settled chat.
    SetPinned {
        pinned: bool,
    },
    /// Marking a chat unread reopens it if it was settled.
    SetUnread {
        unread: bool,
    },
    /// The chat's Agent stopped. `asked_at` says it needs the requesting Member: a question, an
    /// approval, a failure or news they must hear. That brings the chat back from a snooze or a
    /// settlement made before it. Without one, the Agent only finished, and a chat they set aside
    /// stays there; `stays_set_aside` in the result says so.
    RecordAttention {
        seen: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        asked_at: Option<i64>,
        /// For a side chat, whether the Member has the chat it belongs to in view. A reply they
        /// see in neither turns that chat unread too, so its row leads them back to the side chat.
        #[serde(default)]
        source_seen: bool,
        /// Only a side chat asks, through this chat, whose own conversation has nothing new.
        #[serde(default)]
        from_side_chat: bool,
    },
    /// The requesting Member's own snooze; every Member keeps their own.
    SetSnooze {
        /// Null keeps the chat away until someone wakes it.
        #[serde(deserialize_with = "Option::deserialize")]
        #[schema(required = true)]
        until: Option<String>,
    },
    /// Wakes the chat for the requesting Member.
    EndSnooze,
    /// Host delivery claims only the exact due snooze it observed, for its Member.
    ConsumeSnooze {
        member_id: String,
        snoozed_until: String,
        deliver: bool,
    },
    /// Settles a claimed snooze, turning the chat unread for its Member when `unread`.
    CompleteSnoozeDelivery {
        delivery_id: String,
        unread: bool,
    },
    DeferSnoozeDelivery {
        delivery_id: String,
    },
    /// Accepted user sends are deduplicated by their exact message identity.
    RecordUserMessage {
        message_id: String,
    },
    /// Admit the exact opening or queued input of a bound Runtime chat.
    AdmitRuntimeMessage {
        message_id: String,
        requester: RuntimeMessageRequester,
    },
    /// An accepted Agent send can adopt a run chat without changing a Member's attention.
    RecordAgentMessage {
        message_id: String,
    },
    SetArchived {
        archived: bool,
    },
    SetFallbackTitle {
        title: String,
        /// Applies only while the current title is still this one, so a generated title never
        /// replaces a rename that landed first.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        replaces: Option<String>,
    },
    LinkThread {
        thread_id: String,
        expected_project_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        thread_patch: Option<Box<ProjectWorkspaceThreadPatch>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        execution_location: Option<Box<ProjectWorkspaceThreadExecutionLocation>>,
    },
    UnlinkThread {
        thread_id: String,
    },
    /// Associates a related chat without changing the Page's workflow Status.
    LinkPage {
        page_id: String,
    },
    /// Explicitly hands a Page to this chat, linking it and advancing only Triage/Plan.
    HandOffPage {
        page_id: String,
    },
    UnlinkPage {
        page_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectWorkspaceCodexThreadBinding {
    Absent,
    Existing {
        project_id: Option<String>,
        session_id: Option<String>,
    },
}

/// Metadata cannot reassign a backend, host, parent, or an existing Project/link.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ProjectWorkspaceCodexThreadObservation {
    pub project_id: Option<String>,
    pub cwd: Option<String>,
    pub thread_name: Option<String>,
    pub thread_source: Option<String>,
    pub thread_preview: String,
    pub status: ProjectWorkspaceThreadStatus,
    pub created_at: i64,
    pub updated_at: i64,
    pub recency_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct InboxWriteResult {
    pub page_id: String,
    pub replay: bool,
}

/// Workspace commits can settle several Automations sharing a single event.
/// Include the failure and name as observed at commit time for desktop notifications.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct AutomationProblemNotification {
    #[serde(flatten)]
    pub opened: crate::automation::AutomationProblemOpened,
    pub automation_name: String,
    pub failure: crate::automation::AutomationFailure,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceCommitValue {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem_opened: Option<AutomationProblemNotification>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub additional_problems_opened: Vec<AutomationProblemNotification>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_folder: Option<ChatFolder>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replaced_chat_folder: Option<ChatFolder>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub deleted_chat_folders: Vec<ChatFolder>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inbox_write: Option<InboxWriteResult>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub inbox_created_page_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_page: Option<ProjectWorkspaceCreatedPage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inbox_undo_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inbox_notes: Option<crate::inbox::InboxNotesResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inbox_tidy: Option<crate::inbox::InboxTidyResult>,
    /// The Wait as a Wait command left it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait: Option<crate::waits::ChatWait>,
    /// The Member still keeps the chat `RecordAttention` names snoozed or settled, because its Agent
    /// stopped without needing them. Nobody is notified of it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stays_set_aside: bool,
    pub affected_project_ids: Vec<String>,
    pub affected_session_ids: Vec<String>,
    pub affected_thread_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceReceipt {
    #[serde(flatten)]
    pub mutation: ModuleMutationReceipt,
    pub affected_project_ids: Vec<String>,
    pub affected_session_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ProjectWorkspaceEvent {
    pub kind: ProjectWorkspaceEventKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub page_ids: Vec<String>,
    /// The committed mutation changed Inbox entries or dispatch proposals.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub inbox_changed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_catalog_change: Option<ProjectCatalogChangeKind>,
    pub project_ids: Vec<String>,
    pub session_ids: Vec<String>,
    pub thread_ids: Vec<String>,
    pub session_summary_scopes: Vec<ProjectSessionInvalidationScope>,
    pub session_detail_ids: Vec<String>,
    /// Core-owned changes to execution policy or placement, independent of chat summaries.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_hold_invalidation: Option<ExecutionHoldInvalidation>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ExecutionHoldInvalidation {
    All,
    Sessions { session_ids: Vec<String> },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectCatalogChangeKind {
    Created,
    MetadataUpdated,
    SourcesUpdated,
    LifecycleUpdated,
    Reordered,
    PinUpdated,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectSessionInvalidationScope {
    Project { project_id: String },
    Projectless,
    All,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProjectWorkspaceEventKind {
    WorkspaceChanged,
}

pub struct ProjectWorkspaceContract;

impl VersionedModuleContract for ProjectWorkspaceContract {
    type Read = ProjectWorkspaceRead;
    type Snapshot = ProjectWorkspaceReadValue;
    type Intent = ProjectWorkspaceIntent;
    type Receipt = ProjectWorkspaceReceipt;
    type Event = ProjectWorkspaceEvent;

    const VERSION: u32 = PROJECT_WORKSPACE_CONTRACT_VERSION;
    const MODULE: ModuleName = ModuleName::ProjectWorkspace;
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{
        ProjectAppearance, ProjectMarker, ProjectMarkerColor, ProjectMarkerIcon,
        ProjectWorkspaceIntent, ProjectWorkspaceThreadLane, ProjectWorkspaceThreadPlacement,
    };

    #[test]
    fn repository_identity_rejects_credentials_and_executable_paths() {
        for value in [
            "https://github.com/acme/repo",
            "https://git.example:8443/team/Repo",
        ] {
            assert!(super::is_canonical_repository_remote(value), "{value}");
        }
        for value in [
            "/srv/repo",
            "file:///srv/repo",
            "git@github.com:acme/repo.git",
            "https://user:secret@github.com/acme/repo",
            "https://GitHub.com/acme/repo",
            "https://github.com/acme/repo.git",
            "https://github.com/acme/repo/",
            "https://github.com/acme/../repo",
            "https://github.com/acme/repo?token=secret",
            "https://github.com:0/repo",
            "https://github.com:443/repo",
        ] {
            assert!(!super::is_canonical_repository_remote(value), "{value}");
        }
    }

    #[test]
    fn project_appearance_has_a_closed_tagged_wire_contract() {
        let value = serde_json::to_value(ProjectAppearance {
            color: ProjectMarkerColor::Purple,
            marker: ProjectMarker::Icon {
                icon: ProjectMarkerIcon::CurrencyDollar,
            },
        })
        .expect("Project appearance");
        assert_eq!(
            value,
            json!({
                "color": "purple",
                "marker": {
                    "kind": "icon",
                    "icon": "currency-dollar"
                }
            })
        );
        assert!(
            serde_json::from_value::<ProjectAppearance>(json!({
                "color": "chartreuse",
                "marker": { "kind": "icon", "icon": "folder" }
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<ProjectAppearance>(json!({
                "color": "black",
                "marker": { "kind": "icon", "icon": "unknown" }
            }))
            .is_err()
        );
    }

    #[test]
    fn thread_patch_distinguishes_absence_from_an_explicit_clear() {
        let intent = serde_json::from_value::<ProjectWorkspaceIntent>(json!({
            "kind": "upsert_thread",
            "thread_id": "thread-1",
            "patch": {
                "project_id": null,
                "managed_worktree_path": null,
                "status": {
                    "status_type": "active",
                    "active_flags": ["waitingOnApproval"]
                }
            }
        }))
        .expect("presence-sensitive Thread patch");
        let ProjectWorkspaceIntent::UpsertThread { patch, .. } = intent else {
            panic!("upsert Thread intent");
        };
        assert_eq!(patch.project_id, Some(None));
        assert_eq!(patch.managed_worktree_path, Some(None));
        assert_eq!(patch.cwd, None);

        let encoded = serde_json::to_value(ProjectWorkspaceIntent::UpsertThread {
            thread_id: "thread-1".to_owned(),
            patch,
        })
        .expect("Thread patch round trip");
        assert_eq!(encoded["patch"]["project_id"], serde_json::Value::Null);
        assert!(encoded["patch"].get("cwd").is_none());
    }

    #[test]
    fn sidebar_intents_encode_explicit_lane_order_and_presence_semantics() {
        let intent = serde_json::from_value::<ProjectWorkspaceIntent>(json!({
            "kind": "move_thread",
            "thread_id": "thread-1",
            "source": { "kind": "projectless" },
            "target": { "kind": "project", "project_id": "project-1" },
            "placement": { "kind": "before", "thread_id": "thread-2" },
            "metadata": {
                "cwd": null,
                "managed_worktree_path": "/tmp/worktree"
            }
        }))
        .expect("explicit Thread move contract");
        let ProjectWorkspaceIntent::MoveThread {
            source,
            target,
            placement,
            metadata,
            runtime_workspace_roots,
            ..
        } = intent
        else {
            panic!("move Thread intent");
        };
        assert_eq!(source, ProjectWorkspaceThreadLane::Projectless);
        assert_eq!(
            target,
            ProjectWorkspaceThreadLane::Project {
                project_id: "project-1".to_owned(),
            }
        );
        assert_eq!(
            placement,
            ProjectWorkspaceThreadPlacement::Before {
                thread_id: "thread-2".to_owned(),
            }
        );
        assert_eq!(metadata.cwd, Some(None));
        assert_eq!(
            metadata.managed_worktree_path,
            Some(Some("/tmp/worktree".to_owned()))
        );
        assert_eq!(metadata.projectless_output_directory, None);
        assert_eq!(runtime_workspace_roots, None);

        let after = serde_json::to_value(ProjectWorkspaceThreadPlacement::After {
            thread_id: "thread-2".to_owned(),
        })
        .expect("after placement");
        assert_eq!(after, json!({ "kind": "after", "thread_id": "thread-2" }));
    }

    #[test]
    fn page_backed_session_contract_requires_explicit_initial_page_ids() {
        assert!(
            serde_json::from_value::<ProjectWorkspaceIntent>(json!({
                "kind": "create_session",
                "session_id": "session-1",
                "project_id": "project-1",
                "title": "Page chat"
            }))
            .is_err()
        );
        let intent = serde_json::from_value::<ProjectWorkspaceIntent>(json!({
            "kind": "create_session",
            "session_id": "session-1",
            "project_id": "project-1",
            "title": "Page chat",
            "initial_page_ids": ["page-1"]
        }))
        .expect("Page-backed Session contract");
        assert_eq!(
            intent,
            ProjectWorkspaceIntent::CreateSession {
                session_id: "session-1".to_owned(),
                project_id: Some("project-1".to_owned()),
                title: "Page chat".to_owned(),
                initial_page_ids: vec!["page-1".to_owned()],
            }
        );
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ThreadUnreadEntry {
    pub execution_host_key: String,
    pub thread_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageWorkLaunch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub automation_decision_id: Option<String>,
    pub status_fence: i64,
    pub status_moved: bool,
    pub launch_id: String,
    pub page_id: String,
    pub project_id: String,
    pub session_id: String,
    pub message_id: String,
    pub selection: crate::library::AgentWorkSelection,
    pub brief: String,
    pub again: bool,
    pub created_at: String,
    pub accepted_at: Option<String>,
    pub rejection: Option<String>,
}

/// A Page's stable Git identity; checkout files may be removed independently.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageWorkspace {
    pub workspace_id: String,
    pub page_id: String,
    pub project_id: String,
    pub repository_url: Option<String>,
    pub repository_root: String,
    pub branch_name: String,
    pub base_commit_oid: String,
    pub lifecycle: PageWorkspaceLifecycle,
    pub revision: i64,
    pub allocation_operation_id: String,
    pub worktree_path: Option<String>,
    pub failure: Option<String>,
}
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PageWorkspaceLifecycle {
    Preparing,
    Ready,
    CleanupRequested,
    Removed,
    Failed,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PagePullRequest {
    pub page_id: String,
    pub workspace_id: Option<String>,
    pub repository: String,
    pub number: i64,
    pub url: String,
    pub state: String,
    pub observed_at: String,
}

/// Core's answer to whose Turn it is; never an editable Page Property.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct PageTurn {
    pub page_id: String,
    pub actor: TurnActor,
    pub reason: Option<TurnReason>,
    pub since: String,
    pub episode: String,
    pub hold: Option<ExecutionHold>,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TurnActor {
    Members,
    Member {
        member_id: String,
    },
    Agent {
        assignee: crate::library::PageAssignee,
    },
    Page {
        page_id: String,
        key: Option<String>,
    },
    Queue {
        position: u32,
    },
    /// A live Wait of the quiet active chat; its identity is the Wait's.
    Wait {
        wait_id: String,
        label: String,
        condition: crate::waits::WaitConditionKind,
    },
    None,
}
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum TurnReason {
    Triage,
    DeliveryRecovery,
    Paused,
    Working,
    Queued,
    Waiting,
    Question,
    Approval,
    Blocked,
    Failed,
    Stalled,
    Review,
    Reply,
    ReadyToStart,
    Starting,
    WaitingOnPrerequisite,
}
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SessionExecutionState {
    Working,
    Queued,
    Waiting,
    Idle,
    Failed,
    Unavailable,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionExecutionRequest {
    pub id: String,
    pub kind: SessionExecutionRequestKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
}
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SessionExecutionRequestKind {
    Question,
    Approval,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionExecutionQueue {
    pub run_id: String,
    pub position: u32,
    pub waiting_since: String,
}
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SessionExecutionTerminalStatus {
    Completed,
    Failed,
    Interrupted,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionExecutionRunStart {
    pub run_id: String,
    pub started_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionExecutionObservation {
    pub state: SessionExecutionState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<crate::library::AgentWorkSelection>,
    pub run_id: Option<String>,
    pub run_started_at: Option<i64>,
    /// The latest started Run if a newer queued or unstarted Run is being observed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub earlier_run_start: Option<SessionExecutionRunStart>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_reason: Option<String>,
    /// Excerpt of the last reply for the observed Run, bounded to 400 characters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_reply_excerpt: Option<String>,
    pub pending_request_ids: Vec<String>,
    pub pending_requests: Vec<SessionExecutionRequest>,
    pub queue: Option<SessionExecutionQueue>,
    pub terminal_status: Option<SessionExecutionTerminalStatus>,
    pub person_stopped: bool,
    pub stalled: bool,
    pub progress_fingerprint: Option<String>,
    pub progress_since: i64,
}
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SessionExecutionScope {
    Delivery { id: String },
    Run { id: String },
}

impl SessionExecutionScope {
    pub fn key(&self) -> (&'static str, &str) {
        match self {
            Self::Delivery { id } => ("delivery", id),
            Self::Run { id } => ("run", id),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct SessionScopedObservation {
    pub scope: SessionExecutionScope,
    pub observation: SessionExecutionObservation,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct SessionScopedObserver {
    pub scope: SessionExecutionScope,
    pub observation: Option<SessionExecutionObservation>,
    pub question_request_id: Option<String>,
    pub question_run_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct SessionExecutionObserver {
    pub session_id: String,
    pub since: String,
    pub revision: i64,
    pub observation: Option<SessionExecutionObservation>,
    pub managed: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub scopes: Vec<SessionScopedObserver>,
}

#[cfg(test)]
mod decision_contract_tests {
    use super::*;
    use serde_json::{from_value, json, to_value};

    #[test]
    fn decision_run_and_reply_observation_use_the_wire_names() {
        let input = json!({
            "kind":"create_agent_runtime_session",
            "decision_run":{"kind":"routing","request_id":"request","generation":2},
            "session_id":"run-chat","project_id":null,"title":"Routing",
            "initial_page_ids":[],"runtime_id":"runtime","runtime_thread_id":"thread",
            "launch_request_id":"launch"
        });
        let intent: ProjectWorkspaceIntent = from_value(input.clone()).unwrap();
        assert!(matches!(
            &intent,
            ProjectWorkspaceIntent::CreateAgentRuntimeSession {
                decision_run: Some(NodexDecisionRunInput {
                    kind: NodexDecisionRunKind::Routing,
                    generation: 2,
                    ..
                }),
                ..
            }
        ));
        assert_eq!(
            to_value(intent).unwrap()["decision_run"],
            input["decision_run"]
        );

        let observation = json!({
            "state":"idle","runId":"run","runStartedAt":1,"pendingRequestIds":[],
            "pendingRequests":[],"queue":null,"terminalStatus":"completed",
            "personStopped":false,"stalled":false,"progressFingerprint":null,"progressSince":1
        });
        let mut parsed: SessionExecutionObservation = from_value(observation.clone()).unwrap();
        assert_eq!(parsed.last_reply_excerpt, None);
        assert_eq!(to_value(&parsed).unwrap(), observation);
        parsed.last_reply_excerpt = Some("Ready for your input.".into());
        assert_eq!(
            to_value(parsed).unwrap()["lastReplyExcerpt"],
            "Ready for your input."
        );
        assert_eq!(to_value(TurnReason::Reply).unwrap(), "reply");
    }
}
