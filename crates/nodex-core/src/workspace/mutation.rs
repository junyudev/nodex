use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use nodex_core_contracts::workspace::{
    ProjectAppearance, ProjectCatalogChangeKind, ProjectLifecycle, ProjectMarker,
    ProjectSessionInvalidationScope, ProjectWorkspaceCommitValue, ProjectWorkspaceIntent,
    ProjectWorkspaceReceipt,
};
use nodex_core_contracts::{
    BoundModuleContext, ModuleApplyRequest, ModuleMutationReceipt, ModuleName,
    PageDocumentHeadImpact, ProjectionImpact, StoreEpoch,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::json;

use crate::database::{create_database_authority_records, create_page_key_namespace};
use crate::document::{
    PrimaryCanvasIdentity, create_primary_canvas, primary_canvas_block_id,
    primary_canvas_document_id, read_store_epoch, sha256,
};
use crate::domain::identity::stable_uuid_v7;
use crate::domain::project_appearance::{
    normalize_project_appearance, project_marker_color_literal, project_marker_icon_literal,
};
use crate::infrastructure::durable_mutation::{
    self, CommitResult, DurableMutationScope, OperationIdentity, ReceiptMetadata, SealedOutcome,
};
use crate::infrastructure::event_log::{
    NewChangeLogEntry, append_change_log, load_committed_event_by_sequence,
};
use crate::infrastructure::local_commit;
use crate::infrastructure::module_receipts::read_module_receipt;
#[cfg(test)]
use crate::infrastructure::module_receipts::{NewModuleReceipt, insert_module_receipt};
use crate::infrastructure::projection_impact::expand_database_coordinates;
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode, with_immediate_transaction};
use crate::infrastructure::writer::StoreWriter;

use super::{
    ProjectWorkspaceApplyOutcome, execution, session_lifecycle, session_mutation, sidebar,
    sidebar_section, subagent_projection, thread,
};

const MODULE_NAME: &str = "project_workspace";

#[derive(serde::Serialize)]
#[serde(untagged)]
enum MutationFingerprintIntent<'a> {
    Exact(&'a ProjectWorkspaceIntent),
    SessionDispatch {
        caller_thread_id: &'a str,
        intent: &'a ProjectWorkspaceIntent,
    },
}

const MAX_ID_LENGTH: usize = 512;
const MAX_PROJECT_NAME_CHARS: usize = 256;
const MAX_PROJECT_RESOURCE_NAME_CHARS: usize = 256;
const MAX_PROJECT_DESCRIPTION_BYTES: usize = 100_000;
const MAX_SOURCE_ROOTS: usize = 128;
const MAX_SOURCE_ROOT_BYTES: usize = 4_096;
const MAX_PROJECT_ORDER_SIZE: usize = 100_000;
const MAX_UNARCHIVED_PROJECTS: usize = 200;
const PROJECT_DATABASE_NAME_SUFFIX: &str = " DB";
const PROJECT_CANVAS_NAME_SUFFIX: &str = " Canvas";

struct ProjectAggregateIdentities {
    database_id: String,
    data_source_id: String,
    view_id: String,
}

struct CreatedProjectAggregate {
    identities: ProjectAggregateIdentities,
    canvas: PrimaryCanvasIdentity,
}

pub(super) struct WorkspaceMutationEffects {
    pub(super) operation_kind: &'static str,
    pub(super) project_catalog_change: Option<ProjectCatalogChangeKind>,
    pub(super) change_project_id: Option<String>,
    pub(super) project_ids: Vec<String>,
    pub(super) session_ids: Vec<String>,
    pub(super) thread_ids: Vec<String>,
    pub(super) session_summary_scopes: Vec<ProjectSessionInvalidationScope>,
    pub(super) session_detail_ids: Vec<String>,
    pub(super) block_ids: Vec<String>,
    pub(super) document_ids: Vec<String>,
    pub(super) database_ids: Vec<String>,
    pub(super) page_ids: Vec<String>,
    pub(super) data_source_ids: Vec<String>,
    pub(super) view_ids: Vec<String>,
    pub(super) document_heads: Vec<PageDocumentHeadImpact>,
    pub(super) committed_at: String,
}

impl WorkspaceMutationEffects {
    pub(super) fn absorb_workspace(&mut self, other: Self) {
        self.project_ids.extend(other.project_ids);
        self.session_ids.extend(other.session_ids);
        self.block_ids.extend(other.block_ids);
        self.document_ids.extend(other.document_ids);
        self.database_ids.extend(other.database_ids);
        self.page_ids.extend(other.page_ids);
        self.data_source_ids.extend(other.data_source_ids);
        self.view_ids.extend(other.view_ids);
        self.document_heads.extend(other.document_heads);
    }
    pub(super) fn absorb_database(
        &mut self,
        receipt: nodex_core_contracts::database::DatabaseReceipt,
    ) {
        self.block_ids
            .extend(receipt.affected_page_ids.iter().cloned());
        self.block_ids
            .extend(receipt.affected_database_ids.iter().cloned());
        self.page_ids.extend(receipt.affected_page_ids);
        self.database_ids.extend(receipt.affected_database_ids);
        self.data_source_ids
            .extend(receipt.affected_data_source_ids);
        self.view_ids.extend(receipt.affected_view_ids);
    }
}

pub(super) fn project_session_scope(project_id: Option<&str>) -> ProjectSessionInvalidationScope {
    project_id.map_or(ProjectSessionInvalidationScope::Projectless, |project_id| {
        ProjectSessionInvalidationScope::Project {
            project_id: project_id.to_owned(),
        }
    })
}

struct ProjectSource {
    root: String,
    root_key: String,
}

#[cfg(test)]
pub(super) fn seed_rootless_default_project_for_test(
    writer: &StoreWriter,
    profile_id: &str,
    library_id: &str,
    assets_root: &Path,
) -> Result<(), StoreError> {
    let profile_id = profile_id.to_owned();
    let library_id = library_id.to_owned();
    let assets_root = assets_root.to_path_buf();
    writer.call(move |connection| {
        with_immediate_transaction(connection, |transaction| {
            assert_identity(transaction, &profile_id, &library_id)?;
            let operation_id = "test:rootless-default-project:v1";
            let request_hash = sha256(operation_id.as_bytes());
            let committed_at = sqlite_now(transaction)?;
            let commit = local_commit::begin(
                transaction,
                &read_store_epoch(transaction)?,
                operation_id,
                &request_hash,
                &committed_at,
            )?;
            create_project_records(
                transaction,
                &committed_at,
                &library_id,
                "project:default",
                "Nodex",
                "",
                &ProjectAppearance::default(),
                &[],
                None,
                "test:rootless-default-project:v1",
                &assets_root,
            )?;
            let receipt_context = nodex_core_contracts::BoundModuleContext {
                actor: nodex_core_contracts::Actor::Service {
                    kind: nodex_core_contracts::ServiceKind::Maintenance,
                },
                authorizing_member_id: None,
                editor_history_owner: None,
                principal: None,
                agent_attribution: None,
                profile_id: nodex_core_contracts::ProfileId(profile_id.clone()),
                library_id: nodex_core_contracts::LibraryId(library_id.clone()),
                project_id: Some(nodex_core_contracts::ProjectId(
                    "project:default".to_owned(),
                )),
                connection_id: "test:rootless-default-project".to_owned(),
                adapter: nodex_core_contracts::AdapterKind::Test,
            };
            let event_sequence = append_change_log(
                transaction,
                NewChangeLogEntry {
                    project_id: Some("project:default"),
                    store_epoch: commit.store_epoch(),
                    kind: "project_workspace.changed",
                    operation_id: Some(operation_id),
                    block_ids: &[],
                    document_ids: &[],
                    database_block_ids: &[],
                    payload_json: &json!({
                        "module": MODULE_NAME,
                        "operationKind": "test_seed",
                        "kind": "workspace_changed",
                        "projectIds": ["project:default"],
                    })
                    .to_string(),
                    projection_impact: &ProjectionImpact::All,
                    committed_at: &committed_at,
                },
                &commit,
            )?;
            insert_module_receipt(
                transaction,
                NewModuleReceipt {
                    module_name: MODULE_NAME,
                    operation_id,
                    context: &receipt_context,
                    operation_kind: "test_seed",
                    store_epoch: commit.store_epoch(),
                    request_hash: &request_hash,
                    result: &json!({}),
                    event_sequence: Some(event_sequence),
                    local_commit: Some(&commit),
                    committed_at: &committed_at,
                },
            )?;
            local_commit::finalize(transaction, &commit)?;
            Ok(())
        })
    })
}

