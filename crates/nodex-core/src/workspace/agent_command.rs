//! Authenticated Agent operations retain their captured execution identity through commit.
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};
use nodex_core_contracts::agent::AgentTurnProvenance;
use nodex_core_contracts::workspace::{
    ProjectWorkspaceCommitValue, ProjectWorkspaceIntent, ProjectWorkspaceReceipt,
};
use nodex_core_contracts::{AdapterKind, BoundModuleContext};
use rusqlite::{Connection, params};

pub(super) fn admit<'a>(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    intent: &'a ProjectWorkspaceIntent,
) -> Result<&'a ProjectWorkspaceIntent, StoreError> {
    let ProjectWorkspaceIntent::AgentCommand { provenance, intent } = intent else {
        if context.adapter == AdapterKind::Agent {
            return Err(denied(
                "Agent Workspace commands require execution provenance",
            ));
        }
        return Ok(intent);
    };
    // An Agent configures Sources and retries their Problems for its Member, as that person
    // could; polling, ingestion and delivery settlement remain the Desktop Host's own work.
    if matches!(intent.as_ref(), ProjectWorkspaceIntent::Source { command } if !matches!(command,nodex_core_contracts::sources::SourceCommand::FollowThread{..}|nodex_core_contracts::sources::SourceCommand::ReplyToOrigin{..}|nodex_core_contracts::sources::SourceCommand::ConfigureSource{..}|nodex_core_contracts::sources::SourceCommand::RetryProblem{..}))
    {
        return Err(denied(
            "Source polling and delivery belong to the Desktop Host",
        ));
    }
    // An Agent registers and cancels its own chat's Waits through the Desktop Host's tools;
    // observing conditions and waking chats are the Host's own work.
    if let ProjectWorkspaceIntent::Wait { command } = intent.as_ref() {
        use nodex_core_contracts::waits::WaitCommand;
        if !matches!(
            command,
            WaitCommand::Create { .. } | WaitCommand::Cancel { .. }
        ) {
            return Err(denied(
                "Observing Waits and waking chats belong to the Desktop Host",
            ));
        }
        if !matches!(
            context.adapter,
            AdapterKind::ElectronHost | AdapterKind::Test
        ) || context.agent_attribution.is_some()
        {
            return Err(denied(
                "Agent Wait commands come through the Desktop Host's tools",
            ));
        }
    }
    admit_read_caller(connection, library_id, context, provenance)?;
    if matches!(intent.as_ref(), ProjectWorkspaceIntent::Source { .. }) {
        if !matches!(
            context.adapter,
            AdapterKind::ElectronHost | AdapterKind::Test
        ) || context.agent_attribution.is_some()
        {
            return Err(denied(
                "Agent Source commands come through the Desktop Host's tools",
            ));
        }
        if matches!(
            intent.as_ref(),
            ProjectWorkspaceIntent::Source {
                command: nodex_core_contracts::sources::SourceCommand::FollowThread { .. }
            }
        ) {
            super::thread_follows::managed_page(connection, library_id, provenance)?;
        }
    }
    if let ProjectWorkspaceIntent::StartPageWork {
        again,
        expected_readiness_epoch,
        ..
    } = intent.as_ref()
    {
        // The Host's start_work tool freezes the launch; Core binds it to the calling Turn. A
        // Turn-fenced start must be the Agent's Member's own Turn. Whether the person asked for
        // this start is the Agent's judgement, not Core's.
        if !matches!(
            context.adapter,
            AdapterKind::ElectronHost | AdapterKind::Test
        ) || context.agent_attribution.is_some()
            || *again
            || expected_readiness_epoch.is_some()
        {
            return Err(denied("Work launches belong to the Desktop Host"));
        }
        return Ok(intent);
    }

    if matches!(
        intent.as_ref(),
        ProjectWorkspaceIntent::ConfirmInboxDispatch { .. }
            | ProjectWorkspaceIntent::DispatchInboxEntries { .. }
            | ProjectWorkspaceIntent::KeepInboxEntries { .. }
            | ProjectWorkspaceIntent::ArrangeInboxFollowUps { .. }
            | ProjectWorkspaceIntent::RenameInboxBatch { .. }
            | ProjectWorkspaceIntent::MarkInboxMessagesDone { .. }
            | ProjectWorkspaceIntent::SnoozeInboxRow { .. }
            | ProjectWorkspaceIntent::SettleInboxTurn { .. }
            | ProjectWorkspaceIntent::WakeInboxEntries { .. }
            | ProjectWorkspaceIntent::ReplyToPageTurn { .. }
            | ProjectWorkspaceIntent::AcceptPageWork {
                expected_turn_episode: Some(_),
                ..
            }
    ) && (!matches!(
        context.adapter,
        AdapterKind::ElectronHost | AdapterKind::Test
    ) || context.agent_attribution.is_some()
        || context.principal.is_some())
    {
        return Err(denied("Agent Inbox decisions come through the Host"));
    }
    if matches!(
        intent.as_ref(),
        ProjectWorkspaceIntent::ConfirmInboxDispatch {
            confirmed_by: nodex_core_contracts::inbox::InboxConfirmedBy::Nodex,
            ..
        } | ProjectWorkspaceIntent::ReplyToPageTurn {
            confirmed_by: Some(nodex_core_contracts::inbox::InboxConfirmedBy::Nodex),
            ..
        } | ProjectWorkspaceIntent::BeginInboxRouting { .. }
            | ProjectWorkspaceIntent::SettleInboxSuggestion { .. }
            | ProjectWorkspaceIntent::RecordInboxRoutingRefusal { .. }
            | ProjectWorkspaceIntent::RecordInboxStartPreparationFailure { .. }
            | ProjectWorkspaceIntent::StartInboxRoutingRun { .. }
    ) {
        return Err(denied(
            "Automatic Inbox dispatch and routing belong to the Desktop Host",
        ));
    }
    if matches!(
        intent.as_ref(),
        ProjectWorkspaceIntent::HoldAutomationDecision { .. }
            | ProjectWorkspaceIntent::RefreshAutomationDecision { .. }
            | ProjectWorkspaceIntent::RecordChatDelivery { .. }
            | ProjectWorkspaceIntent::BindChatInbound { .. }
            | ProjectWorkspaceIntent::RecordSessionExecution { .. }
            | ProjectWorkspaceIntent::SettlePageWorkLaunch { .. }
            | ProjectWorkspaceIntent::ClaimPageWorkspace { .. }
            | ProjectWorkspaceIntent::BindPageWorkspace { .. }
            | ProjectWorkspaceIntent::RecordPageWorkspaceReady { .. }
            | ProjectWorkspaceIntent::RecordPageWorkspaceFailed { .. }
            | ProjectWorkspaceIntent::RequestPageWorkspaceCleanup { .. }
            | ProjectWorkspaceIntent::MarkPageWorkspaceRemoved { .. }
            | ProjectWorkspaceIntent::UpsertPagePullRequest { .. }
    ) {
        return Err(denied("Work launches belong to the Desktop Host"));
    }
    // Claiming marks a Turn notification shown on one of the person's devices.
    if matches!(
        intent.as_ref(),
        ProjectWorkspaceIntent::ClaimTurnNotification { .. }
    ) {
        return Err(denied("Turn notifications belong to the person's devices"));
    }
    // Inbox consent belongs to the person alone.
    if matches!(
        intent.as_ref(),
        ProjectWorkspaceIntent::SetInboxRoutingConsent { .. }
    ) {
        return Err(denied(
            "Only the person can change Inbox auto-handle consent",
        ));
    }
    if matches!(intent.as_ref(), ProjectWorkspaceIntent::AgentCommand { .. }) {
        return Err(denied("Agent command envelopes cannot be nested"));
    }
    if matches!(
        intent.as_ref(),
        ProjectWorkspaceIntent::CreateAgentRuntimeSession {
            decision_run: Some(_),
            ..
        } | ProjectWorkspaceIntent::AcknowledgeDecisionRunStopped { .. }
    ) {
        return Err(denied("Decision run lifecycle belongs to the Desktop Host"));
    }
    if matches!(
        intent.as_ref(),
        ProjectWorkspaceIntent::MutateSession {
            intent: nodex_core_contracts::workspace::ProjectSessionIntent::ConsumeSnooze { .. }
                | nodex_core_contracts::workspace::ProjectSessionIntent::DeferSnoozeDelivery { .. }
                | nodex_core_contracts::workspace::ProjectSessionIntent::CompleteSnoozeDelivery { .. }
                | nodex_core_contracts::workspace::ProjectSessionIntent::RecordUserMessage { .. }
                | nodex_core_contracts::workspace::ProjectSessionIntent::AdmitRuntimeMessage { .. }
                | nodex_core_contracts::workspace::ProjectSessionIntent::RecordAgentMessage { .. },
            ..
        }
    ) {
        return Err(denied(
            "Reminder delivery and user-message acceptance belong to the Desktop Host",
        ));
    }
    Ok(intent)
}

