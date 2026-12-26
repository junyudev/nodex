//! Compile-time inventory of every public Core read shape.
//!
//! A new read variant must be deliberately assigned one of these budget
//! policies before this crate's tests compile. This is intentionally an
//! exhaustive match rather than a source-text assertion: it audits the
//! protocol surface and makes the review obligation follow the type.

use crate::administration::StoreAdministrationRead;
use crate::automation::AutomationRead;
use crate::database::DatabaseRead;
use crate::document::{OwnedDocumentRead, RecoveryRead};
use crate::library::LibraryRead;
use crate::workspace::{AgentInboxRead, ProjectWorkspaceRead};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ReadBudgetPolicy {
    /// A cursor-reachable collection whose response is assembled under the
    /// ordinary collection item and encoded-byte budgets.
    CollectionWindow,
    /// A single entity or fixed-size status/projection read.
    Identity,
    /// Caller supplies a collection with an ingress count/byte bound.
    BoundedBatch,
    /// Complete input and output are bounded by rows, bytes and execution
    /// work; exhaustion fails without returning a partial result.
    BoundedQuery,
    /// The domain itself has an enforced finite cardinality/depth.
    FixedDomain,
    /// A deliberately wide object using an identity-scoped Document, binary,
    /// or file-lease transport.
    LargeObject,
}