pub(super) fn apply(
    writer: &StoreWriter,
    profile_id: &str,
    library_id: &str,
    context: &BoundModuleContext,
    request: ModuleApplyRequest<ProjectWorkspaceIntent>,
    assets_root: &Path,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    let profile_id = profile_id.to_owned();
    let library_id = library_id.to_owned();
    let context = context.clone();
    let assets_root = assets_root.to_path_buf();
    writer.call(move |connection| {
        let result = with_immediate_transaction(connection, |transaction| {
            assert_identity(transaction, &profile_id, &library_id)?;
            let store_epoch = read_store_epoch(transaction)?;
            if request.store_epoch.0 != store_epoch {
                return Err(StoreError::new(
                    StoreErrorCode::StaleStoreEpoch,
                    "Project Workspace mutation targets a stale store epoch",
                    true,
                ));
            }
            validate_id("operation_id", &request.operation_id)?;
            if let ProjectWorkspaceIntent::Source { command } = &request.intent
                && !matches!(command, nodex_core_contracts::sources::SourceCommand::ReplyToOrigin { .. }) {
                super::sources::authorize(transaction, &context, &library_id, command)?;
            }
            if let ProjectWorkspaceIntent::Wait { command } = &request.intent {
                super::waits::authorize(&context, command)?;
            }
            super::automation_assessment::authorize(transaction, &library_id, &context, &request.intent)?;
            let admitted_intent = super::agent_command::admit(
                transaction,
                &library_id,
                &context,
                &request.intent,
            )?;
            let context = crate::infrastructure::actors::workspace(transaction, &context, &request.intent)?;
            // An Agent command retry belongs to its caller root across Turns. Admission above
            // still checks the current Turn's persisted authority before receipt replay.
            // Runtime observations can change after a lost response. Capture identity is the
            // person's immutable input; receipt replay preserves the first durable decision.
            let mut capture_intent = request.intent.clone();

            if let ProjectWorkspaceIntent::AgentCommand{intent,..}=&mut capture_intent
                && let ProjectWorkspaceIntent::Source{command:nodex_core_contracts::sources::SourceCommand::FollowThread{thread,..}}=intent.as_mut() {
                    thread.title.clear();thread.state.clear();thread.head=None;thread.draft=false;thread.observation_revision=0;thread.observations.clear();
                }
            // A retried wait_for observes the condition again and measures its deadline anew.
            if let ProjectWorkspaceIntent::AgentCommand{intent,..}=&mut capture_intent
                && let ProjectWorkspaceIntent::Wait{command:nodex_core_contracts::waits::WaitCommand::Create{deadline_at_ms,observation,..}}=intent.as_mut() {
                    *deadline_at_ms=0;observation.observed_at_ms=0;observation.summary.clear();
                }
            if let ProjectWorkspaceIntent::ReplyToPageTurn { dispatch, .. } = &mut capture_intent { *dispatch=None; }
            if let ProjectWorkspaceIntent::SendInboxMessage { start: Some(start), .. } = &mut capture_intent {
                use nodex_core_contracts::inbox::ProjectWorkspaceInboxStartRequest::*;
                // Keep the requested kind in the fingerprint. Settings and catalog resolution
                // may change before a caller retries a lost receipt.
                match start.as_mut() {
                    NewChat { execution_selection, preparation_error } => {
                        *execution_selection = None;
                        *preparation_error = None;
                    },
                    Routed { suggestions_off, execution_selection, preparation_error } => {
                        *suggestions_off = false;
                        *execution_selection = None;
                        *preparation_error = None;
                    },
                }
            }
            let fingerprint_intent = match &capture_intent {
                ProjectWorkspaceIntent::AgentCommand { provenance, intent } => {
                    MutationFingerprintIntent::SessionDispatch {
                        caller_thread_id: &provenance.authority.root_thread_id,
                        intent,
                    }
                }
                intent => MutationFingerprintIntent::Exact(intent),
            };
            let fingerprint = serde_json::to_vec(&(
                &context.profile_id,
                &context.library_id,
                &context.project_id,
                &context.adapter,
                request.contract_version,
                &request.store_epoch,
                &fingerprint_intent,
            ))
            .map_err(|_| internal("Project Workspace mutation cannot be fingerprinted"))?;
            let request_hash = sha256(&fingerprint);
            crate::infrastructure::member_admission::admit_operation(transaction, &context, MODULE_NAME, &request.operation_id)?;
            if let Some(stored) =
                read_module_receipt(transaction, MODULE_NAME, &request.operation_id)?
            {
                if stored.request_hash != request_hash {
                    return Err(StoreError::new(
                        StoreErrorCode::IdempotencyKeyReused,
                        "operation_id is already bound to another Project Workspace intent",
                        false,
                    ));
                }
                let mut committed = serde_json::from_value::<
                    crate::ModuleWriterResult<ProjectWorkspaceCommitValue, ProjectWorkspaceReceipt>,
                >(stored.result)
                .map_err(|_| corrupt("Stored Project Workspace receipt is invalid"))?;
                if let ProjectWorkspaceIntent::EnsureCodexThreadSession {
                    thread_id, expected_execution_host_id, ..
                } = admitted_intent {
                    super::codex_thread_navigation::validate_replayed_session(
                        transaction, &library_id, thread_id, expected_execution_host_id,
                        &committed.value.affected_session_ids,
                    )?;
                }
                committed.receipt.mutation.duplicate = true;
                return Ok(ProjectWorkspaceApplyOutcome {
                    committed,
                    event: None,
                });
            }

            let agent_provenance = match &request.intent {
                ProjectWorkspaceIntent::AgentCommand { provenance, .. } => Some(provenance.as_ref()),
                _ => None,
            };
            match admitted_intent {
                ProjectWorkspaceIntent::EnsureInboxNotes { scope } => super::inbox::notes::ensure(
                    transaction, &library_id, &context, &store_epoch, &request.operation_id,
                    &request_hash, scope,
                ),
                ProjectWorkspaceIntent::SetInboxRoutingConsent {auto_handle}=>{
                    if !matches!(context.actor,nodex_core_contracts::Actor::Member {..}) {return Err(StoreError::new(StoreErrorCode::Unauthorized,"Only a Member may grant routing consent",false));}
                    let member=crate::infrastructure::actors::requesting_member(transaction,&context)?;
                    let now=super::session_mutation::sqlite_now(transaction)?;
                    run_mutation(transaction,&context,&store_epoch,&request.operation_id,&request_hash,&now,|_| {
                        let set = auto_handle.iter().copied().collect::<std::collections::BTreeSet<_>>();
                        let value = serde_json::to_string(&set).map_err(|_| internal("Cannot encode Inbox consent"))?;
                        transaction.execute(
                            "INSERT INTO member_inbox_preferences(member_id,auto_handle) VALUES(?1,?2)
                             ON CONFLICT(member_id) DO UPDATE SET auto_handle=excluded.auto_handle",
                            params![member,value],
                        )?;
                        Ok(super::inbox::simple_effects("inbox_routing_consent",&now))
                    })
                },
                intent @ (ProjectWorkspaceIntent::RecordChatDelivery{..}|ProjectWorkspaceIntent::BindChatInbound{..}|ProjectWorkspaceIntent::HandBackMessage{..}) => super::inbox::handback::apply(transaction, &library_id, &context, &store_epoch, &request.operation_id, &request_hash, agent_provenance, intent),

                intent @ (ProjectWorkspaceIntent::PauseWork { .. } | ProjectWorkspaceIntent::ResumeWork { .. }) => super::execution_holds::apply(transaction, &context, &library_id, &store_epoch, &request.operation_id, &request_hash, intent),
                ProjectWorkspaceIntent::AutomationAssessment { command } => super::automation_assessment::apply(transaction, &context, &library_id, &store_epoch, &request.operation_id, &request_hash, command),
                ProjectWorkspaceIntent::Source { command } => super::sources::apply(transaction, &context, &library_id, super::sources::SourceReceiptIdentity { epoch: &store_epoch, operation: &request.operation_id, hash: &request_hash }, command, agent_provenance),
                intent @ (ProjectWorkspaceIntent::ClaimPageWorkspace { .. } | ProjectWorkspaceIntent::BindPageWorkspace { .. } | ProjectWorkspaceIntent::RecordPageWorkspaceReady { .. } | ProjectWorkspaceIntent::RecordPageWorkspaceFailed { .. } | ProjectWorkspaceIntent::RequestPageWorkspaceCleanup { .. } | ProjectWorkspaceIntent::MarkPageWorkspaceRemoved { .. } | ProjectWorkspaceIntent::UpsertPagePullRequest { .. }) => super::page_workspace::apply(transaction, &context, &library_id, &store_epoch, &request.operation_id, &request_hash, intent),
                ProjectWorkspaceIntent::AcceptPageWork { .. } | ProjectWorkspaceIntent::ReportPageWork { .. } | ProjectWorkspaceIntent::RecordSessionExecution { .. } => super::work_facts::apply(transaction, &context, &library_id, &store_epoch, &request.operation_id, &request_hash, admitted_intent, agent_provenance),
                ProjectWorkspaceIntent::CreatePageFor { target, page_id, document_id, title } => {
                    super::page_create::create_page_for(
                        transaction, &context, &library_id, &store_epoch,
                        &request.operation_id, &request_hash, target, page_id, document_id, title, "",
                    )
                }
                intent @ (ProjectWorkspaceIntent::AnswerInboxQuestion { .. } | ProjectWorkspaceIntent::ReplyToPageTurn { .. } | ProjectWorkspaceIntent::ClaimTurnNotification { .. }) => super::inbox::nodex::apply(transaction, &library_id, &context, &store_epoch, &request.operation_id, &request_hash, agent_provenance, intent),
                ProjectWorkspaceIntent::SendInboxMessage {
                    require_confirmation,
                    suggest_on_request,
                    agent,
                    start,
                    reply_to_page_id,
                    expected_store_epoch,
                    page_id,
                    document_id,
                    body,
                    title,
                    project_id,
                } => {
                    if expected_store_epoch.as_deref().is_some_and(|epoch| epoch != store_epoch) {
                        return Err(StoreError::new(
                            StoreErrorCode::StaleStoreEpoch,
                            "Capture belongs to a previous Store",
                            true,
                        ));
                    }
                    super::inbox::send_message(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        agent_provenance,
                        page_id,
                        document_id,
                        body,
                        title.as_deref(),
                        project_id.as_deref(),
                        reply_to_page_id.as_deref(),
                        agent.as_ref(),
                        start.as_deref(),
                        *require_confirmation,
                        *suggest_on_request,
                        &assets_root,
                    )
                },
                ProjectWorkspaceIntent::StopInboxSuggestion { page_id } => super::inbox::stop_suggestion(
                    transaction, &library_id, &context, &store_epoch, &request.operation_id,
                    &request_hash, page_id,
                ),
                intent @ (ProjectWorkspaceIntent::BeginInboxRouting { .. } | ProjectWorkspaceIntent::StartInboxRoutingRun { .. } | ProjectWorkspaceIntent::RecordInboxRoutingRefusal { .. }
                    | ProjectWorkspaceIntent::ConfirmInboxDispatch { .. }
                    | ProjectWorkspaceIntent::DispatchInboxEntries { .. }
                    | ProjectWorkspaceIntent::EditInboxMessage { .. }
                    | ProjectWorkspaceIntent::UndoInboxDecision { .. }
                    | ProjectWorkspaceIntent::BeginInboxDispatch { .. }
                    | ProjectWorkspaceIntent::PrepareInboxSuggestions { .. }
                    | ProjectWorkspaceIntent::SettleInboxSuggestion { .. }
                    | ProjectWorkspaceIntent::RequestInboxSuggestion { .. }
                    | ProjectWorkspaceIntent::RequestInboxTidy { .. }
                    | ProjectWorkspaceIntent::CompleteInboxDispatch { .. }
                    | ProjectWorkspaceIntent::RecordInboxStartPreparationFailure { .. }
                    | ProjectWorkspaceIntent::FailInboxDispatch { .. }) => super::inbox::apply_reliable(
                        transaction, &library_id, &context, &store_epoch, &request.operation_id,
                        &request_hash, intent.clone(), &assets_root),
                ProjectWorkspaceIntent::HoldAutomationDecision {lease_id,page_id,document_id,title} => super::inbox::hold_automation_decision(transaction, &library_id, &context, &store_epoch, &request.operation_id, &request_hash, lease_id, page_id, document_id, title),
                ProjectWorkspaceIntent::RefreshAutomationDecision {dispatch_id} => super::inbox::refresh_automation_decision(transaction, &library_id, &context, &store_epoch, &request.operation_id, &request_hash, dispatch_id),
                intent @ (ProjectWorkspaceIntent::SetInboxSnooze { .. } | ProjectWorkspaceIntent::SnoozeInboxRow { .. } | ProjectWorkspaceIntent::SettleInboxTurn { .. } | ProjectWorkspaceIntent::WakeInboxEntries { .. } | ProjectWorkspaceIntent::PublishDueInboxSnooze { .. }
                    | ProjectWorkspaceIntent::ClaimInboxSnoozeNotification { .. }) => super::inbox::snooze::apply(
                        transaction, &library_id, &context, &store_epoch, &request.operation_id,
                        &request_hash, intent,
                    ),
                ProjectWorkspaceIntent::KeepInboxEntries { page_ids } => super::inbox::keep_entries(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    page_ids,
                ),
                ProjectWorkspaceIntent::DeleteInboxMessages { page_ids } => {
                    super::inbox::delete_messages(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        page_ids,
                    )
                }
                intent @ (ProjectWorkspaceIntent::MarkInboxMessagesDone { page_ids } | ProjectWorkspaceIntent::ReturnInboxMessages { page_ids }) => {
                    super::inbox::resolve_messages(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        page_ids,
                        matches!(intent, ProjectWorkspaceIntent::ReturnInboxMessages { .. }),
                        &assets_root,
                    )
                }
                ProjectWorkspaceIntent::SetInboxEntryKind {
                    page_id,
                    entry_kind,
                } => super::inbox::set_kind(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    page_id,
                    *entry_kind,
                ),
                ProjectWorkspaceIntent::SetInboxEntryImportant { page_id, important } => {
                    super::inbox::set_important(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        page_id,
                        *important,
                    )
                }
                ProjectWorkspaceIntent::ArrangeInboxFollowUps { page_ids, destination } => {
                    super::inbox::batches::arrange(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        page_ids,
                        destination,
                    )
                }
                ProjectWorkspaceIntent::RenameInboxBatch { batch_id, name } => {
                    super::inbox::batches::rename(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        batch_id,
                        name,
                    )
                }
                ProjectWorkspaceIntent::ReviseInboxMessage { page_id } => {
                    super::inbox::revise_message(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        page_id,
                    )
                }
                ProjectWorkspaceIntent::RecordInboxSuggestionFailure { page_ids, message } => {
                    super::inbox::record_suggestion_failure(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        page_ids,
                        message,
                    )
                }
                ProjectWorkspaceIntent::RetryInboxDispatch { proposal_id } => {
                    super::inbox::retry_dispatch(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        proposal_id,
                    )
                }
                ProjectWorkspaceIntent::ReorderBuiltinSidebarItems { lane, expected_order_revision, item_ids } => {
                    super::sidebar_builtin::reorder(
                        transaction, &library_id, &context, &store_epoch,
                        &request.operation_id, &request_hash, *lane,
                        expected_order_revision, super::sidebar_builtin::OrderSelection::Complete(item_ids),
                    )
                }
                ProjectWorkspaceIntent::PrioritizeBuiltinSidebarProjects { lane, expected_order_revision, project_ids } => {
                    super::sidebar_builtin::reorder(
                        transaction, &library_id, &context, &store_epoch,
                        &request.operation_id, &request_hash, *lane,
                        expected_order_revision, super::sidebar_builtin::OrderSelection::ProjectPrefix(project_ids),
                    )
                }
                ProjectWorkspaceIntent::AgentCommand { .. } => {
                    Err(internal("Nested Agent Workspace command was not rejected"))
                }
                ProjectWorkspaceIntent::Wait { command } => super::waits::apply(transaction, &context, &library_id, super::waits::WaitReceiptIdentity { epoch: &store_epoch, operation: &request.operation_id, hash: &request_hash }, command, agent_provenance),
                ProjectWorkspaceIntent::CreateProject {
                    project_id,
                    name,
                    description,
                    appearance,
                    source_roots,
                    page_key_prefix,
                } => create_project(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    project_id,
                    name,
                    description,
                    appearance.as_ref(),
                    source_roots,
                    page_key_prefix.as_deref(),
                    &assets_root,
                ),
                ProjectWorkspaceIntent::UpdateProject {
                    project_id,
                    expected_binding_revision,
                    name,
                    description,
                    appearance,
                    source_roots,
                } => update_project(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    project_id,
                    *expected_binding_revision,
                    name.as_deref(),
                    description.as_deref(),
                    appearance.as_ref(),
                    source_roots.as_deref(),
                ),
                ProjectWorkspaceIntent::SetProjectLifecycle {
                    project_id,
                    lifecycle,
                } => set_project_lifecycle(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    project_id,
                    *lifecycle,
                ),
                ProjectWorkspaceIntent::ReorderProjects { project_ids } => reorder_projects(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    project_ids,
                ),
                ProjectWorkspaceIntent::ReorderPinnedProjects { project_ids } => {
                    reorder_pinned_projects(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        project_ids,
                    )
                }
                ProjectWorkspaceIntent::SetProjectPinned { project_id, pinned } => {
                    set_project_pinned(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        project_id,
                        *pinned,
                    )
                }
                ProjectWorkspaceIntent::CreateSidebarSection {
                    section_id,
                    name,
                    initial_item,
                } => sidebar_section::create_section(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    section_id,
                    name,
                    initial_item.as_ref(),
                ),
                ProjectWorkspaceIntent::RenameSidebarSection {
                    section_id,
                    name,
                    expected_revision,
                } => sidebar_section::rename_section(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    section_id,
                    name,
                    *expected_revision,
                ),
                ProjectWorkspaceIntent::DeleteSidebarSection {
                    section_id,
                    expected_revision,
                } => sidebar_section::set_section_deleted(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    section_id,
                    *expected_revision,
                    true,
                ),
                ProjectWorkspaceIntent::RestoreSidebarSection {
                    section_id,
                    expected_revision,
                } => sidebar_section::set_section_deleted(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    section_id,
                    *expected_revision,
                    false,
                ),
                ProjectWorkspaceIntent::MoveSidebarSectionItem {
                    item,
                    section_id,
                    placement,
                } => sidebar_section::move_item(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    item,
                    section_id.as_deref(),
                    placement,
                ),
                ProjectWorkspaceIntent::ReorderSidebarSectionItems { section_id, items } => {
                    sidebar_section::reorder_section_items(
                        transaction, &library_id, &context, &store_epoch,
                        &request.operation_id, &request_hash, section_id, items,
                    )
                }
                ProjectWorkspaceIntent::ReorderSidebarSectionSessions {
                    section_id,
                    session_ids,
                } => sidebar_section::reorder_section_sessions(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    section_id,
                    session_ids,
                ),
                ProjectWorkspaceIntent::ReorderSidebarSections { section_ids } => {
                    sidebar_section::reorder_sections(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        section_ids,
                    )
                }
                ProjectWorkspaceIntent::ArchiveSidebarSectionSessions {
                    section_id,
                    replacement_session_id,
                } => {
                    sidebar_section::archive_section_sessions(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        section_id,
                        replacement_session_id.as_deref(),
                    )
                }
                ProjectWorkspaceIntent::SetSessionsSettled { session_ids, settled } => {
                    session_mutation::set_sessions_settled(
                        transaction, &library_id, &context, &store_epoch,
                        &request.operation_id, &request_hash, session_ids, *settled,
                    )
                }
                ProjectWorkspaceIntent::SettleIdleSessions { idle_before_ms } => {
                    session_lifecycle::settle_idle_sessions(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        *idle_before_ms,
                    )
                }
                ProjectWorkspaceIntent::UpsertSidebarSectionHostLink { link } => {
                    sidebar_section::upsert_host_link(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        link,
                    )
                }
                ProjectWorkspaceIntent::DeleteSidebarSectionHostLink {
                    section_id,
                    host_id,
                } => sidebar_section::delete_host_link(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    section_id,
                    host_id,
                ),
                ProjectWorkspaceIntent::AdmitSessionHandoff {
                    session_id,
                    thread_id,
                    handoff_request_hash: dispatch_request_hash,
                } => {
                    validate_id("session_id", session_id)?;
                    validate_id("thread_id", thread_id)?;
                    if dispatch_request_hash.len() != 64
                        || !dispatch_request_hash.bytes().all(|byte| byte.is_ascii_hexdigit())
                    {
                        return Err(invalid("Session dispatch requires a SHA-256 request hash"));
                    }
                    let target = session_mutation::require_session(
                        transaction, &library_id, session_id,
                    )?;
                    if target.archived || target.thread_id.as_deref() != Some(thread_id.as_str()) {
                        return Err(invalid("Session dispatch requires the current active Thread binding"));
                    }
                    finish_no_op(
                        transaction,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        "admit_session_handoff",
                        target.project_id.into_iter().collect(),
                        vec![session_id.clone()],
                        &sqlite_now(transaction)?,
                    )
                }
                ProjectWorkspaceIntent::StartPageWork { .. } | ProjectWorkspaceIntent::SettlePageWorkLaunch { .. } => super::page_work::apply(transaction,&context,&library_id,&store_epoch,&request.operation_id,&request_hash,admitted_intent),
                ProjectWorkspaceIntent::CreateSession {
                    session_id,
                    project_id,
                    title,
                    initial_page_ids,
                } => session_lifecycle::create_session(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    session_id,
                    project_id.as_deref(),
                    title,
                    initial_page_ids,
                    None,
                ),
                ProjectWorkspaceIntent::CreateAgentRuntimeSession {
                    pending_historical_run_id,
                    decision_run,
                    session_id,
                    project_id,
                    title,
                    initial_page_ids,
                    agent_selection,
                    runtime_id,
                    runtime_thread_id,
                    launch_request_id,
                    side_chat_source_session_id,
                } => super::agent_runtime_binding::create_session(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    session_id,
                    project_id.as_deref(),
                    title,
                    initial_page_ids,
                    agent_selection.as_ref(),
                    runtime_id,
                    runtime_thread_id,
                    launch_request_id,
                    "create_agent_runtime_session",
                    None,
                    side_chat_source_session_id.as_deref(),
                    decision_run.as_ref(),
                    pending_historical_run_id.as_deref(),
                ),
                ProjectWorkspaceIntent::PromoteSideChat { session_id, runtime_id, runtime_thread_id, request_id } => super::session_side_chats::promote(
                    transaction, &library_id, &context, &store_epoch, &request.operation_id,
                    &request_hash, session_id, runtime_id, runtime_thread_id, request_id,
                ),
                ProjectWorkspaceIntent::AcknowledgeDecisionRunStopped { session_id } => super::decision_run::acknowledge_stopped(
                    transaction, &library_id, &context, &store_epoch, &request.operation_id, &request_hash, session_id,
                ),
                ProjectWorkspaceIntent::AdoptNativeSessionExecution {
                    session_id,project_id,expected_native_thread_id,expected_native_host_id,
                    runtime_id,runtime_thread_id,launch_request_id,
                } => super::agent_runtime_binding::adopt_native_session(
                    transaction,&library_id,&context,&store_epoch,&request.operation_id,&request_hash,
                    session_id,project_id.as_deref(),expected_native_thread_id,expected_native_host_id,
                    runtime_id,runtime_thread_id,launch_request_id,
                ),
                ProjectWorkspaceIntent::CreateSessionInSidebarSection {
                    session_id,
                    section_id,
                    title,
                    initial_page_ids,
                } => session_lifecycle::create_session(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    session_id,
                    None,
                    title,
                    initial_page_ids,
                    Some(section_id),
                ),
                ProjectWorkspaceIntent::EnsureDefaultDraftSession {
                    session_id,
                    project_id,
                    title,
                } => session_lifecycle::ensure_default_draft_session(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    session_id,
                    project_id.as_deref(),
                    title,
                ),
                ProjectWorkspaceIntent::ClaimDraftSession { session_id, title } => {
                    session_lifecycle::claim_draft_session(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        session_id,
                        title,
                    )
                }
                ProjectWorkspaceIntent::BindChatFolder { session_id, folder } => super::chat_folder::change(
                    transaction, &library_id, &context, &store_epoch, &request.operation_id,
                    &request_hash, session_id, Some(folder),
                ),
                ProjectWorkspaceIntent::ResetChatFolder { session_id } => super::chat_folder::change(
                    transaction, &library_id, &context, &store_epoch, &request.operation_id,
                    &request_hash, session_id, None,
                ),
                ProjectWorkspaceIntent::DeleteSession { session_id } => {
                    session_lifecycle::delete_session(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        session_id,
                    )
                }
                ProjectWorkspaceIntent::MoveSession {
                    session_id,
                    project_id,
                    placement,
                } => session_lifecycle::move_session(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    session_id,
                    project_id.as_deref(),
                    placement.as_ref(),
                ),
                ProjectWorkspaceIntent::PlaceSession { session_id, placement } => session_lifecycle::place_session(
                    transaction, &library_id, &context, &store_epoch, &request.operation_id, &request_hash, session_id, placement,
                ),
                ProjectWorkspaceIntent::RecordSessionActivity { entries } => session_lifecycle::record_session_activity(
                    transaction, &library_id, &context, &store_epoch, &request.operation_id, &request_hash, entries,
                ),
                ProjectWorkspaceIntent::UpsertThread { thread_id, patch } => thread::upsert_thread(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    thread_id,
                    patch,
                ),
                ProjectWorkspaceIntent::UpdateThread { thread_id, patch } => thread::update_thread(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    thread_id,
                    patch,
                ),
                ProjectWorkspaceIntent::SetThreadExecutionLocation {
                    thread_id,
                    location,
                } => thread::set_thread_execution_location(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    thread_id,
                    location,
                ),
                ProjectWorkspaceIntent::EnsureCodexThreadSession {
                    thread_id, expected_execution_host_id, expected_binding,
                    session_id, title, observation,
                } => super::codex_thread_navigation::ensure_session(
                    transaction, &library_id, &context, &store_epoch,
                    &request.operation_id, &request_hash, thread_id, expected_execution_host_id,
                    expected_binding, session_id, title, observation.as_deref(),
                ),
                ProjectWorkspaceIntent::ObserveCodexThreadMetadata {
                    thread_id, expected_execution_host_id, expected_binding,
                    expected_parent_thread_id, observation,
                } => super::codex_thread_navigation::observe_metadata(
                    transaction, &library_id, &context, &store_epoch, &request.operation_id,
                    &request_hash, thread_id, expected_execution_host_id, expected_binding,
                    expected_parent_thread_id.as_deref(), observation,
                ),
                ProjectWorkspaceIntent::AttachNativeSession {session_id,thread_id,project_id,backend_binding,native_session_id,native_home,title,cwd,created_at,updated_at} => thread::attach_native_session(
                    transaction, &library_id, &context, &store_epoch, &request.operation_id, &request_hash,
                    session_id, thread_id, project_id.as_deref(), backend_binding, native_session_id, native_home,
                    title, cwd, *created_at, *updated_at,
                ),
                ProjectWorkspaceIntent::BindThreadBackendSession {
                    thread_id,
                    backend_binding,
                    backend_session_id,
                    expected_backend_session_id,
                    native_home,
                    native_state,
                    runtime_options,
                } => thread::bind_thread_backend_session(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    thread_id,
                    backend_binding,
                    backend_session_id,
                    expected_backend_session_id.as_deref(),
                    native_home.as_deref(),
                    native_state.as_ref(),
                    runtime_options.as_ref(),
                ),
                ProjectWorkspaceIntent::ClearThreadBackendSession {
                    thread_id,
                    backend_binding,
                } => thread::clear_thread_backend_session(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    thread_id,
                    backend_binding,
                ),
                ProjectWorkspaceIntent::DeleteThread { thread_id } => thread::delete_thread(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    thread_id,
                ),
                ProjectWorkspaceIntent::RetainThreadAssets { thread_id, prepared_blob_receipt_ids } => super::thread_assets::retain(
                    transaction, &context, &store_epoch, &request.operation_id, &request_hash, thread_id, prepared_blob_receipt_ids,
                ),
                ProjectWorkspaceIntent::ObserveAppServerThreadWindow {
                    sweep_id,
                    thread_ids,
                } => thread::observe_app_server_thread_window(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    sweep_id,
                    thread_ids,
                ),
                ProjectWorkspaceIntent::ReconcileAppServerThreadSweep { sweep_id, limit } => {
                    thread::reconcile_app_server_thread_sweep(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        sweep_id,
                        *limit,
                    )
                }
                ProjectWorkspaceIntent::ObserveSubagentDiscoveryPage {
                    universe,
                    page_identity,
                    observations,
                    continuation,
                    complete,
                } => subagent_projection::observe_discovery_page(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    universe,
                    page_identity,
                    observations,
                    continuation.as_deref(),
                    *complete,
                ),
                ProjectWorkspaceIntent::ObserveSubagentStatusEvidence {
                    universe,
                    thread_id,
                    status,
                    evidence_kind,
                    source_revision,
                    observed_at_ms,
                    precondition,
                } => subagent_projection::observe_status_evidence(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    universe,
                    thread_id,
                    *status,
                    *evidence_kind,
                    *source_revision,
                    *observed_at_ms,
                    precondition.as_ref(),
                ),
                ProjectWorkspaceIntent::BufferSubagentStatusEvidence {
                    host_id,
                    source_epoch,
                    generation,
                    thread_id,
                    status,
                    evidence_kind,
                    source_revision,
                    observed_at_ms,
                } => subagent_projection::buffer_status_evidence(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    host_id,
                    source_epoch,
                    *generation,
                    thread_id,
                    *status,
                    *evidence_kind,
                    *source_revision,
                    *observed_at_ms,
                ),
                ProjectWorkspaceIntent::SetThreadArchived {
                    thread_id,
                    archived,
                } => thread::set_thread_archived(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    thread_id,
                    *archived,
                ),
                ProjectWorkspaceIntent::SetThreadPinned {
                    thread_id,
                    pinned,
                    placement,
                } => {
                    thread::set_thread_pinned(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        thread_id,
                        *pinned,
                        placement.as_ref(),
                    )
                }
                ProjectWorkspaceIntent::ReorderPinnedThreads { thread_ids } => {
                    thread::reorder_pinned_threads(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        thread_ids,
                    )
                }
                ProjectWorkspaceIntent::MoveThread {
                    thread_id,
                    source,
                    target,
                    placement,
                    metadata,
                    workspace_transition,
                    runtime_workspace_roots,
                } => sidebar::move_thread(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    thread_id,
                    match source {
                        nodex_core_contracts::workspace::ProjectWorkspaceThreadLane::Project {
                            project_id,
                        } => Some(project_id.as_str()),
                        nodex_core_contracts::workspace::ProjectWorkspaceThreadLane::Projectless => {
                            None
                        }
                    },
                    match target {
                        nodex_core_contracts::workspace::ProjectWorkspaceThreadLane::Project {
                            project_id,
                        } => Some(project_id.as_str()),
                        nodex_core_contracts::workspace::ProjectWorkspaceThreadLane::Projectless => {
                            None
                        }
                    },
                    placement,
                    metadata,
                    workspace_transition.as_ref(),
                    runtime_workspace_roots.as_deref(),
                ),
                ProjectWorkspaceIntent::CommitThreadWorkspaceTransition {
                    thread_id,
                    revision,
                    workspace,
                } => execution::commit_workspace_transition(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    thread_id,
                    revision,
                    workspace,
                ),
                ProjectWorkspaceIntent::SetQueuedMessageState { state } => {
                    let session_ids = super::queued_message_state::accept_user_messages(transaction, state)?;
                    super::queued_message_state::write(transaction, state)?;
                    let scopes = if session_ids.is_empty() { vec![] } else { vec![nodex_core_contracts::workspace::ProjectSessionInvalidationScope::All] };
                    thread::finish_thread_mutation(transaction, &library_id, &context, &store_epoch, &request.operation_id, &request_hash, "set_queued_message_state", scopes, vec![], session_ids, vec![])
                }
                ProjectWorkspaceIntent::SelectThreadReadStateIdentity { identity_key, execution_host_keys } => {
                    super::thread_read_state::project(transaction, identity_key.as_deref(), execution_host_keys)?;
                    thread::finish_thread_mutation(transaction, &library_id, &context, &store_epoch, &request.operation_id, &request_hash, "select_thread_read_state_identity", vec![nodex_core_contracts::workspace::ProjectSessionInvalidationScope::All], vec![], vec![], vec![])
                }
                ProjectWorkspaceIntent::SetIdentityThreadUnread { identity_key, execution_host_key, thread_id, unread } => {
                    super::thread_read_state::set(transaction, identity_key, execution_host_key, thread_id, *unread)?;
                    thread::finish_thread_mutation(transaction, &library_id, &context, &store_epoch, &request.operation_id, &request_hash, "set_identity_thread_unread", vec![], vec![], vec![], vec![])
                }
                ProjectWorkspaceIntent::ClearIdentityThreadReadState { identity_key } => {
                    super::thread_read_state::clear(transaction, identity_key)?;
                    thread::finish_thread_mutation(transaction, &library_id, &context, &store_epoch, &request.operation_id, &request_hash, "clear_identity_thread_read_state", vec![], vec![], vec![], vec![])
                }
                ProjectWorkspaceIntent::SetThreadUnread { thread_id, unread } => {
                    thread::set_thread_unread(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        thread_id,
                        *unread,
                    )
                }
                ProjectWorkspaceIntent::ReplaceThreadDynamicToolCatalogs {
                    thread_id,
                    catalogs,
                } => thread::replace_dynamic_tool_catalogs(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    thread_id,
                    catalogs,
                ),
                ProjectWorkspaceIntent::MergeThreadWritableRoots { thread_id, roots } => {
                    execution::mutate_writable_roots(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        thread_id,
                        roots,
                        true,
                    )
                }
                ProjectWorkspaceIntent::ReplaceThreadWritableRoots { thread_id, roots } => {
                    execution::mutate_writable_roots(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        thread_id,
                        roots,
                        false,
                    )
                }
                ProjectWorkspaceIntent::AdmitTurnAuthority {
                    thread_id,
                    turn_id,
                    root_thread_id,
                    actor_project_id,
                } => execution::admit_turn_authority(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    thread_id,
                    turn_id,
                    root_thread_id,
                    actor_project_id.as_deref(),
                ),
                ProjectWorkspaceIntent::AcknowledgeAgentRuntimeExecutionCleanup { cleanup_id,runtime_id,runtime_thread_id } => super::agent_runtime_cleanup::acknowledge(transaction,&library_id,&context,&store_epoch,&request.operation_id,&request_hash,cleanup_id,runtime_id,runtime_thread_id),
                ProjectWorkspaceIntent::UpsertBackgroundProcess {
                    process,
                    preserve_started_at,
                } => execution::upsert_background_process(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    process,
                    preserve_started_at.unwrap_or(true),
                ),
                ProjectWorkspaceIntent::MutateSession { session_id, intent } => {
                    session_mutation::mutate_session(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        session_id,
                        intent,
                    )
                }
            }
        });
        // Content mutations can exhaust View ranks; preparation must survive semantic rollback.
        crate::database::finish_order_attempt(connection, result)
    })
}