pub(super) fn admit_read_caller(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    provenance: &AgentTurnProvenance,
) -> Result<(), StoreError> {
    if !matches!(
        context.adapter,
        AdapterKind::Agent | AdapterKind::ElectronHost | AdapterKind::Test
    ) || provenance.profile_id != context.profile_id.0
    {
        return Err(denied(
            "Agent Workspace request does not match the current Profile",
        ));
    }
    super::validate_persisted_turn_authority(connection, library_id, provenance)?;
    Ok(())
}
/// Bind Member-relative reads to the same Agent actor as a decision commit.
pub(super) fn inbox_read_caller(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    provenance: &AgentTurnProvenance,
) -> Result<BoundModuleContext, StoreError> {
    if !matches!(
        context.adapter,
        AdapterKind::ElectronHost | AdapterKind::Test
    ) || context.agent_attribution.is_some()
        || context.principal.is_some()
    {
        return Err(denied("Agent Inbox reads come through the Host"));
    }
    admit_read_caller(connection, library_id, context, provenance)?;
    crate::infrastructure::actors::verified_turn(connection, context, provenance)
}

/// Decision retries must be recoverable after their row drops out of the Inbox.
/// The operation's commit must belong to both the same chat and the same Member.
pub(super) fn inbox_decision_receipt(
    connection: &Connection,
    context: &BoundModuleContext,
    operation_id: &str,
) -> Result<Option<Box<ProjectWorkspaceCommitValue>>, StoreError> {
    use nodex_core_contracts::Actor;

    super::session_mutation::validate_id("operation_id", operation_id)?;
    let Actor::Agent {
        session_id,
        on_behalf_of,
        ..
    } = &context.actor
    else {
        return Err(denied("An Inbox decision receipt requires an Agent"));
    };
    use crate::infrastructure::module_receipts::{module_storage_name, read_module_receipt};
    let module = module_storage_name(nodex_core_contracts::ModuleName::ProjectWorkspace);
    let Some(stored) = read_module_receipt(connection, module, operation_id)? else {
        return Ok(None);
    };
    let owned: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM mutation_actors
          WHERE module_name=?1 AND operation_id=?2 AND library_id=?3
            AND json_extract(actor_json,'$.type')='agent'
            AND json_extract(actor_json,'$.session_id')=?4
            AND json_extract(actor_json,'$.on_behalf_of')=?5)",
        params![
            module,
            operation_id,
            context.library_id.0,
            session_id,
            on_behalf_of
        ],
        |row| row.get(0),
    )?;
    if !owned {
        return Err(denied(
            "This Inbox decision receipt belongs to another caller",
        ));
    }
    let result: crate::ModuleWriterResult<ProjectWorkspaceCommitValue, ProjectWorkspaceReceipt> =
        serde_json::from_value(stored.result).map_err(|_| {
            StoreError::new(
                StoreErrorCode::StoreCorrupt,
                "Stored Inbox decision receipt is invalid",
                false,
            )
        })?;
    Ok(Some(Box::new(result.value)))
}

fn denied(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::Unauthorized, message, false)
}