fn workspace_policy(read: &ProjectWorkspaceRead) -> ReadBudgetPolicy {
    match read {
        ProjectWorkspaceRead::AgentInbox { read, .. } => match read {
            AgentInboxRead::Window { .. } => ReadBudgetPolicy::CollectionWindow,
            AgentInboxRead::DispatchContext { .. } => ReadBudgetPolicy::BoundedBatch,
            AgentInboxRead::Entry { .. } | AgentInboxRead::DecisionReceipt { .. } => {
                ReadBudgetPolicy::Identity
            }
        },
        ProjectWorkspaceRead::AutomationAssessments { .. }
        | ProjectWorkspaceRead::Sources { .. }
        | ProjectWorkspaceRead::Waits { .. } => ReadBudgetPolicy::BoundedQuery,
        ProjectWorkspaceRead::EffectiveExecutionHold { .. } => ReadBudgetPolicy::Identity,
        ProjectWorkspaceRead::ExecutionHolds { .. }
        | ProjectWorkspaceRead::HeldSessionWindow { .. } => ReadBudgetPolicy::BoundedBatch,
        ProjectWorkspaceRead::PageTurn { .. }
        | ProjectWorkspaceRead::SessionExecutionObserver { .. } => ReadBudgetPolicy::Identity,
        ProjectWorkspaceRead::PageTurns { .. }
        | ProjectWorkspaceRead::SessionExecutionObservers { .. } => ReadBudgetPolicy::BoundedBatch,
        ProjectWorkspaceRead::PageWorkspace { .. }
        | ProjectWorkspaceRead::SessionWorkspace { .. }
        | ProjectWorkspaceRead::SessionWorkPage { .. }
        | ProjectWorkspaceRead::SessionStart { .. } => ReadBudgetPolicy::Identity,
        ProjectWorkspaceRead::PageWorkspaceWindow { .. }
        | ProjectWorkspaceRead::PageWorkspaceConsumers { .. } => ReadBudgetPolicy::BoundedBatch,
        ProjectWorkspaceRead::PageWorkLaunch { .. } => ReadBudgetPolicy::Identity,
        ProjectWorkspaceRead::InboxTurnNotifications
        | ProjectWorkspaceRead::CurrentTurnNotifications
        | ProjectWorkspaceRead::PageWorkOutbox { .. } => ReadBudgetPolicy::BoundedBatch,
        ProjectWorkspaceRead::ChatMessageInbound { .. }
        | ProjectWorkspaceRead::DecisionRun { .. }
        | ProjectWorkspaceRead::DecisionRunReservations
        | ProjectWorkspaceRead::RetiredDecisionRuns { .. }
        | ProjectWorkspaceRead::ManagedChat { .. } => ReadBudgetPolicy::Identity,
        // Atomic queue updates operate on one complete application-owned message document.
        ProjectWorkspaceRead::QueuedMessageState | ProjectWorkspaceRead::InboxMessage { .. } => {
            ReadBudgetPolicy::LargeObject
        }
        ProjectWorkspaceRead::ThreadReadState { .. }
        | ProjectWorkspaceRead::ProjectWindow { .. }
        | ProjectWorkspaceRead::SessionWindow { .. }
        | ProjectWorkspaceRead::SessionSideChats { .. }
        | ProjectWorkspaceRead::TaskWindow { .. }
        | ProjectWorkspaceRead::SidebarOverview { .. }
        | ProjectWorkspaceRead::ChildThreadWindow { .. }
        | ProjectWorkspaceRead::SubagentOverviewWindow { .. }
        | ProjectWorkspaceRead::BackgroundProcessWindow { .. }
        | ProjectWorkspaceRead::ManagedWorktreeWindow { .. }
        | ProjectWorkspaceRead::PageChatWindow { .. }
        | ProjectWorkspaceRead::SidebarSectionWindow { .. }
        | ProjectWorkspaceRead::SidebarSectionItemWindow { .. }
        | ProjectWorkspaceRead::BuiltinSidebarOrder { .. }
        | ProjectWorkspaceRead::SidebarSectionHostLinkWindow { .. }
        | ProjectWorkspaceRead::ActivityWindow { .. }
        | ProjectWorkspaceRead::InboxWindow { .. }
        | ProjectWorkspaceRead::InboxChatTargets { .. }
        | ProjectWorkspaceRead::AgentRuntimeExecutionCleanupWindow { .. }
        | ProjectWorkspaceRead::AgentRuntimeSessionBindingWindow { .. } => {
            ReadBudgetPolicy::CollectionWindow
        }
        // Caller limits are clamped to a small fixed batch with bounded content per entry.
        ProjectWorkspaceRead::InboxPendingSuggestions { .. }
        | ProjectWorkspaceRead::InboxSuggestionRequests { .. }
        | ProjectWorkspaceRead::InboxPendingSuggestionRequestIds { .. }
        | ProjectWorkspaceRead::InboxAutomaticDispatches { .. }
        | ProjectWorkspaceRead::InboxDispatchContext { .. }
        | ProjectWorkspaceRead::InboxDispatchOutbox { .. }
        | ProjectWorkspaceRead::InboxSnoozeNotifications { .. }
        | ProjectWorkspaceRead::InboxCounts
        | ProjectWorkspaceRead::SessionFollowUps { .. } => ReadBudgetPolicy::BoundedBatch,
        // Each of at most four lanes is an ordinary budgeted collection window.
        ProjectWorkspaceRead::TaskWindows { .. } | ProjectWorkspaceRead::TaskRows { .. } => {
            ReadBudgetPolicy::BoundedBatch
        }
        ProjectWorkspaceRead::NativeSessionBindings { .. }
        | ProjectWorkspaceRead::ProjectActivitySummaries { .. }
        | ProjectWorkspaceRead::SessionLinkedPageSummaries { .. }
        | ProjectWorkspaceRead::SessionSidebarPlacements { .. }
        | ProjectWorkspaceRead::AgentRuntimeSessionIdsByExecution { .. }
        | ProjectWorkspaceRead::PageChatActivitySummaries { .. } => ReadBudgetPolicy::BoundedBatch,
        ProjectWorkspaceRead::ManagedWorktreeLifecycleSnapshot => ReadBudgetPolicy::FixedDomain,
        ProjectWorkspaceRead::NextInboxSnooze
        | ProjectWorkspaceRead::NextSessionSnooze
        | ProjectWorkspaceRead::UnreadChatCount
        | ProjectWorkspaceRead::ProjectBootstrap
        | ProjectWorkspaceRead::Project { .. }
        | ProjectWorkspaceRead::Session { .. }
        | ProjectWorkspaceRead::SessionDetail { .. }
        | ProjectWorkspaceRead::AgentRuntimeSessionBinding { .. }
        | ProjectWorkspaceRead::AgentRuntimeSessionBindingByExecution { .. }
        | ProjectWorkspaceRead::AgentRuntimeSessionBindingByThread { .. }
        | ProjectWorkspaceRead::AgentAuthority { .. }
        | ProjectWorkspaceRead::AgentSession { .. }
        | ProjectWorkspaceRead::CodexThreadSession { .. }
        | ProjectWorkspaceRead::Thread { .. }
        | ProjectWorkspaceRead::ThreadBackendSession { .. }
        | ProjectWorkspaceRead::SubagentOverviewItem { .. }
        | ProjectWorkspaceRead::ExecutionContext { .. }
        | ProjectWorkspaceRead::TurnAuthority { .. }
        | ProjectWorkspaceRead::SidebarSectionPlacement { .. }
        | ProjectWorkspaceRead::InboxEntry { .. }
        | ProjectWorkspaceRead::InboxSuggestionRequest { .. }
        | ProjectWorkspaceRead::InboxSummary { .. }
        | ProjectWorkspaceRead::InboxRoutingConsent
        | ProjectWorkspaceRead::InboxMessageEdit { .. }
        | ProjectWorkspaceRead::SessionMemberActions { .. } => ReadBudgetPolicy::Identity,
    }
}