#[allow(clippy::too_many_arguments)]
fn create_project(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    project_id: &str,
    name: &str,
    description: &str,
    appearance: Option<&ProjectAppearance>,
    source_roots: &[String],
    page_key_prefix: Option<&str>,
    assets_root: &Path,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    validate_project_input(project_id, description)?;
    require_unarchived_project_capacity(connection, library_id)?;
    let sources = normalize_space_sources(connection, library_id, source_roots)?;
    let name = normalize_project_name(name, &sources)?;
    let appearance = appearance
        .map(normalize_project_appearance)
        .transpose()
        .map_err(invalid)?
        .unwrap_or_default();
    let committed_at = sqlite_now(connection)?;
    let commit_result = durable_mutation::run(
        connection,
        OperationIdentity {
            module: ModuleName::ProjectWorkspace,
            module_name: MODULE_NAME,
            operation_id,
            intent_hash: request_hash,
            store_epoch,
            committed_at: &committed_at,
            context,
        },
        |scope| {
            let created = create_project_records(
                connection,
                &committed_at,
                library_id,
                project_id,
                &name,
                description,
                &appearance,
                &sources,
                page_key_prefix,
                operation_id,
                assets_root,
            )?;
            seal_mutation(
                scope,
                context,
                operation_id,
                WorkspaceMutationEffects {
                    operation_kind: "create_project",
                    project_catalog_change: Some(ProjectCatalogChangeKind::Created),
                    change_project_id: Some(project_id.to_owned()),
                    project_ids: vec![project_id.to_owned()],
                    session_ids: Vec::new(),
                    thread_ids: Vec::new(),
                    session_summary_scopes: Vec::new(),
                    session_detail_ids: Vec::new(),
                    block_ids: vec![
                        created.identities.database_id.clone(),
                        created.canvas.block_id,
                    ],
                    document_ids: vec![created.canvas.document_id],
                    database_ids: vec![created.identities.database_id],
                    page_ids: Vec::new(),
                    data_source_ids: Vec::new(),
                    view_ids: Vec::new(),
                    document_heads: Vec::new(),
                    committed_at: committed_at.clone(),
                },
            )
        },
    )?;
    workspace_commit_result(connection, commit_result)
}

pub(super) fn run_mutation(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    committed_at: &str,
    apply: impl FnOnce(&DurableMutationScope<'_>) -> Result<WorkspaceMutationEffects, StoreError>,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    run_mutation_with_folder_result(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        committed_at,
        Default::default(),
        apply,
    )
}

#[derive(Default)]
pub(super) struct FolderMutationResult {
    pub(super) bound: Option<nodex_core_contracts::workspace::ChatFolder>,
    pub(super) replaced: Option<nodex_core_contracts::workspace::ChatFolder>,
    pub(super) deleted: Vec<nodex_core_contracts::workspace::ChatFolder>,
}

#[allow(clippy::too_many_arguments)]
pub(super) fn run_mutation_with_folder_result(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    committed_at: &str,
    folders: FolderMutationResult,
    apply: impl FnOnce(&DurableMutationScope<'_>) -> Result<WorkspaceMutationEffects, StoreError>,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    run_mutation_with_result(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        committed_at,
        |scope, value| {
            value.chat_folder = folders.bound;
            value.replaced_chat_folder = folders.replaced;
            value.deleted_chat_folders = folders.deleted;
            apply(scope)
        },
    )
}

pub(super) fn run_mutation_with_result(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    committed_at: &str,
    apply: impl FnOnce(
        &DurableMutationScope<'_>,
        &mut ProjectWorkspaceCommitValue,
    ) -> Result<WorkspaceMutationEffects, StoreError>,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    let result = durable_mutation::run(
        connection,
        OperationIdentity {
            module: ModuleName::ProjectWorkspace,
            module_name: MODULE_NAME,
            operation_id,
            intent_hash: request_hash,
            store_epoch,
            committed_at,
            context,
        },
        |scope| {
            let mut value = ProjectWorkspaceCommitValue::default();
            let effects = apply(scope, &mut value)?;
            seal_mutation_with_result(scope, context, operation_id, effects, value)
        },
    )?;
    workspace_commit_result(connection, result)
}

pub(super) fn finish_mutation(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    effects: WorkspaceMutationEffects,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    let committed_at = effects.committed_at.clone();
    run_mutation(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        &committed_at,
        |_| Ok(effects),
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn finish_no_op(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    operation_kind: &'static str,
    project_ids: Vec<String>,
    session_ids: Vec<String>,
    committed_at: &str,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    finish_no_op_with_folder(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        operation_kind,
        project_ids,
        session_ids,
        committed_at,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn finish_no_op_with_folder(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    operation_kind: &'static str,
    project_ids: Vec<String>,
    session_ids: Vec<String>,
    committed_at: &str,
    folder: Option<nodex_core_contracts::workspace::ChatFolder>,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    let result = durable_mutation::run(
        connection,
        OperationIdentity {
            module: ModuleName::ProjectWorkspace,
            module_name: MODULE_NAME,
            operation_id,
            intent_hash: request_hash,
            store_epoch,
            committed_at,
            context,
        },
        |scope| {
            seal_no_op(
                scope,
                operation_id,
                operation_kind,
                committed_at,
                ProjectWorkspaceCommitValue {
                    chat_folder: folder,
                    affected_project_ids: project_ids,
                    affected_session_ids: session_ids,
                    ..Default::default()
                },
            )
        },
    )?;
    workspace_commit_result(connection, result)
}

pub(super) fn seal_no_op(
    scope: &DurableMutationScope<'_>,
    operation_id: &str,
    operation_kind: &'static str,
    committed_at: &str,
    value: ProjectWorkspaceCommitValue,
) -> Result<
    SealedOutcome<crate::ModuleWriterResult<ProjectWorkspaceCommitValue, ProjectWorkspaceReceipt>>,
    StoreError,
> {
    let commit_seq = local_commit::head(scope.connection())?;
    let event_sequence = scope.connection().query_row(
        "SELECT COALESCE(MAX(seq), 0) FROM change_log",
        [],
        |row| row.get::<_, i64>(0),
    )?;
    let committed = crate::ModuleWriterResult {
        receipt: ProjectWorkspaceReceipt {
            mutation: ModuleMutationReceipt {
                operation_id: operation_id.to_owned(),
                duplicate: false,
            },
            affected_project_ids: value.affected_project_ids.clone(),
            affected_session_ids: value.affected_session_ids.clone(),
        },
        value,
        commit_seq,
        event_sequence,
        store_epoch: StoreEpoch(scope.store_epoch().to_owned()),
    };
    Ok(scope.no_op(
        committed,
        ReceiptMetadata {
            operation_kind,
            event_sequence: None,
            committed_at,
        },
    ))
}

pub(super) fn workspace_commit_result(
    connection: &Connection,
    result: CommitResult<
        crate::ModuleWriterResult<ProjectWorkspaceCommitValue, ProjectWorkspaceReceipt>,
    >,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    result.verify_manifest_identity(|committed| {
        (committed.commit_seq, committed.store_epoch.0.clone())
    })?;
    match result {
        CommitResult::Committed {
            outcome: committed, ..
        } => {
            let event = load_committed_event_by_sequence(connection, committed.event_sequence)?;
            Ok(ProjectWorkspaceApplyOutcome {
                committed,
                event: Some(event),
            })
        }
        CommitResult::NoOp { outcome: committed } => Ok(ProjectWorkspaceApplyOutcome {
            committed,
            event: None,
        }),
        CommitResult::IdempotentReplay {
            outcome: mut committed,
            ..
        } => {
            committed.receipt.mutation.duplicate = true;
            Ok(ProjectWorkspaceApplyOutcome {
                committed,
                event: None,
            })
        }
    }
}

fn seal_mutation(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    operation_id: &str,
    effects: WorkspaceMutationEffects,
) -> Result<
    SealedOutcome<crate::ModuleWriterResult<ProjectWorkspaceCommitValue, ProjectWorkspaceReceipt>>,
    StoreError,
> {
    seal_mutation_with_created_page(scope, context, operation_id, effects, None)
}

pub(super) fn seal_mutation_with_created_page(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    operation_id: &str,
    effects: WorkspaceMutationEffects,
    created_page: Option<nodex_core_contracts::workspace::ProjectWorkspaceCreatedPage>,
) -> Result<
    SealedOutcome<crate::ModuleWriterResult<ProjectWorkspaceCommitValue, ProjectWorkspaceReceipt>>,
    StoreError,
> {
    seal_mutation_with_result(
        scope,
        context,
        operation_id,
        effects,
        ProjectWorkspaceCommitValue {
            created_page,
            ..Default::default()
        },
    )
}

pub(super) fn seal_mutation_with_result(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    operation_id: &str,
    effects: WorkspaceMutationEffects,
    value: ProjectWorkspaceCommitValue,
) -> Result<
    SealedOutcome<crate::ModuleWriterResult<ProjectWorkspaceCommitValue, ProjectWorkspaceReceipt>>,
    StoreError,
> {
    let connection = scope.connection();
    let store_epoch = scope.store_epoch();
    // Creating a Session can establish ownership. Claiming an existing draft preserves its owner.
    if matches!(
        effects.operation_kind,
        "create_session"
            | "create_agent_runtime_session"
            | "ensure_default_draft_session"
            | "create_session_in_sidebar_section"
    ) && let Some(member) = context
        .actor
        .member_id()
        .or(context.authorizing_member_id.as_deref())
    {
        for session in &effects.session_ids {
            super::chat_stewardship::record_owner(
                connection,
                session,
                member,
                &effects.committed_at,
            )?;
        }
    }
    if effects.operation_kind.starts_with("inbox_")
        && effects.operation_kind != "inbox_automation_assessment"
    {
        crate::automation::firing::record_inbox_changes(
            scope,
            context,
            operation_id,
            &effects.page_ids,
        )?;
    }
    let event_settled = if matches!(
        effects.operation_kind,
        "record_session_execution" | "settle_page_work_launch"
    ) {
        super::inbox::event_automation::record_execution_changes(
            scope,
            context,
            operation_id,
            &effects.session_ids,
        )?
    } else {
        false
    };
    let target_session_lifecycle = match effects.operation_kind {
        "archive_session" => Some(crate::automation::TargetSessionLifecycle::Archived),
        "delete_session" => Some(crate::automation::TargetSessionLifecycle::Deleted),
        _ => None,
    };
    if let Some(lifecycle) = target_session_lifecycle {
        crate::automation::on_target_session_lifecycle(
            scope,
            context,
            operation_id,
            &effects.session_ids,
            lifecycle,
        )?;
    }
    let payload = json!({
        "module": MODULE_NAME,
        "operationKind": effects.operation_kind,
        "pageIds": effects.page_ids,
        "kind": "workspace_changed",
        "projectCatalogChange": effects.project_catalog_change,
        "projectIds": effects.project_ids,
        "sessionIds": effects.session_ids,
        "threadIds": effects.thread_ids,
        "sessionSummaryScopes": effects.session_summary_scopes,
        "sessionDetailIds": effects.session_detail_ids,
        "inboxChanged": event_settled || effects.operation_kind.starts_with("inbox_"),
    });
    let projection_impact = expand_database_coordinates(
        connection,
        ProjectionImpact::Resources {
            page_ids: effects.page_ids.clone(),
            database_ids: effects.database_ids.clone(),
            data_source_ids: effects.data_source_ids.clone(),
            view_ids: effects.view_ids.clone(),
            document_heads: effects.document_heads.clone(),
        },
    )?;
    crate::database::record_local_projection_delta(
        connection,
        scope.evidence(),
        &context.library_id.0,
        &projection_impact,
    )?;
    let payload_json =
        serde_json::to_string(&payload).map_err(|_| internal("Project Workspace event payload"))?;
    let event_sequence = append_change_log(
        connection,
        NewChangeLogEntry {
            project_id: effects.change_project_id.as_deref(),
            store_epoch,
            kind: "project_workspace.changed",
            operation_id: Some(operation_id),
            block_ids: &effects.block_ids,
            document_ids: &effects.document_ids,
            database_block_ids: &effects.database_ids,
            payload_json: &payload_json,
            projection_impact: &projection_impact,
            committed_at: &effects.committed_at,
        },
        scope.evidence(),
    )?;
    let committed = crate::ModuleWriterResult {
        value: ProjectWorkspaceCommitValue {
            inbox_write: if matches!(effects.operation_kind, "inbox_write" | "inbox_write_replay") {
                effects.page_ids.first().map(|id| {
                    nodex_core_contracts::workspace::InboxWriteResult {
                        page_id: id.clone(),
                        replay: effects.operation_kind == "inbox_write_replay",
                    }
                })
            } else {
                None
            },
            inbox_created_page_ids: if effects.operation_kind == "inbox_confirm_plan" {
                let json = connection.query_row(
                    "SELECT page_ids_json FROM inbox_plan_results WHERE operation_id=?1",
                    [operation_id],
                    |row| row.get::<_, String>(0),
                )?;
                serde_json::from_str(&json).map_err(|_| internal("Invalid plan result"))?
            } else {
                Vec::new()
            },
            inbox_undo_token: connection
                .query_row(
                    "SELECT token FROM inbox_decision_undo WHERE operation_id=?1",
                    [operation_id],
                    |row| row.get(0),
                )
                .optional()?,
            affected_project_ids: effects.project_ids.clone(),
            affected_session_ids: effects.session_ids.clone(),
            affected_thread_ids: effects.thread_ids.clone(),
            ..value
        },
        receipt: ProjectWorkspaceReceipt {
            mutation: ModuleMutationReceipt {
                operation_id: operation_id.to_owned(),
                duplicate: false,
            },
            affected_project_ids: effects.project_ids.clone(),
            affected_session_ids: effects.session_ids.clone(),
        },
        commit_seq: scope.commit_seq(),
        event_sequence,
        store_epoch: StoreEpoch(store_epoch.to_owned()),
    };
    Ok(scope.seal(
        committed,
        ReceiptMetadata {
            operation_kind: effects.operation_kind,
            event_sequence: Some(event_sequence),
            committed_at: &effects.committed_at,
        },
    ))
}

#[allow(clippy::too_many_arguments)]
fn update_project(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    project_id: &str,
    expected_binding_revision: i64,
    name: Option<&str>,
    description: Option<&str>,
    appearance: Option<&ProjectAppearance>,
    source_roots: Option<&[String]>,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    validate_id("project_id", project_id)?;
    if expected_binding_revision < 1 {
        return Err(invalid("expected_binding_revision must be positive"));
    }
    let (lifecycle, binding_revision, previous_name) =
        require_project(connection, library_id, project_id)?;
    if lifecycle != "active" {
        return Err(conflict(
            "Project must be active to update metadata or sources",
        ));
    }
    if binding_revision != expected_binding_revision {
        return Err(StoreError::new(
            StoreErrorCode::RevisionConflict,
            "Project binding revision changed",
            true,
        ));
    }
    let name = name
        .map(|value| normalize_project_name(value, &[]))
        .transpose()?
        .filter(|next| next != &previous_name);
    if let Some(value) = description {
        validate_description(value)?;
    }
    let appearance = appearance
        .map(normalize_project_appearance)
        .transpose()
        .map_err(invalid)?;
    let sources = source_roots
        .map(|sources| normalize_space_sources(connection, library_id, sources))
        .transpose()?;
    let now = sqlite_now(connection)?;
    let metadata_changed = name.is_some() || description.is_some() || appearance.is_some();
    if !metadata_changed && sources.is_none() {
        return finish_no_op(
            connection,
            context,
            store_epoch,
            operation_id,
            request_hash,
            "update_project",
            Vec::new(),
            Vec::new(),
            &now,
        );
    }
    let project_catalog_change = if sources.is_some() {
        ProjectCatalogChangeKind::SourcesUpdated
    } else {
        ProjectCatalogChangeKind::MetadataUpdated
    };
    run_mutation(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        &now,
        |scope| {
            let renamed = name
                .as_deref()
                .map(|next| {
                    rename_primary_resources(
                        connection,
                        library_id,
                        project_id,
                        &derive_project_resource_name(&previous_name, PROJECT_DATABASE_NAME_SUFFIX),
                        &derive_project_resource_name(&previous_name, PROJECT_CANVAS_NAME_SUFFIX),
                        next,
                        &now,
                    )
                })
                .transpose()?;
            if metadata_changed {
                let appearance_storage = appearance.as_ref().map(project_appearance_storage);
                let changed = connection.execute(
                    "UPDATE projects SET \
                       name = COALESCE(?1, name), description = COALESCE(?2, description), \
                       appearance_color = COALESCE(?3, appearance_color), \
                       appearance_marker_kind = COALESCE(?4, appearance_marker_kind), \
                       appearance_marker_value = COALESCE(?5, appearance_marker_value), \
                       binding_revision = binding_revision + 1, updated = ?6 \
                     WHERE id = ?7 AND library_id = ?8 AND binding_revision = ?9",
                    params![
                        name.as_deref(),
                        description,
                        appearance_storage.as_ref().map(|value| value.0),
                        appearance_storage.as_ref().map(|value| value.1),
                        appearance_storage.as_ref().map(|value| value.2.as_str()),
                        now,
                        project_id,
                        library_id,
                        expected_binding_revision,
                    ],
                )?;
                if changed != 1 {
                    return Err(corrupt("Project disappeared during metadata update"));
                }
            }
            if let Some(sources) = &sources {
                connection.execute(
                    "DELETE FROM project_sources WHERE project_id = ?1",
                    [project_id],
                )?;
                insert_project_sources(connection, project_id, sources, &now)?;
                if !metadata_changed {
                    let changed = connection.execute(
                        "UPDATE projects SET binding_revision = binding_revision + 1, updated = ?1 \
                         WHERE id = ?2 AND library_id = ?3 AND binding_revision = ?4",
                        params![now, project_id, library_id, expected_binding_revision],
                    )?;
                    if changed != 1 {
                        return Err(corrupt("Project disappeared during source update"));
                    }
                }
            }
            if let Some((database_id, canvas)) = renamed {
                crate::library::record_project_resource_renames(
                    scope,
                    context,
                    project_id,
                    database_id,
                    canvas,
                )?;
            }
            let effects = project_mutation_effects(
                "update_project",
                project_catalog_change,
                project_id,
                Vec::new(),
                now.clone(),
            );
            Ok(effects)
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn set_project_lifecycle(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    project_id: &str,
    lifecycle: ProjectLifecycle,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    validate_id("project_id", project_id)?;
    let (current_lifecycle, _, _) = require_project(connection, library_id, project_id)?;
    let next_lifecycle = lifecycle_literal(lifecycle);
    let now = sqlite_now(connection)?;
    if current_lifecycle == "archived" && next_lifecycle != "archived" {
        require_unarchived_project_capacity(connection, library_id)?;
    }
    let mut effects = project_mutation_effects(
        "set_project_lifecycle",
        ProjectCatalogChangeKind::LifecycleUpdated,
        project_id,
        vec![ProjectSessionInvalidationScope::All],
        now.clone(),
    );
    run_mutation(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        &now,
        |_| {
            if current_lifecycle != next_lifecycle {
                let changed = connection.execute(
                    "UPDATE projects SET lifecycle = ?1, binding_revision = binding_revision + 1, \
                       updated = ?2 WHERE id = ?3 AND library_id = ?4 AND lifecycle = ?5",
                    params![
                        next_lifecycle,
                        now,
                        project_id,
                        library_id,
                        current_lifecycle
                    ],
                )?;
                if changed != 1 {
                    return Err(StoreError::new(
                        StoreErrorCode::RevisionConflict,
                        "Project lifecycle changed",
                        true,
                    ));
                }
                // The lifecycle trigger changes the active Project binding presented by Library reads.
                effects.database_ids = connection
                    .query_row(
                        "SELECT database_block_id FROM project_database_bindings
                         WHERE project_id = ?1 AND library_id = ?2",
                        params![project_id, library_id],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()?
                    .into_iter()
                    .collect();
                if next_lifecycle == "archived" {
                    connection.execute(
                        "DELETE FROM pinned_project_order WHERE project_id = ?1",
                        [project_id],
                    )?;
                    connection.execute(
                        "DELETE FROM project_order WHERE project_id = ?1",
                        [project_id],
                    )?;
                } else if current_lifecycle == "archived" {
                    connection.execute(
                        "INSERT INTO project_order(project_id, \"order\", updated) \
                         SELECT ?1, COALESCE(MAX(ordering.\"order\"), -1) + 1, ?2 \
                         FROM project_order ordering \
                         JOIN projects project ON project.id = ordering.project_id \
                         WHERE project.library_id = ?3",
                        params![project_id, now, library_id],
                    )?;
                }
            }
            Ok(effects)
        },
    )
}

fn reorder_projects(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    project_ids: &[String],
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    if project_ids.len() > MAX_PROJECT_ORDER_SIZE {
        return Err(invalid("Project order exceeds its bound"));
    }
    for project_id in project_ids {
        validate_id("project_id", project_id)?;
    }
    let requested = project_ids.iter().cloned().collect::<BTreeSet<_>>();
    if requested.len() != project_ids.len() {
        return Err(invalid("Project order contains duplicate identities"));
    }
    let current = connection
        .prepare(
            "SELECT project.id FROM projects project \
             LEFT JOIN project_order ordering ON ordering.project_id = project.id \
             WHERE project.library_id = ?1 AND project.lifecycle <> 'archived' \
             ORDER BY COALESCE(ordering.\"order\", 9223372036854775807), \
               project.created, project.id",
        )?
        .query_map([library_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if requested != current.iter().cloned().collect::<BTreeSet<_>>() {
        return Err(StoreError::new(
            StoreErrorCode::Conflict,
            "Project order must contain exactly the current sidebar Projects",
            true,
        ));
    }
    let now = sqlite_now(connection)?;
    for (order, project_id) in project_ids.iter().enumerate() {
        connection.execute(
            "INSERT INTO project_order(project_id, \"order\", updated) VALUES (?1, ?2, ?3) \
             ON CONFLICT(project_id) DO UPDATE SET \
               \"order\" = excluded.\"order\", updated = excluded.updated",
            params![
                project_id,
                i64::try_from(order).map_err(|_| internal("Project order"))?,
                now
            ],
        )?;
    }
    let change_project_id = project_ids.first().cloned();
    finish_mutation(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        WorkspaceMutationEffects {
            operation_kind: "reorder_projects",
            project_catalog_change: Some(ProjectCatalogChangeKind::Reordered),
            change_project_id,
            project_ids: project_ids.to_vec(),
            session_ids: Vec::new(),
            thread_ids: Vec::new(),
            session_summary_scopes: Vec::new(),
            session_detail_ids: Vec::new(),
            block_ids: Vec::new(),
            document_ids: Vec::new(),
            database_ids: Vec::new(),
            page_ids: Vec::new(),
            data_source_ids: Vec::new(),
            view_ids: Vec::new(),
            document_heads: Vec::new(),
            committed_at: now,
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn set_project_pinned(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    project_id: &str,
    pinned: bool,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    validate_id("project_id", project_id)?;
    let (lifecycle, _, _) = require_project(connection, library_id, project_id)?;
    if lifecycle != "active" {
        return Err(conflict("Project must be active to change pin state"));
    }
    let now = sqlite_now(connection)?;
    if pinned {
        connection.execute(
            "DELETE FROM workspace_sidebar_section_items WHERE project_id = ?1",
            [project_id],
        )?;
        connection.execute(
            "INSERT INTO pinned_project_order(project_id, \"order\", updated) \
             SELECT ?1, COALESCE(MAX(pinned.\"order\"), -1) + 1, ?2 \
             FROM projects project \
             LEFT JOIN pinned_project_order pinned ON pinned.project_id = project.id \
             WHERE project.library_id = ?3 \
             ON CONFLICT(project_id) DO NOTHING",
            params![project_id, now, library_id],
        )?;
    } else {
        connection.execute(
            "DELETE FROM pinned_project_order WHERE project_id = ?1",
            [project_id],
        )?;
    }
    finish_project_mutation(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        "set_project_pinned",
        ProjectCatalogChangeKind::PinUpdated,
        project_id,
        Vec::new(),
        Vec::new(),
        now,
    )
}

#[allow(clippy::too_many_arguments)]
fn reorder_pinned_projects(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    project_ids: &[String],
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    if project_ids.len() > MAX_PROJECT_ORDER_SIZE {
        return Err(invalid("Pinned Project order exceeds its bound"));
    }
    for project_id in project_ids {
        validate_id("project_id", project_id)?;
    }
    let requested = project_ids.iter().cloned().collect::<BTreeSet<_>>();
    if requested.len() != project_ids.len() {
        return Err(invalid(
            "Pinned Project order contains duplicate identities",
        ));
    }
    let current = connection
        .prepare(
            "SELECT project.id FROM pinned_project_order pinned \
             JOIN projects project ON project.id = pinned.project_id \
             WHERE project.library_id = ?1 AND project.lifecycle <> 'archived' \
             ORDER BY pinned.\"order\", project.created, project.id",
        )?
        .query_map([library_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if requested != current.iter().cloned().collect::<BTreeSet<_>>() {
        return Err(StoreError::new(
            StoreErrorCode::Conflict,
            "Pinned Project order must contain exactly the current pinned Projects",
            true,
        ));
    }
    let now = sqlite_now(connection)?;
    for (order, project_id) in project_ids.iter().enumerate() {
        let changed = connection.execute(
            "UPDATE pinned_project_order SET \"order\" = ?1, updated = ?2 \
             WHERE project_id = ?3",
            params![
                i64::try_from(order).map_err(|_| internal("Pinned Project order"))?,
                now,
                project_id,
            ],
        )?;
        if changed != 1 {
            return Err(corrupt("Pinned Project order changed during mutation"));
        }
    }
    let change_project_id = project_ids.first().cloned();
    finish_mutation(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        WorkspaceMutationEffects {
            operation_kind: "reorder_pinned_projects",
            project_catalog_change: Some(ProjectCatalogChangeKind::PinUpdated),
            change_project_id,
            project_ids: project_ids.to_vec(),
            session_ids: Vec::new(),
            thread_ids: Vec::new(),
            session_summary_scopes: Vec::new(),
            session_detail_ids: Vec::new(),
            block_ids: Vec::new(),
            document_ids: Vec::new(),
            database_ids: Vec::new(),
            page_ids: Vec::new(),
            data_source_ids: Vec::new(),
            view_ids: Vec::new(),
            document_heads: Vec::new(),
            committed_at: now,
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn finish_project_mutation(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    operation_kind: &'static str,
    project_catalog_change: ProjectCatalogChangeKind,
    project_id: &str,
    database_ids: Vec<String>,
    session_summary_scopes: Vec<ProjectSessionInvalidationScope>,
    committed_at: String,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    let mut effects = project_mutation_effects(
        operation_kind,
        project_catalog_change,
        project_id,
        session_summary_scopes,
        committed_at,
    );
    effects.database_ids = database_ids;
    finish_mutation(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        effects,
    )
}

fn project_mutation_effects(
    operation_kind: &'static str,
    project_catalog_change: ProjectCatalogChangeKind,
    project_id: &str,
    session_summary_scopes: Vec<ProjectSessionInvalidationScope>,
    committed_at: String,
) -> WorkspaceMutationEffects {
    WorkspaceMutationEffects {
        operation_kind,
        project_catalog_change: Some(project_catalog_change),
        change_project_id: Some(project_id.to_owned()),
        project_ids: vec![project_id.to_owned()],
        session_ids: Vec::new(),
        thread_ids: Vec::new(),
        session_summary_scopes,
        session_detail_ids: Vec::new(),
        block_ids: Vec::new(),
        document_ids: Vec::new(),
        database_ids: Vec::new(),
        page_ids: Vec::new(),
        data_source_ids: Vec::new(),
        view_ids: Vec::new(),
        document_heads: Vec::new(),
        committed_at,
    }
}

fn require_project(
    connection: &Connection,
    library_id: &str,
    project_id: &str,
) -> Result<(String, i64, String), StoreError> {
    connection
        .query_row(
            "SELECT lifecycle, binding_revision, name FROM projects \
             WHERE id = ?1 AND library_id = ?2",
            params![project_id, library_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| not_found("Project is unavailable in this Library"))
}

fn lifecycle_literal(lifecycle: ProjectLifecycle) -> &'static str {
    match lifecycle {
        ProjectLifecycle::Active => "active",
        ProjectLifecycle::Inactive => "inactive",
        ProjectLifecycle::Archived => "archived",
    }
}

#[allow(clippy::too_many_arguments)]
fn create_project_records(
    connection: &Connection,
    committed_at: &str,
    library_id: &str,
    project_id: &str,
    name: &str,
    description: &str,
    appearance: &ProjectAppearance,
    sources: &[ProjectSource],
    page_key_prefix: Option<&str>,
    identity_namespace: &str,
    assets_root: &Path,
) -> Result<CreatedProjectAggregate, StoreError> {
    let identities = aggregate_identities(identity_namespace, project_id);
    let canvas_block_id = primary_canvas_block_id(project_id);
    let canvas_document_id = primary_canvas_document_id(project_id);
    let collision = connection
        .query_row(
            "SELECT 1 WHERE EXISTS (SELECT 1 FROM projects WHERE id = ?1) \
             OR EXISTS (SELECT 1 FROM blocks WHERE id IN (?2, ?3)) \
             OR EXISTS (SELECT 1 FROM documents WHERE id = ?4) \
             OR EXISTS (SELECT 1 FROM data_sources WHERE id = ?5) \
             OR EXISTS (SELECT 1 FROM database_views WHERE id = ?6)",
            params![
                project_id,
                identities.database_id,
                canvas_block_id,
                canvas_document_id,
                identities.data_source_id,
                identities.view_id,
            ],
            |_| Ok(()),
        )
        .optional()?;
    if collision.is_some() {
        return Err(StoreError::new(
            StoreErrorCode::Conflict,
            "Project aggregate identity already exists",
            false,
        ));
    }
    let database_name = derive_project_resource_name(name, PROJECT_DATABASE_NAME_SUFFIX);
    let canvas_name = derive_project_resource_name(name, PROJECT_CANVAS_NAME_SUFFIX);
    let now = committed_at.to_owned();
    let appearance_storage = project_appearance_storage(appearance);
    connection.execute("UPDATE project_order SET \"order\" = \"order\" + 1", [])?;
    connection.execute(
        "INSERT INTO projects(\
           id, library_id, database_block_id, lifecycle, binding_revision, name, description, \
           appearance_color, appearance_marker_kind, appearance_marker_value, created, updated\
         ) VALUES (?1, ?2, ?3, 'active', 1, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
        params![
            project_id,
            library_id,
            identities.database_id,
            name,
            description,
            appearance_storage.0,
            appearance_storage.1,
            appearance_storage.2,
            now
        ],
    )?;
    connection.execute(
        "INSERT INTO project_order(project_id, \"order\", updated) VALUES (?1, 0, ?2)",
        params![project_id, now],
    )?;
    insert_project_sources(connection, project_id, sources, &now)?;
    connection.execute(
        "INSERT INTO blocks(\
           id, library_id, type, lifecycle, placement_revision, metadata_revision, \
           created_at, updated_at\
         ) VALUES (?1, ?2, 'database', 'active', 1, 1, ?3, ?3)",
        params![identities.database_id, library_id, now],
    )?;
    create_database_authority_records(
        connection,
        library_id,
        &identities.database_id,
        &identities.data_source_id,
        &identities.view_id,
        &database_name,
        true,
        &now,
    )?;
    create_page_key_namespace(
        connection,
        library_id,
        &identities.database_id,
        page_key_prefix,
        name,
        &now,
    )?;
    connection.execute(
        "INSERT INTO project_database_bindings(\
           project_id, library_id, database_block_id, lifecycle, revision, created_at, updated_at\
         ) VALUES (?1, ?2, ?3, 'active', 1, ?4, ?4)",
        params![project_id, library_id, identities.database_id, now],
    )?;
    let canvas = create_primary_canvas(
        connection,
        library_id,
        project_id,
        &canvas_name,
        &now,
        assets_root,
    )?;
    // A new Project's resources enter the top of the Library, its Database ahead of its Canvas.
    crate::library::insert_library_placement(
        connection,
        library_id,
        &identities.database_id,
        crate::library::LibraryRootPosition::First,
        &now,
    )?;

    Ok(CreatedProjectAggregate { identities, canvas })
}

fn insert_project_sources(
    connection: &Connection,
    project_id: &str,
    sources: &[ProjectSource],
    now: &str,
) -> Result<(), StoreError> {
    for (order, source) in sources.iter().enumerate() {
        connection.execute(
            "INSERT INTO project_sources(\
               project_id, root, root_key, \"order\", created, updated\
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![
                project_id,
                source.root,
                source.root_key,
                i64::try_from(order).map_err(|_| internal("Project source order"))?,
                now,
            ],
        )?;
    }
    Ok(())
}

fn aggregate_identities(namespace: &str, project_id: &str) -> ProjectAggregateIdentities {
    ProjectAggregateIdentities {
        database_id: stable_uuid_v7(namespace, "database", project_id),
        data_source_id: stable_uuid_v7(namespace, "data_source", project_id),
        view_id: stable_uuid_v7(namespace, "view", project_id),
    }
}

fn validate_project_input(project_id: &str, description: &str) -> Result<(), StoreError> {
    validate_id("project_id", project_id)?;
    validate_description(description)
}

fn require_unarchived_project_capacity(
    connection: &Connection,
    library_id: &str,
) -> Result<(), StoreError> {
    let project_count = connection.query_row(
        "SELECT count(*) FROM projects \
         WHERE library_id = ?1 AND lifecycle <> 'archived'",
        [library_id],
        |row| row.get::<_, i64>(0),
    )?;
    if project_count
        < i64::try_from(MAX_UNARCHIVED_PROJECTS).expect("Project collection bound fits i64")
    {
        return Ok(());
    }
    Err(StoreError::new(
        StoreErrorCode::ResourceExhausted,
        "Available Project collection exceeds its fixed bound; remove a Project first",
        false,
    ))
}

fn validate_description(description: &str) -> Result<(), StoreError> {
    if description.len() > MAX_PROJECT_DESCRIPTION_BYTES {
        return Err(invalid("Project description exceeds its bound"));
    }
    Ok(())
}

fn project_appearance_storage(
    appearance: &ProjectAppearance,
) -> (&'static str, &'static str, String) {
    let color = project_marker_color_literal(appearance.color);
    match &appearance.marker {
        ProjectMarker::Icon { icon } => {
            (color, "icon", project_marker_icon_literal(*icon).to_owned())
        }
        ProjectMarker::Emoji { emoji } => (color, "emoji", emoji.clone()),
    }
}

fn normalize_project_name(name: &str, sources: &[ProjectSource]) -> Result<String, StoreError> {
    let explicit = name.trim();
    let value = if !explicit.is_empty() {
        explicit.to_owned()
    } else {
        sources
            .first()
            .and_then(|source| Path::new(&source.root).file_name())
            .and_then(|name| name.to_str())
            .filter(|name| !name.is_empty())
            .unwrap_or("New project")
            .to_owned()
    };
    if value.chars().count() > MAX_PROJECT_NAME_CHARS || value.chars().any(char::is_control) {
        return Err(invalid("Project name is invalid"));
    }
    Ok(value)
}

fn rename_primary_resources(
    connection: &Connection,
    library_id: &str,
    project_id: &str,
    current_database_name: &str,
    current_canvas_name: &str,
    next_project_name: &str,
    now: &str,
) -> Result<(Option<String>, Option<PrimaryCanvasIdentity>), StoreError> {
    let database_id = crate::library::rename_bound_primary_database_if_named(
        connection,
        library_id,
        project_id,
        current_database_name,
        &derive_project_resource_name(next_project_name, PROJECT_DATABASE_NAME_SUFFIX),
        now,
    )?;
    let canvas = crate::library::rename_primary_canvas_if_named(
        connection,
        library_id,
        project_id,
        current_canvas_name,
        &derive_project_resource_name(next_project_name, PROJECT_CANVAS_NAME_SUFFIX),
        now,
    )?;
    Ok((database_id, canvas))
}

pub(crate) fn repair_legacy_project_resource_names(
    connection: &Connection,
    now: &str,
) -> Result<(usize, usize), StoreError> {
    // These were the literal names written at Project creation before names were derived.
    let mut projects = connection.prepare(
        "SELECT id, library_id, name FROM projects WHERE library_id IS NOT NULL ORDER BY id",
    )?;
    let projects = projects.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    let mut database_count = 0;
    let mut canvas_count = 0;
    for project in projects {
        let (project_id, library_id, project_name) = project?;
        let (database, canvas) = rename_primary_resources(
            connection,
            &library_id,
            &project_id,
            "Cards",
            "Canvas",
            &project_name,
            now,
        )?;
        database_count += usize::from(database.is_some());
        canvas_count += usize::from(canvas.is_some());
    }
    Ok((database_count, canvas_count))
}

fn derive_project_resource_name(project_name: &str, suffix: &str) -> String {
    let suffix_chars = suffix.chars().count();
    let project_name_chars = project_name.chars().count();
    if project_name_chars + suffix_chars <= MAX_PROJECT_RESOURCE_NAME_CHARS {
        return format!("{project_name}{suffix}");
    }

    let prefix_chars = MAX_PROJECT_RESOURCE_NAME_CHARS.saturating_sub(suffix_chars + 1);
    let prefix = project_name.chars().take(prefix_chars).collect::<String>();
    format!("{}…{suffix}", prefix.trim_end())
}

fn normalize_space_sources(
    connection: &Connection,
    library: &str,
    values: &[String],
) -> Result<Vec<ProjectSource>, StoreError> {
    let kind: String = connection.query_row(
        "SELECT CASE WHEN hosted=1 THEN 'team' ELSE space_kind END FROM libraries WHERE id=?1",
        [library],
        |row| row.get(0),
    )?;
    if kind != "team" {
        return normalize_source_roots(values);
    }
    if values.len() > MAX_SOURCE_ROOTS {
        return Err(invalid("Project sources exceed their bound"));
    }
    let mut seen = BTreeSet::new();
    values
        .iter()
        .filter(|value| seen.insert(value.as_str()))
        .map(|value| {
            if !nodex_core_contracts::workspace::is_canonical_repository_remote(value) {
                return Err(invalid(
                    "Team Project sources require canonical HTTPS Git remotes",
                ));
            }
            Ok(ProjectSource {
                root: value.clone(),
                root_key: value.clone(),
            })
        })
        .collect()
}

fn normalize_source_roots(values: &[String]) -> Result<Vec<ProjectSource>, StoreError> {
    if values.len() > MAX_SOURCE_ROOTS {
        return Err(invalid("Project source roots exceed their bound"));
    }
    let mut seen = BTreeSet::new();
    let mut sources = Vec::new();
    for value in values {
        let root = value.trim();
        if root.is_empty() {
            continue;
        }
        if root.len() > MAX_SOURCE_ROOT_BYTES
            || root.chars().any(char::is_control)
            || !PathBuf::from(root).is_absolute()
        {
            return Err(invalid(
                "Project source root must be a bounded absolute path",
            ));
        }
        let root_key = root.to_owned();
        if !seen.insert(root_key.clone()) {
            continue;
        }
        sources.push(ProjectSource {
            root: root.to_owned(),
            root_key,
        });
    }
    Ok(sources)
}

fn assert_identity(
    connection: &Connection,
    profile_id: &str,
    library_id: &str,
) -> Result<(), StoreError> {
    let valid = connection
        .query_row(
            "SELECT 1 FROM libraries WHERE id = ?1 AND profile_id = ?2",
            params![library_id, profile_id],
            |_| Ok(()),
        )
        .optional()?;
    if valid.is_some() {
        return Ok(());
    }
    Err(StoreError::new(
        StoreErrorCode::Unauthorized,
        "bound Project Workspace identity is not present in this Profile store",
        false,
    ))
}

fn validate_id(name: &str, value: &str) -> Result<(), StoreError> {
    if !value.is_empty()
        && value == value.trim()
        && value.len() <= MAX_ID_LENGTH
        && !value.chars().any(char::is_control)
    {
        return Ok(());
    }
    Err(invalid(&format!(
        "{name} must be a canonical identity of at most {MAX_ID_LENGTH} bytes"
    )))
}

fn sqlite_now(connection: &Connection) -> Result<String, StoreError> {
    connection
        .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
            row.get::<_, String>(0)
        })
        .map_err(Into::into)
}

fn invalid(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
}

fn conflict(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::Conflict, message, true)
}

fn corrupt(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::StoreCorrupt, message, false)
}

fn internal(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::Internal, message, false)
}

fn not_found(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::NotFound, message, false)
}

#[cfg(test)]
mod tests {

    use nodex_core_contracts::library::{
        LibraryIntent, LibraryRead, LibraryReadValue, LibraryRouteTarget, LibraryWriteParent,
    };
    use nodex_core_contracts::workspace::{
        CodexThreadActiveFlag, CodexThreadStatusType, ProjectAppearance, ProjectCatalogChangeKind,
        ProjectLifecycle, ProjectMarker, ProjectMarkerColor, ProjectMarkerIcon,
        ProjectSessionIntent, ProjectSessionInvalidationScope, ProjectWorkspaceBootstrapStatus,
        ProjectWorkspaceIntent, ProjectWorkspaceRead, ProjectWorkspaceReadValue,
        ProjectWorkspaceThreadPatch, ProjectWorkspaceThreadStatus,
    };
    use nodex_core_contracts::{
        AdapterKind, BoundModuleContext, CoreErrorCode, CoreModuleEventPayload,
        LIBRARY_CONTRACT_VERSION, LibraryId, ModuleApplyRequest, ModuleReadRequest,
        PROJECT_WORKSPACE_CONTRACT_VERSION, ProfileId, ProjectId, ProjectionImpact, StoreEpoch,
    };
    use nodex_platform::test_support::{TempDir, tempdir};

    use crate::infrastructure::sqlite::{StoreErrorCode, with_immediate_transaction};
    use crate::infrastructure::store::SqliteStoreKernel;
    use crate::library::LibraryModule;
    use crate::workspace::ProjectWorkspaceModule;

    const NOW: &str = "2026-07-19T04:00:00.000Z";

    #[test]
    fn derives_project_resource_names_with_suffixes_and_bounds() {
        assert_eq!(
            super::derive_project_resource_name("Research", super::PROJECT_DATABASE_NAME_SUFFIX),
            "Research DB"
        );
        assert_eq!(
            super::derive_project_resource_name("研究 🚀", super::PROJECT_CANVAS_NAME_SUFFIX),
            "研究 🚀 Canvas"
        );

        let database_boundary = "x".repeat(
            super::MAX_PROJECT_RESOURCE_NAME_CHARS
                - super::PROJECT_DATABASE_NAME_SUFFIX.chars().count(),
        );
        assert_eq!(
            super::derive_project_resource_name(
                &database_boundary,
                super::PROJECT_DATABASE_NAME_SUFFIX,
            ),
            format!("{database_boundary} DB")
        );

        let canvas_boundary = "x".repeat(
            super::MAX_PROJECT_RESOURCE_NAME_CHARS
                - super::PROJECT_CANVAS_NAME_SUFFIX.chars().count(),
        );
        assert_eq!(
            super::derive_project_resource_name(
                &canvas_boundary,
                super::PROJECT_CANVAS_NAME_SUFFIX
            ),
            format!("{canvas_boundary} Canvas")
        );

        let oversized_database = super::derive_project_resource_name(
            &"x".repeat(super::MAX_PROJECT_RESOURCE_NAME_CHARS),
            super::PROJECT_DATABASE_NAME_SUFFIX,
        );
        assert_eq!(
            oversized_database.chars().count(),
            super::MAX_PROJECT_RESOURCE_NAME_CHARS
        );
        assert!(oversized_database.ends_with(super::PROJECT_DATABASE_NAME_SUFFIX));
        assert!(oversized_database.contains('…'));

        let oversized_canvas = super::derive_project_resource_name(
            &"🚀".repeat(super::MAX_PROJECT_RESOURCE_NAME_CHARS),
            super::PROJECT_CANVAS_NAME_SUFFIX,
        );
        assert_eq!(
            oversized_canvas.chars().count(),
            super::MAX_PROJECT_RESOURCE_NAME_CHARS
        );
        assert!(oversized_canvas.ends_with(super::PROJECT_CANVAS_NAME_SUFFIX));
        assert!(oversized_canvas.contains('…'));

        let truncated_at_space = format!("{} suffix", "x".repeat(251));
        assert_eq!(
            super::derive_project_resource_name(
                &truncated_at_space,
                super::PROJECT_DATABASE_NAME_SUFFIX,
            ),
            format!("{}… DB", "x".repeat(251))
        );
    }

    fn read_project_resource_names(
        connection: &rusqlite::Connection,
        project_id: &str,
    ) -> rusqlite::Result<(String, String, String)> {
        connection.query_row(
            "SELECT \
                (SELECT name FROM database_containers \
                 WHERE block_id = project.database_block_id), \
                (SELECT name FROM data_sources \
                 WHERE home_database_block_id = project.database_block_id \
                 ORDER BY rank_key LIMIT 1), \
                (SELECT json_extract(value_json, '$') FROM block_properties \
                 WHERE block_id = 'canvas:primary:' || project.id \
                   AND property_key = 'document.display_name') \
             FROM projects project \
             WHERE project.id = ?1",
            [project_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
    }

    fn context() -> BoundModuleContext {
        BoundModuleContext {
            actor: nodex_core_contracts::Actor::Service {
                kind: nodex_core_contracts::ServiceKind::Maintenance,
            },
            authorizing_member_id: None,
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            profile_id: ProfileId("profile-1".to_owned()),
            library_id: LibraryId("library-1".to_owned()),
            project_id: Some(ProjectId("project:default".to_owned())),
            connection_id: "connection:workspace-mutation".to_owned(),
            adapter: AdapterKind::Test,
        }
    }

    fn bootstrap_context() -> BoundModuleContext {
        BoundModuleContext {
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            project_id: None,
            ..context()
        }
    }

    fn empty_module() -> (TempDir, SqliteStoreKernel, ProjectWorkspaceModule) {
        let directory = tempdir().expect("Profile");
        let home = directory.path().canonicalize().expect("absolute Profile");
        nodex_platform::private_fs::create_dir(home.join("assets")).expect("assets root");
        let kernel = SqliteStoreKernel::open_test(&home).expect("fresh store");
        kernel
            .writer()
            .call(|connection| {
                with_immediate_transaction(connection, |transaction| {
                    transaction.execute(
                        "INSERT INTO profiles(id, created_at, updated_at) \
                         VALUES ('profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                         VALUES ('library-1', 'profile-1', ?1, ?1)",
                        [NOW],
                    )?;
                    transaction.execute(
                        "INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) \
                         VALUES (1, 'epoch-1', ?1, ?1)",
                        [NOW],
                    )?;
                    Ok(())
                })
            })
            .expect("seed Workspace identity");
        let module = ProjectWorkspaceModule::new("profile-1", "library-1", &kernel)
            .expect("Workspace module");
        (directory, kernel, module)
    }

    fn seeded_module() -> (TempDir, SqliteStoreKernel, ProjectWorkspaceModule) {
        let (directory, kernel, module) = empty_module();
        module.seed_rootless_default_project_for_test();
        (directory, kernel, module)
    }

    fn create_request(
        operation_id: &str,
        project_id: &str,
    ) -> ModuleApplyRequest<ProjectWorkspaceIntent> {
        request(
            operation_id,
            ProjectWorkspaceIntent::CreateProject {
                project_id: project_id.to_owned(),
                name: "  Native project  ".to_owned(),
                description: "Workspace aggregate".to_owned(),
                appearance: Some(ProjectAppearance {
                    color: ProjectMarkerColor::Black,
                    marker: ProjectMarker::Emoji {
                        emoji: "🚀".to_owned(),
                    },
                }),
                source_roots: vec![
                    nodex_platform::fixture_path!("/workspace/native").to_owned(),
                    nodex_platform::fixture_path!("/workspace/native").to_owned(),
                    nodex_platform::fixture_path!("/workspace/secondary").to_owned(),
                ],
                page_key_prefix: None,
            },
        )
    }

    fn request(
        operation_id: &str,
        intent: ProjectWorkspaceIntent,
    ) -> ModuleApplyRequest<ProjectWorkspaceIntent> {
        ModuleApplyRequest {
            contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
            operation_id: operation_id.to_owned(),
            store_epoch: StoreEpoch("epoch-1".to_owned()),
            intent,
        }
    }

    fn session_request(
        operation_id: &str,
        session_id: &str,
        intent: ProjectSessionIntent,
    ) -> ModuleApplyRequest<ProjectWorkspaceIntent> {
        request(
            operation_id,
            ProjectWorkspaceIntent::MutateSession {
                session_id: session_id.to_owned(),
                intent,
            },
        )
    }

    #[test]
    fn a_fresh_library_accepts_projects_and_projectless_sessions_and_stops_being_empty() {
        let read_bootstrap = |module: &ProjectWorkspaceModule| {
            let snapshot = module
                .read(
                    &context(),
                    ModuleReadRequest {
                        contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                        read: ProjectWorkspaceRead::ProjectBootstrap,
                    },
                )
                .expect("Project bootstrap");
            let ProjectWorkspaceReadValue::ProjectBootstrap { bootstrap } = snapshot.value else {
                panic!("Project bootstrap value");
            };
            bootstrap
        };

        let (_project_directory, kernel, module) = empty_module();
        assert_eq!(
            read_bootstrap(&module).status,
            ProjectWorkspaceBootstrapStatus::Empty
        );
        module
            .apply(
                &bootstrap_context(),
                request(
                    "fresh-project-without-source",
                    ProjectWorkspaceIntent::CreateProject {
                        project_id: "project:rootless".to_owned(),
                        name: "Rootless".to_owned(),
                        description: String::new(),
                        appearance: None,
                        source_roots: Vec::new(),
                        page_key_prefix: None,
                    },
                ),
            )
            .expect("the first Project may have no source");
        assert_eq!(
            read_bootstrap(&module).status,
            ProjectWorkspaceBootstrapStatus::Ready
        );
        let (project_count, page_count, database_count) = kernel
            .writer()
            .call(|connection| {
                Ok((
                    connection.query_row("SELECT count(*) FROM projects", [], |row| {
                        row.get::<_, i64>(0)
                    })?,
                    connection
                        .query_row("SELECT count(*) FROM pages", [], |row| row.get::<_, i64>(0))?,
                    connection.query_row(
                        "SELECT count(*) FROM database_containers",
                        [],
                        |row| row.get::<_, i64>(0),
                    )?,
                ))
            })
            .expect("fresh Project aggregate counts");
        assert_eq!((project_count, page_count), (1, 0));
        assert!(database_count >= 1, "the Project owns a primary Database");

        let (_session_directory, _kernel, module) = empty_module();
        module
            .apply(
                &bootstrap_context(),
                request(
                    "fresh-projectless-session",
                    ProjectWorkspaceIntent::CreateSession {
                        session_id: "session:projectless".to_owned(),
                        project_id: None,
                        title: "Projectless".to_owned(),
                        initial_page_ids: Vec::new(),
                    },
                ),
            )
            .expect("a fresh Library accepts a projectless Session");
        assert_eq!(
            read_bootstrap(&module).status,
            ProjectWorkspaceBootstrapStatus::Ready
        );

        let (_inbox_directory, _kernel, module) = empty_module();
        module
            .apply(
                &bootstrap_context(),
                request(
                    "fresh-inbox-message",
                    ProjectWorkspaceIntent::SendInboxMessage {
                        require_confirmation: false,
                        suggest_on_request: false,
                        agent: None,
                        start: None,
                        reply_to_page_id: None,
                        expected_store_epoch: None,
                        page_id: "page:inbox".to_owned(),
                        document_id: "document:inbox".to_owned(),
                        body: "Review the proposal".to_owned(),
                        title: None,
                        project_id: None,
                    },
                ),
            )
            .expect("a fresh Library accepts an Inbox message");
        assert_eq!(
            read_bootstrap(&module).status,
            ProjectWorkspaceBootstrapStatus::Ready
        );
    }

    #[test]
    fn bootstrap_includes_rootless_and_archived_projects_without_special_repair_state() {
        let (_directory, _kernel, module) = seeded_module();
        let read_bootstrap = || {
            let snapshot = module
                .read(
                    &context(),
                    ModuleReadRequest {
                        contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                        read: ProjectWorkspaceRead::ProjectBootstrap,
                    },
                )
                .expect("Project bootstrap");
            let ProjectWorkspaceReadValue::ProjectBootstrap { bootstrap } = snapshot.value else {
                panic!("Project bootstrap value");
            };
            bootstrap
        };

        let rootless = read_bootstrap();
        assert_eq!(rootless.status, ProjectWorkspaceBootstrapStatus::Ready);

        module
            .apply(
                &context(),
                request(
                    "archive-legacy-default",
                    ProjectWorkspaceIntent::SetProjectLifecycle {
                        project_id: "project:default".to_owned(),
                        lifecycle: ProjectLifecycle::Archived,
                    },
                ),
            )
            .expect("archive legacy default");
        let archived = read_bootstrap();
        assert_eq!(archived.status, ProjectWorkspaceBootstrapStatus::Ready);
    }

    #[test]
    fn fresh_project_primary_canvas_round_trips_through_library_navigation_and_delete_guard() {
        let (_directory, kernel, workspace) = seeded_module();
        workspace
            .apply(
                &context(),
                create_request("workspace-create-primary-canvas", "project-native"),
            )
            .expect("create Project with primary Canvas");

        let library = LibraryModule::new("profile-1", "library-1", &kernel);
        let mut native_context = context();
        native_context.project_id = Some(ProjectId("project-native".to_owned()));
        let canvas_id = "canvas:primary:project-native";

        let target = library
            .read(
                &native_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::CanvasTarget {
                        canvas_id: canvas_id.to_owned(),
                    },
                },
            )
            .expect("read primary Canvas target");
        assert!(matches!(
            target.value,
            LibraryReadValue::CanvasTarget { value }
                if matches!(
                    value.as_ref(),
                    nodex_core_contracts::library::LibraryCanvasTarget::Available { summary }
                        if summary.canvas_id == canvas_id
                            && summary.title == "Native project Canvas"
                            && summary.is_primary
                )
        ));

        let path = library
            .read(
                &native_context,
                ModuleReadRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    read: LibraryRead::Path {
                        target: LibraryRouteTarget::Canvas {
                            canvas_id: canvas_id.to_owned(),
                        },
                    },
                },
            )
            .expect("read primary Canvas navigation path");
        let LibraryReadValue::Path { nodes, .. } = path.value else {
            panic!("primary Canvas navigation path");
        };
        assert!(matches!(
            nodes.last(),
            Some(
            nodex_core_contracts::library::LibraryNavigationNode::Canvas {
                canvas_id: candidate,
                title,
                is_primary: true,
                ..
            }) if candidate == canvas_id
                && title == "Native project Canvas"
        ));

        let deletion = library
            .apply(
                &native_context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "library-delete-primary-canvas".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::DeleteCanvas {
                        canvas_id: canvas_id.to_owned(),
                        expected_location_revision: 1,
                        expected_metadata_revision: 1,
                        containing_document_head: None,
                    },
                },
            )
            .expect_err("primary Canvas deletion must remain protected");
        assert_eq!(deletion.code, CoreErrorCode::ProtectedOwnerDeletion);
        assert!(
            deletion
                .message
                .contains("primary Canvas cannot be deleted"),
            "{}",
            deletion.message,
        );
    }

    #[test]
    fn available_project_capacity_is_enforced_at_growth_ingress() {
        let (_directory, kernel, _module) = seeded_module();
        kernel
            .writer()
            .call(|connection| {
                let existing = connection.query_row(
                    "SELECT count(*) FROM projects \
                     WHERE library_id = 'library-1' AND lifecycle <> 'archived'",
                    [],
                    |row| row.get::<_, i64>(0),
                )?;
                let existing = usize::try_from(existing).expect("Project count fits usize");
                for index in existing..super::MAX_UNARCHIVED_PROJECTS {
                    connection.execute(
                        "INSERT INTO projects(\
                           id, name, description, created, updated, library_id, lifecycle\
                         ) VALUES (?1, ?1, '', ?2, ?2, 'library-1', 'active')",
                        rusqlite::params![format!("project:capacity:{index}"), NOW],
                    )?;
                }

                let error = super::require_unarchived_project_capacity(connection, "library-1")
                    .expect_err("full Project collection");
                assert_eq!(error.code, StoreErrorCode::ResourceExhausted);

                connection.execute(
                    "UPDATE projects SET lifecycle = 'archived' \
                     WHERE id = ?1",
                    [format!("project:capacity:{existing}")],
                )?;
                super::require_unarchived_project_capacity(connection, "library-1")
                    .expect("archived Projects do not consume available capacity");
                Ok(())
            })
            .expect("check Project capacity");
    }

    #[test]
    fn validates_and_persists_the_closed_project_appearance_catalog() {
        let (_directory, kernel, module) = seeded_module();
        let mut binding_revision = 1;
        let colors = [
            ProjectMarkerColor::Black,
            ProjectMarkerColor::Red,
            ProjectMarkerColor::Orange,
            ProjectMarkerColor::Yellow,
            ProjectMarkerColor::Green,
            ProjectMarkerColor::Blue,
            ProjectMarkerColor::Purple,
            ProjectMarkerColor::Pink,
        ];
        for (index, color) in colors.into_iter().enumerate() {
            let outcome = module
                .apply(
                    &context(),
                    request(
                        &format!("appearance-color-{index}"),
                        ProjectWorkspaceIntent::UpdateProject {
                            project_id: "project:default".to_owned(),
                            expected_binding_revision: binding_revision,
                            name: None,
                            description: None,
                            appearance: Some(ProjectAppearance {
                                color,
                                marker: ProjectMarker::Icon {
                                    icon: ProjectMarkerIcon::Heart,
                                },
                            }),
                            source_roots: None,
                        },
                    ),
                )
                .expect("legal Project color");
            binding_revision += 1;
            let Some(event) = outcome.event else {
                panic!("appearance update event");
            };
            let CoreModuleEventPayload::ProjectWorkspace(event) = event.payload else {
                panic!("Project Workspace event");
            };
            assert_eq!(
                event.project_catalog_change,
                Some(ProjectCatalogChangeKind::MetadataUpdated)
            );
        }
        for (index, icon) in [
            ProjectMarkerIcon::Folder,
            ProjectMarkerIcon::CurrencyDollar,
            ProjectMarkerIcon::DeskGlobe,
            ProjectMarkerIcon::Plant,
        ]
        .into_iter()
        .enumerate()
        {
            module
                .apply(
                    &context(),
                    request(
                        &format!("appearance-icon-{index}"),
                        ProjectWorkspaceIntent::UpdateProject {
                            project_id: "project:default".to_owned(),
                            expected_binding_revision: binding_revision,
                            name: None,
                            description: None,
                            appearance: Some(ProjectAppearance {
                                color: ProjectMarkerColor::Blue,
                                marker: ProjectMarker::Icon { icon },
                            }),
                            source_roots: None,
                        },
                    ),
                )
                .expect("legal Project marker icon");
            binding_revision += 1;
        }
        module
            .apply(
                &context(),
                request(
                    "appearance-emoji",
                    ProjectWorkspaceIntent::UpdateProject {
                        project_id: "project:default".to_owned(),
                        expected_binding_revision: binding_revision,
                        name: None,
                        description: None,
                        appearance: Some(ProjectAppearance {
                            color: ProjectMarkerColor::Green,
                            marker: ProjectMarker::Emoji {
                                emoji: "  Ship 👩🏽‍💻 now  ".to_owned(),
                            },
                        }),
                        source_roots: None,
                    },
                ),
            )
            .expect("normalized Project emoji");
        binding_revision += 1;
        for (index, emoji) in ["plain text".to_owned(), "🚀\0".to_owned(), "🚀".repeat(100)]
            .into_iter()
            .enumerate()
        {
            let error = module
                .apply(
                    &context(),
                    request(
                        &format!("appearance-invalid-emoji-{index}"),
                        ProjectWorkspaceIntent::UpdateProject {
                            project_id: "project:default".to_owned(),
                            expected_binding_revision: binding_revision,
                            name: None,
                            description: None,
                            appearance: Some(ProjectAppearance {
                                color: ProjectMarkerColor::Black,
                                marker: ProjectMarker::Emoji { emoji },
                            }),
                            source_roots: None,
                        },
                    ),
                )
                .expect_err("invalid Project emoji");
            assert_eq!(error.code, CoreErrorCode::InvalidInput);
        }

        kernel
            .writer()
            .call(move |connection| {
                let stored = connection.query_row(
                    "SELECT appearance_color, appearance_marker_kind, appearance_marker_value, \
                       binding_revision \
                     FROM projects WHERE id = 'project:default'",
                    [],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, i64>(3)?,
                        ))
                    },
                )?;
                assert_eq!(
                    stored,
                    (
                        "green".to_owned(),
                        "emoji".to_owned(),
                        "👩🏽‍💻".to_owned(),
                        binding_revision,
                    )
                );
                assert!(
                    connection
                        .execute(
                            "UPDATE projects SET appearance_color = 'chartreuse' \
                             WHERE id = 'project:default'",
                            [],
                        )
                        .is_err()
                );
                assert!(
                    connection
                        .execute(
                            "UPDATE projects SET appearance_marker_kind = 'icon', \
                               appearance_marker_value = 'unknown' \
                             WHERE id = 'project:default'",
                            [],
                        )
                        .is_err()
                );
                Ok(())
            })
            .expect("verify Project appearance storage");
    }

    #[test]
    fn bootstraps_and_creates_complete_project_aggregates_with_exact_replay() {
        let (_directory, kernel, module) = seeded_module();
        let bootstrap = kernel
            .writer()
            .call(|connection| {
                connection
                    .query_row(
                        "SELECT project.database_block_id, binding.database_block_id, \
                            (SELECT count(*) FROM project_sessions \
                             WHERE project_id = 'project:default'), \
                            (SELECT count(*) FROM canvas_scenes scene \
                             JOIN block_documents owner ON owner.document_id = scene.document_id \
                             WHERE owner.block_id = 'canvas:primary:project:default') \
                     FROM projects project JOIN project_database_bindings binding \
                       ON binding.project_id = project.id \
                     WHERE project.id = 'project:default'",
                        [],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, String>(1)?,
                                row.get::<_, i64>(2)?,
                                row.get::<_, i64>(3)?,
                            ))
                        },
                    )
                    .map_err(Into::into)
            })
            .expect("read bootstrap aggregate");
        assert_eq!(bootstrap.0, bootstrap.1);
        assert_eq!(bootstrap.2, 0);
        assert_eq!(bootstrap.3, 1);
        let bootstrap_resource_names = kernel
            .writer()
            .call(|connection| {
                read_project_resource_names(connection, "project:default").map_err(Into::into)
            })
            .expect("read bootstrapped resource names");
        assert_eq!(
            bootstrap_resource_names,
            (
                "Nodex DB".to_owned(),
                "Nodex DB".to_owned(),
                "Nodex Canvas".to_owned(),
            )
        );

        let request = create_request("workspace-create-1", "project-native");
        let outcome = module
            .apply(&context(), request.clone())
            .expect("create Project aggregate");
        assert_eq!(
            outcome.committed.value.affected_project_ids,
            vec!["project-native"]
        );
        assert!(outcome.committed.value.affected_session_ids.is_empty());
        assert!(outcome.committed.value.affected_thread_ids.is_empty());
        assert!(!outcome.committed.receipt.mutation.duplicate);
        let Some(event) = outcome.event.as_ref() else {
            panic!("Project creation must publish a Workspace event");
        };
        let CoreModuleEventPayload::ProjectWorkspace(event) = &event.payload else {
            panic!("Project creation must publish a Project Workspace event");
        };
        assert_eq!(
            event.project_catalog_change,
            Some(ProjectCatalogChangeKind::Created)
        );
        let ProjectionImpact::Resources {
            database_ids,
            data_source_ids,
            view_ids,
            ..
        } = &outcome
            .event
            .as_ref()
            .expect("Workspace event")
            .projection_impact
        else {
            panic!("Project creation must invalidate its Database projection");
        };
        assert_eq!(database_ids.len(), 1);
        assert_eq!(data_source_ids.len(), 1);
        assert_eq!(view_ids.len(), 1);

        let replay = module.apply(&context(), request).expect("exact replay");
        assert!(replay.committed.receipt.mutation.duplicate);
        assert_eq!(
            replay.committed.event_sequence,
            outcome.committed.event_sequence
        );
        assert!(replay.event.is_none());

        let stored = kernel
            .writer()
            .call(|connection| {
                connection
                    .query_row(
                        "SELECT project.name, project.description, project.appearance_color, \
                            project.appearance_marker_kind, project.appearance_marker_value, \
                            project.database_block_id, binding.database_block_id, \
                            (SELECT count(*) FROM project_sources \
                             WHERE project_id = project.id), \
                            (SELECT count(*) FROM data_source_properties property \
                             JOIN data_sources source ON source.id = property.data_source_id \
                             WHERE source.home_database_block_id = project.database_block_id), \
                            (SELECT count(*) FROM project_sessions session \
                             WHERE session.project_id = project.id), \
                            (SELECT count(*) FROM canvas_scenes scene \
                             JOIN block_documents owner ON owner.document_id = scene.document_id \
                             WHERE owner.block_id = 'canvas:primary:' || project.id), \
                            (SELECT count(*) FROM change_log \
                             WHERE kind = 'project_workspace.changed' \
                               AND operation_id = 'workspace-create-1'), \
                            (SELECT count(*) FROM core_module_receipts \
                             WHERE module_name = 'project_workspace' \
                               AND operation_id = 'workspace-create-1') \
                     FROM projects project JOIN project_database_bindings binding \
                       ON binding.project_id = project.id \
                     WHERE project.id = 'project-native'",
                        [],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, String>(1)?,
                                row.get::<_, String>(2)?,
                                row.get::<_, String>(3)?,
                                row.get::<_, String>(4)?,
                                row.get::<_, String>(5)?,
                                row.get::<_, String>(6)?,
                                row.get::<_, i64>(7)?,
                                row.get::<_, i64>(8)?,
                                row.get::<_, i64>(9)?,
                                row.get::<_, i64>(10)?,
                                row.get::<_, i64>(11)?,
                                row.get::<_, i64>(12)?,
                            ))
                        },
                    )
                    .map_err(Into::into)
            })
            .expect("read created aggregate");
        assert_eq!(stored.0, "Native project");
        assert_eq!(stored.1, "Workspace aggregate");
        assert_eq!(
            (&stored.2[..], &stored.3[..], &stored.4[..]),
            ("black", "emoji", "🚀")
        );
        assert_eq!(stored.5, stored.6);
        assert_eq!(stored.7, 2);
        assert_eq!(stored.8, 9);
        assert_eq!(stored.9, 0);
        assert_eq!(stored.10, 1);
        assert_eq!(stored.11, 1);
        assert_eq!(stored.12, 1);

        let created_resource_names = kernel
            .writer()
            .call(|connection| {
                read_project_resource_names(connection, "project-native").map_err(Into::into)
            })
            .expect("read created resource names");
        assert_eq!(
            created_resource_names,
            (
                "Native project DB".to_owned(),
                "Native project DB".to_owned(),
                "Native project Canvas".to_owned(),
            )
        );

        let divergent = module
            .apply(
                &context(),
                create_request("workspace-create-1", "project-divergent"),
            )
            .expect_err("reject divergent replay");
        assert_eq!(divergent.code, CoreErrorCode::IdempotencyKeyReused);
    }

    #[test]
    fn project_rename_updates_default_resources_in_the_same_commit() {
        let (_directory, kernel, module) = seeded_module();
        let project_id = "project-native";
        module
            .apply(
                &context(),
                create_request("resource-names:create", project_id),
            )
            .expect("create Project");
        let rename = |operation_id, revision, name: String| {
            module
                .apply(
                    &context(),
                    request(
                        operation_id,
                        ProjectWorkspaceIntent::UpdateProject {
                            project_id: project_id.to_owned(),
                            expected_binding_revision: revision,
                            name: Some(name),
                            description: None,
                            appearance: None,
                            source_roots: None,
                        },
                    ),
                )
                .expect("update Project name")
        };
        let long_name = "研".repeat(256);
        let updated = rename("resource-names:rename", 1, long_name.clone());
        let commit_seq = updated.committed.commit_seq;
        let event = kernel
            .writer()
            .call(move |connection| {
                let sequence = connection.query_row(
                    "SELECT effect.change_log_seq FROM local_commit_effects effect
                     JOIN change_log change ON change.seq = effect.change_log_seq
                     WHERE effect.commit_seq = ?1 AND effect.effect_kind = 'library.changed'
                       AND EXISTS (SELECT 1 FROM json_each(change.document_ids_json)
                         WHERE value = 'document:canvas:primary:project-native')",
                    [commit_seq],
                    |row| row.get::<_, i64>(0),
                )?;
                super::load_committed_event_by_sequence(connection, sequence)
            })
            .expect("same commit publishes a Library change");
        let CoreModuleEventPayload::Library(event_payload) = event.payload else {
            panic!("expected Library effect");
        };
        assert!(event_payload.parent_keys.iter().any(|key| key == "library"));
        assert_eq!(event_payload.database_ids.len(), 1);
        assert!(matches!(
            event.projection_impact,
            ProjectionImpact::Resources { database_ids, view_ids, .. }
                if database_ids == event_payload.database_ids && view_ids.len() == 1
        ));

        let names = || {
            kernel
                .writer()
                .call(|connection| Ok(read_project_resource_names(connection, "project-native")?))
                .expect("read stored names")
        };
        assert_eq!(
            names(),
            (
                format!("{}… DB", "研".repeat(252)),
                "Native project DB".to_owned(),
                format!("{}… Canvas", "研".repeat(248)),
            )
        );

        let unchanged = rename("resource-names:unchanged", 2, format!(" {long_name} "));
        assert!(unchanged.event.is_none());
        assert_eq!(unchanged.committed.commit_seq, commit_seq);
        let canvas_id = super::primary_canvas_block_id(project_id);
        LibraryModule::new("profile-1", "library-1", &kernel)
            .apply(
                &context(),
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "resource-names:custom-canvas".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::RenameCanvas {
                        canvas_id,
                        display_name: "Planning wall".to_owned(),
                        expected_metadata_revision: 2,
                    },
                },
            )
            .expect("rename the Canvas independently at its updated revision");

        rename("resource-names:rename-again", 2, "Orbit".to_owned());
        assert_eq!(
            names(),
            (
                "Orbit DB".to_owned(),
                "Native project DB".to_owned(),
                "Planning wall".to_owned(),
            )
        );
    }

    #[test]
    fn store_upgrade_repairs_only_legacy_primary_resource_names_once() {
        use crate::infrastructure::migration::{prepare_profile_store, rewind_inbox_start_to_v223};
        use crate::infrastructure::sqlite::open_writer;

        let (directory, kernel, module) = seeded_module();
        module
            .apply(
                &context(),
                create_request("legacy:create", "project-native"),
            )
            .expect("create Project to exercise legacy defaults");
        LibraryModule::new("profile-1", "library-1", &kernel)
            .apply(
                &bootstrap_context(),
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: "legacy:create-unbound".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent: LibraryIntent::CreateDatabase {
                        include_status: None,
                        database_id: "018f0000-0000-7000-8000-000000000021".to_owned(),
                        data_source_id: "018f0000-0000-7000-8000-000000000022".to_owned(),
                        view_id: "018f0000-0000-7000-8000-000000000023".to_owned(),
                        name: "Cards".to_owned(),
                        parent: LibraryWriteParent::Library { before: None },
                    },
                },
            )
            .expect("create unbound Cards Database");

        let path = kernel.database_path().to_owned();
        drop(module);
        drop(kernel);
        let mut connection = open_writer(&path).expect("open predecessor Store");
        // Rewind schema changes after the v222 name repair, which only changes data.
        rewind_inbox_start_to_v223(&connection).expect("rewind the Capture schema");
        connection
            .execute_batch(include_str!("../../tests/fixtures/rewind-v223-to-v222.sql"))
            .expect("rewind the automation schema");
        connection
            .execute_batch(
                "UPDATE database_containers SET name = 'Cards'
                 WHERE block_id = (SELECT database_block_id FROM projects WHERE id = 'project-native');
                 UPDATE database_containers SET name = 'Reading list'
                 WHERE block_id = (SELECT database_block_id FROM projects WHERE id = 'project:default');
                 UPDATE block_properties SET value_json = json_quote('Canvas')
                 WHERE block_id = 'canvas:primary:project-native' AND property_key = 'document.display_name';
                 PRAGMA user_version = 221;",
            )
            .expect("seed v221 resource names");
        let read = |connection: &rusqlite::Connection| {
            let databases = connection
                .prepare(
                    "SELECT container.name, container.metadata_revision, block.metadata_revision
                     FROM database_containers container JOIN blocks block ON block.id = container.block_id
                     ORDER BY container.name",
                )
                .unwrap()
                .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?)))
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap();
            let canvas = connection
                .query_row(
                    "SELECT json_extract(property.value_json, '$'), property.revision, block.metadata_revision
                     FROM block_properties property JOIN blocks block ON block.id = property.block_id
                     WHERE block.id = 'canvas:primary:project-native' AND property.property_key = 'document.display_name'",
                    [],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?)),
                )
                .unwrap();
            (databases, canvas)
        };
        let before = read(&connection);
        assert_eq!(
            before
                .0
                .iter()
                .filter(|(name, _, _)| name == "Cards")
                .count(),
            2
        );
        let prepared = prepare_profile_store(&mut connection, directory.path()).expect("upgrade");
        assert_eq!(prepared.migrated_from_version, Some(221));
        assert_eq!(
            prepared.schema_version,
            crate::infrastructure::schema::CURRENT_STORE_REVISION
        );
        let after = read(&connection);
        assert_eq!(
            after,
            (
                vec![
                    ("Cards".to_owned(), 1, 1),
                    ("Native project DB".to_owned(), 2, 2),
                    ("Reading list".to_owned(), 1, 1)
                ],
                ("Native project Canvas".to_owned(), 2, 2),
            ),
        );
        drop(connection);
        let mut reopened = open_writer(&path).expect("reopen Store");
        assert_eq!(
            prepare_profile_store(&mut reopened, directory.path())
                .expect("open upgraded Store")
                .migrated_from_version,
            None
        );
        assert_eq!(read(&reopened), after);
    }

    #[test]
    fn updates_lifecycle_order_and_pinning_with_revision_guards_and_exact_replay() {
        let (_directory, kernel, module) = seeded_module();
        module
            .apply(
                &context(),
                create_request("workspace-create-native", "project-native"),
            )
            .expect("create native Project");
        let native_session_id = "session:native".to_owned();
        module
            .apply(
                &context(),
                request(
                    "workspace-create-native-session",
                    ProjectWorkspaceIntent::CreateSession {
                        session_id: native_session_id.clone(),
                        project_id: Some("project-native".to_owned()),
                        title: "Native Session".to_owned(),
                        initial_page_ids: Vec::new(),
                    },
                ),
            )
            .expect("create native Session");
        module
            .apply(
                &context(),
                create_request("workspace-create-secondary", "project-secondary"),
            )
            .expect("create secondary Project");

        let update = request(
            "workspace-update-native",
            ProjectWorkspaceIntent::UpdateProject {
                project_id: "project-native".to_owned(),
                expected_binding_revision: 1,
                name: Some("  Renamed Project  ".to_owned()),
                description: Some("Updated metadata".to_owned()),
                appearance: Some(ProjectAppearance {
                    color: ProjectMarkerColor::Purple,
                    marker: ProjectMarker::Emoji {
                        emoji: "  Build 🧭 workspace  ".to_owned(),
                    },
                }),
                source_roots: Some(vec![
                    nodex_platform::fixture_path!("/workspace/updated").to_owned(),
                    nodex_platform::fixture_path!("/workspace/updated").to_owned(),
                ]),
            },
        );
        let updated = module
            .apply(&context(), update.clone())
            .expect("update Project");
        assert_eq!(
            updated.committed.value.affected_project_ids,
            ["project-native"]
        );
        let replay = module
            .apply(&context(), update)
            .expect("replay Project update");
        assert!(replay.committed.receipt.mutation.duplicate);
        assert_eq!(
            replay.committed.event_sequence,
            updated.committed.event_sequence
        );
        let resource_names_after_rename = kernel
            .writer()
            .call(|connection| {
                read_project_resource_names(connection, "project-native").map_err(Into::into)
            })
            .expect("read resource names after Project rename");
        assert_eq!(
            resource_names_after_rename,
            (
                "Renamed Project DB".to_owned(),
                "Native project DB".to_owned(),
                "Renamed Project Canvas".to_owned(),
            )
        );

        let stale = module
            .apply(
                &context(),
                request(
                    "workspace-update-stale",
                    ProjectWorkspaceIntent::UpdateProject {
                        project_id: "project-native".to_owned(),
                        expected_binding_revision: 1,
                        name: Some("Stale".to_owned()),
                        description: None,
                        appearance: None,
                        source_roots: None,
                    },
                ),
            )
            .expect_err("reject stale Project binding revision");
        assert_eq!(stale.code, CoreErrorCode::RevisionConflict);

        module
            .apply(
                &context(),
                request(
                    "workspace-update-native-sources",
                    ProjectWorkspaceIntent::UpdateProject {
                        project_id: "project-native".to_owned(),
                        expected_binding_revision: 2,
                        name: None,
                        description: None,
                        appearance: None,
                        source_roots: Some(vec![
                            nodex_platform::fixture_path!("/workspace/source-only").to_owned(),
                        ]),
                    },
                ),
            )
            .expect("update only Project sources");
        let (_, binding_revision, _) = kernel
            .writer()
            .call(|connection| super::require_project(connection, "library-1", "project-native"))
            .expect("read advanced Project binding revision");
        assert_eq!(binding_revision, 3);

        module
            .apply(
                &context(),
                request(
                    "workspace-pin-native",
                    ProjectWorkspaceIntent::SetProjectPinned {
                        project_id: "project-native".to_owned(),
                        pinned: true,
                    },
                ),
            )
            .expect("pin Project");
        module
            .apply(
                &context(),
                request(
                    "workspace-pin-secondary",
                    ProjectWorkspaceIntent::SetProjectPinned {
                        project_id: "project-secondary".to_owned(),
                        pinned: true,
                    },
                ),
            )
            .expect("pin secondary Project");
        module
            .apply(
                &context(),
                request(
                    "workspace-reorder-pinned",
                    ProjectWorkspaceIntent::ReorderPinnedProjects {
                        project_ids: vec![
                            "project-secondary".to_owned(),
                            "project-native".to_owned(),
                        ],
                    },
                ),
            )
            .expect("reorder pinned Projects");
        let pinned_projects = kernel
            .writer()
            .call(|connection| {
                Ok(connection
                    .prepare("SELECT project_id FROM pinned_project_order ORDER BY \"order\"")?
                    .query_map([], |row| row.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?)
            })
            .expect("read pinned Project order");
        assert_eq!(pinned_projects, ["project-secondary", "project-native"]);
        module
            .apply(
                &context(),
                request(
                    "workspace-reorder",
                    ProjectWorkspaceIntent::ReorderProjects {
                        project_ids: vec![
                            "project-native".to_owned(),
                            "project:default".to_owned(),
                            "project-secondary".to_owned(),
                        ],
                    },
                ),
            )
            .expect("reorder Projects");
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "INSERT INTO codex_threads(\
                       thread_id, project_id, thread_name, thread_preview, \
                       status_type, status_active_flags_json, archived, created_at, updated_at, \
                       recency_at, linked_at\
                     ) VALUES (\
                       'thread-archived-owner', 'project-native', '', 'Preview', \
                       'idle', '[]', 0, 1, 2, 2, ?1\
                     )",
                    [NOW],
                )?;
                Ok(())
            })
            .expect("seed archived-owner Thread");
        module
            .apply(
                &context(),
                request(
                    "workspace-inactivate-native",
                    ProjectWorkspaceIntent::SetProjectLifecycle {
                        project_id: "project-native".to_owned(),
                        lifecycle: ProjectLifecycle::Inactive,
                    },
                ),
            )
            .expect("inactivate Project");
        module
            .apply(
                &context(),
                request(
                    "workspace-archive-native",
                    ProjectWorkspaceIntent::SetProjectLifecycle {
                        project_id: "project-native".to_owned(),
                        lifecycle: ProjectLifecycle::Archived,
                    },
                ),
            )
            .expect("archive Project");

        let archived_update = module
            .apply(
                &context(),
                request(
                    "workspace-update-archived",
                    ProjectWorkspaceIntent::UpdateProject {
                        project_id: "project-native".to_owned(),
                        expected_binding_revision: 5,
                        name: Some("Must not change".to_owned()),
                        description: None,
                        appearance: None,
                        source_roots: None,
                    },
                ),
            )
            .expect_err("reject archived Project metadata mutation");
        assert_eq!(archived_update.code, CoreErrorCode::Conflict);

        let archived_session_create = module
            .apply(
                &context(),
                request(
                    "workspace-create-session-archived",
                    ProjectWorkspaceIntent::CreateSession {
                        session_id: "session-archived".to_owned(),
                        project_id: Some("project-native".to_owned()),
                        title: "Must not exist".to_owned(),
                        initial_page_ids: Vec::new(),
                    },
                ),
            )
            .expect_err("reject Session creation for archived Project");
        assert_eq!(archived_session_create.code, CoreErrorCode::InvalidInput);

        let archived_session_update = module
            .apply(
                &context(),
                session_request(
                    "workspace-update-session-archived",
                    &native_session_id,
                    ProjectSessionIntent::Rename {
                        title: "Must not change".to_owned(),
                    },
                ),
            )
            .expect_err("reject Session mutation for archived Project");
        assert_eq!(archived_session_update.code, CoreErrorCode::NotFound);

        for (operation_id, intent) in [
            (
                "workspace-update-thread-archived-owner",
                ProjectWorkspaceIntent::UpdateThread {
                    thread_id: "thread-archived-owner".to_owned(),
                    patch: Box::new(ProjectWorkspaceThreadPatch::default()),
                },
            ),
            (
                "workspace-roots-archived-owner",
                ProjectWorkspaceIntent::ReplaceThreadWritableRoots {
                    thread_id: "thread-archived-owner".to_owned(),
                    roots: vec![nodex_platform::fixture_path!("/workspace/rejected").to_owned()],
                },
            ),
        ] {
            let error = module
                .apply(&context(), request(operation_id, intent))
                .expect_err("reject archived-owner Thread mutation");
            assert_eq!(error.code, CoreErrorCode::NotFound);
        }

        let authority_read = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: ProjectWorkspaceRead::TurnAuthority {
                        thread_id: "thread-archived-owner".to_owned(),
                        turn_id: "turn-archived-owner".to_owned(),
                        root_thread_id: "thread-archived-owner".to_owned(),
                        actor_project_id: Some("project-native".to_owned()),
                    },
                },
            )
            .expect("read inactive execution metadata for archived Project");
        let ProjectWorkspaceReadValue::TurnAuthority { resolution } = authority_read.value else {
            panic!("turn metadata")
        };
        assert!(resolution.authority.is_none());
        assert!(!resolution.persisted);

        let mut archived_project_context = context();
        archived_project_context.project_id = Some(ProjectId("project-native".to_owned()));
        let authority_freeze = module
            .apply(
                &archived_project_context,
                request(
                    "workspace-freeze-authority-archived-owner",
                    ProjectWorkspaceIntent::AdmitTurnAuthority {
                        thread_id: "thread-archived-owner".to_owned(),
                        turn_id: "turn-archived-owner".to_owned(),
                        root_thread_id: "thread-archived-owner".to_owned(),
                        actor_project_id: Some("project-native".to_owned()),
                    },
                ),
            )
            .expect_err("reject turn authority freeze for archived Project");
        assert_eq!(authority_freeze.code, CoreErrorCode::NotFound);

        let stored = kernel
            .writer()
            .call(|connection| {
                connection
                    .query_row(
                        "SELECT project.name, project.description, project.appearance_color, \
                            project.appearance_marker_kind, project.appearance_marker_value, \
                            project.lifecycle, project.binding_revision, \
                            binding.lifecycle, binding.revision, \
                            (SELECT group_concat(root, '|') FROM project_sources \
                             WHERE project_id = project.id ORDER BY \"order\"), \
                            (SELECT count(*) FROM project_order \
                             WHERE project_id = project.id), \
                            (SELECT count(*) FROM pinned_project_order \
                             WHERE project_id = project.id), \
                            (SELECT count(*) FROM core_module_receipts \
                             WHERE operation_id = 'workspace-update-stale'), \
                            (SELECT count(*) FROM change_log \
                             WHERE operation_id = 'workspace-update-stale') \
                     FROM projects project JOIN project_database_bindings binding \
                       ON binding.project_id = project.id \
                     WHERE project.id = 'project-native'",
                        [],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, String>(1)?,
                                row.get::<_, String>(2)?,
                                row.get::<_, String>(3)?,
                                row.get::<_, String>(4)?,
                                row.get::<_, String>(5)?,
                                row.get::<_, i64>(6)?,
                                row.get::<_, String>(7)?,
                                row.get::<_, i64>(8)?,
                                row.get::<_, String>(9)?,
                                row.get::<_, i64>(10)?,
                                row.get::<_, i64>(11)?,
                                row.get::<_, i64>(12)?,
                                row.get::<_, i64>(13)?,
                            ))
                        },
                    )
                    .map_err(Into::into)
            })
            .expect("read mutated Project");
        assert_eq!(stored.0, "Renamed Project");
        assert_eq!(stored.1, "Updated metadata");
        assert_eq!(
            (&stored.2[..], &stored.3[..], &stored.4[..]),
            ("purple", "emoji", "🧭")
        );
        assert_eq!(stored.5, "archived");
        assert_eq!(stored.6, 5);
        assert_eq!(stored.7, "archived");
        assert_eq!(stored.8, 5);
        assert_eq!(
            stored.9,
            nodex_platform::fixture_path!("/workspace/source-only")
        );
        assert_eq!((stored.10, stored.11), (0, 0));
        assert_eq!((stored.12, stored.13), (0, 0));

        module
            .apply(
                &context(),
                request(
                    "workspace-restore-native",
                    ProjectWorkspaceIntent::SetProjectLifecycle {
                        project_id: "project-native".to_owned(),
                        lifecycle: ProjectLifecycle::Active,
                    },
                ),
            )
            .expect("restore Project");
        let restored = kernel
            .writer()
            .call(|connection| {
                connection
                    .query_row(
                        "SELECT project.lifecycle, project.binding_revision, ordering.\"order\" \
                         FROM projects project JOIN project_order ordering \
                           ON ordering.project_id = project.id \
                         WHERE project.id = 'project-native'",
                        [],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, i64>(1)?,
                                row.get::<_, i64>(2)?,
                            ))
                        },
                    )
                    .map_err(Into::into)
            })
            .expect("read restored Project");
        assert_eq!(restored, ("active".to_owned(), 6, 3));
    }

    #[test]
    fn mutates_session_state_and_existing_thread_links_with_exact_replay() {
        let (_directory, kernel, module) = seeded_module();
        module
            .apply(
                &context(),
                create_request("workspace-create-session-owner", "project-native"),
            )
            .expect("create Session owner Project");
        let session_id = "session:native".to_owned();
        module
            .apply(
                &context(),
                request(
                    "workspace-create-session",
                    ProjectWorkspaceIntent::CreateSession {
                        session_id: session_id.clone(),
                        project_id: Some("project-native".to_owned()),
                        title: "New chat".to_owned(),
                        initial_page_ids: Vec::new(),
                    },
                ),
            )
            .expect("create Session");
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "INSERT INTO codex_threads(\
                       thread_id, project_id, thread_name, thread_preview, \
                       status_type, status_active_flags_json, archived, created_at, updated_at, \
                       recency_at, linked_at\
                     ) VALUES (\
                       'thread-native', 'project-native', '', 'Preview', 'idle', '[]', \
                       0, 1, 2, 2, ?1\
                     )",
                    [NOW],
                )?;
                connection.execute(
                    "INSERT INTO codex_unread_threads(thread_id) VALUES ('thread-native')",
                    [],
                )?;
                Ok(())
            })
            .expect("seed existing Codex Thread");

        let rename = session_request(
            "workspace-session-rename-fallback",
            &session_id,
            ProjectSessionIntent::Rename {
                title: "  Fallback   title  ".to_owned(),
            },
        );
        let renamed = module
            .apply(&context(), rename.clone())
            .expect("rename unlinked Session");
        assert_eq!(
            renamed.committed.value.affected_session_ids.as_slice(),
            std::slice::from_ref(&session_id)
        );
        let Some(event) = renamed.event.as_ref() else {
            panic!("Session rename must publish a Workspace event");
        };
        let CoreModuleEventPayload::ProjectWorkspace(event) = &event.payload else {
            panic!("Session rename must publish a Project Workspace event");
        };
        assert_eq!(event.project_catalog_change, None);
        assert_eq!(
            event.session_summary_scopes,
            vec![ProjectSessionInvalidationScope::Project {
                project_id: "project-native".to_owned(),
            }]
        );
        assert_eq!(event.session_detail_ids, vec![session_id.clone()]);
        let replay = module
            .apply(&context(), rename)
            .expect("replay Session rename");
        assert!(replay.committed.receipt.mutation.duplicate);
        assert_eq!(
            replay.committed.event_sequence,
            renamed.committed.event_sequence
        );

        let mismatched = module
            .apply(
                &context(),
                session_request(
                    "workspace-session-link-mismatch",
                    &session_id,
                    ProjectSessionIntent::LinkThread {
                        thread_id: "thread-native".to_owned(),
                        expected_project_id: Some("project:default".to_owned()),
                        thread_patch: None,
                        execution_location: None,
                    },
                ),
            )
            .expect_err("reject mismatched Thread Project");
        assert_eq!(mismatched.code, CoreErrorCode::Conflict);

        let linked = module
            .apply(
                &context(),
                session_request(
                    "workspace-session-link",
                    &session_id,
                    ProjectSessionIntent::LinkThread {
                        thread_id: "thread-native".to_owned(),
                        expected_project_id: Some("project-native".to_owned()),
                        thread_patch: Some(Box::new(ProjectWorkspaceThreadPatch {
                            project_id: Some(Some("project-native".to_owned())),
                            thread_preview: Some("Updated preview".to_owned()),
                            status: Some(ProjectWorkspaceThreadStatus {
                                status_type: CodexThreadStatusType::Active,
                                active_flags: vec![CodexThreadActiveFlag::WaitingOnApproval],
                            }),
                            updated_at: Some(3),
                            ..ProjectWorkspaceThreadPatch::default()
                        })),
                        execution_location: None,
                    },
                ),
            )
            .expect("link existing Codex Thread");
        assert_eq!(
            linked.committed.value.affected_thread_ids,
            ["thread-native"]
        );
        module
            .apply(
                &context(),
                session_request(
                    "workspace-session-rename-thread",
                    &session_id,
                    ProjectSessionIntent::Rename {
                        title: "  Thread   title  ".to_owned(),
                    },
                ),
            )
            .expect("rename linked Codex Thread");
        module
            .apply(
                &context(),
                session_request(
                    "workspace-session-unpin",
                    &session_id,
                    ProjectSessionIntent::SetPinned { pinned: false },
                ),
            )
            .expect("unpin Session");
        module
            .apply(
                &context(),
                session_request(
                    "workspace-session-read",
                    &session_id,
                    ProjectSessionIntent::SetUnread { unread: false },
                ),
            )
            .expect("mark Session read");
        module
            .apply(
                &context(),
                session_request(
                    "workspace-session-unlink",
                    &session_id,
                    ProjectSessionIntent::UnlinkThread {
                        thread_id: "thread-native".to_owned(),
                    },
                ),
            )
            .expect("unlink Codex Thread");

        let stored = kernel
            .writer()
            .call(move |connection| {
                connection
                    .query_row(
                        "SELECT session.no_thread_fallback_title, EXISTS(SELECT 1 FROM member_session_pins pin WHERE pin.session_id=session.id), \
                            (SELECT pin.pinned_order FROM member_session_pins pin WHERE pin.session_id=session.id), EXISTS(SELECT 1 FROM member_session_unread attention WHERE attention.session_id=session.id AND attention.member_id=(SELECT member_id FROM local_profile_members LIMIT 1)), thread.thread_name, \
                            thread.thread_preview, thread.status_type, \
                            (SELECT count(*) FROM project_session_threads \
                             WHERE session_id = session.id), \
                            (SELECT count(*) FROM core_module_receipts \
                             WHERE operation_id = 'workspace-session-link-mismatch'), \
                            (SELECT count(*) FROM change_log \
                             WHERE operation_id = 'workspace-session-link-mismatch') \
                         FROM project_sessions session CROSS JOIN codex_threads thread \
                         WHERE session.id = ?1 AND thread.thread_id = 'thread-native'",
                        [&session_id],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, i64>(1)?,
                                row.get::<_, Option<i64>>(2)?,
                                row.get::<_, i64>(3)?,
                                row.get::<_, String>(4)?,
                                row.get::<_, String>(5)?,
                                row.get::<_, String>(6)?,
                                row.get::<_, i64>(7)?,
                                row.get::<_, i64>(8)?,
                                row.get::<_, i64>(9)?,
                            ))
                        },
                    )
                    .map_err(Into::into)
            })
            .expect("read mutated Session");
        assert_eq!(stored.0, "Fallback title");
        assert_eq!((stored.1, stored.2, stored.3), (0, None, 0));
        assert_eq!(stored.4, "Thread title");
        assert_eq!(
            (stored.5.as_str(), stored.6.as_str()),
            ("Updated preview", "active")
        );
        assert_eq!((stored.7, stored.8, stored.9), (0, 0, 0));
    }

    #[test]
    fn ensures_one_default_draft_per_scope_and_owns_its_lifecycle() {
        let (_directory, kernel, module) = seeded_module();
        for (operation_id, project_id) in [
            ("default-draft-project-alpha", "project-alpha"),
            ("default-draft-project-beta", "project-beta"),
            ("default-draft-project-gamma", "project-gamma"),
        ] {
            module
                .apply(&context(), create_request(operation_id, project_id))
                .expect("create default-draft test Project");
        }
        module
            .apply(
                &context(),
                request(
                    "default-draft-ordinary-threadless",
                    ProjectWorkspaceIntent::CreateSession {
                        session_id: "session:ordinary-threadless".to_owned(),
                        project_id: Some("project-alpha".to_owned()),
                        title: "Page workspace".to_owned(),
                        initial_page_ids: Vec::new(),
                    },
                ),
            )
            .expect("create ordinary threadless Session");

        let first = ProjectWorkspaceModule::new("profile-1", "library-1", &kernel)
            .expect("first competing Workspace module");
        let second = ProjectWorkspaceModule::new("profile-1", "library-1", &kernel)
            .expect("second competing Workspace module");
        let first_thread = std::thread::spawn(move || {
            first.apply(
                &context(),
                request(
                    "default-draft-concurrent-a",
                    ProjectWorkspaceIntent::EnsureDefaultDraftSession {
                        session_id: "session:default-a".to_owned(),
                        project_id: Some("project-alpha".to_owned()),
                        title: "New chat".to_owned(),
                    },
                ),
            )
        });
        let second_thread = std::thread::spawn(move || {
            second.apply(
                &context(),
                request(
                    "default-draft-concurrent-b",
                    ProjectWorkspaceIntent::EnsureDefaultDraftSession {
                        session_id: "session:default-b".to_owned(),
                        project_id: Some("project-alpha".to_owned()),
                        title: "New chat".to_owned(),
                    },
                ),
            )
        });
        let outcomes = [
            first_thread
                .join()
                .expect("first competing default-draft writer")
                .expect("first default-draft ensure"),
            second_thread
                .join()
                .expect("second competing default-draft writer")
                .expect("second default-draft ensure"),
        ];
        let winner = outcomes[0].committed.value.affected_session_ids[0].clone();
        assert_eq!(
            outcomes[1].committed.value.affected_session_ids,
            std::slice::from_ref(&winner)
        );
        assert_eq!(
            outcomes
                .iter()
                .filter(|outcome| outcome.event.is_some())
                .count(),
            1
        );

        let ensure = |operation_id: &str, candidate: &str, project_id: Option<&str>| {
            module
                .apply(
                    &context(),
                    request(
                        operation_id,
                        ProjectWorkspaceIntent::EnsureDefaultDraftSession {
                            session_id: candidate.to_owned(),
                            project_id: project_id.map(str::to_owned),
                            title: "New chat".to_owned(),
                        },
                    ),
                )
                .expect("ensure default-draft Session")
                .committed
                .value
                .affected_session_ids[0]
                .clone()
        };
        assert_eq!(
            ensure(
                "default-draft-repeat-alpha",
                "session:ignored-alpha",
                Some("project-alpha")
            ),
            winner
        );
        let beta = ensure(
            "default-draft-ensure-beta",
            "session:default-beta",
            Some("project-beta"),
        );
        let projectless = ensure(
            "default-draft-ensure-projectless",
            "session:default-projectless",
            None,
        );
        assert_ne!(winner, beta);
        assert_ne!(winner, projectless);

        module
            .apply(
                &context(),
                session_request(
                    "default-draft-rename",
                    &winner,
                    ProjectSessionIntent::Rename {
                        title: "Still drafting".to_owned(),
                    },
                ),
            )
            .expect("rename default draft");
        module
            .apply(
                &context(),
                session_request(
                    "default-draft-pin",
                    &winner,
                    ProjectSessionIntent::SetPinned { pinned: true },
                ),
            )
            .expect("pin default draft");
        let moved_into_beta = module
            .apply(
                &context(),
                request(
                    "default-draft-move-into-beta",
                    ProjectWorkspaceIntent::MoveSession {
                        session_id: winner.clone(),
                        project_id: Some("project-beta".to_owned()),
                        placement: None,
                    },
                ),
            )
            .expect("move a default draft into a scope that has one");
        assert_eq!(
            moved_into_beta.committed.value.affected_session_ids,
            [winner.clone(), beta.clone()]
        );
        // The moved draft is now Beta's New chat; the one it met stays as an ordinary chat.
        assert_eq!(
            ensure(
                "default-draft-beta-after-move",
                "session:ignored-beta",
                Some("project-beta")
            ),
            winner
        );
        let beta_is_default = {
            let beta = beta.clone();
            kernel
                .writer()
                .call(move |connection| {
                    connection
                        .query_row(
                            "SELECT is_default_draft FROM project_sessions WHERE id = ?1",
                            [&beta],
                            |row| row.get::<_, i64>(0),
                        )
                        .map_err(Into::into)
                })
                .expect("read the replaced draft")
        };
        assert_eq!(beta_is_default, 0);
        // Alpha's slot left with the draft.
        assert_ne!(
            ensure(
                "default-draft-alpha-after-move",
                "session:default-alpha-after-move",
                Some("project-alpha")
            ),
            winner
        );
        module
            .apply(
                &context(),
                request(
                    "default-draft-move-gamma",
                    ProjectWorkspaceIntent::MoveSession {
                        session_id: winner.clone(),
                        project_id: Some("project-gamma".to_owned()),
                        placement: None,
                    },
                ),
            )
            .expect("move default draft into empty scope");

        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "INSERT INTO codex_threads(\
                       thread_id, project_id, thread_name, thread_preview, \
                       status_type, status_active_flags_json, archived, created_at, updated_at, \
                       recency_at, linked_at\
                     ) VALUES (\
                       'thread:default-draft', 'project-gamma', '', '', 'idle', '[]', \
                       0, 1, 1, 1, ?1\
                     )",
                    [NOW],
                )?;
                connection.execute(
                    "INSERT INTO codex_threads(\
                       thread_id, project_id, thread_name, thread_preview, \
                       status_type, status_active_flags_json, archived, created_at, updated_at, \
                       recency_at, linked_at\
                     ) VALUES (\
                       'thread:default-draft-race', 'project-gamma', '', '', 'idle', \
                       '[]', 0, 1, 1, 1, ?1\
                     )",
                    [NOW],
                )?;
                Ok(())
            })
            .expect("seed Thread for default-draft graduation");
        module
            .apply(
                &context(),
                session_request(
                    "default-draft-link-thread",
                    &winner,
                    ProjectSessionIntent::LinkThread {
                        thread_id: "thread:default-draft".to_owned(),
                        expected_project_id: Some("project-gamma".to_owned()),
                        thread_patch: None,
                        execution_location: None,
                    },
                ),
            )
            .expect("graduate default draft by linking a Thread");
        let competing_link = module
            .apply(
                &context(),
                session_request(
                    "default-draft-competing-link",
                    &winner,
                    ProjectSessionIntent::LinkThread {
                        thread_id: "thread:default-draft-race".to_owned(),
                        expected_project_id: Some("project-gamma".to_owned()),
                        thread_patch: None,
                        execution_location: None,
                    },
                ),
            )
            .expect_err("reject replacing a Session's existing Thread link");
        assert_eq!(competing_link.code, CoreErrorCode::Conflict);
        module
            .apply(
                &context(),
                session_request(
                    "default-draft-unlink-thread",
                    &winner,
                    ProjectSessionIntent::UnlinkThread {
                        thread_id: "thread:default-draft".to_owned(),
                    },
                ),
            )
            .expect("unlink graduated Thread");
        let gamma_after_link = ensure(
            "default-draft-after-link",
            "session:default-gamma-after-link",
            Some("project-gamma"),
        );
        assert_ne!(gamma_after_link, winner);
        module
            .apply(
                &context(),
                session_request(
                    "default-draft-archive",
                    &gamma_after_link,
                    ProjectSessionIntent::SetArchived { archived: true },
                ),
            )
            .expect("archive default draft");
        module
            .apply(
                &context(),
                session_request(
                    "default-draft-restore",
                    &gamma_after_link,
                    ProjectSessionIntent::SetArchived { archived: false },
                ),
            )
            .expect("restore graduated archived draft");
        let gamma_after_archive = ensure(
            "default-draft-after-archive",
            "session:default-gamma-after-archive",
            Some("project-gamma"),
        );
        assert_ne!(gamma_after_archive, gamma_after_link);

        module
            .apply(
                &context(),
                request(
                    "default-draft-delete-beta",
                    ProjectWorkspaceIntent::DeleteSession {
                        session_id: beta.clone(),
                    },
                ),
            )
            .expect("delete the draft the move replaced");
        assert_ne!(
            ensure(
                "default-draft-after-delete",
                "session:default-beta-after-delete",
                Some("project-beta")
            ),
            beta
        );

        let counts = kernel
            .writer()
            .call(move |connection| {
                connection
                    .query_row(
                        "SELECT \
                           (SELECT count(*) FROM project_sessions \
                            WHERE project_id = 'project-alpha' AND is_default_draft = 1), \
                           (SELECT count(*) FROM project_sessions \
                            WHERE project_id = 'project-beta' AND is_default_draft = 1), \
                           (SELECT count(*) FROM project_sessions \
                            WHERE project_id = 'project-gamma' AND is_default_draft = 1), \
                           (SELECT count(*) FROM project_sessions \
                            WHERE project_id IS NULL AND is_default_draft = 1), \
                           (SELECT is_default_draft FROM project_sessions \
                            WHERE id = 'session:ordinary-threadless'), \
                           (SELECT is_default_draft FROM project_sessions WHERE id = ?1), \
                           (SELECT is_default_draft FROM project_sessions WHERE id = ?2)",
                        [&winner, &gamma_after_link],
                        |row| {
                            Ok((
                                row.get::<_, i64>(0)?,
                                row.get::<_, i64>(1)?,
                                row.get::<_, i64>(2)?,
                                row.get::<_, i64>(3)?,
                                row.get::<_, i64>(4)?,
                                row.get::<_, i64>(5)?,
                                row.get::<_, i64>(6)?,
                            ))
                        },
                    )
                    .map_err(Into::into)
            })
            .expect("read default-draft invariants");
        assert_eq!(counts, (1, 1, 1, 1, 0, 0, 0));
    }

    #[test]
    fn owns_session_lifecycle_order_move_and_delete_with_exact_replay() {
        let (_directory, kernel, module) = seeded_module();
        module
            .apply(
                &context(),
                create_request("workspace-session-lifecycle-project", "project-native"),
            )
            .expect("create Session lifecycle Project");

        let create_a = request(
            "workspace-session-create-a",
            ProjectWorkspaceIntent::CreateSession {
                session_id: "session-a".to_owned(),
                project_id: Some("project-native".to_owned()),
                title: "  Lifecycle A  ".to_owned(),
                initial_page_ids: Vec::new(),
            },
        );
        let created_a = module
            .apply(&context(), create_a.clone())
            .expect("create first explicit Session");
        let replayed_a = module
            .apply(&context(), create_a)
            .expect("replay explicit Session creation");
        assert!(replayed_a.committed.receipt.mutation.duplicate);
        assert_eq!(
            replayed_a.committed.event_sequence,
            created_a.committed.event_sequence
        );
        assert!(replayed_a.event.is_none());
        module
            .apply(
                &context(),
                request(
                    "workspace-session-create-b",
                    ProjectWorkspaceIntent::CreateSession {
                        session_id: "session-b".to_owned(),
                        project_id: Some("project-native".to_owned()),
                        title: "Lifecycle B".to_owned(),
                        initial_page_ids: Vec::new(),
                    },
                ),
            )
            .expect("create second explicit Session");
        for session_id in ["session-a", "session-b"] {
            module
                .apply(
                    &context(),
                    session_request(
                        &format!("workspace-session-pin-{session_id}"),
                        session_id,
                        ProjectSessionIntent::SetPinned { pinned: true },
                    ),
                )
                .expect("pin explicit Session");
        }
        module
            .apply(
                &context(),
                request(
                    "workspace-session-reorder-pinned",
                    ProjectWorkspaceIntent::PlaceSession {
                        session_id: "session-b".to_owned(),
                        placement: nodex_core_contracts::workspace::ProjectWorkspaceSessionPlacement::Before {
                            session_id: "session-a".to_owned(),
                        },
                    },
                ),
            )
            .expect("reorder pinned Sessions");

        module
            .apply(
                &context(),
                session_request(
                    "workspace-session-archive-b",
                    "session-b",
                    ProjectSessionIntent::SetArchived { archived: true },
                ),
            )
            .expect("archive Session");
        let archived = module
            .read(
                &context(),
                ModuleReadRequest {
                    contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                    read: ProjectWorkspaceRead::Session {
                        session_id: "session-b".to_owned(),
                    },
                },
            )
            .expect("read archived Session");
        let ProjectWorkspaceReadValue::Session { session, .. } = archived.value else {
            panic!("archived Session snapshot");
        };
        assert!(session.archived);
        assert!(session.archived_at.is_some());
        assert!(!session.pinned);
        assert_eq!(session.pinned_order, None);
        module
            .apply(
                &context(),
                session_request(
                    "workspace-session-restore-b",
                    "session-b",
                    ProjectSessionIntent::SetArchived { archived: false },
                ),
            )
            .expect("restore Session");

        module
            .apply(
                &context(),
                request(
                    "workspace-session-create-projectless",
                    ProjectWorkspaceIntent::CreateSession {
                        session_id: "session-projectless".to_owned(),
                        project_id: None,
                        title: "Projectless browser".to_owned(),
                        initial_page_ids: Vec::new(),
                    },
                ),
            )
            .expect("create projectless Session");
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "INSERT INTO codex_threads(\
                       thread_id, project_id, thread_name, thread_preview, \
                       status_type, status_active_flags_json, archived, created_at, updated_at, \
                       recency_at, linked_at\
                     ) VALUES (\
                       'thread-projectless', NULL, '', 'Projectless preview', \
                       'idle', '[]', 0, 1, 2, 2, ?1\
                     )",
                    [NOW],
                )?;
                Ok(())
            })
            .expect("seed projectless Codex Thread");
        module
            .apply(
                &context(),
                session_request(
                    "workspace-session-link-projectless",
                    "session-projectless",
                    ProjectSessionIntent::LinkThread {
                        thread_id: "thread-projectless".to_owned(),
                        expected_project_id: None,
                        thread_patch: None,
                        execution_location: None,
                    },
                ),
            )
            .expect("link projectless Codex Thread");
        let archived_link = module
            .apply(
                &context(),
                session_request(
                    "workspace-session-archive-projectless",
                    "session-projectless",
                    ProjectSessionIntent::SetArchived { archived: true },
                ),
            )
            .expect("archive linked projectless Session");
        assert_eq!(
            archived_link.committed.value.affected_thread_ids,
            ["thread-projectless"]
        );
        let archived_thread = kernel
            .writer()
            .call(|connection| {
                let archived = connection.query_row(
                    "SELECT archived FROM codex_threads WHERE thread_id = 'thread-projectless'",
                    [],
                    |row| row.get::<_, i64>(0),
                )?;
                Ok(archived)
            })
            .expect("read archived linked Agent Thread");
        assert_eq!(archived_thread, 1);
        module
            .apply(
                &context(),
                session_request(
                    "workspace-session-restore-projectless",
                    "session-projectless",
                    ProjectSessionIntent::SetArchived { archived: false },
                ),
            )
            .expect("restore linked projectless Session");
        let moved = module
            .apply(
                &context(),
                request(
                    "workspace-session-move-projectless",
                    ProjectWorkspaceIntent::MoveSession {
                        session_id: "session-projectless".to_owned(),
                        project_id: Some("project-native".to_owned()),
                        placement: None,
                    },
                ),
            )
            .expect("move projectless Session into Project");
        assert_eq!(
            moved.committed.value.affected_thread_ids,
            ["thread-projectless"]
        );
        let CoreModuleEventPayload::ProjectWorkspace(moved_event) =
            &moved.event.as_ref().expect("Session move event").payload
        else {
            panic!("Session move must publish a Project Workspace event");
        };
        assert_eq!(
            moved_event.session_summary_scopes,
            vec![
                ProjectSessionInvalidationScope::Projectless,
                ProjectSessionInvalidationScope::Project {
                    project_id: "project-native".to_owned(),
                },
            ]
        );
        assert_eq!(moved_event.session_detail_ids, vec!["session-projectless"]);
        let moved_back = module
            .apply(
                &context(),
                request(
                    "workspace-session-move-projectless-back",
                    ProjectWorkspaceIntent::MoveSession {
                        session_id: "session-projectless".to_owned(),
                        project_id: None,
                        placement: None,
                    },
                ),
            )
            .expect("move Session back to projectless");
        assert_eq!(
            moved_back.committed.value.affected_thread_ids,
            ["thread-projectless"]
        );
        let deleted = module
            .apply(
                &context(),
                request(
                    "workspace-session-delete-projectless",
                    ProjectWorkspaceIntent::DeleteSession {
                        session_id: "session-projectless".to_owned(),
                    },
                ),
            )
            .expect("delete moved Session");
        assert_eq!(
            deleted.committed.value.affected_thread_ids,
            ["thread-projectless"]
        );

        let stored = kernel
            .writer()
            .call(move |connection| {
                let session_rows = connection
                    .prepare(
                        "SELECT id, activity_at, EXISTS(SELECT 1 FROM member_session_pins pin WHERE pin.session_id=project_sessions.id), (SELECT pin.pinned_order FROM member_session_pins pin WHERE pin.session_id=project_sessions.id), archived, archived_at, \
                           no_thread_fallback_title \
                         FROM project_sessions WHERE project_id = 'project-native' \
                         ORDER BY id",
                    )?
                    .query_map([], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, i64>(2)?,
                            row.get::<_, Option<i64>>(3)?,
                            row.get::<_, i64>(4)?,
                            row.get::<_, Option<String>>(5)?,
                            row.get::<_, String>(6)?,
                        ))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                let lifecycle_counts = connection.query_row(
                    "SELECT \
                       (SELECT count(*) FROM project_sessions \
                        WHERE id = 'session-projectless'), \
                       (SELECT count(*) FROM project_session_threads \
                        WHERE thread_id = 'thread-projectless'), \
                       (SELECT project_id FROM codex_threads \
                        WHERE thread_id = 'thread-projectless')",
                    [],
                    |row| {
                        Ok((
                            row.get::<_, i64>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, Option<String>>(2)?,
                        ))
                    },
                )?;
                Ok((session_rows, lifecycle_counts))
            })
            .expect("read Session lifecycle effects");
        let session_a = stored
            .0
            .iter()
            .find(|row| row.0 == "session-a")
            .expect("first explicit Session");
        assert!(session_a.1 > 0);
        assert_eq!((session_a.2, session_a.3), (1, Some(1)));
        assert_eq!(session_a.6, "Lifecycle A");
        let session_b = stored
            .0
            .iter()
            .find(|row| row.0 == "session-b")
            .expect("second explicit Session");
        assert!(session_b.1 >= session_a.1);
        assert_eq!((session_b.2, session_b.3), (0, None));
        assert_eq!(session_b.4, 0);
        assert_eq!(session_b.5, None);
        assert_eq!(stored.1, (0, 0, None));
    }

    #[test]
    fn rolls_back_the_complete_project_when_a_nested_canvas_write_fails() {
        let (_directory, kernel, module) = seeded_module();
        let identities =
            super::aggregate_identities("workspace-create-rollback", "project-rollback");
        kernel
            .writer()
            .call(|connection| {
                connection.execute_batch(
                    "CREATE TEMP TRIGGER fail_workspace_canvas \
                     BEFORE INSERT ON canvas_scenes BEGIN \
                       SELECT RAISE(ABORT, 'injected Canvas failure'); \
                     END;",
                )?;
                Ok(())
            })
            .expect("install fault trigger");
        let error = module
            .apply(
                &context(),
                create_request("workspace-create-rollback", "project-rollback"),
            )
            .expect_err("nested failure must reject aggregate");
        assert_eq!(error.code, CoreErrorCode::CoreUnavailable);
        let counts = kernel
            .writer()
            .call(|connection| {
                connection
                    .query_row(
                        "SELECT \
                       (SELECT count(*) FROM projects WHERE id = 'project-rollback'), \
                       (SELECT count(*) FROM blocks \
                        WHERE id IN (?1, 'canvas:primary:project-rollback')), \
                       (SELECT count(*) FROM project_sessions \
                        WHERE project_id = 'project-rollback'), \
                       (SELECT count(*) FROM core_module_receipts \
                        WHERE operation_id = 'workspace-create-rollback'), \
                       (SELECT count(*) FROM change_log \
                        WHERE operation_id = 'workspace-create-rollback')",
                        [identities.database_id],
                        |row| {
                            Ok((
                                row.get::<_, i64>(0)?,
                                row.get::<_, i64>(1)?,
                                row.get::<_, i64>(2)?,
                                row.get::<_, i64>(3)?,
                                row.get::<_, i64>(4)?,
                            ))
                        },
                    )
                    .map_err(Into::into)
            })
            .expect("read rollback state");
        assert_eq!(counts, (0, 0, 0, 0, 0));
    }
}