fn query_policy(read: &crate::query::QueryRead) -> ReadBudgetPolicy {
    match read {
        crate::query::QueryRead::Schema { .. }
        | crate::query::QueryRead::Query { .. }
        | crate::query::QueryRead::AgentSchema { .. }
        | crate::query::QueryRead::AgentQuery { .. }
        | crate::query::QueryRead::AgentDisplayedViewQuery { .. } => ReadBudgetPolicy::BoundedQuery,
    }
}

fn database_policy(read: &DatabaseRead) -> ReadBudgetPolicy {
    match read {
        DatabaseRead::WorkContext { .. } => ReadBudgetPolicy::BoundedBatch,
        DatabaseRead::CatalogWindow { .. }
        | DatabaseRead::DataSourceWindow { .. }
        | DatabaseRead::PropertyWindow { .. }
        | DatabaseRead::OptionWindow { .. }
        | DatabaseRead::ViewDescriptorWindow { .. }
        | DatabaseRead::DataSourceQuery { .. }
        | DatabaseRead::AgentDataSourceQuery { .. }
        | DatabaseRead::AgentViewQuery { .. }
        | DatabaseRead::ViewWindow { .. }
        | DatabaseRead::ListWindow { .. }
        | DatabaseRead::ViewContext { .. }
        | DatabaseRead::RelationTargetWindow { .. }
        | DatabaseRead::RelationCandidateWindow { .. } => ReadBudgetPolicy::CollectionWindow,
        DatabaseRead::Blocking { .. } => ReadBudgetPolicy::CollectionWindow,
        DatabaseRead::ReadyWork { .. } => ReadBudgetPolicy::BoundedQuery,
        DatabaseRead::Prerequisites { .. } => ReadBudgetPolicy::Identity,
        DatabaseRead::RowsById { .. } => ReadBudgetPolicy::BoundedBatch,
        DatabaseRead::PageKeyPrefixPreview { .. } | DatabaseRead::PageKeyNamespace { .. } => {
            ReadBudgetPolicy::Identity
        }
        // Group summaries are capped at MAX_VIEW_GROUP_SUMMARIES with an
        // explicit truncation flag. Page layout has at most the Source's
        // bounded 200 Properties, so both response cardinalities are finite.
        DatabaseRead::ViewGroups { .. } | DatabaseRead::PageLayout { .. } => {
            ReadBudgetPolicy::FixedDomain
        }
        DatabaseRead::Database { .. }
        | DatabaseRead::DataSource { .. }
        | DatabaseRead::View { .. }
        | DatabaseRead::ViewPersonalPreferences { .. }
        | DatabaseRead::ViewCollapsedOccurrences { .. }
        | DatabaseRead::RowDetail { .. } => ReadBudgetPolicy::Identity,
    }
}

fn automation_policy(read: &AutomationRead) -> ReadBudgetPolicy {
    match read {
        AutomationRead::AutomationHistory { .. }
        | AutomationRead::Automations { .. }
        | AutomationRead::AgentAutomations { .. }
        | AutomationRead::Leases { .. }
        | AutomationRead::Runs { .. } => ReadBudgetPolicy::CollectionWindow,
        AutomationRead::AutomationAttention
        | AutomationRead::AutomationExecutionAdmission { .. }
        | AutomationRead::AutomationNotificationPolicy { .. }
        | AutomationRead::DueWork { .. }
        | AutomationRead::Automation { .. }
        | AutomationRead::AgentAutomation { .. }
        | AutomationRead::AutomationForExecution { .. }
        | AutomationRead::Run { .. } => ReadBudgetPolicy::Identity,
        // Active Automations are bounded to 200.
        AutomationRead::ScriptTriggers => ReadBudgetPolicy::FixedDomain,
    }
}

fn administration_policy(read: &StoreAdministrationRead) -> ReadBudgetPolicy {
    match read {
        StoreAdministrationRead::Backups { .. } => ReadBudgetPolicy::CollectionWindow,
        StoreAdministrationRead::Status
        | StoreAdministrationRead::BackupJobs
        | StoreAdministrationRead::OperationalJournalStatus
        | StoreAdministrationRead::MaintenanceStatus
        | StoreAdministrationRead::MaintenancePlan { .. } => ReadBudgetPolicy::Identity,
    }
}

fn document_policy(read: &OwnedDocumentRead) -> ReadBudgetPolicy {
    match read {
        OwnedDocumentRead::Recovery {
            read: RecoveryRead::List { .. },
        }
        | OwnedDocumentRead::ListVersions { .. }
        | OwnedDocumentRead::AgentSemanticSnapshot { .. } => ReadBudgetPolicy::CollectionWindow,
        OwnedDocumentRead::Descriptor { .. }
        | OwnedDocumentRead::GetVersion { .. }
        | OwnedDocumentRead::CanvasCompactionEligibility { .. } => ReadBudgetPolicy::Identity,
        OwnedDocumentRead::PrepareAgentSemanticMutation { .. } => ReadBudgetPolicy::BoundedBatch,
        OwnedDocumentRead::Recovery {
            read: RecoveryRead::Inspect { .. } | RecoveryRead::Preview { .. },
        }
        | OwnedDocumentRead::RecoveryArtifact { .. }
        | OwnedDocumentRead::SyncYjs { .. }
        | OwnedDocumentRead::FetchUpdate { .. } => ReadBudgetPolicy::LargeObject,
    }
}

fn library_policy(read: &LibraryRead) -> ReadBudgetPolicy {
    match read {
        LibraryRead::Children { .. }
        | LibraryRead::StandaloneRoots { .. }
        | LibraryRead::Catalog { .. }
        | LibraryRead::MoveDestinations { .. }
        | LibraryRead::PageRelocationDestinations { .. }
        | LibraryRead::AgentSearch { .. }
        | LibraryRead::Files { .. }
        | LibraryRead::FileUsages { .. }
        | LibraryRead::FileVersions { .. }
        | LibraryRead::PageFileInventory { .. }
        | LibraryRead::PageHistory { .. }
        | LibraryRead::PageBacklinks { .. } => ReadBudgetPolicy::CollectionWindow,
        LibraryRead::Imports { .. } | LibraryRead::Import { .. } => ReadBudgetPolicy::BoundedBatch,
        LibraryRead::ImportPreview { .. } => ReadBudgetPolicy::LargeObject,
        LibraryRead::Path { .. } | LibraryRead::ResourceLocation { .. } => {
            ReadBudgetPolicy::FixedDomain
        }
        LibraryRead::Members
        | LibraryRead::StructuralHistoryStates { .. }
        | LibraryRead::BlockTransferPresentationPlan { .. }
        | LibraryRead::ProjectPageSearch { .. }
        | LibraryRead::AuthorizeAgentSearch { .. }
        | LibraryRead::ProjectBlockSearch { .. }
        | LibraryRead::ProjectPageSearchMetadata { .. }
        | LibraryRead::Calendar { .. }
        | LibraryRead::UnscheduledPages { .. }
        | LibraryRead::CalendarSources
        | LibraryRead::PageReferenceCandidates { .. }
        | LibraryRead::PrepareAgentPageCopy { .. }
        | LibraryRead::PrepareAgentCreatePages { .. }
        | LibraryRead::PrepareAgentMovePages { .. } => ReadBudgetPolicy::BoundedBatch,
        LibraryRead::PageContent { .. } | LibraryRead::PageProjectionFile { .. } => {
            ReadBudgetPolicy::LargeObject
        }
        LibraryRead::LocalMember
        | LibraryRead::Metadata
        | LibraryRead::PageDetail { .. }
        | LibraryRead::PageSchedule { .. }
        | LibraryRead::File { .. }
        | LibraryRead::FilePresentation { .. }
        | LibraryRead::ResolvePageFile { .. }
        | LibraryRead::PageDraftProjection { .. }
        | LibraryRead::PreparePageOperation { .. }
        | LibraryRead::AcquireSearchSnapshot { .. }
        | LibraryRead::ReleaseSearchSnapshot { .. }
        | LibraryRead::AgentBlockTarget { .. }
        | LibraryRead::AgentSurfaceDescription { .. }
        | LibraryRead::PageTarget { .. }
        | LibraryRead::PageKeyTarget { .. }
        | LibraryRead::CanvasTarget { .. }
        | LibraryRead::PageMentionDestination { .. }
        | LibraryRead::PageLocation { .. }
        | LibraryRead::ViewLocation { .. }
        | LibraryRead::PageLifecyclePreflight { .. } => ReadBudgetPolicy::Identity,
    }
}

#[test]
fn every_read_variant_has_an_explicit_budget_policy() {
    assert_eq!(
        query_policy(&crate::query::QueryRead::Schema {
            scope: Default::default(),
            relation: None
        }),
        ReadBudgetPolicy::BoundedQuery
    );
    assert_eq!(
        database_policy(&DatabaseRead::CatalogWindow {
            window: Default::default(),
        }),
        ReadBudgetPolicy::CollectionWindow
    );
    assert_eq!(
        database_policy(&DatabaseRead::PageLayout {
            data_source_id: "data-source:audit".to_owned(),
        }),
        ReadBudgetPolicy::FixedDomain
    );
    assert_eq!(
        workspace_policy(&ProjectWorkspaceRead::Project {
            project_id: "project:audit".to_owned(),
        }),
        ReadBudgetPolicy::Identity
    );
    assert_eq!(
        workspace_policy(&ProjectWorkspaceRead::SidebarSectionItemWindow {
            section_id: "section:audit".to_owned(),
            include_archived: Some(false),
            window: Default::default(),
        }),
        ReadBudgetPolicy::CollectionWindow
    );
    assert_eq!(
        automation_policy(&AutomationRead::AutomationHistory {
            automation_id: "audit".to_owned(),
            include_archived: false,
            window: Default::default(),
        }),
        ReadBudgetPolicy::CollectionWindow
    );
    assert_eq!(
        administration_policy(&StoreAdministrationRead::Status),
        ReadBudgetPolicy::Identity
    );
    assert_eq!(
        document_policy(&OwnedDocumentRead::SyncYjs {
            document_id: "document:audit".to_owned(),
            state_vector: Vec::new(),
            history_after_head_seq: None,
        }),
        ReadBudgetPolicy::LargeObject
    );
    assert_eq!(
        library_policy(&LibraryRead::Metadata),
        ReadBudgetPolicy::Identity
    );
}
