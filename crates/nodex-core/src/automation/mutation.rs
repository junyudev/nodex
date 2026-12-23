use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};

use nodex_core_contracts::agent::AgentBackendBinding;
use nodex_core_contracts::automation::{
    Automation, AutomationCommitValue, AutomationDueWorkPlan, AutomationEvent, AutomationEventKind,
    AutomationExecutionEnvironment, AutomationExecutionKind, AutomationInitialStatus,
    AutomationInput, AutomationIntent, AutomationLease, AutomationLeaseStatus, AutomationMode,
    AutomationNotificationPolicy, AutomationReceipt, AutomationRun, AutomationRunBulkResult,
    AutomationStatus, AutomationTrigger, AutomationTriggerInput, PageOccurrenceMutationResult,
    ReminderLease, ReminderSnooze,
};
use nodex_core_contracts::{
    AdapterKind, BoundModuleContext, CoreModuleEventPayload, ModuleApplyRequest,
    ModuleMutationReceipt, ModuleName, StoreEpoch,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::document::sha256;
use crate::domain::agent_backend::validate_binding;
use crate::infrastructure::durable_mutation::{
    self, CommitResult, DurableMutationScope, OperationIdentity, ReceiptMetadata, SealedOutcome,
};
use crate::infrastructure::event_log::{
    NewChangeLogEntry, append_change_log, load_committed_event_by_sequence,
};
use crate::infrastructure::module_receipts::{mint_operation_id, read_module_receipt};
use crate::infrastructure::projection_impact::{expand_database_coordinates, impact_for_payload};
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode, with_immediate_transaction};
use crate::infrastructure::writer::StoreWriter;

use super::read::{environment_string, kind_string, read_definition, read_lease, status_string};
use super::schedule::{ScheduleError, next_run_at, normalize_rrule};
use super::{AutomationApplyOutcome, assert_identity};

const MODULE_NAME: &str = "automation";
const MAX_ID_LENGTH: usize = 512;
const MAX_NAME_CHARS: usize = 256;
use super::MAX_PROMPT_BYTES;
const MAX_CWDS: usize = 128;
const MAX_PATH_BYTES: usize = 16 * 1024;
const MAX_MODEL_BYTES: usize = 512;
const MAX_REASONING_EFFORT_BYTES: usize = 64;
const MAX_CLAIM_LIMIT: u32 = 100;
const MAX_ACTIVE_DEFINITIONS: usize = 200;
const MIN_LEASE_DURATION_MS: u64 = 1_000;
const MAX_LEASE_DURATION_MS: u64 = 24 * 60 * 60 * 1_000;
const MAX_RETRY_DELAY_MS: u64 = 7 * 24 * 60 * 60 * 1_000;

struct NormalizedDefinition {
    kind: AutomationExecutionKind,
    project_id: Option<String>,
    target_session_id: Option<String>,
    notification_policy: AutomationNotificationPolicy,
    name: String,
    prompt: String,
    model: Option<String>,
    reasoning_effort: Option<String>,
    service_tier: Option<String>,
    backend_binding: AgentBackendBinding,
    cwds: Vec<String>,
    execution_environment: AutomationExecutionEnvironment,
    local_environment_config_path: Option<String>,
}

struct MutationEffects {
    dispatch_id: Option<String>,
    problem_opened: Option<nodex_core_contracts::automation::AutomationProblemOpened>,
    operation_kind: &'static str,
    automation_ids: Vec<String>,
    definitions: Vec<Automation>,
    claimed_leases: Vec<AutomationLease>,
    lease_ids: Vec<String>,
    runs: Vec<AutomationRun>,
    deleted_run_ids: Vec<String>,
    run_ids: Vec<String>,
    chat_list_sessions: Vec<String>,
    run_bulk: Option<AutomationRunBulkResult>,
    reminder_leases: Vec<ReminderLease>,
    reminder_snoozes: Vec<ReminderSnooze>,
    reminder_lease_ids: Vec<String>,
    snooze_ids: Vec<i64>,
    page_occurrence_mutation: Option<PageOccurrenceMutationResult>,
    page_ids: Vec<String>,
    document_ids: Vec<String>,
    database_ids: Vec<String>,
    committed_at: String,
}

impl MutationEffects {
    fn is_empty_scheduler_claim(&self) -> bool {
        matches!(self.operation_kind, "claim_due" | "claim_due_reminders")
            && self.automation_ids.is_empty()
            && self.definitions.is_empty()
            && self.claimed_leases.is_empty()
            && self.lease_ids.is_empty()
            && self.reminder_leases.is_empty()
            && self.reminder_snoozes.is_empty()
            && self.reminder_lease_ids.is_empty()
            && self.snooze_ids.is_empty()
    }
}

pub(super) fn plan_definition_due_work(
    connection: &Connection,
) -> Result<AutomationDueWorkPlan, StoreError> {
    let now_ms = connection.query_row(
        "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER)",
        [],
        |row| row.get::<_, i64>(0),
    )?;
    let candidate = connection
        .query_row(
            "SELECT identity, scheduled_for, eligible_at FROM (
               SELECT 'definition:' || definition.automation_id AS identity, definition.next_run_at AS scheduled_for,
                 MAX(definition.next_run_at, COALESCE((SELECT MAX(lease.expires_at_ms) FROM automation_execution_leases lease
                   WHERE lease.automation_id=definition.automation_id AND lease.scheduled_for_ms=definition.next_run_at
                     AND lease.status='claimed' AND NOT EXISTS (SELECT 1 FROM automation_decisions firing WHERE firing.dispatch_id=lease.dispatch_id AND (firing.page_id IS NOT NULL OR firing.admitted_at_ms IS NOT NULL))), definition.next_run_at)) AS eligible_at
               FROM automations definition WHERE definition.trigger_kind='clock' AND definition.status='ACTIVE' AND definition.next_run_at IS NOT NULL
               UNION ALL
               SELECT 'firing:' || firing.dispatch_id, firing.due_at_ms,
                 MAX(firing.due_at_ms, COALESCE((SELECT MAX(expires_at_ms) FROM automation_execution_leases lease
                    WHERE lease.dispatch_id=firing.dispatch_id AND lease.status='claimed'), firing.due_at_ms))
               FROM automation_decisions firing JOIN automations definition USING(automation_id)
               WHERE (firing.status='admitted' OR (firing.status='held' AND firing.page_id IS NULL AND firing.trigger='script'))
                 AND firing.assessment_json IS NULL AND firing.due_at_ms IS NOT NULL AND definition.status<>'DELETED'
             ) ORDER BY eligible_at, identity LIMIT 1",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            },
        )
        .optional()?;
    let Some((automation_id, scheduled_for_ms, eligible_at_ms)) = candidate else {
        return Ok(AutomationDueWorkPlan {
            due_now: false,
            next_wake_at_ms: None,
            work_token: None,
        });
    };
    let due_now = eligible_at_ms <= now_ms;
    let work_token = due_now.then(|| {
        format!(
            "automation-due:{}",
            hex::encode(Sha256::digest(
                format!("definitions:{automation_id}:{scheduled_for_ms}:{eligible_at_ms}")
                    .as_bytes()
            ))
        )
    });
    Ok(AutomationDueWorkPlan {
        due_now,
        next_wake_at_ms: Some(eligible_at_ms),
        work_token,
    })
}

fn validate_definition_work_token(
    connection: &Connection,
    work_token: &str,
) -> Result<(), StoreError> {
    let current = plan_definition_due_work(connection)?;
    if current.due_now && current.work_token.as_deref() == Some(work_token) {
        return Ok(());
    }
    Err(StoreError::new(
        StoreErrorCode::Conflict,
        "Automation due-work token is stale; plan due work again",
        true,
    ))
}

pub(super) fn apply(
    writer: &StoreWriter,
    profile_id: &str,
    library_id: &str,
    context: &BoundModuleContext,
    request: ModuleApplyRequest<AutomationIntent>,
    assets_root: &Path,
) -> Result<AutomationApplyOutcome, StoreError> {
    let profile_id = profile_id.to_owned();
    let library_id = library_id.to_owned();
    let context = context.clone();
    let assets_root = assets_root.to_path_buf();
    writer.call(move |connection| {
        let result = with_immediate_transaction(connection, |transaction| {
            assert_identity(transaction, &profile_id, &library_id)?;
            let store_epoch = transaction
                .query_row(
                    "SELECT store_epoch FROM block_store_metadata WHERE id = 1",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .optional()?
                .ok_or_else(|| corrupt("Profile store epoch is unavailable"))?;
            if request.store_epoch.0 != store_epoch {
                return Err(StoreError::new(
                    StoreErrorCode::StaleStoreEpoch,
                    "Automation mutation targets a stale store epoch",
                    true,
                ));
            }
            validate_id("operation_id", &request.operation_id)?;
            let intent =
                super::agent_command::admit(transaction, &library_id, &context, &request.intent)?;
            let context =
                crate::infrastructure::actors::automation(transaction, &context, &request.intent)?;
            require_trusted_host(
                &context,
                intent,
                matches!(&request.intent, AutomationIntent::AgentCommand { .. }),
            )?;
            if matches!(
                intent,
                AutomationIntent::ArchiveOccurrence { .. }
                    | AutomationIntent::UnarchiveOccurrence { .. }
            ) && !matches!(context.actor, nodex_core_contracts::Actor::Member { .. })
            {
                return Err(StoreError::new(
                    StoreErrorCode::Unauthorized,
                    "Only a person can archive an Automation occurrence",
                    false,
                ));
            }
            // Current Turn authority is revalidated above; retries bind the semantic
            // command to its actor Project, not to a particular Turn episode.
            let fingerprint =
                if let AutomationIntent::AgentCommand { provenance, .. } = &request.intent {
                    serde_json::to_vec(&(
                        "agent_definition",
                        &profile_id,
                        &library_id,
                        &context.project_id,
                        &provenance.authority.root_thread_id,
                        request.contract_version,
                        &request.store_epoch,
                        intent,
                    ))
                } else if is_page_occurrence_intent(&request.intent) {
                    serde_json::to_vec(&(
                        &profile_id,
                        &library_id,
                        &context.project_id,
                        request.contract_version,
                        &request.store_epoch,
                        &request.intent,
                    ))
                } else {
                    serde_json::to_vec(&(
                        &context.profile_id,
                        &context.library_id,
                        &context.project_id,
                        &context.adapter,
                        request.contract_version,
                        &request.store_epoch,
                        &request.intent,
                    ))
                }
                .map_err(|_| internal("Automation mutation cannot be fingerprinted"))?;
            let request_hash = sha256(&fingerprint);
            crate::infrastructure::member_admission::admit_operation(
                transaction,
                &context,
                MODULE_NAME,
                &request.operation_id,
            )?;
            if let Some(stored) =
                read_module_receipt(transaction, MODULE_NAME, &request.operation_id)?
            {
                if stored.request_hash != request_hash {
                    return Err(StoreError::new(
                        StoreErrorCode::IdempotencyKeyReused,
                        "operation_id is already bound to another Automation intent",
                        false,
                    ));
                }
                let mut committed = serde_json::from_value::<
                    crate::ModuleWriterResult<AutomationCommitValue, AutomationReceipt>,
                >(stored.result)
                .map_err(|_| corrupt("Stored Automation receipt is invalid"))?;
                committed.receipt.mutation.duplicate = true;
                committed.value.problem_opened = None;
                if let Some(result) = committed.value.page_occurrence_mutation.as_mut() {
                    result.duplicate = true;
                }
                return Ok(AutomationApplyOutcome {
                    committed,
                    event: None,
                });
            }

            match intent {
                AutomationIntent::AgentCommand { .. } => {
                    Err(invalid("Nested Agent Automation commands are unavailable"))
                }
                AutomationIntent::CreateAutomation {
                    automation_id,
                    automation: definition,
                } => create_definition(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    automation_id,
                    definition,
                ),
                AutomationIntent::SetAutomationStatus {
                    automation_id,
                    expected_revision,
                    status,
                } => {
                    let current = read_definition(transaction, automation_id)?
                        .ok_or_else(|| not_found("Automation is unavailable"))?;
                    let input = AutomationInput {
                        initial_status: None,
                        import_origin: None,
                        import_runbook_markdown: None,
                        trigger: match current.trigger {
                            AutomationTrigger::Clock { rrule, .. } => {
                                AutomationTriggerInput::Clock {
                                    rrule,
                                    timezone: None,
                                }
                            }
                            AutomationTrigger::Event { filter } => {
                                AutomationTriggerInput::Event { filter }
                            }
                            AutomationTrigger::Script {
                                command,
                                interval_ms,
                                working_directory,
                                ..
                            } => AutomationTriggerInput::Script {
                                command,
                                interval_ms,
                                working_directory: Some(working_directory),
                            },
                        },
                        scope: None,
                        owner_member_id: None,
                        condition_text: Some(current.condition_text),
                        kind: current.kind,
                        project_id: current.project_id,
                        target_session_id: current.target_session_id,
                        notification_policy: None,
                        mode: None,
                        runbook_page_id: current.runbook_page_id,
                        maintained_page_id: current.maintained_page_id,
                        name: current.name,
                        prompt: Some(current.prompt),
                        model: current.model,
                        reasoning_effort: current.reasoning_effort,
                        service_tier: current.service_tier,
                        backend_binding: current.backend_binding,
                        cwds: Some(current.cwds),
                        execution_environment: Some(current.execution_environment),
                        local_environment_config_path: current.local_environment_config_path,
                    };
                    update_definition(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        automation_id,
                        *expected_revision,
                        *status,
                        &input,
                    )
                }
                AutomationIntent::UpdateAutomation {
                    automation_id,
                    expected_revision,
                    status,
                    automation: definition,
                } => update_definition(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    automation_id,
                    *expected_revision,
                    *status,
                    definition,
                ),
                AutomationIntent::DeleteAutomation {
                    automation_id,
                    expected_revision,
                } => delete_definition(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    automation_id,
                    *expected_revision,
                ),
                AutomationIntent::DispatchNow { automation_id } => dispatch_now(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    automation_id,
                ),
                AutomationIntent::RescheduleAutomation {
                    automation_id,
                    expected_revision,
                    not_before_ms,
                    retry_within_ms,
                } => reschedule_definition(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    automation_id,
                    *expected_revision,
                    *not_before_ms,
                    *retry_within_ms,
                ),
                AutomationIntent::ClaimDue {
                    work_token,
                    limit,
                    lease_duration_ms,
                } => {
                    validate_definition_work_token(transaction, work_token)?;
                    claim_due(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        *limit,
                        *lease_duration_ms,
                    )
                }
                AutomationIntent::RecordScriptCheck {
                    automation_id,
                    trigger_revision,
                    check,
                } => {
                    let (now_ms, committed_at) = core_now(transaction)?;
                    let recorded = super::script::record_check(
                        transaction,
                        &library_id,
                        automation_id,
                        *trigger_revision,
                        check,
                        now_ms,
                    )?;
                    let definitions = if recorded.changed {
                        vec![
                            read_definition(transaction, automation_id)?
                                .ok_or_else(|| corrupt("Checked Automation is unavailable"))?,
                        ]
                    } else {
                        Vec::new()
                    };
                    finish_mutation(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        MutationEffects {
                            dispatch_id: None,
                            problem_opened: recorded.problem_opened,
                            operation_kind: if recorded.changed {
                                "record_script_check"
                            } else {
                                "script_check_quiet"
                            },
                            automation_ids: vec![automation_id.clone()],
                            definitions,
                            claimed_leases: Vec::new(),
                            lease_ids: Vec::new(),
                            runs: Vec::new(),
                            deleted_run_ids: Vec::new(),
                            run_ids: Vec::new(),
                            chat_list_sessions: Vec::new(),
                            run_bulk: None,
                            reminder_leases: Vec::new(),
                            reminder_snoozes: Vec::new(),
                            reminder_lease_ids: Vec::new(),
                            snooze_ids: Vec::new(),
                            page_occurrence_mutation: None,
                            page_ids: Vec::new(),
                            document_ids: Vec::new(),
                            database_ids: Vec::new(),
                            committed_at,
                        },
                    )
                }
                AutomationIntent::CompleteLease { lease_id } => settle_lease(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    lease_id,
                    None,
                    None,
                ),
                AutomationIntent::FailLease {
                    lease_id,
                    retry_delay_ms,
                    failure,
                } => settle_lease(
                    transaction,
                    &library_id,
                    &context,
                    &store_epoch,
                    &request.operation_id,
                    &request_hash,
                    lease_id,
                    *retry_delay_ms,
                    Some(failure),
                ),
                intent @ (AutomationIntent::SnoozeReminder { .. }
                | AutomationIntent::ClaimDueReminders { .. }
                | AutomationIntent::CompleteReminderLease { .. }
                | AutomationIntent::FailReminderLease { .. }) => {
                    let effects = super::reminder::apply(
                        transaction,
                        &library_id,
                        &context,
                        &request.operation_id,
                        intent,
                    )?;
                    finish_mutation(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        MutationEffects {
                            dispatch_id: None,
                            problem_opened: None,
                            operation_kind: effects.operation_kind,
                            automation_ids: Vec::new(),
                            definitions: Vec::new(),
                            claimed_leases: Vec::new(),
                            lease_ids: Vec::new(),
                            runs: Vec::new(),
                            deleted_run_ids: Vec::new(),
                            run_ids: Vec::new(),
                            chat_list_sessions: Vec::new(),
                            run_bulk: None,
                            reminder_leases: effects.leases,
                            reminder_snoozes: effects.snoozes,
                            reminder_lease_ids: effects.lease_ids,
                            snooze_ids: effects.snooze_ids,
                            page_occurrence_mutation: None,
                            page_ids: Vec::new(),
                            document_ids: Vec::new(),
                            database_ids: Vec::new(),
                            committed_at: effects.committed_at,
                        },
                    )
                }
                intent @ (AutomationIntent::CompletePageOccurrence { .. }
                | AutomationIntent::SkipPageOccurrence { .. }
                | AutomationIntent::UpdatePageOccurrence { .. }) => {
                    let committed_at = sqlite_now(transaction)?;
                    let result = durable_mutation::run(
                        transaction,
                        OperationIdentity {
                            module: ModuleName::Automation,
                            module_name: MODULE_NAME,
                            operation_id: &request.operation_id,
                            intent_hash: &request_hash,
                            store_epoch: &store_epoch,
                            committed_at: &committed_at,
                            context: &context,
                        },
                        |scope| {
                            let effects = super::occurrence_mutation::apply(
                                super::occurrence_mutation::OccurrenceMutationInput {
                                    connection: transaction,
                                    commit_context: scope.evidence(),
                                    library_id: &library_id,
                                    context: &context,
                                    store_epoch: &store_epoch,
                                    operation_id: &request.operation_id,
                                    intent,
                                    assets_root: &assets_root,
                                    committed_at: &committed_at,
                                },
                            )?;
                            if !effects.result.success {
                                return seal_occurrence_rejection(
                                    scope,
                                    &request.operation_id,
                                    effects,
                                );
                            }
                            seal_mutation(
                                scope,
                                &library_id,
                                &context,
                                &request.operation_id,
                                MutationEffects {
                                    dispatch_id: None,
                                    problem_opened: None,
                                    operation_kind: effects.operation_kind,
                                    automation_ids: Vec::new(),
                                    definitions: Vec::new(),
                                    claimed_leases: Vec::new(),
                                    lease_ids: Vec::new(),
                                    runs: Vec::new(),
                                    deleted_run_ids: Vec::new(),
                                    run_ids: Vec::new(),
                                    chat_list_sessions: Vec::new(),
                                    run_bulk: None,
                                    reminder_leases: Vec::new(),
                                    reminder_snoozes: Vec::new(),
                                    reminder_lease_ids: Vec::new(),
                                    snooze_ids: Vec::new(),
                                    page_occurrence_mutation: Some(effects.result),
                                    page_ids: effects.page_ids,
                                    document_ids: effects.document_ids,
                                    database_ids: effects.database_ids,
                                    committed_at: effects.committed_at,
                                },
                            )
                        },
                    )?;
                    automation_commit_result(transaction, result)
                }
                intent @ (AutomationIntent::BeginRun { .. }
                | AutomationIntent::RecordHistoricalRun { .. }
                | AutomationIntent::BindRunSession { .. }
                | AutomationIntent::SetRunSessionTitle { .. }
                | AutomationIntent::SettleRun { .. }
                | AutomationIntent::SetRunReadState { .. }
                | AutomationIntent::MarkAllRunsRead
                | AutomationIntent::ArchiveOccurrence { .. }
                | AutomationIntent::UnarchiveOccurrence { .. }
                | AutomationIntent::DeleteRun { .. }
                | AutomationIntent::SettleInterruptedRuns) => {
                    let mut chat_list_sessions = match intent {
                        AutomationIntent::DeleteRun { run_id, .. } => {
                            super::run::read_run(transaction, run_id)?
                                .and_then(|run| run.session_id)
                                .into_iter()
                                .collect()
                        }
                        _ => Vec::new(),
                    };
                    let effects = super::run::apply(transaction, &context, intent)?;
                    if matches!(
                        effects.operation_kind,
                        "begin_run" | "bind_run_session" | "record_historical_run"
                    ) {
                        chat_list_sessions
                            .extend(effects.runs.iter().filter_map(|run| run.session_id.clone()));
                    }
                    finish_mutation(
                        transaction,
                        &library_id,
                        &context,
                        &store_epoch,
                        &request.operation_id,
                        &request_hash,
                        MutationEffects {
                            dispatch_id: None,
                            problem_opened: None,
                            operation_kind: effects.operation_kind,
                            automation_ids: effects.automation_ids,
                            definitions: Vec::new(),
                            claimed_leases: Vec::new(),
                            lease_ids: Vec::new(),
                            runs: effects.runs,
                            deleted_run_ids: effects.deleted_run_ids,
                            run_ids: effects.run_ids,
                            chat_list_sessions,
                            run_bulk: effects.bulk,
                            reminder_leases: Vec::new(),
                            reminder_snoozes: Vec::new(),
                            reminder_lease_ids: Vec::new(),
                            snooze_ids: Vec::new(),
                            page_occurrence_mutation: None,
                            page_ids: Vec::new(),
                            document_ids: Vec::new(),
                            database_ids: Vec::new(),
                            committed_at: effects.committed_at,
                        },
                    )
                }
            }
        });
        crate::database::finish_order_attempt(connection, result)
    })
}

#[allow(clippy::too_many_arguments)]
fn reschedule_definition(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    automation_id: &str,
    expected_revision: i64,
    not_before_ms: Option<i64>,
    retry_within_ms: Option<u64>,
) -> Result<AutomationApplyOutcome, StoreError> {
    validate_id("automation_id", automation_id)?;
    if not_before_ms.is_some_and(|value| value < 0) {
        return Err(invalid("Automation not-before time is invalid"));
    }
    if retry_within_ms.is_some_and(|delay| delay > MAX_RETRY_DELAY_MS) {
        return Err(invalid("Automation retry delay exceeds its bound"));
    }
    if not_before_ms.is_some() && retry_within_ms.is_some() {
        return Err(invalid("Automation reschedule policy is ambiguous"));
    }
    let definition = read_definition(connection, automation_id)?
        .ok_or_else(|| not_found("Automation is unavailable"))?;
    if !matches!(&definition.trigger, AutomationTrigger::Clock { .. }) {
        return Err(invalid("Only a clock trigger can be rescheduled"));
    }
    super::clock::require_owner_available(connection, &definition)?;
    if definition.status != AutomationStatus::Active {
        return Err(conflict("Only an active Automation can be rescheduled"));
    }
    if definition.automation_revision != expected_revision {
        return Err(conflict("Automation changed before rescheduling"));
    }
    let (now_ms, committed_at) = core_now(connection)?;
    let scheduled = scheduled_next_for_stored(connection, &definition, now_ms)?;
    let next_run_at_ms = if let Some(not_before_ms) = not_before_ms {
        Some(scheduled.map_or(not_before_ms, |next| next.max(not_before_ms)))
    } else if let Some(retry_within_ms) = retry_within_ms {
        let retry_at = now_ms
            .checked_add(
                i64::try_from(retry_within_ms)
                    .map_err(|_| invalid("Automation retry delay exceeds the timestamp range"))?,
            )
            .ok_or_else(|| invalid("Automation retry time exceeds the timestamp range"))?;
        Some(scheduled.map_or(retry_at, |next| next.min(retry_at)))
    } else {
        scheduled
    };
    let changed = connection.execute(
        "UPDATE automations SET next_run_at = ?1, updated_at = ?2, \
           automation_revision = automation_revision + 1 \
         WHERE automation_id = ?3 AND automation_revision = ?4 AND status != 'DELETED'",
        params![next_run_at_ms, now_ms, automation_id, expected_revision],
    )?;
    if changed != 1 {
        return Err(conflict("Automation changed before rescheduling"));
    }
    let stored = read_definition(connection, automation_id)?
        .ok_or_else(|| corrupt("Rescheduled Automation is unavailable"))?;
    finish_mutation(
        connection,
        library_id,
        context,
        store_epoch,
        operation_id,
        request_hash,
        MutationEffects {
            dispatch_id: None,
            problem_opened: None,
            operation_kind: "reschedule_definition",
            automation_ids: vec![automation_id.to_owned()],
            definitions: vec![stored],
            claimed_leases: Vec::new(),
            lease_ids: Vec::new(),
            runs: Vec::new(),
            deleted_run_ids: Vec::new(),
            run_ids: Vec::new(),
            chat_list_sessions: Vec::new(),
            run_bulk: None,
            reminder_leases: Vec::new(),
            reminder_snoozes: Vec::new(),
            reminder_lease_ids: Vec::new(),
            snooze_ids: Vec::new(),
            page_occurrence_mutation: None,
            page_ids: Vec::new(),
            document_ids: Vec::new(),
            database_ids: Vec::new(),
            committed_at,
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn dispatch_now(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    automation_id: &str,
) -> Result<AutomationApplyOutcome, StoreError> {
    validate_id("automation_id", automation_id)?;
    let definition = read_definition(connection, automation_id)?
        .ok_or_else(|| not_found("Automation is unavailable"))?;
    if definition.status == AutomationStatus::Deleted {
        return Err(not_found("Automation is unavailable"));
    }
    let AutomationTrigger::Clock { next_run_at_ms, .. } = &definition.trigger else {
        return Err(invalid(
            "An event or script Automation starts only from its own Triggers",
        ));
    };
    let held = definition.held_decision.is_some();
    let (now_ms, committed_at) = core_now(connection)?;
    let dispatch = definition
        .held_decision
        .as_ref()
        .map(|d| d.dispatch_id.clone())
        .unwrap_or_else(|| {
            format!(
                "automation-manual:{}",
                sha256(format!("{operation_id}:{automation_id}").as_bytes())
            )
        });
    if !held {
        super::clock::record_manual(connection, &context.actor, &definition, &dispatch, now_ms)?;
        let next = if definition.status == AutomationStatus::Active {
            scheduled_next_for_stored(connection, &definition, now_ms)?
        } else {
            *next_run_at_ms
        };
        connection.execute(
            "UPDATE automations SET next_run_at=?2,last_run_at=?3,updated_at=?3 WHERE automation_id=?1",
            params![automation_id, next, now_ms],
        )?;
    }
    let stored = read_definition(connection, automation_id)?
        .ok_or_else(|| corrupt("Dispatched Automation is unavailable"))?;
    finish_mutation(
        connection,
        library_id,
        context,
        store_epoch,
        operation_id,
        request_hash,
        MutationEffects {
            dispatch_id: Some(dispatch),
            problem_opened: None,
            operation_kind: if held {
                "dispatch_held_automation"
            } else {
                "dispatch_now"
            },
            automation_ids: vec![automation_id.to_owned()],
            definitions: vec![stored],
            claimed_leases: Vec::new(),
            lease_ids: Vec::new(),
            runs: Vec::new(),
            deleted_run_ids: Vec::new(),
            run_ids: Vec::new(),
            chat_list_sessions: Vec::new(),
            run_bulk: None,
            reminder_leases: Vec::new(),
            reminder_snoozes: Vec::new(),
            reminder_lease_ids: Vec::new(),
            snooze_ids: Vec::new(),
            page_occurrence_mutation: None,
            page_ids: Vec::new(),
            document_ids: Vec::new(),
            database_ids: Vec::new(),
            committed_at,
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn create_definition(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    automation_id: &str,
    input: &AutomationInput,
) -> Result<AutomationApplyOutcome, StoreError> {
    validate_id("automation_id", automation_id)?;
    let origin = input
        .import_origin
        .as_ref()
        .map(|origin| {
            validate_id("source_automation_id", &origin.source_automation_id)?;
            Ok::<_, StoreError>((
                super::read::import_agent_literal(origin.agent),
                normalize_absolute_path(&origin.source_home, "import source home")?,
                origin.source_automation_id.as_str(),
            ))
        })
        .transpose()?;
    let placement_project = if origin.is_some() {
        automation_scope(connection, library_id, input, None)?
    } else {
        None
    };
    let placement_key = placement_project.as_deref().unwrap_or_default();
    let existing = match &origin {
        Some((agent, home, source_id)) => connection
            .query_row(
                "SELECT automation_id FROM automation_import_origins
             WHERE agent=?1 AND source_home=?2 AND source_automation_id=?3 AND placement_project_id=?4",
                params![agent, home, source_id, placement_key],
                |row| row.get::<_, String>(0),
            )
            .optional()?,
        None => None,
    };
    let (now_ms, committed_at) = core_now(connection)?;
    let (stored_id, operation_kind) = if let Some(existing) = existing {
        (existing, "import_definition_unchanged")
    } else {
        let mut definition = input.clone();
        if let Some(markdown) = input.import_runbook_markdown.as_deref() {
            if !matches!(origin, Some(("codex", _, _)))
                || !matches!(
                    context.adapter,
                    AdapterKind::ElectronHost | AdapterKind::Test
                )
                || context.agent_attribution.is_some()
                || input.runbook_page_id.is_some()
            {
                return Err(invalid(
                    "Only a Codex import can create a runbook from source notes",
                ));
            }
            let project_id = placement_project
                .clone()
                .ok_or_else(|| invalid("An imported runbook requires a Project"))?;
            let new_id = || {
                crate::domain::identity::random_uuid_v7()
                    .map_err(|_| internal("Runbook identity unavailable"))
            };
            let page_id = new_id()?;
            let document_id = new_id()?;
            // Page and Automation events keep distinct LocalCommit identities in this transaction.
            let page_operation = mint_operation_id("automation-import-runbook")?;
            crate::workspace::page_create::create_page_for(
                connection,
                context,
                library_id,
                store_epoch,
                &page_operation,
                request_hash,
                &nodex_core_contracts::workspace::ProjectWorkspacePageCreationTarget::Project {
                    project_id,
                },
                &page_id,
                &document_id,
                input.name.trim(),
                markdown,
            )?;
            definition.runbook_page_id = Some(page_id);
        }
        insert_definition(
            connection,
            library_id,
            context,
            automation_id,
            &definition,
            now_ms,
        )?;
        if let Some((agent, home, source_id)) = origin {
            connection.execute(
                "INSERT INTO automation_import_origins(automation_id, agent, source_home, source_automation_id, placement_project_id)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![automation_id, agent, home, source_id, placement_key],
            )?;
        }
        (automation_id.to_owned(), "create_definition")
    };
    let stored = read_definition(connection, &stored_id)?
        .ok_or_else(|| corrupt("Created Automation is unavailable"))?;
    finish_mutation(
        connection,
        library_id,
        context,
        store_epoch,
        operation_id,
        request_hash,
        MutationEffects {
            dispatch_id: None,
            problem_opened: None,
            operation_kind,
            automation_ids: vec![stored_id],
            definitions: vec![stored],
            claimed_leases: Vec::new(),
            lease_ids: Vec::new(),
            runs: Vec::new(),
            deleted_run_ids: Vec::new(),
            run_ids: Vec::new(),
            chat_list_sessions: Vec::new(),
            run_bulk: None,
            reminder_leases: Vec::new(),
            reminder_snoozes: Vec::new(),
            reminder_lease_ids: Vec::new(),
            snooze_ids: Vec::new(),
            page_occurrence_mutation: None,
            page_ids: Vec::new(),
            document_ids: Vec::new(),
            database_ids: Vec::new(),
            committed_at,
        },
    )
}

fn insert_definition(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    automation_id: &str,
    input: &AutomationInput,
    now_ms: i64,
) -> Result<(), StoreError> {
    if read_definition(connection, automation_id)?.is_some() {
        return Err(conflict("Automation id already exists"));
    }
    require_active_definition_capacity(connection)?;
    let status = match input
        .initial_status
        .unwrap_or(AutomationInitialStatus::Active)
    {
        AutomationInitialStatus::Active => AutomationStatus::Active,
        AutomationInitialStatus::Paused => AutomationStatus::Paused,
    };
    let definition = normalize_definition(connection, library_id, input, None)?;
    let mode = input
        .mode
        .unwrap_or(super::agent_command::omitted_mode(matches!(
            context.actor,
            nodex_core_contracts::Actor::Agent { .. }
        )));
    let trigger = prepare_trigger(connection, automation_id, input, None, status, now_ms)?;
    let owner = super::agent_command::input_owner(
        connection,
        library_id,
        context,
        input.owner_member_id.as_deref(),
        None,
    )?;
    let scope_project = automation_scope(connection, library_id, input, None)?;
    let cwds_json = serde_json::to_string(&definition.cwds)
        .map_err(|_| internal("Automation cwd JSON cannot be encoded"))?;
    validate_binding(&definition.backend_binding)
        .map_err(|_| internal("Normalized Agent backend binding is invalid"))?;
    connection.execute(
        "INSERT INTO automations(\
           automation_id, kind, status, target_session_id, name, prompt, rrule, model, \
           reasoning_effort, service_tier, cwds_json, agent_backend_driver, \
           agent_backend_instance_id, \
           execution_environment, local_environment_config_path, next_run_at, last_run_at, \
           created_at, updated_at, automation_revision, notification_policy, project_id, mode, runbook_page_id, owner_member_id, condition_text, timezone, jitter_salt, scope_project_id, trigger_kind, event_filter_json, \
           script_command, script_interval_ms, script_working_directory, maintained_page_id\
         ) VALUES (?1, ?2, ?28, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, \
           ?13, ?14, ?15, NULL, ?16, ?16, 1, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?29, ?30, ?31, ?32)",
        params![
            automation_id,
            kind_string(definition.kind),
            definition.target_session_id,
            definition.name,
            definition.prompt,
            trigger.rrule,
            definition.model,
            definition.reasoning_effort,
            definition.service_tier,
            cwds_json,
            definition.backend_binding.driver,
            definition.backend_binding.instance_id,
            environment_string(definition.execution_environment),
            definition.local_environment_config_path,
            trigger.next_run_at,
            now_ms,
            definition.notification_policy.as_str(),
            definition.project_id,
            mode_literal(mode),
            input.runbook_page_id,
            owner,
            trigger.condition_text,
            trigger.timezone,
            trigger.jitter_salt,
            scope_project,
            trigger.kind,
            trigger.event_filter_json,
            status_string(status),
            trigger.script.as_ref().map(|script| script.command.as_str()),
            trigger.script.as_ref().map(|script| script.interval_ms),
            trigger
                .script
                .as_ref()
                .map(|script| script.working_directory.as_str()),
            input.maintained_page_id,
        ],
    )?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn update_definition(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    automation_id: &str,
    expected_revision: i64,
    status: AutomationStatus,
    input: &AutomationInput,
) -> Result<AutomationApplyOutcome, StoreError> {
    validate_id("automation_id", automation_id)?;
    if input.initial_status.is_some()
        || input.import_origin.is_some()
        || input.import_runbook_markdown.is_some()
    {
        return Err(invalid(
            "Initial status and import origin can only be supplied at create",
        ));
    }
    if expected_revision < 1 {
        return Err(invalid("expected_revision must be positive"));
    }
    if status == AutomationStatus::Deleted {
        return Err(invalid("DeleteDefinition owns the DELETED transition"));
    }
    let current = read_definition(connection, automation_id)?
        .ok_or_else(|| not_found("Automation is unavailable"))?;
    if current.automation_revision != expected_revision {
        return Err(StoreError::new(
            StoreErrorCode::RevisionConflict,
            "Automation definition revision changed",
            true,
        ));
    }
    if current.status == AutomationStatus::Deleted {
        require_active_definition_capacity(connection)?;
    }
    let definition = normalize_definition(connection, library_id, input, Some(&current))?;
    let (now_ms, committed_at) = core_now(connection)?;
    let trigger = prepare_trigger(
        connection,
        automation_id,
        input,
        Some(&current),
        status,
        now_ms,
    )?;
    let owner = super::agent_command::input_owner(
        connection,
        library_id,
        context,
        input.owner_member_id.as_deref(),
        Some(&current),
    )?;
    let scope_project = automation_scope(connection, library_id, input, Some(&current))?;
    let cwds_json = serde_json::to_string(&definition.cwds)
        .map_err(|_| internal("Automation cwd JSON cannot be encoded"))?;
    validate_binding(&definition.backend_binding)
        .map_err(|_| internal("Normalized Agent backend binding is invalid"))?;
    let changed = connection.execute(
        "UPDATE automations SET \
           kind = ?1, status = ?2, target_session_id = ?3, name = ?4, prompt = ?5, rrule = ?6, \
           model = ?7, reasoning_effort = ?8, service_tier = ?9, cwds_json = ?10, \
           agent_backend_driver = ?11, \
           agent_backend_instance_id = ?12, execution_environment = ?13, \
           local_environment_config_path = ?14, next_run_at = ?15, updated_at = ?16, \
           automation_revision = automation_revision + 1, notification_policy = ?19, project_id = ?20, mode = ?21, runbook_page_id = ?22, owner_member_id=?23, condition_text=?24, timezone=?25, schedule_revision=schedule_revision+?26, scope_project_id=?27, \
           jitter_salt=?28, trigger_kind=?29, event_filter_json=?30, \
           script_command=?31, script_interval_ms=?32, script_working_directory=?33, maintained_page_id=?34 \
         WHERE automation_id = ?17 AND automation_revision = ?18",
        params![
            kind_string(definition.kind),
            status_string(status),
            definition.target_session_id,
            definition.name,
            definition.prompt,
            trigger.rrule,
            definition.model,
            definition.reasoning_effort,
            definition.service_tier,
            cwds_json,
            definition.backend_binding.driver,
            definition.backend_binding.instance_id,
            environment_string(definition.execution_environment),
            definition.local_environment_config_path,
            trigger.next_run_at,
            now_ms,
            automation_id,
            expected_revision,
            definition.notification_policy.as_str(),
            definition.project_id,
            mode_literal(input.mode.unwrap_or(current.mode)),
            input.runbook_page_id,
            owner,
            trigger.condition_text,
            trigger.timezone,
            trigger.schedule_changed,
            scope_project,
            trigger.jitter_salt,
            trigger.kind,
            trigger.event_filter_json,
            trigger.script.as_ref().map(|script| script.command.as_str()),
            trigger.script.as_ref().map(|script| script.interval_ms),
            trigger
                .script
                .as_ref()
                .map(|script| script.working_directory.as_str()),
            input.maintained_page_id,
        ],
    )?;
    if changed != 1 {
        return Err(conflict("Automation definition changed concurrently"));
    }
    let lease_ids = if status == AutomationStatus::Paused {
        super::script::withdraw_unstarted(connection, automation_id, now_ms)?;
        cancel_claimed_leases(connection, automation_id, now_ms, "definition_paused")?
    } else if trigger.kind != "clock" && matches!(current.trigger, AutomationTrigger::Clock { .. })
    {
        // An unprocessed clock occurrence cannot become an event assessment or a script record.
        cancel_clock_holds(connection, automation_id, now_ms)?
    } else {
        Vec::new()
    };
    let stored = read_definition(connection, automation_id)?
        .ok_or_else(|| corrupt("Updated Automation is unavailable"))?;
    // Clock and script Cron chats belong to their Automation; event work surfaces through Pages.
    let owns_chats = |automation: &Automation| {
        automation.kind == AutomationExecutionKind::Cron
            && !matches!(automation.trigger, AutomationTrigger::Event { .. })
    };
    let chat_list_sessions = if owns_chats(&current) != owns_chats(&stored) {
        super::run::bound_sessions(connection, automation_id)?
    } else {
        Vec::new()
    };
    finish_mutation(
        connection,
        library_id,
        context,
        store_epoch,
        operation_id,
        request_hash,
        MutationEffects {
            dispatch_id: None,
            problem_opened: None,
            operation_kind: "update_definition",
            automation_ids: vec![automation_id.to_owned()],
            definitions: vec![stored],
            claimed_leases: Vec::new(),
            lease_ids,
            runs: Vec::new(),
            deleted_run_ids: Vec::new(),
            run_ids: Vec::new(),
            chat_list_sessions,
            run_bulk: None,
            reminder_leases: Vec::new(),
            reminder_snoozes: Vec::new(),
            reminder_lease_ids: Vec::new(),
            snooze_ids: Vec::new(),
            page_occurrence_mutation: None,
            page_ids: Vec::new(),
            document_ids: Vec::new(),
            database_ids: Vec::new(),
            committed_at,
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn delete_definition(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    automation_id: &str,
    expected_revision: i64,
) -> Result<AutomationApplyOutcome, StoreError> {
    validate_id("automation_id", automation_id)?;
    if expected_revision < 1 {
        return Err(invalid("expected_revision must be positive"));
    }
    let current = read_definition(connection, automation_id)?
        .ok_or_else(|| not_found("Automation is unavailable"))?;
    if current.automation_revision != expected_revision {
        return Err(StoreError::new(
            StoreErrorCode::RevisionConflict,
            "Automation definition revision changed",
            true,
        ));
    }
    let (now_ms, committed_at) = core_now(connection)?;
    connection.execute(
        "UPDATE automations SET status = 'DELETED', next_run_at = NULL, \
           updated_at = ?1, automation_revision = automation_revision + 1 \
         WHERE automation_id = ?2 AND automation_revision = ?3",
        params![now_ms, automation_id, expected_revision],
    )?;
    super::firing::withdraw_definition(connection, automation_id, now_ms)?;
    let lease_ids = cancel_claimed_leases(connection, automation_id, now_ms, "definition_deleted")?;
    let chat_list_sessions = super::run::bound_sessions(connection, automation_id)?;
    let deleted_run_ids = super::run::delete_for_automation(connection, automation_id)?;
    let stored = read_definition(connection, automation_id)?
        .ok_or_else(|| corrupt("Deleted Automation is unavailable"))?;
    finish_mutation(
        connection,
        library_id,
        context,
        store_epoch,
        operation_id,
        request_hash,
        MutationEffects {
            dispatch_id: None,
            problem_opened: None,
            operation_kind: "delete_definition",
            automation_ids: vec![automation_id.to_owned()],
            definitions: vec![stored],
            claimed_leases: Vec::new(),
            lease_ids,
            runs: Vec::new(),
            run_ids: deleted_run_ids.clone(),
            chat_list_sessions,
            deleted_run_ids,
            run_bulk: None,
            reminder_leases: Vec::new(),
            reminder_snoozes: Vec::new(),
            reminder_lease_ids: Vec::new(),
            snooze_ids: Vec::new(),
            page_occurrence_mutation: None,
            page_ids: Vec::new(),
            document_ids: Vec::new(),
            database_ids: Vec::new(),
            committed_at,
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn claim_due(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    limit: u32,
    lease_duration_ms: u64,
) -> Result<AutomationApplyOutcome, StoreError> {
    if !(1..=MAX_CLAIM_LIMIT).contains(&limit) {
        return Err(invalid("Automation claim limit is invalid"));
    }
    if !(MIN_LEASE_DURATION_MS..=MAX_LEASE_DURATION_MS).contains(&lease_duration_ms) {
        return Err(invalid("Automation lease duration is invalid"));
    }
    let (now_ms, committed_at) = core_now(connection)?;
    let expires_at_ms = now_ms
        .checked_add(
            i64::try_from(lease_duration_ms)
                .map_err(|_| invalid("Automation lease duration exceeds the timestamp range"))?,
        )
        .ok_or_else(|| invalid("Automation lease expiry exceeds the timestamp range"))?;
    let due = {
        let mut statement = connection.prepare(
            "SELECT automation_id, next_run_at, automation_revision FROM automations definition \
             WHERE trigger_kind = 'clock' AND status = 'ACTIVE' AND next_run_at IS NOT NULL AND next_run_at <= ?1 \
               AND NOT EXISTS (SELECT 1 FROM automation_execution_leases lease WHERE lease.automation_id=definition.automation_id \
                 AND lease.scheduled_for_ms=definition.next_run_at AND lease.status='claimed' AND lease.expires_at_ms>?1 \
                 AND NOT EXISTS (SELECT 1 FROM automation_decisions firing WHERE firing.dispatch_id=lease.dispatch_id AND (firing.page_id IS NOT NULL OR firing.admitted_at_ms IS NOT NULL))) \
             ORDER BY next_run_at, automation_id LIMIT ?2",
        )?;
        statement
            .query_map(params![now_ms, limit], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    let mut leases = Vec::new();
    let mut recorded_automation_ids = Vec::new();
    let mut affected_lease_ids = Vec::new();
    for (automation_id, scheduled_for_ms, automation_revision) in due {
        let expired_ids = {
            let mut statement = connection.prepare(
                "SELECT lease_id FROM automation_execution_leases \
                 WHERE automation_id = ?1 AND scheduled_for_ms = ?2 AND status = 'claimed' AND NOT EXISTS (SELECT 1 FROM automation_decisions firing WHERE firing.dispatch_id=automation_execution_leases.dispatch_id AND (firing.page_id IS NOT NULL OR firing.admitted_at_ms IS NOT NULL)) \
                   AND expires_at_ms <= ?3 ORDER BY lease_id",
            )?;
            statement
                .query_map(params![automation_id, scheduled_for_ms, now_ms], |row| {
                    row.get::<_, String>(0)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        connection.execute(
            "UPDATE automation_execution_leases SET status = 'failed', settled_at_ms = ?1, \
               retry_at_ms = ?1, reason_code = 'lease_expired' \
             WHERE automation_id = ?2 AND scheduled_for_ms = ?3 AND status = 'claimed' \
               AND expires_at_ms <= ?1 AND NOT EXISTS (SELECT 1 FROM automation_decisions firing WHERE firing.dispatch_id=automation_execution_leases.dispatch_id AND (firing.page_id IS NOT NULL OR firing.admitted_at_ms IS NOT NULL))",
            params![now_ms, automation_id, scheduled_for_ms],
        )?;
        affected_lease_ids.extend(expired_ids);
        let active = connection
            .query_row(
                "SELECT 1 FROM automation_execution_leases \
                 WHERE automation_id = ?1 AND scheduled_for_ms = ?2 AND status = 'claimed' AND NOT EXISTS (SELECT 1 FROM automation_decisions firing WHERE firing.dispatch_id=automation_execution_leases.dispatch_id AND (firing.page_id IS NOT NULL OR firing.admitted_at_ms IS NOT NULL))",
                params![automation_id, scheduled_for_ms],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
        if active {
            continue;
        }
        let prior_dispatch = connection.query_row(
            "SELECT dispatch_id FROM ( \
               SELECT * FROM (SELECT dispatch_id, claimed_at_ms, attempt FROM automation_execution_leases \
                 WHERE automation_id = ?1 AND automation_revision = ?2 AND status = 'failed' AND retry_at_ms = ?3 AND NOT EXISTS (SELECT 1 FROM automation_decisions firing WHERE firing.dispatch_id=automation_execution_leases.dispatch_id AND (firing.page_id IS NOT NULL OR firing.admitted_at_ms IS NOT NULL)) \
                 ORDER BY claimed_at_ms DESC, attempt DESC LIMIT 1) \
               UNION ALL \
               SELECT * FROM (SELECT dispatch_id, claimed_at_ms, attempt FROM automation_execution_leases \
                 WHERE automation_id = ?1 AND automation_revision = ?2 AND status = 'failed' \
                   AND scheduled_for_ms = ?3 AND reason_code = 'lease_expired' AND NOT EXISTS (SELECT 1 FROM automation_decisions firing WHERE firing.dispatch_id=automation_execution_leases.dispatch_id AND (firing.page_id IS NOT NULL OR firing.admitted_at_ms IS NOT NULL)) AND retry_at_ms IS NOT NULL \
                 ORDER BY claimed_at_ms DESC, attempt DESC LIMIT 1) \
             ) ORDER BY claimed_at_ms DESC, attempt DESC LIMIT 1",
            params![automation_id, automation_revision, scheduled_for_ms], |row| row.get::<_, String>(0),
        ).optional()?;
        let dispatch_id = prior_dispatch.unwrap_or_else(|| {
            format!(
                "automation-dispatch:{}",
                sha256(
                    format!(
                        "{operation_id}:{automation_id}:{automation_revision}:{scheduled_for_ms}"
                    )
                    .as_bytes(),
                )
            )
        });
        let automation = read_definition(connection, &automation_id)?
            .ok_or_else(|| corrupt("Due Automation is unavailable"))?;
        if super::clock::require_owner_available(connection, &automation).is_err() {
            super::clock::record_unavailable_owner(
                connection,
                &automation,
                &dispatch_id,
                scheduled_for_ms,
                now_ms,
            )?;
            let next = scheduled_next_for_stored(connection, &automation, now_ms)?;
            connection.execute(
                "UPDATE automations SET next_run_at=?2,updated_at=?3 WHERE automation_id=?1",
                params![automation_id, next, now_ms],
            )?;
            recorded_automation_ids.push(automation_id.clone());
            continue;
        }
        super::clock::record_occurrence(
            connection,
            &automation,
            &dispatch_id,
            scheduled_for_ms,
            now_ms,
        )?;
        recorded_automation_ids.push(automation_id.clone());
        if automation.mode == AutomationMode::DryRun {
            let next = scheduled_next_for_stored(connection, &automation, now_ms)?;
            connection.execute(
                "UPDATE automations SET next_run_at=?2,last_run_at=?3,updated_at=?3 WHERE automation_id=?1",
                params![automation_id, next, now_ms],
            )?;
            continue;
        }
        let attempt: i64 = connection.query_row(
            "SELECT COALESCE(max(attempt), 0) + 1 FROM automation_execution_leases \
             WHERE dispatch_id = ?1",
            [&dispatch_id],
            |row| row.get(0),
        )?;
        let attempt_u32 = u32::try_from(attempt)
            .map_err(|_| corrupt("Automation lease attempt exceeds its bound"))?;
        let lease_id = lease_id(operation_id, &automation_id, scheduled_for_ms, attempt_u32);
        connection.execute(
            "INSERT INTO automation_execution_leases(\
               lease_id, automation_id, scheduled_for_ms, attempt, status, claimed_at_ms, \
               expires_at_ms, settled_at_ms, retry_at_ms, reason_code, dispatch_id, automation_revision, purpose\
             ) VALUES (?1, ?2, ?3, ?4, 'claimed', ?5, ?6, NULL, NULL, NULL, ?7, ?8, (SELECT CASE mode WHEN 'ask_first' THEN 'hold' ELSE 'run' END FROM automations WHERE automation_id=?2))",
            params![
                lease_id,
                automation_id,
                scheduled_for_ms,
                attempt,
                now_ms,
                expires_at_ms,
                dispatch_id,
                automation_revision,
            ],
        )?;
        leases.push(
            read_lease(connection, &lease_id)?
                .ok_or_else(|| corrupt("Claimed Automation lease is unavailable"))?,
        );
        affected_lease_ids.push(lease_id);
    }
    let remaining = limit.saturating_sub(leases.len() as u32);
    let (admitted, expired) =
        super::firing::claim_admitted(connection, operation_id, now_ms, expires_at_ms, remaining)?;
    affected_lease_ids.extend(expired);
    affected_lease_ids.extend(admitted.iter().map(|lease| lease.lease_id.clone()));
    leases.extend(admitted);
    let mut automation_ids = leases
        .iter()
        .map(|lease| lease.automation_id.clone())
        .collect::<Vec<_>>();
    automation_ids.extend(recorded_automation_ids);
    automation_ids.sort();
    automation_ids.dedup();
    let definitions = automation_ids
        .iter()
        .map(|id| {
            read_definition(connection, id)?
                .ok_or_else(|| corrupt("Claimed Automation definition is unavailable"))
        })
        .collect::<Result<Vec<_>, _>>()?;
    affected_lease_ids.sort();
    affected_lease_ids.dedup();
    finish_mutation(
        connection,
        library_id,
        context,
        store_epoch,
        operation_id,
        request_hash,
        MutationEffects {
            dispatch_id: None,
            problem_opened: None,
            operation_kind: "claim_due",
            automation_ids,
            definitions,
            claimed_leases: leases,
            lease_ids: affected_lease_ids,
            runs: Vec::new(),
            deleted_run_ids: Vec::new(),
            run_ids: Vec::new(),
            chat_list_sessions: Vec::new(),
            run_bulk: None,
            reminder_leases: Vec::new(),
            reminder_snoozes: Vec::new(),
            reminder_lease_ids: Vec::new(),
            snooze_ids: Vec::new(),
            page_occurrence_mutation: None,
            page_ids: Vec::new(),
            document_ids: Vec::new(),
            database_ids: Vec::new(),
            committed_at,
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn settle_lease(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    lease_id: &str,
    retry_delay_ms: Option<u64>,
    failure: Option<&nodex_core_contracts::automation::AutomationFailure>,
) -> Result<AutomationApplyOutcome, StoreError> {
    validate_id("lease_id", lease_id)?;
    let failure = failure.map(super::failure::normalize).transpose()?;
    let failure_json = failure
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|_| invalid("Invalid Automation failure"))?;
    let reason_code = failure
        .as_ref()
        .map(|f| serde_json::to_value(f.code))
        .transpose()
        .map_err(|_| invalid("Invalid Automation failure code"))?;
    let reason_code = reason_code.as_ref().and_then(serde_json::Value::as_str);
    if retry_delay_ms.is_some_and(|delay| delay > MAX_RETRY_DELAY_MS) {
        return Err(invalid("Automation retry delay exceeds its bound"));
    }
    let (now_ms, committed_at) = core_now(connection)?;
    let lease = read_lease(connection, lease_id)?
        .ok_or_else(|| not_found("Automation lease is unavailable"))?;
    if lease.status != AutomationLeaseStatus::Claimed {
        return Err(conflict("Automation lease is already settled"));
    }
    if lease.expires_at_ms <= now_ms {
        return Err(conflict("Automation lease expired before settlement"));
    }
    let definition = read_definition(connection, &lease.automation_id)?
        .ok_or_else(|| corrupt("Automation lease definition is unavailable"))?;
    let failed = reason_code.is_some();
    if !failed && lease.purpose == nodex_core_contracts::automation::AutomationLeasePurpose::Hold {
        return Err(conflict(
            "Hold this firing in the Inbox before completing its lease",
        ));
    }
    let retry_at_ms =
        retry_delay_ms
            .map(|delay| {
                now_ms
                    .checked_add(i64::try_from(delay).map_err(|_| {
                        invalid("Automation retry delay exceeds the timestamp range")
                    })?)
                    .ok_or_else(|| invalid("Automation retry time exceeds the timestamp range"))
            })
            .transpose()?;
    connection.execute(
        "UPDATE automation_execution_leases SET status = ?1, settled_at_ms = ?2, retry_at_ms = ?3, \
           reason_code = ?4 WHERE lease_id = ?5 AND status = 'claimed'",
        params![
            if failed { "failed" } else { "completed" },
            now_ms,
            retry_at_ms,
            reason_code,
            lease_id,
        ],
    )?;
    // A script record waiting for its Inbox message keeps its own decision; the clock is untouched.
    let script_hold = lease.purpose
        == nodex_core_contracts::automation::AutomationLeasePurpose::Hold
        && super::script::is_script_decision(connection, &lease.dispatch_id)?;
    if script_hold {
        super::script::settle_hold(
            connection,
            &lease.dispatch_id,
            retry_at_ms,
            failure_json.as_deref(),
            now_ms,
        )?;
    } else if lease.purpose == nodex_core_contracts::automation::AutomationLeasePurpose::Run
        && super::firing::exists(connection, &lease.dispatch_id)?
    {
        super::firing::settle(
            connection,
            context,
            operation_id,
            &lease.dispatch_id,
            failed,
            retry_at_ms,
            failure.as_ref(),
            now_ms,
            &committed_at,
        )?;
    } else {
        // The next occurrence is measured from when this run started. One that came due
        // while it ran starts next instead of being skipped.
        let measured_from_ms = if failed { now_ms } else { lease.claimed_at_ms };
        let next_scheduled = if definition.status == AutomationStatus::Active {
            scheduled_next_for_stored(connection, &definition, measured_from_ms)?
                .map(|next| next.max(now_ms))
        } else {
            None
        };
        let next_run = if matches!(definition.trigger, AutomationTrigger::Event { .. }) {
            None
        } else if failed {
            match (retry_at_ms, next_scheduled) {
                (Some(retry), Some(scheduled)) => Some(retry.min(scheduled)),
                (Some(retry), None) => Some(retry),
                (None, scheduled) => scheduled,
            }
        } else {
            next_scheduled
        };
        // A clock lease settled after the trigger became a script never moves the script's checks.
        connection.execute(
            "UPDATE automations SET next_run_at = ?1, \
           last_run_at = CASE WHEN ?2 THEN last_run_at ELSE ?3 END, updated_at = ?3 \
         WHERE automation_id = ?4 AND trigger_kind <> 'script'",
            params![next_run, failed, now_ms, lease.automation_id],
        )?;
    }
    if !script_hold {
        if lease.purpose == nodex_core_contracts::automation::AutomationLeasePurpose::Hold {
            super::clock::record_failed_hold(connection, &definition, &lease, now_ms)?;
        }
        connection.execute("UPDATE automation_decisions SET status=?2,updated_at_ms=?3,failure_json=?4 WHERE dispatch_id=?1 AND page_id IS NULL AND admitted_at_ms IS NULL",params![lease.dispatch_id,if failed {"failed"} else {"completed"},now_ms,failure_json])?;
    }
    let problem_opened = if retry_at_ms.is_none() {
        crate::workspace::settle_automation_problem(
            connection,
            library_id,
            &lease.dispatch_id,
            failure.as_ref(),
        )?
        .map(|notification| notification.opened)
    } else {
        None
    };
    let stored = read_definition(connection, &lease.automation_id)?
        .ok_or_else(|| corrupt("Settled Automation definition is unavailable"))?;
    finish_mutation(
        connection,
        library_id,
        context,
        store_epoch,
        operation_id,
        request_hash,
        MutationEffects {
            dispatch_id: None,
            problem_opened,
            operation_kind: if failed {
                "fail_lease"
            } else {
                "complete_lease"
            },
            automation_ids: vec![lease.automation_id],
            definitions: vec![stored],
            claimed_leases: Vec::new(),
            lease_ids: vec![lease_id.to_owned()],
            runs: Vec::new(),
            deleted_run_ids: Vec::new(),
            run_ids: Vec::new(),
            chat_list_sessions: Vec::new(),
            run_bulk: None,
            reminder_leases: Vec::new(),
            reminder_snoozes: Vec::new(),
            reminder_lease_ids: Vec::new(),
            snooze_ids: Vec::new(),
            page_occurrence_mutation: None,
            page_ids: Vec::new(),
            document_ids: Vec::new(),
            database_ids: Vec::new(),
            committed_at,
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn finish_mutation(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    effects: MutationEffects,
) -> Result<AutomationApplyOutcome, StoreError> {
    let committed_at = effects.committed_at.clone();
    let result = durable_mutation::run(
        connection,
        OperationIdentity {
            module: ModuleName::Automation,
            module_name: MODULE_NAME,
            operation_id,
            intent_hash: request_hash,
            store_epoch,
            committed_at: &committed_at,
            context,
        },
        |scope| seal_mutation(scope, library_id, context, operation_id, effects),
    )?;
    automation_commit_result(connection, result)
}

fn automation_commit_result(
    connection: &Connection,
    result: CommitResult<crate::ModuleWriterResult<AutomationCommitValue, AutomationReceipt>>,
) -> Result<AutomationApplyOutcome, StoreError> {
    result.verify_manifest_identity(|committed| {
        (committed.commit_seq, committed.store_epoch.0.clone())
    })?;
    match result {
        CommitResult::Committed {
            outcome: committed, ..
        } => {
            let event = load_committed_event_by_sequence(connection, committed.event_sequence)?;
            Ok(AutomationApplyOutcome {
                committed,
                event: Some(event),
            })
        }
        CommitResult::NoOp { outcome: committed } => Ok(AutomationApplyOutcome {
            committed,
            event: None,
        }),
        CommitResult::IdempotentReplay {
            outcome: mut committed,
            ..
        } => {
            committed.receipt.mutation.duplicate = true;
            committed.value.problem_opened = None;
            if let Some(result) = committed.value.page_occurrence_mutation.as_mut() {
                result.duplicate = true;
            }
            Ok(AutomationApplyOutcome {
                committed,
                event: None,
            })
        }
    }
}

fn seal_mutation(
    scope: &DurableMutationScope<'_>,
    library_id: &str,
    context: &BoundModuleContext,
    operation_id: &str,
    mut effects: MutationEffects,
) -> Result<
    SealedOutcome<crate::ModuleWriterResult<AutomationCommitValue, AutomationReceipt>>,
    StoreError,
> {
    if effects.is_empty_scheduler_claim()
        || matches!(
            effects.operation_kind,
            "run_admission_unchanged"
                | "run_binding_unchanged"
                | "import_definition_unchanged"
                | "historical_run_unchanged"
                | "script_check_quiet"
        )
    {
        return seal_unchanged_mutation(scope, operation_id, effects);
    }
    let connection = scope.connection();
    if matches!(
        effects.operation_kind,
        "create_definition" | "update_definition" | "delete_definition"
    ) {
        crate::workspace::automation_assessment::refresh_pending(connection, library_id)?;
    }

    if effects.operation_kind == "dispatch_held_automation" {
        for automation in &effects.automation_ids {
            crate::workspace::run_held_automation_now(scope, context, automation, operation_id)?;
        }
        effects.definitions = effects
            .automation_ids
            .iter()
            .map(|id| {
                read_definition(connection, id)?
                    .ok_or_else(|| corrupt("Dispatched Automation is unavailable"))
            })
            .collect::<Result<Vec<_>, StoreError>>()?;
    }
    if effects.operation_kind == "begin_run" || effects.operation_kind == "resume_run_admission" {
        let crate::workspace::PreparedRunPages {
            pages,
            documents,
            databases,
        } = crate::workspace::prepare_automation_run_pages(scope, context, &mut effects.runs)?;
        effects.page_ids.extend(pages);
        effects.document_ids.extend(documents);
        effects.database_ids.extend(databases);
    }
    if effects.operation_kind == "settle_run" {
        for run in &mut effects.runs {
            let changed = crate::workspace::inbox::scheduled::settle_run_page(
                connection,
                context,
                operation_id,
                run,
                scope.committed_at(),
            )?;
            effects.page_ids.extend(changed.pages);
            effects.document_ids.extend(changed.documents);
            effects.database_ids.extend(changed.databases);
        }
    }
    let store_epoch = scope.store_epoch();
    let commit = scope.evidence();
    let linked_pages = crate::workspace::record_automation_changes(
        scope,
        context,
        operation_id,
        &effects.automation_ids,
        &effects.run_ids,
        &effects.chat_list_sessions,
    )?;
    for page in linked_pages {
        if !effects.page_ids.contains(&page) {
            effects.page_ids.push(page);
        }
    }
    let project_id = event_project_id(connection, library_id, context)?;
    let payload = json!({
        "module": MODULE_NAME,
        "operationKind": effects.operation_kind,
        "kind": "automation_changed",
        "automationIds": effects.automation_ids,
        "leaseIds": effects.lease_ids,
        "runIds": effects.run_ids,
        "reminderLeaseIds": effects.reminder_lease_ids,
        "snoozeIds": effects.snooze_ids,
        "pageIds": effects.page_ids,
        "documentIds": effects.document_ids,
        "databaseIds": effects.database_ids,
    });
    let event_payload = CoreModuleEventPayload::Automation(AutomationEvent {
        kind: AutomationEventKind::AutomationChanged,
        automation_ids: effects.automation_ids.clone(),
        lease_ids: effects.lease_ids.clone(),
        run_ids: effects.run_ids.clone(),
        reminder_lease_ids: effects.reminder_lease_ids.clone(),
        snooze_ids: effects.snooze_ids.clone(),
        page_ids: effects.page_ids.clone(),
        document_ids: effects.document_ids.clone(),
        database_ids: effects.database_ids.clone(),
    });
    let projection_impact =
        expand_database_coordinates(connection, impact_for_payload(&event_payload)?)?;
    crate::database::record_local_projection_delta(
        connection,
        commit,
        library_id,
        &projection_impact,
    )?;
    let payload_json = serde_json::to_string(&payload)
        .map_err(|_| internal("Automation event payload cannot be encoded"))?;
    let event_sequence = append_change_log(
        connection,
        NewChangeLogEntry {
            project_id: project_id.as_deref(),
            store_epoch,
            kind: "automation.changed",
            operation_id: Some(operation_id),
            block_ids: &effects.page_ids,
            document_ids: &effects.document_ids,
            database_block_ids: &effects.database_ids,
            payload_json: &payload_json,
            projection_impact: &projection_impact,
            committed_at: &effects.committed_at,
        },
        commit,
    )?;
    if let Some(result) = effects.page_occurrence_mutation.as_mut() {
        result.commit_seq = Some(commit.commit_seq());
    }
    let committed = crate::ModuleWriterResult {
        value: AutomationCommitValue {
            dispatch_id: effects.dispatch_id,
            problem_opened: effects.problem_opened,
            affected_automation_ids: effects.automation_ids.clone(),
            automations: effects.definitions,
            claimed_leases: effects.claimed_leases,
            runs: effects.runs,
            deleted_run_ids: effects.deleted_run_ids,
            run_bulk: effects.run_bulk,
            reminder_leases: effects.reminder_leases,
            reminder_snoozes: effects.reminder_snoozes,
            page_occurrence_mutation: effects.page_occurrence_mutation,
        },
        receipt: AutomationReceipt {
            mutation: ModuleMutationReceipt {
                operation_id: operation_id.to_owned(),
                duplicate: false,
            },
            affected_automation_ids: effects.automation_ids.clone(),
            affected_lease_ids: effects.lease_ids.clone(),
            affected_run_ids: effects.run_ids.clone(),
            affected_reminder_lease_ids: effects.reminder_lease_ids.clone(),
            affected_snooze_ids: effects.snooze_ids.clone(),
            affected_page_ids: effects.page_ids.clone(),
            affected_document_ids: effects.document_ids.clone(),
            affected_database_ids: effects.database_ids.clone(),
        },
        commit_seq: commit.commit_seq(),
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

fn seal_unchanged_mutation(
    scope: &DurableMutationScope<'_>,
    operation_id: &str,
    effects: MutationEffects,
) -> Result<
    SealedOutcome<crate::ModuleWriterResult<AutomationCommitValue, AutomationReceipt>>,
    StoreError,
> {
    let connection = scope.connection();
    let event_sequence =
        connection.query_row("SELECT COALESCE(MAX(seq), 0) FROM change_log", [], |row| {
            row.get::<_, i64>(0)
        })?;
    let commit_seq = crate::infrastructure::local_commit::head(connection)?;
    let committed = crate::ModuleWriterResult {
        value: AutomationCommitValue {
            dispatch_id: effects.dispatch_id,
            problem_opened: effects.problem_opened,
            affected_automation_ids: effects.automation_ids.clone(),
            automations: effects.definitions,
            claimed_leases: Vec::new(),
            runs: effects.runs,
            deleted_run_ids: Vec::new(),
            run_bulk: None,
            reminder_leases: Vec::new(),
            reminder_snoozes: Vec::new(),
            page_occurrence_mutation: None,
        },
        receipt: AutomationReceipt {
            mutation: ModuleMutationReceipt {
                operation_id: operation_id.to_owned(),
                duplicate: false,
            },
            affected_automation_ids: effects.automation_ids.clone(),
            affected_lease_ids: Vec::new(),
            affected_run_ids: effects.run_ids,
            affected_reminder_lease_ids: Vec::new(),
            affected_snooze_ids: Vec::new(),
            affected_page_ids: Vec::new(),
            affected_document_ids: Vec::new(),
            affected_database_ids: Vec::new(),
        },
        commit_seq,
        event_sequence,
        store_epoch: StoreEpoch(scope.store_epoch().to_owned()),
    };
    Ok(scope.no_op(
        committed,
        ReceiptMetadata {
            operation_kind: effects.operation_kind,
            event_sequence: None,
            committed_at: &effects.committed_at,
        },
    ))
}

#[allow(clippy::too_many_arguments)]
fn seal_occurrence_rejection(
    scope: &DurableMutationScope<'_>,
    operation_id: &str,
    effects: super::occurrence_mutation::OccurrenceMutationEffects,
) -> Result<
    SealedOutcome<crate::ModuleWriterResult<AutomationCommitValue, AutomationReceipt>>,
    StoreError,
> {
    let connection = scope.connection();
    let commit_head =
        connection.query_row("SELECT COALESCE(MAX(seq), 0) FROM change_log", [], |row| {
            row.get::<_, i64>(0)
        })?;
    let commit_seq = crate::infrastructure::local_commit::head(connection)?;
    let committed = crate::ModuleWriterResult {
        value: AutomationCommitValue {
            dispatch_id: None,
            problem_opened: None,
            affected_automation_ids: Vec::new(),
            automations: Vec::new(),
            claimed_leases: Vec::new(),
            runs: Vec::new(),
            deleted_run_ids: Vec::new(),
            run_bulk: None,
            reminder_leases: Vec::new(),
            reminder_snoozes: Vec::new(),
            page_occurrence_mutation: Some(effects.result),
        },
        receipt: AutomationReceipt {
            mutation: ModuleMutationReceipt {
                operation_id: operation_id.to_owned(),
                duplicate: false,
            },
            affected_automation_ids: Vec::new(),
            affected_lease_ids: Vec::new(),
            affected_run_ids: Vec::new(),
            affected_reminder_lease_ids: Vec::new(),
            affected_snooze_ids: Vec::new(),
            affected_page_ids: effects.page_ids,
            affected_document_ids: Vec::new(),
            affected_database_ids: Vec::new(),
        },
        commit_seq,
        event_sequence: commit_head,
        store_epoch: StoreEpoch(scope.store_epoch().to_owned()),
    };
    Ok(scope.no_op(
        committed,
        ReceiptMetadata {
            operation_kind: effects.operation_kind,
            event_sequence: None,
            committed_at: &effects.committed_at,
        },
    ))
}

fn is_page_occurrence_intent(intent: &AutomationIntent) -> bool {
    matches!(
        intent,
        AutomationIntent::CompletePageOccurrence { .. }
            | AutomationIntent::SkipPageOccurrence { .. }
            | AutomationIntent::UpdatePageOccurrence { .. }
    )
}

fn normalize_definition(
    connection: &Connection,
    library_id: &str,
    input: &AutomationInput,
    current: Option<&Automation>,
) -> Result<NormalizedDefinition, StoreError> {
    if let AutomationTriggerInput::Event { filter } = &input.trigger {
        super::event_filter::validate(connection, library_id, input, filter)?;
    }
    // A Page deleted after it was chosen stops the next run with its own reason. It must not also
    // stop the person from pausing or editing the Automation.
    for (field, page_id, chosen, refusal) in [
        (
            "runbook_page_id",
            &input.runbook_page_id,
            current.and_then(|current| current.runbook_page_id.as_ref()),
            "The runbook must be an active Page in this Library",
        ),
        (
            "maintained_page_id",
            &input.maintained_page_id,
            current.and_then(|current| current.maintained_page_id.as_ref()),
            "The maintained Page must be an active Page in this Library",
        ),
    ] {
        let Some(page_id) = page_id.as_ref().filter(|id| Some(*id) != chosen) else {
            continue;
        };
        validate_id(field, page_id)?;
        let active: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM pages page JOIN blocks block ON block.id=page.block_id JOIN libraries library ON library.id=block.library_id WHERE page.block_id=?1 AND block.library_id=?2 AND block.lifecycle='active')", params![page_id,library_id], |row| row.get(0))?;
        if !active {
            return Err(not_found(refusal));
        }
    }
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
        return Err(invalid("Automation name is invalid"));
    }
    let prompt = input.prompt.as_deref().unwrap_or_default().trim();
    if prompt.len() > MAX_PROMPT_BYTES {
        return Err(invalid("Automation prompt exceeds its bound"));
    }
    let model = normalize_optional_string(input.model.as_deref(), MAX_MODEL_BYTES, "model")?;
    let reasoning_effort = normalize_optional_string(
        input.reasoning_effort.as_deref(),
        MAX_REASONING_EFFORT_BYTES,
        "reasoning_effort",
    )?;
    let service_tier = normalize_optional_string(
        input.service_tier.as_deref(),
        MAX_REASONING_EFFORT_BYTES,
        "service_tier",
    )?;
    validate_binding(&input.backend_binding).map_err(invalid)?;
    let project_id =
        normalize_optional_string(input.project_id.as_deref(), MAX_ID_LENGTH, "project_id")?;
    let target_session_id = normalize_optional_string(
        input.target_session_id.as_deref(),
        MAX_ID_LENGTH,
        "target_session_id",
    )?;
    let execution_environment = input.execution_environment.unwrap_or(
        if input.kind == AutomationExecutionKind::Cron && project_id.is_none() {
            AutomationExecutionEnvironment::Local
        } else {
            AutomationExecutionEnvironment::Worktree
        },
    );
    let local_environment_config_path = input
        .local_environment_config_path
        .as_deref()
        .map(|value| normalize_absolute_path(value, "local_environment_config_path"))
        .transpose()?;
    let cwds = normalize_cwds(input.cwds.as_deref().unwrap_or_default())?;

    match input.kind {
        AutomationExecutionKind::Cron => {
            validate_cron_project_target(
                connection,
                project_id.as_deref(),
                &cwds,
                execution_environment,
                local_environment_config_path.as_deref(),
            )?;
            if target_session_id.is_some() {
                return Err(invalid("Cron Automation cannot target a Session"));
            }
        }
        AutomationExecutionKind::Heartbeat => {
            if project_id.is_some() {
                return Err(invalid(
                    "Heartbeat execution context belongs to its target Session",
                ));
            }
            let target = target_session_id
                .as_deref()
                .ok_or_else(|| invalid("Heartbeat Automation requires a target Session"))?;
            if !cwds.is_empty() || local_environment_config_path.is_some() {
                return Err(invalid(
                    "Heartbeat Automation cannot own cron execution paths",
                ));
            }
            let exists = connection
                .query_row(
                    "SELECT 1 FROM project_sessions WHERE id = ?1 AND archived = 0",
                    [target],
                    |_| Ok(()),
                )
                .optional()?
                .is_some();
            if !exists {
                return Err(not_found("Heartbeat target Session is unavailable"));
            }
        }
    }

    Ok(NormalizedDefinition {
        kind: input.kind,
        project_id,
        target_session_id,
        notification_policy: input
            .notification_policy
            .or(current.map(|current| current.notification_policy))
            .unwrap_or_default(),
        name: name.to_owned(),
        prompt: prompt.to_owned(),
        model,
        reasoning_effort,
        service_tier,
        backend_binding: input.backend_binding.clone(),
        cwds,
        execution_environment,
        local_environment_config_path: if input.kind == AutomationExecutionKind::Cron {
            local_environment_config_path
        } else {
            None
        },
    })
}

pub(super) fn validate_cron_project_target(
    connection: &Connection,
    project_id: Option<&str>,
    cwds: &[String],
    environment: AutomationExecutionEnvironment,
    local_environment_path: Option<&str>,
) -> Result<(), StoreError> {
    let Some(project_id) = project_id else {
        if environment != AutomationExecutionEnvironment::Local || local_environment_path.is_some()
        {
            return Err(invalid(
                "A projectless Automation requires local execution without an Environment",
            ));
        }
        if cwds.is_empty() {
            return Ok(());
        }
        return Err(invalid(
            "Projectless Automations cannot select Project folders",
        ));
    };
    let active = connection
        .query_row(
            "SELECT lifecycle = 'active' FROM projects WHERE id = ?1",
            [project_id],
            |row| row.get::<_, bool>(0),
        )
        .optional()?
        .unwrap_or(false);
    if !active {
        return Err(not_found("Automation Project is unavailable"));
    }
    if cwds.is_empty() {
        return Err(invalid(
            "A Project Automation requires at least one Project folder",
        ));
    }
    let roots = connection
        .prepare("SELECT root FROM project_sources WHERE project_id = ?1")?
        .query_map([project_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let roots = roots
        .iter()
        .map(|root| normalize_absolute_path(root, "Project source"))
        .collect::<Result<BTreeSet<_>, _>>()?;
    if cwds.iter().any(|cwd| !roots.contains(cwd)) {
        return Err(invalid(
            "Automation folders must belong to its selected Project",
        ));
    }
    Ok(())
}

fn normalize_cwds(values: &[String]) -> Result<Vec<String>, StoreError> {
    if values.len() > MAX_CWDS {
        return Err(invalid("Automation cwd list exceeds its bound"));
    }
    let mut seen = BTreeSet::new();
    let mut result = Vec::new();
    for value in values {
        let cwd = normalize_absolute_path(value, "cwd")?;
        if seen.insert(cwd.clone()) {
            result.push(cwd);
        }
    }
    Ok(result)
}

pub(super) fn normalize_absolute_path(value: &str, label: &str) -> Result<String, StoreError> {
    let value = value.trim();
    if value.is_empty() || value.len() > MAX_PATH_BYTES || !is_absolute_path(value) {
        return Err(invalid(&format!("Automation {label} is invalid")));
    }
    if looks_like_windows_absolute(value) {
        return Ok(value.replace('\\', "/"));
    }
    let mut normalized = PathBuf::new();
    for component in Path::new(value).components() {
        match component {
            Component::RootDir | Component::Prefix(_) | Component::Normal(_) => {
                normalized.push(component.as_os_str());
            }
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    return Err(invalid(&format!("Automation {label} escapes its root")));
                }
            }
        }
    }
    normalized
        .to_str()
        .filter(|path| !path.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| invalid(&format!("Automation {label} is invalid UTF-8")))
}

fn is_absolute_path(value: &str) -> bool {
    Path::new(value).is_absolute()
        || looks_like_windows_absolute(value)
        || value
            .strip_prefix("\\\\")
            .is_some_and(|rest| rest.split('\\').filter(|part| !part.is_empty()).count() >= 2)
}

fn looks_like_windows_absolute(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\')
}

fn normalize_optional_string(
    value: Option<&str>,
    max_bytes: usize,
    label: &str,
) -> Result<Option<String>, StoreError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let value = value.trim();
    if value.is_empty() {
        return Ok(None);
    }
    if value.len() > max_bytes {
        return Err(invalid(&format!("Automation {label} exceeds its bound")));
    }
    Ok(Some(value.to_owned()))
}

fn automation_scope(
    connection: &Connection,
    library: &str,
    input: &AutomationInput,
    current: Option<&Automation>,
) -> Result<Option<String>, StoreError> {
    use nodex_core_contracts::automation::AutomationScope;
    let scope = match &input.scope {
        Some(AutomationScope::Space) => None,
        Some(AutomationScope::Project { project_id }) => Some(project_id.clone()),
        None => match current.map(|r| &r.scope) {
            Some(AutomationScope::Space) => None,
            Some(AutomationScope::Project { project_id }) => Some(project_id.clone()),
            None => {
                if input.kind == AutomationExecutionKind::Heartbeat {
                    connection
                        .query_row(
                            "SELECT project_id FROM project_sessions WHERE id=?1",
                            [&input.target_session_id],
                            |r| r.get::<_, Option<String>>(0),
                        )
                        .optional()?
                        .flatten()
                } else {
                    input.project_id.clone()
                }
            }
        },
    };
    if let Some(project) = &scope {
        let valid:bool=connection.query_row("SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1 AND library_id=?2 AND lifecycle='active')",params![project,library],|r|r.get(0))?;
        if !valid {
            return Err(invalid(
                "Automation scope requires an active Project in this Space",
            ));
        }
    }
    Ok(scope)
}
/// Columns written together at the SQLite boundary.
struct TriggerColumns {
    kind: &'static str,
    condition_text: String,
    rrule: Option<String>,
    timezone: Option<String>,
    jitter_salt: Option<String>,
    next_run_at: Option<i64>,
    event_filter_json: Option<String>,
    script: Option<super::script::ScriptColumns>,
    schedule_changed: bool,
}

fn prepare_trigger(
    connection: &Connection,
    automation_id: &str,
    input: &AutomationInput,
    current: Option<&Automation>,
    status: AutomationStatus,
    now_ms: i64,
) -> Result<TriggerColumns, StoreError> {
    let execution_changed =
        current.is_some_and(|item| item.kind != input.kind || item.status != status);
    let current_clock = current.and_then(|item| match &item.trigger {
        AutomationTrigger::Clock {
            rrule,
            timezone,
            next_run_at_ms,
        } => Some((rrule.as_str(), timezone.as_str(), *next_run_at_ms)),
        AutomationTrigger::Event { .. } | AutomationTrigger::Script { .. } => None,
    });
    match &input.trigger {
        AutomationTriggerInput::Clock { rrule, timezone } => {
            let rrule = normalize_rrule(rrule).map_err(schedule_invalid)?;
            let timezone = automation_timezone(
                timezone
                    .as_deref()
                    .or(current_clock.map(|(_, zone, _)| zone)),
            )?;
            let salt = if current_clock.is_some() {
                stored_jitter_salt(connection, automation_id)?
            } else {
                jitter_salt(connection)?
            };
            let schedule_changed = execution_changed
                || current_clock.is_none_or(|(rule, zone, _)| rule != rrule || zone != timezone);
            // An omitted condition keeps the saved one on replacement; a new clock reads as its rule.
            let condition_text = input
                .condition_text
                .as_deref()
                .or(current.map(|item| item.condition_text.as_str()))
                .unwrap_or(&rrule)
                .trim();
            if condition_text.is_empty() || condition_text.len() > MAX_PROMPT_BYTES {
                return Err(invalid(
                    "A clock trigger's condition_text is empty or exceeds its bound",
                ));
            }
            let current_next = current_clock.and_then(|(_, _, next)| next);
            let next_run_at = if schedule_changed
                || (status == AutomationStatus::Active && current_next.is_none())
            {
                next_run_at(automation_id, input.kind, &rrule, now_ms, &salt, &timezone)
                    .map_err(schedule_invalid)?
            } else {
                current_next
            };
            Ok(TriggerColumns {
                kind: "clock",
                condition_text: condition_text.to_owned(),
                rrule: Some(rrule),
                timezone: Some(timezone),
                jitter_salt: Some(salt),
                next_run_at: next_run_at.filter(|_| status == AutomationStatus::Active),
                event_filter_json: None,
                script: None,
                schedule_changed,
            })
        }
        AutomationTriggerInput::Event { filter } => Ok(TriggerColumns {
            kind: "event",
            condition_text: input
                .condition_text
                .as_deref()
                .unwrap_or_default()
                .trim()
                .to_owned(),
            rrule: None,
            timezone: None,
            jitter_salt: None,
            next_run_at: None,
            event_filter_json: Some(
                serde_json::to_string(filter)
                    .map_err(|_| internal("The event trigger filter cannot be encoded"))?,
            ),
            script: None,
            schedule_changed: execution_changed || current_clock.is_some(),
        }),
        AutomationTriggerInput::Script {
            command,
            interval_ms,
            working_directory,
        } => {
            let prepared = super::script::prepare(
                connection,
                input,
                super::script::ScriptInput {
                    command,
                    interval_ms: *interval_ms,
                    working_directory: working_directory.as_deref(),
                },
                current,
            )?;
            // A new or edited command checks at once; pause and resume keep the records seen.
            let next_run_at = match prepared.current_next_check {
                Some(next) if !prepared.changed => Some(next),
                _ => Some(now_ms),
            };
            Ok(TriggerColumns {
                kind: "script",
                condition_text: input
                    .condition_text
                    .as_deref()
                    .or(current.map(|item| item.condition_text.as_str()))
                    .unwrap_or_default()
                    .trim()
                    .to_owned(),
                rrule: None,
                timezone: None,
                jitter_salt: None,
                next_run_at: next_run_at.filter(|_| status == AutomationStatus::Active),
                event_filter_json: None,
                schedule_changed: prepared.revision_changed,
                script: Some(prepared.columns),
            })
        }
    }
}

fn automation_timezone(input: Option<&str>) -> Result<String, StoreError> {
    let timezone = match input {
        Some(value) => value.to_owned(),
        None => super::schedule::local_timezone()?,
    };
    timezone
        .parse::<chrono_tz::Tz>()
        .map_err(|_| invalid("A clock trigger's timezone must be an IANA timezone"))?;
    Ok(timezone)
}

pub(super) fn scheduled_next_for_stored(
    connection: &Connection,
    definition: &Automation,
    now_ms: i64,
) -> Result<Option<i64>, StoreError> {
    let AutomationTrigger::Clock {
        rrule, timezone, ..
    } = &definition.trigger
    else {
        return Ok(None);
    };
    let salt = stored_jitter_salt(connection, &definition.automation_id)?;
    next_run_at(
        &definition.automation_id,
        definition.kind,
        rrule,
        now_ms,
        &salt,
        timezone,
    )
    .map_err(|_| corrupt("Stored clock trigger schedule is invalid"))
}

fn stored_jitter_salt(connection: &Connection, automation_id: &str) -> Result<String, StoreError> {
    connection
        .query_row(
            "SELECT jitter_salt FROM automations WHERE automation_id=?1 AND trigger_kind='clock'",
            [automation_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .filter(|salt| !salt.is_empty() && salt.len() <= 512)
        .ok_or_else(|| corrupt("Stored clock trigger jitter salt is unavailable"))
}

fn jitter_salt(connection: &Connection) -> Result<String, StoreError> {
    connection
        .query_row(
            "SELECT jitter_salt FROM automation_clock_metadata WHERE id = 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .filter(|salt| !salt.is_empty() && salt.len() <= 512)
        .ok_or_else(|| corrupt("Automation jitter salt is unavailable"))
}

fn cancel_clock_holds(
    connection: &Connection,
    automation_id: &str,
    now_ms: i64,
) -> Result<Vec<String>, StoreError> {
    let mut lease_ids = connection
        .prepare(
            "UPDATE automation_execution_leases SET status='cancelled', settled_at_ms=?2,
                reason_code='trigger_changed'
             WHERE automation_id=?1 AND purpose='hold' AND status='claimed' RETURNING lease_id",
        )?
        .query_map(params![automation_id, now_ms], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    lease_ids.sort();
    Ok(lease_ids)
}

pub(super) fn cancel_claimed_leases(
    connection: &Connection,
    automation_id: &str,
    now_ms: i64,
    reason_code: &str,
) -> Result<Vec<String>, StoreError> {
    let lease_ids = {
        let mut statement = connection.prepare(
            "SELECT lease_id FROM automation_execution_leases \
             WHERE automation_id = ?1 AND status = 'claimed' ORDER BY lease_id",
        )?;
        statement
            .query_map([automation_id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    // A cancelled lease with no accepted chat has no worker left to settle its decision.
    connection.execute(
        "UPDATE automation_decisions SET status='withdrawn',updated_at_ms=?2,due_at_ms=NULL
         WHERE automation_id=?1 AND status='admitted' AND trigger='schedule'
           AND EXISTS(SELECT 1 FROM automation_execution_leases l WHERE l.dispatch_id=automation_decisions.dispatch_id AND l.status='claimed')
           AND NOT EXISTS(SELECT 1 FROM automation_execution_runs r WHERE r.dispatch_id=automation_decisions.dispatch_id AND r.session_id IS NOT NULL)",
        params![automation_id,now_ms],
    )?;
    connection.execute(
        "UPDATE automation_execution_leases SET status = 'cancelled', settled_at_ms = ?1, \
           reason_code = ?2 WHERE automation_id = ?3 AND status = 'claimed'",
        params![now_ms, reason_code, automation_id],
    )?;
    Ok(lease_ids)
}

fn event_project_id(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
) -> Result<Option<String>, StoreError> {
    if let Some(project_id) = context.project_id.as_ref() {
        let bound = connection
            .query_row(
                "SELECT id FROM projects WHERE id = ?1 AND library_id = ?2",
                params![project_id.0, library_id],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        if let Some(bound) = bound {
            return Ok(Some(bound));
        }
        return Err(StoreError::new(
            StoreErrorCode::Unauthorized,
            "bound Automation Project is unavailable in this Library",
            false,
        ));
    }
    Ok(None)
}

fn core_now(connection: &Connection) -> Result<(i64, String), StoreError> {
    connection
        .query_row(
            "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER), \
                    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            [],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        )
        .map_err(Into::into)
}

fn lease_id(
    operation_id: &str,
    automation_id: &str,
    scheduled_for_ms: i64,
    attempt: u32,
) -> String {
    let digest = Sha256::digest(
        format!("{operation_id}:{automation_id}:{scheduled_for_ms}:{attempt}").as_bytes(),
    );
    format!("automation-lease:{}", hex_digest(&digest))
}

fn hex_digest(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut result = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        result.push(char::from(HEX[usize::from(byte >> 4)]));
        result.push(char::from(HEX[usize::from(byte & 0x0f)]));
    }
    result
}

fn require_trusted_host(
    context: &BoundModuleContext,
    intent: &AutomationIntent,
    agent_command: bool,
) -> Result<(), StoreError> {
    if !matches!(
        intent,
        AutomationIntent::ClaimDue { .. }
            | AutomationIntent::RecordScriptCheck { .. }
            | AutomationIntent::RescheduleAutomation { .. }
            | AutomationIntent::CompleteLease { .. }
            | AutomationIntent::FailLease { .. }
            | AutomationIntent::BeginRun { .. }
            | AutomationIntent::RecordHistoricalRun { .. }
            | AutomationIntent::BindRunSession { .. }
            | AutomationIntent::SetRunSessionTitle { .. }
            | AutomationIntent::SettleRun { .. }
            | AutomationIntent::SetRunReadState { .. }
            | AutomationIntent::MarkAllRunsRead
            | AutomationIntent::ArchiveOccurrence { .. }
            | AutomationIntent::UnarchiveOccurrence { .. }
            | AutomationIntent::DeleteRun { .. }
            | AutomationIntent::SettleInterruptedRuns
            | AutomationIntent::ClaimDueReminders { .. }
            | AutomationIntent::CompleteReminderLease { .. }
            | AutomationIntent::FailReminderLease { .. }
    ) || (!agent_command
        && context.agent_attribution.is_none()
        && matches!(
            context.adapter,
            AdapterKind::ElectronHost | AdapterKind::Test
        ))
    {
        return Ok(());
    }
    Err(StoreError::new(
        StoreErrorCode::Unauthorized,
        "Automation execution and run transitions require a trusted Host Adapter",
        false,
    ))
}

fn validate_id(label: &str, value: &str) -> Result<(), StoreError> {
    if !value.trim().is_empty()
        && value.trim() == value
        && value.len() <= MAX_ID_LENGTH
        && value != "."
        && value != ".."
        && !value.contains('/')
        && !value.contains('\\')
    {
        return Ok(());
    }
    Err(invalid(&format!("{label} is invalid")))
}

fn schedule_invalid(error: ScheduleError) -> StoreError {
    invalid(&format!("A clock trigger's rrule is invalid: {}", error.0))
}

fn invalid(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
}

fn require_active_definition_capacity(connection: &Connection) -> Result<(), StoreError> {
    let active_definitions = connection.query_row(
        "SELECT count(*) FROM automations \
         WHERE status <> 'DELETED'",
        [],
        |row| row.get::<_, i64>(0),
    )?;
    if active_definitions
        < i64::try_from(MAX_ACTIVE_DEFINITIONS).expect("active Automation bound fits i64")
    {
        return Ok(());
    }
    Err(StoreError::new(
        StoreErrorCode::ResourceExhausted,
        "Active Automation collection exceeds its fixed bound; delete one first",
        false,
    ))
}

fn not_found(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::NotFound, message, false)
}

fn conflict(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::RevisionConflict, message, true)
}

fn corrupt(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::StoreCorrupt, message, false)
}

fn internal(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::Internal, message, false)
}

fn sqlite_now(connection: &Connection) -> Result<String, StoreError> {
    connection
        .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
            row.get(0)
        })
        .map_err(StoreError::from)
}

pub(super) fn mode_literal(mode: AutomationMode) -> &'static str {
    match mode {
        AutomationMode::Run => "run",
        AutomationMode::AskFirst => "ask_first",
        AutomationMode::DryRun => "dry_run",
    }
}

#[cfg(test)]
mod tests {
    use chrono::{Duration, Utc};
    use nodex_core_contracts::agent::AgentBackendBinding;
    use nodex_core_contracts::automation::{
        Automation, AutomationDueWorkLane, AutomationExecutionEnvironment, AutomationExecutionKind,
        AutomationInput, AutomationIntent, AutomationLeaseStatus, AutomationRead,
        AutomationReadValue, AutomationRunState, AutomationStatus, AutomationTrigger,
        AutomationTriggerInput, PageOccurrenceSchedulePatch, PageOccurrenceUpdateScope,
        ReminderLeaseStatus,
    };
    use nodex_core_contracts::automation::{AutomationMode, AutomationNotificationPolicy};
    use nodex_core_contracts::database::{
        DATABASE_CONTRACT_VERSION, DatabaseIntent, DatabaseTransferTarget,
    };
    use nodex_core_contracts::library::{
        LIBRARY_CONTRACT_VERSION, LibraryIntent, LibraryWriteParent,
    };
    use nodex_core_contracts::{
        AUTOMATION_CONTRACT_VERSION, AdapterKind, BoundModuleContext, LibraryId,
        ModuleApplyRequest, ModuleReadRequest, ProfileId, ProjectId, StoreEpoch,
    };
    use nodex_platform::test_support::{TempDir, tempdir};
    use rusqlite::params;
    use serde_json::{Value, json};

    use crate::automation::AutomationModule;
    use crate::database::DatabaseModule;
    use crate::infrastructure::sqlite::StoreErrorCode;
    use crate::infrastructure::store::SqliteStoreKernel;
    use crate::library::LibraryModule;
    use crate::workspace::ProjectWorkspaceModule;

    struct Harness {
        _home: TempDir,
        kernel: SqliteStoreKernel,
        module: AutomationModule,
        context: BoundModuleContext,
        store_epoch: StoreEpoch,
    }

    fn harness() -> Harness {
        let home = tempdir().expect("Profile");
        let kernel = SqliteStoreKernel::open_test(home.path()).expect("Core store");
        kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "INSERT INTO profiles(id, created_at, updated_at) \
                     VALUES ('profile-1', '2026-07-18', '2026-07-18')",
                    [],
                )?;
                connection.execute(
                    "INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                     VALUES ('library-1', 'profile-1', '2026-07-18', '2026-07-18')",
                    [],
                )?;
                connection.execute(
                    "INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) \
                     VALUES (1, 'epoch-1', '2026-07-18', '2026-07-18')",
                    [],
                )?;
                Ok(())
            })
            .expect("seed identity");
        let workspace =
            ProjectWorkspaceModule::new("profile-1", "library-1", &kernel).expect("Workspace");
        workspace.seed_rootless_default_project_for_test();
        workspace
            .apply(
                &BoundModuleContext {
                    actor: nodex_core_contracts::Actor::Service {
                        kind: nodex_core_contracts::ServiceKind::Maintenance,
                    },
                    authorizing_member_id: None,
                    editor_history_owner: None,
                    principal: None,
                    agent_attribution: None,
                    profile_id: ProfileId("profile-1".to_owned()),
                    library_id: LibraryId("library-1".to_owned()),
                    project_id: None,
                    connection_id: "test-connection".to_owned(),
                    adapter: AdapterKind::Test,
                },
                ModuleApplyRequest {
                    contract_version: nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                    operation_id: "automation-project-source".to_owned(),
                    store_epoch: StoreEpoch("epoch-1".to_owned()),
                    intent:
                        nodex_core_contracts::workspace::ProjectWorkspaceIntent::UpdateProject {
                            project_id: "project:default".to_owned(),
                            expected_binding_revision: 1,
                            name: None,
                            description: None,
                            appearance: None,
                            source_roots: Some(vec![
                                nodex_platform::fixture_path!("/workspace/report").to_owned(),
                            ]),
                        },
                },
            )
            .expect("Project source");
        let module = AutomationModule::new("profile-1", "library-1", &kernel);
        Harness {
            _home: home,
            kernel,
            module,
            context: BoundModuleContext {
                actor: nodex_core_contracts::Actor::Service {
                    kind: nodex_core_contracts::ServiceKind::Maintenance,
                },
                authorizing_member_id: None,
                editor_history_owner: None,
                principal: None,
                agent_attribution: None,
                profile_id: ProfileId("profile-1".to_owned()),
                library_id: LibraryId("library-1".to_owned()),
                project_id: None,
                connection_id: "test-connection".to_owned(),
                adapter: AdapterKind::Test,
            },
            store_epoch: StoreEpoch("epoch-1".to_owned()),
        }
    }

    fn next_run(automation: &Automation) -> Option<i64> {
        let AutomationTrigger::Clock { next_run_at_ms, .. } = automation.trigger else {
            panic!("expected a clock trigger");
        };
        next_run_at_ms
    }

    fn definition() -> AutomationInput {
        AutomationInput {
            initial_status: None,
            import_origin: None,
            import_runbook_markdown: None,
            trigger: AutomationTriggerInput::Clock {
                rrule: "FREQ=MINUTELY;INTERVAL=5".to_owned(),
                timezone: None,
            },
            scope: None,
            owner_member_id: None,
            condition_text: None,
            mode: None,
            runbook_page_id: None,
            maintained_page_id: None,
            kind: AutomationExecutionKind::Cron,
            project_id: Some("project:default".to_owned()),
            target_session_id: None,
            notification_policy: None,
            name: "Daily report".to_owned(),
            prompt: Some("Prepare the report".to_owned()),
            model: Some("claude-opus-4-1".to_owned()),
            reasoning_effort: Some("Thinking".to_owned()),
            service_tier: Some("priority".to_owned()),
            backend_binding: AgentBackendBinding::default(),
            cwds: Some(vec![
                nodex_platform::fixture_path!("/workspace/report").to_owned(),
            ]),
            execution_environment: None,
            local_environment_config_path: None,
        }
    }

    #[test]
    fn active_definition_capacity_is_enforced_at_growth_ingress() {
        let harness = harness();
        harness
            .kernel
            .writer()
            .call(|connection| {
                for index in 0..super::MAX_ACTIVE_DEFINITIONS {
                    connection.execute(
                        "INSERT INTO automations(\
                           automation_id, kind, status, name, prompt, rrule, cwds_json, \
                           execution_environment, created_at, updated_at,owner_member_id,condition_text,timezone,jitter_salt,trigger_kind\
                         ) VALUES (?1, 'cron', 'ACTIVE', ?1, '', \
                           'FREQ=DAILY', '[]', 'local', 1, 1,(SELECT member_id FROM local_profile_members LIMIT 1),'Clock','UTC','salt','clock')",
                        [format!("automation:capacity:{index}")],
                    )?;
                }

                let error = super::require_active_definition_capacity(connection)
                    .expect_err("full Automation collection");
                assert_eq!(error.code, StoreErrorCode::ResourceExhausted);

                connection.execute(
                    "UPDATE automations SET status = 'DELETED' \
                     WHERE automation_id = 'automation:capacity:0'",
                    [],
                )?;
                super::require_active_definition_capacity(connection)
                    .expect("deleted definitions do not consume active capacity");
                Ok(())
            })
            .expect("check Automation capacity");
    }

    fn apply(
        harness: &Harness,
        operation_id: &str,
        intent: AutomationIntent,
    ) -> Result<crate::automation::AutomationApplyOutcome, nodex_core_contracts::CoreError> {
        harness.module.apply(
            &harness.context,
            ModuleApplyRequest {
                contract_version: AUTOMATION_CONTRACT_VERSION,
                operation_id: operation_id.to_owned(),
                store_epoch: harness.store_epoch.clone(),
                intent,
            },
        )
    }

    fn decisions(
        harness: &Harness,
        automation_id: &str,
    ) -> Vec<nodex_core_contracts::automation::AutomationOccurrence> {
        history(harness, automation_id, 10, None, false).items
    }

    fn history(
        harness: &Harness,
        automation_id: &str,
        first: u32,
        after: Option<String>,
        include_archived: bool,
    ) -> nodex_core_contracts::collection::CollectionWindow<
        nodex_core_contracts::automation::AutomationOccurrence,
    > {
        let snapshot = harness
            .module
            .read(
                &harness.context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::AutomationHistory {
                        include_archived,
                        automation_id: automation_id.into(),
                        window: nodex_core_contracts::collection::CollectionWindowRequest {
                            first: Some(first),
                            after,
                        },
                    },
                },
            )
            .unwrap();
        let AutomationReadValue::AutomationHistory { window } = snapshot.value else {
            panic!("Automation decisions response")
        };
        window
    }

    fn definition_work_token(harness: &Harness) -> String {
        harness
            .kernel
            .readers()
            .read_default(|connection| super::plan_definition_due_work(connection))
            .expect("plan Automation due work")
            .work_token
            .expect("Automation is due")
    }

    fn reminder_work_token(harness: &Harness) -> String {
        harness
            .kernel
            .readers()
            .read_default(|connection| {
                super::super::reminder::plan_due_work(connection, "library-1")
            })
            .expect("plan Reminder due work")
            .work_token
            .expect("Reminder is due")
    }

    fn project_context(harness: &Harness) -> BoundModuleContext {
        BoundModuleContext {
            editor_history_owner: None,
            principal: None,
            agent_attribution: None,
            project_id: Some(ProjectId("project:default".to_owned())),
            ..harness.context.clone()
        }
    }

    fn apply_with_context(
        harness: &Harness,
        context: &BoundModuleContext,
        operation_id: &str,
        intent: AutomationIntent,
    ) -> Result<crate::automation::AutomationApplyOutcome, nodex_core_contracts::CoreError> {
        harness.module.apply(
            context,
            ModuleApplyRequest {
                contract_version: AUTOMATION_CONTRACT_VERSION,
                operation_id: operation_id.to_owned(),
                store_epoch: harness.store_epoch.clone(),
                intent,
            },
        )
    }

    fn seed_scheduled_page(
        harness: &Harness,
        page_id: &str,
        title: &str,
        start: chrono::DateTime<Utc>,
        end: chrono::DateTime<Utc>,
        recurrence: serde_json::Value,
        reminders: serde_json::Value,
    ) {
        let context = project_context(harness);
        LibraryModule::new("profile-1", "library-1", &harness.kernel)
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: LIBRARY_CONTRACT_VERSION,
                    operation_id: format!("create:{page_id}"),
                    store_epoch: harness.store_epoch.clone(),
                    intent: LibraryIntent::CreatePage {
                        page_id: page_id.to_owned(),
                        document_id: format!("document:{page_id}"),
                        title: title.to_owned(),
                        parent: LibraryWriteParent::Library { before: None },
                    },
                },
            )
            .expect("create scheduled Page");
        let data_source_id = harness
            .kernel
            .readers()
            .read_default(|connection| {
                connection
                    .query_row(
                        "SELECT source.id FROM data_sources source \
                         JOIN project_database_bindings binding \
                           ON binding.database_block_id = source.home_database_block_id \
                         WHERE binding.project_id = 'project:default' \
                           AND binding.lifecycle = 'active' LIMIT 1",
                        [],
                        |row| row.get::<_, String>(0),
                    )
                    .map_err(Into::into)
            })
            .expect("default Data Source");
        DatabaseModule::new("profile-1", "library-1", &harness.kernel)
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: DATABASE_CONTRACT_VERSION,
                    operation_id: format!("transfer:{page_id}"),
                    store_epoch: harness.store_epoch.clone(),
                    intent: vec![DatabaseIntent::TransferPage {
                        page_id: page_id.to_owned(),
                        expected_parent_revision: 1,
                        expected_active_membership_revision: 0,
                        target: DatabaseTransferTarget::DataSource {
                            data_source_id: data_source_id.clone(),
                        },
                    }],
                },
            )
            .expect("transfer Page to default Data Source");
        let page_id = page_id.to_owned();
        let start = start.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let end = end.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        harness
            .kernel
            .writer()
            .call(move |connection| {
                let membership_id = connection.query_row(
                    "SELECT id FROM data_source_page_memberships \
                     WHERE page_block_id = ?1 AND removed_at IS NULL",
                    [&page_id],
                    |row| row.get::<_, String>(0),
                )?;
                for (property_id, value) in [
                    ("scheduled_start", json!(start)),
                    ("scheduled_end", json!(end)),
                ] {
                    connection.execute(
                        "UPDATE data_source_property_values SET value_json = ?1, \
                           revision = revision + 1, updated_at = '2026-07-18T00:00:00.000Z' \
                         WHERE membership_id = ?2 AND data_source_id = ?3 AND property_id = ?4",
                        params![value.to_string(), membership_id, data_source_id, property_id],
                    )?;
                }
                let intrinsic = [
                    ("run.target", "string", json!("localProject")),
                    ("run.localPath", "string", serde_json::Value::Null),
                    ("run.baseBranch", "string", serde_json::Value::Null),
                    ("run.worktreePath", "string", serde_json::Value::Null),
                    ("run.environmentPath", "string", serde_json::Value::Null),
                    ("schedule.isAllDay", "boolean", json!(false)),
                    ("schedule.timezone", "string", json!("UTC")),
                    ("recurrence.config", "json", recurrence.clone()),
                    ("reminders.config", "json", reminders.clone()),
                ];
                for (key, value_type, value) in intrinsic {
                    connection.execute(
                        "INSERT INTO block_properties( \
                           block_id, library_id, property_key, value_type, value_json, revision, updated_at \
                         ) VALUES (?1, 'library-1', ?2, ?3, ?4, 1, \
                           '2026-07-18T00:00:00.000Z') \
                         ON CONFLICT(block_id, property_key) DO UPDATE SET \
                           value_type = excluded.value_type, \
                           value_json = excluded.value_json, \
                           revision = block_properties.revision + 1, \
                           updated_at = excluded.updated_at",
                        params![page_id, key, value_type, value.to_string()],
                    )?;
                }
                let metadata_revision = connection.query_row(
                    "UPDATE blocks SET metadata_revision = metadata_revision + 1, \
                       updated_at = '2026-07-18T00:00:00.000Z' \
                     WHERE id = ?1 RETURNING metadata_revision",
                    [&page_id],
                    |row| row.get::<_, i64>(0),
                )?;
                connection.execute(
                    "UPDATE page_read_model SET metadata_revision = ?1, \
                       updated_at = '2026-07-18T00:00:00.000Z' \
                     WHERE page_block_id = ?2 AND library_id = 'library-1'",
                    params![metadata_revision, page_id],
                )?;
                connection.execute(
                    "INSERT INTO scheduled_page_index( \
                       page_block_id, library_id, lifecycle, scheduled_start, scheduled_end, \
                       is_all_day, recurrence_json, reminders_json, schedule_timezone, \
                       source_metadata_revision, updated_at \
                     ) VALUES (?1, 'library-1', 'active', ?2, ?3, 0, ?4, ?5, 'UTC', ?6, \
                       '2026-07-18T00:00:00.000Z')",
                    params![
                        page_id,
                        start,
                        end,
                        recurrence.to_string(),
                        reminders.to_string(),
                        metadata_revision,
                    ],
                )?;
                Ok(())
            })
            .expect("seed scheduled Page properties");
    }

    fn create(harness: &Harness) {
        apply(
            harness,
            "create-automation",
            AutomationIntent::CreateAutomation {
                automation_id: "daily-report".to_owned(),
                automation: definition(),
            },
        )
        .expect("create Automation");
    }

    fn seed_session(harness: &Harness, session_id: &str) {
        use nodex_core_contracts::workspace::ProjectWorkspaceIntent;
        let workspace = ProjectWorkspaceModule::new("profile-1", "library-1", &harness.kernel)
            .expect("Workspace");
        workspace
            .apply(
                &harness.context,
                ModuleApplyRequest {
                    contract_version: nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                    operation_id: format!("create-session:{session_id}"),
                    store_epoch: harness.store_epoch.clone(),
                    intent: ProjectWorkspaceIntent::CreateSession {
                        session_id: session_id.to_owned(),
                        project_id: Some("project:default".to_owned()),
                        title: "Automation Session".to_owned(),
                        initial_page_ids: vec![],
                    },
                },
            )
            .expect("Create Automation Session");
    }

    #[test]
    fn paused_import_is_unscheduled_and_origin_reuse_returns_the_existing_automation() {
        use nodex_core_contracts::automation::{
            AutomationImportAgent, AutomationImportOrigin, AutomationInitialStatus,
        };

        let harness = harness();
        let origin = AutomationImportOrigin {
            agent: AutomationImportAgent::Codex,
            source_home: nodex_platform::fixture_path!("/workspace/agent-home").into(),
            source_automation_id: "daily-report".into(),
        };
        let automation = AutomationInput {
            initial_status: Some(AutomationInitialStatus::Paused),
            import_origin: Some(origin.clone()),
            import_runbook_markdown: Some("Remember the last checkpoint.".into()),
            ..definition()
        };
        let make_create = |id: &str| AutomationIntent::CreateAutomation {
            automation_id: id.into(),
            automation: automation.clone(),
        };
        let created = apply(&harness, "import-1", make_create("first")).unwrap();
        let first = &created.committed.value.automations[0];
        assert_eq!(first.status, AutomationStatus::Paused);
        assert_eq!(first.import_origin, Some(origin.clone()));
        let runbook = first
            .runbook_page_id
            .as_deref()
            .expect("imported runbook Page");
        assert_eq!(first.runbook_title.as_deref(), Some(first.name.as_str()));
        let markdown: String = harness
            .kernel
            .readers()
            .read_default(|connection| {
                Ok(connection.query_row(
                    "SELECT materialization.markdown FROM pages page JOIN document_materializations materialization
                     ON materialization.document_id=page.document_id WHERE page.block_id=?1",
                    [runbook],
                    |row| row.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(markdown.trim(), "Remember the last checkpoint.");
        assert_eq!(next_run(first), None);
        let plan = harness
            .kernel
            .readers()
            .read_default(|connection| super::plan_definition_due_work(connection))
            .unwrap();
        assert!(!plan.due_now && plan.work_token.is_none() && plan.next_wake_at_ms.is_none());
        assert!(
            !harness
                .module
                .has_due_background_work(2_000_000_000_000)
                .unwrap()
        );
        let retried = apply(&harness, "import-2", make_create("unused")).unwrap();
        assert_eq!(
            retried.committed.value.automations.as_slice(),
            std::slice::from_ref(first)
        );
        assert!(retried.event.is_none());
        let invalid_update = apply(
            &harness,
            "change-origin",
            AutomationIntent::UpdateAutomation {
                automation_id: "first".into(),
                expected_revision: 1,
                status: AutomationStatus::Paused,
                automation,
            },
        );
        assert!(invalid_update.is_err());
        let resumed = apply(
            &harness,
            "resume-import",
            AutomationIntent::SetAutomationStatus {
                automation_id: "first".into(),
                expected_revision: 1,
                status: AutomationStatus::Active,
            },
        )
        .unwrap();
        let resumed = &resumed.committed.value.automations[0];
        assert!(next_run(resumed).is_some());
        assert_eq!(resumed.import_origin, Some(origin));
    }

    #[test]
    fn historical_runs_keep_source_history_and_retry_only_the_same_binding() {
        use nodex_core_contracts::automation::AutomationHistoricalRunInput;
        use nodex_core_contracts::collection::CollectionWindowRequest;

        let harness = harness();
        create(&harness);
        let workspace =
            ProjectWorkspaceModule::new("profile-1", "library-1", &harness.kernel).unwrap();
        use nodex_core_contracts::workspace::{
            ProjectWorkspaceIntent, ProjectWorkspaceRead, ProjectWorkspaceReadValue,
        };
        workspace
            .apply(
                &harness.context,
                ModuleApplyRequest {
                    contract_version: nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                    operation_id: "create-pending-import".into(),
                    store_epoch: harness.store_epoch.clone(),
                    intent: ProjectWorkspaceIntent::CreateAgentRuntimeSession {
                        pending_historical_run_id: Some("run:historical".into()),
                        decision_run: None,
                        session_id: "session:historical".into(),
                        project_id: Some("project:default".into()),
                        title: "Historical chat".into(),
                        initial_page_ids: vec![],
                        agent_selection: None,
                        runtime_id: "runtime:primary".into(),
                        runtime_thread_id: "thread:historical".into(),
                        launch_request_id: "launch:historical".into(),
                        side_chat_source_session_id: None,
                    },
                },
            )
            .unwrap();
        seed_session(&harness, "session:other");
        let listed_chats = || {
            let snapshot = workspace
                .read(
                    &harness.context,
                    ModuleReadRequest {
                        contract_version: nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                        read: ProjectWorkspaceRead::TaskWindow {
                            project_id: Some("project:default".into()),
                            library_scope: None,
                            include_archived: None,
                            placement_scope: Default::default(),
                            lifecycle: Default::default(),
                            order: Default::default(),
                            query: None,
                            window: Default::default(),
                        },
                    },
                )
                .unwrap();
            let ProjectWorkspaceReadValue::TaskWindow { tasks } = snapshot.value else {
                panic!("expected chat list")
            };
            tasks
                .items
                .into_iter()
                .map(|item| item.session.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(listed_chats(), ["session:other"]);
        let input = AutomationHistoricalRunInput {
            scheduled_for_ms: None,
            outcome: None,
            run_id: "run:historical".into(),
            automation_id: "daily-report".into(),
            session_id: "session:historical".into(),
            session_title: Some("Published report".into()),
            source_cwd: Some(nodex_platform::fixture_path!("/workspace/report").into()),
            created_at_ms: 10,
            updated_at_ms: 20,
        };
        let record = |operation, run| {
            apply(
                &harness,
                operation,
                AutomationIntent::RecordHistoricalRun { run },
            )
        };
        assert!(
            record(
                "future-due",
                AutomationHistoricalRunInput {
                    scheduled_for_ms: Some(11),
                    ..input.clone()
                }
            )
            .is_err()
        );
        let imported = record("history-1", input.clone()).unwrap();
        assert!(imported.event.is_some());
        assert!(!listed_chats().contains(&"session:historical".to_owned()));
        assert_eq!(
            imported.committed.receipt.affected_run_ids,
            ["run:historical"]
        );
        let run = &imported.committed.value.runs[0];
        assert_eq!(run.state, AutomationRunState::Quiet);
        assert_eq!(run.read_at_ms, Some(20));
        assert_eq!(run.created_at_ms, 10);
        assert_eq!(run.updated_at_ms, 20);
        assert_eq!(run.session_title, input.session_title);
        assert_eq!(run.source_cwd, input.source_cwd);
        assert!(run.dispatch_id.is_some());
        let retried = record(
            "history-2",
            AutomationHistoricalRunInput {
                session_title: Some("New imported title".into()),
                ..input.clone()
            },
        )
        .unwrap();
        assert_eq!(
            retried.committed.value.runs.as_slice(),
            std::slice::from_ref(run)
        );
        assert!(retried.event.is_none());
        assert!(
            record(
                "history-conflict",
                AutomationHistoricalRunInput {
                    session_id: "session:other".into(),
                    ..input
                }
            )
            .is_err()
        );
        let listed = harness
            .module
            .read(
                &harness.context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::Runs {
                        automation_id: Some("daily-report".into()),
                        include_archived: None,
                        window: CollectionWindowRequest {
                            first: Some(10),
                            after: None,
                        },
                    },
                },
            )
            .unwrap();
        let AutomationReadValue::Runs { window } = listed.value else {
            panic!("expected Automation runs");
        };
        assert_eq!(window.items.as_slice(), std::slice::from_ref(run));
        let item = decisions(&harness, "daily-report").remove(0);
        assert_eq!(item.runs[0].read_at_ms, Some(20));
    }

    #[test]
    fn clock_cron_runs_leave_chat_lists_until_a_person_or_agent_continues_them() {
        use nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION;
        use nodex_core_contracts::collection::CollectionWindowRequest;
        use nodex_core_contracts::workspace::{
            ProjectSessionIntent, ProjectWorkspaceIntent, ProjectWorkspaceRead,
            ProjectWorkspaceReadValue,
        };

        let harness = harness();
        let workspace =
            ProjectWorkspaceModule::new("profile-1", "library-1", &harness.kernel).unwrap();
        let command = |operation: &str, intent| {
            workspace
                .apply(
                    &harness.context,
                    ModuleApplyRequest {
                        contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                        operation_id: operation.into(),
                        store_epoch: harness.store_epoch.clone(),
                        intent,
                    },
                )
                .unwrap()
        };
        let read = |read| {
            workspace
                .read(
                    &harness.context,
                    ModuleReadRequest {
                        contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                        read,
                    },
                )
                .unwrap()
                .value
        };

        create(&harness);
        let projectless = AutomationInput {
            project_id: None,
            cwds: None,
            ..definition()
        };
        let heartbeat = AutomationInput {
            kind: AutomationExecutionKind::Heartbeat,
            project_id: None,
            target_session_id: Some("heartbeat-chat".into()),
            cwds: None,
            ..definition()
        };
        let event = AutomationInput {
            condition_text: Some("When a check fails".into()),
            trigger: serde_json::from_value(
                json!({"kind":"event", "filter":{"events":["check_failed"]}}),
            )
            .unwrap(),
            ..definition()
        };
        for (session, project) in [
            ("cron-chat", Some("project:default")),
            ("event-chat", Some("project:default")),
            ("projectless-cron-chat", None),
            ("heartbeat-chat", None),
        ] {
            command(
                &format!("create:{session}"),
                ProjectWorkspaceIntent::CreateSession {
                    session_id: session.into(),
                    project_id: project.map(str::to_owned),
                    title: session.into(),
                    initial_page_ids: vec![],
                },
            );
        }
        for (id, automation) in [
            ("projectless-cron", projectless),
            ("heartbeat", heartbeat),
            ("event", event),
        ] {
            apply(
                &harness,
                &format!("create:{id}"),
                AutomationIntent::CreateAutomation {
                    automation_id: id.into(),
                    automation,
                },
            )
            .unwrap();
        }
        let mutate = |session: &str, operation: &str, intent| {
            command(
                operation,
                ProjectWorkspaceIntent::MutateSession {
                    session_id: session.into(),
                    intent,
                },
            )
        };
        for (automation_id, session) in [
            ("daily-report", "cron-chat"),
            ("projectless-cron", "projectless-cron-chat"),
            ("heartbeat", "heartbeat-chat"),
            ("event", "event-chat"),
        ] {
            apply(
                &harness,
                &format!("begin:{session}"),
                AutomationIntent::BeginRun {
                    automation_id: automation_id.into(),
                    run_id: format!("run:{session}"),
                    message_id: Some(format!("dispatch:{session}")),
                    session_id: Some(session.into()),
                    session_title: None,
                    source_cwd: None,
                    dispatch_id: None,
                    agent_selection: None,
                    notification_policy: Default::default(),
                },
            )
            .unwrap();
            mutate(
                session,
                &format!("unread:{session}"),
                ProjectSessionIntent::SetUnread { unread: true },
            );
        }

        let chats = |project: Option<&str>| {
            let ProjectWorkspaceReadValue::TaskWindow { tasks } =
                read(ProjectWorkspaceRead::TaskWindow {
                    project_id: project.map(str::to_owned),
                    library_scope: None,
                    include_archived: None,
                    placement_scope: Default::default(),
                    lifecycle: Default::default(),
                    order: Default::default(),
                    query: None,
                    window: CollectionWindowRequest::default(),
                })
            else {
                panic!("expected chat list")
            };
            let mut ids = tasks
                .items
                .into_iter()
                .map(|item| item.session.id)
                .collect::<Vec<_>>();
            ids.sort();
            ids
        };
        let unread = || {
            let ProjectWorkspaceReadValue::UnreadChatCount { count } =
                read(ProjectWorkspaceRead::UnreadChatCount)
            else {
                panic!("expected unread chat count")
            };
            count
        };
        assert_eq!(chats(Some("project:default")), ["event-chat"]);
        assert_eq!(chats(None), ["heartbeat-chat"]);
        assert_eq!(unread(), 2);

        let discover = |chat_list_only| {
            let ProjectWorkspaceReadValue::SessionWindow { sessions, .. } =
                read(ProjectWorkspaceRead::SessionWindow {
                    provenance: None,
                    archived: false,
                    order: None,
                    projectless_only: None,
                    exclude_drafts: Some(true),
                    lifecycle: None,
                    chat_list_only,
                    project_id: None,
                    query: None,
                    native_only: None,
                    execution_refs: None,
                    session_ids: Some(vec!["cron-chat".into()]),
                    window: CollectionWindowRequest::default(),
                })
            else {
                panic!("expected Session discovery")
            };
            sessions.items.len()
        };
        assert_eq!(discover(None), 1);
        assert_eq!(discover(Some(true)), 0);

        mutate(
            "cron-chat",
            "direct-dispatch-ack",
            ProjectSessionIntent::RecordUserMessage {
                message_id: "dispatch:cron-chat".into(),
            },
        );
        mutate(
            "projectless-cron-chat",
            "agent-dispatch-ack",
            ProjectSessionIntent::RecordAgentMessage {
                message_id: "dispatch:projectless-cron-chat".into(),
            },
        );
        assert_eq!(chats(Some("project:default")), ["event-chat"]);
        assert_eq!(chats(None), ["heartbeat-chat"]);
        assert_eq!(unread(), 2);

        mutate(
            "cron-chat",
            "person-followup",
            ProjectSessionIntent::RecordUserMessage {
                message_id: "person:followup".into(),
            },
        );
        mutate(
            "projectless-cron-chat",
            "agent-followup",
            ProjectSessionIntent::RecordAgentMessage {
                message_id: "agent:followup".into(),
            },
        );
        assert_eq!(chats(Some("project:default")), ["cron-chat", "event-chat"]);
        assert_eq!(chats(None), ["heartbeat-chat", "projectless-cron-chat"]);
        assert_eq!(unread(), 4);
        assert_eq!(discover(Some(true)), 1);
    }

    #[test]
    fn idle_probe_detects_due_definitions_and_live_execution_leases() {
        let harness = harness();
        assert!(!harness.module.has_due_background_work(10).unwrap());
        create(&harness);
        harness
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE automations SET next_run_at = 10 \
                     WHERE automation_id = 'daily-report'",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        assert!(harness.module.has_due_background_work(10).unwrap());
        harness
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE automations SET next_run_at = 1000 \
                     WHERE automation_id = 'daily-report'",
                    [],
                )?;
                connection.execute(
                    "INSERT INTO automation_execution_leases(\
                       lease_id, automation_id, scheduled_for_ms, attempt, status, claimed_at_ms, \
                       expires_at_ms, settled_at_ms, retry_at_ms, reason_code, dispatch_id, automation_revision, purpose\
                     ) VALUES ('lease:idle', 'daily-report', 10, 1, 'claimed', 0, 20, \
                       NULL, NULL, NULL, 'dispatch:idle', 1, 'run')",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        assert!(harness.module.has_due_background_work(10).unwrap());
        assert!(!harness.module.has_due_background_work(20).unwrap());
    }

    #[test]
    fn due_work_read_prevents_idle_claims_and_empty_claims_abandon_delivery() {
        let harness = harness();
        let idle = harness
            .module
            .read(
                &harness.context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::DueWork {
                        lane: AutomationDueWorkLane::Automations,
                    },
                },
            )
            .expect("plan idle Automation work");
        let AutomationReadValue::DueWork { plan } = idle.value else {
            panic!("due-work snapshot");
        };
        assert!(!plan.due_now);
        assert!(plan.work_token.is_none());

        let before = harness
            .kernel
            .readers()
            .read_default(|connection| {
                Ok((
                    connection.query_row("SELECT count(*) FROM local_commits", [], |row| {
                        row.get::<_, i64>(0)
                    })?,
                    connection.query_row("SELECT count(*) FROM change_log", [], |row| {
                        row.get::<_, i64>(0)
                    })?,
                ))
            })
            .expect("idle ledger baseline");
        let rejected = apply(
            &harness,
            "claim-idle",
            AutomationIntent::ClaimDue {
                work_token: "stale-idle-token".to_owned(),
                limit: 3,
                lease_duration_ms: 60_000,
            },
        )
        .expect_err("idle scheduler cannot claim without Core-authored due work");
        assert_eq!(rejected.code, nodex_core_contracts::CoreErrorCode::Conflict);
        let after = harness
            .kernel
            .readers()
            .read_default(|connection| {
                Ok((
                    connection.query_row("SELECT count(*) FROM local_commits", [], |row| {
                        row.get::<_, i64>(0)
                    })?,
                    connection.query_row("SELECT count(*) FROM change_log", [], |row| {
                        row.get::<_, i64>(0)
                    })?,
                ))
            })
            .expect("idle ledger result");
        assert_eq!(after, before);
    }

    #[test]
    fn cron_project_identity_bounds_folders_and_is_revalidated_before_execution() {
        let harness = harness();
        let mut foreign = definition();
        foreign.cwds = Some(vec![nodex_platform::fixture_path!("/foreign").to_owned()]);
        assert!(
            apply(
                &harness,
                "foreign-folder",
                AutomationIntent::CreateAutomation {
                    automation_id: "foreign".to_owned(),
                    automation: foreign
                }
            )
            .is_err()
        );
        create(&harness);
        let snapshot = harness
            .module
            .read(
                &harness.context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::AutomationForExecution {
                        automation_id: "daily-report".to_owned(),
                    },
                },
            )
            .expect("valid execution target");
        let AutomationReadValue::Automation { item: Some(saved) } = snapshot.value else {
            panic!("definition")
        };
        assert_eq!(saved.project_id.as_deref(), Some("project:default"));
        let workspace = ProjectWorkspaceModule::new("profile-1", "library-1", &harness.kernel)
            .expect("workspace");
        workspace
            .apply(
                &harness.context,
                ModuleApplyRequest {
                    contract_version: nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                    operation_id: "remove-project-source".to_owned(),
                    store_epoch: harness.store_epoch.clone(),
                    intent:
                        nodex_core_contracts::workspace::ProjectWorkspaceIntent::UpdateProject {
                            project_id: "project:default".to_owned(),
                            expected_binding_revision: 2,
                            name: None,
                            description: None,
                            appearance: None,
                            source_roots: Some(vec![]),
                        },
                },
            )
            .expect("remove source");
        assert!(
            harness
                .module
                .read(
                    &harness.context,
                    ModuleReadRequest {
                        contract_version: AUTOMATION_CONTRACT_VERSION,
                        read: AutomationRead::AutomationForExecution {
                            automation_id: "daily-report".to_owned()
                        }
                    }
                )
                .is_err()
        );
        let mut projectless = definition();
        projectless.project_id = None;
        projectless.cwds = None;
        projectless.execution_environment = Some(AutomationExecutionEnvironment::Local);
        let result = apply(
            &harness,
            "projectless",
            AutomationIntent::CreateAutomation {
                automation_id: "projectless".to_owned(),
                automation: projectless,
            },
        )
        .expect("projectless automation");
        assert_eq!(result.committed.value.automations[0].project_id, None);
        assert!(result.committed.value.automations[0].cwds.is_empty());
    }

    #[test]
    fn heartbeat_follows_its_session_attachment_without_rewriting_the_definition() {
        use nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION;
        use nodex_core_contracts::workspace::{ProjectSessionIntent, ProjectWorkspaceIntent};
        let harness = harness();
        let workspace = ProjectWorkspaceModule::new("profile-1", "library-1", &harness.kernel)
            .expect("workspace");
        let command = |operation: &str, intent| {
            workspace
                .apply(
                    &harness.context,
                    ModuleApplyRequest {
                        contract_version: PROJECT_WORKSPACE_CONTRACT_VERSION,
                        operation_id: operation.to_owned(),
                        store_epoch: harness.store_epoch.clone(),
                        intent,
                    },
                )
                .expect("workspace command")
        };
        command(
            "session-create",
            ProjectWorkspaceIntent::CreateSession {
                session_id: "session-target".to_owned(),
                project_id: None,
                title: "Target".to_owned(),
                initial_page_ids: vec![],
            },
        );
        let mut input = definition();
        input.kind = AutomationExecutionKind::Heartbeat;
        input.project_id = None;
        input.target_session_id = Some("session-target".to_owned());
        input.cwds = None;
        let created = apply(
            &harness,
            "heartbeat-create",
            AutomationIntent::CreateAutomation {
                automation_id: "heartbeat".to_owned(),
                automation: input,
            },
        )
        .expect("heartbeat");
        assert_eq!(
            created.committed.value.automations[0]
                .target_session_id
                .as_deref(),
            Some("session-target")
        );
        let read_target = || {
            let result = harness
                .module
                .read(
                    &harness.context,
                    ModuleReadRequest {
                        contract_version: AUTOMATION_CONTRACT_VERSION,
                        read: AutomationRead::Automation {
                            automation_id: "heartbeat".to_owned(),
                        },
                    },
                )
                .expect("read heartbeat");
            let AutomationReadValue::Automation { item: Some(item) } = result.value else {
                panic!("heartbeat definition")
            };
            item
        };
        for (index, thread_id) in ["backend-first", "backend-replacement"].iter().enumerate() {
            command(
                &format!("thread-{index}"),
                ProjectWorkspaceIntent::UpsertThread {
                    thread_id: (*thread_id).to_owned(),
                    patch: Box::default(),
                },
            );
            if index > 0 {
                command(
                    "unlink-first",
                    ProjectWorkspaceIntent::MutateSession {
                        session_id: "session-target".to_owned(),
                        intent: ProjectSessionIntent::UnlinkThread {
                            thread_id: "backend-first".to_owned(),
                        },
                    },
                );
            }
            command(
                &format!("link-{index}"),
                ProjectWorkspaceIntent::MutateSession {
                    session_id: "session-target".to_owned(),
                    intent: ProjectSessionIntent::LinkThread {
                        thread_id: (*thread_id).to_owned(),
                        expected_project_id: None,
                        thread_patch: None,
                        execution_location: None,
                    },
                },
            );
            let saved = read_target();
            assert_eq!(saved.target_session_id.as_deref(), Some("session-target"));
            assert_eq!(saved.automation_revision, 1);
        }
    }

    #[test]
    fn heartbeat_run_admission_follows_moved_session_and_retains_exact_target_and_lease() {
        use nodex_core_contracts::workspace::{ProjectLifecycle, ProjectWorkspaceIntent};
        let harness = harness();
        seed_session(&harness, "heartbeat-target");
        seed_session(&harness, "other-target");
        let workspace = ProjectWorkspaceModule::new("profile-1", "library-1", &harness.kernel)
            .expect("workspace");
        let command = |operation: &str, intent| {
            workspace
                .apply(
                    &harness.context,
                    ModuleApplyRequest {
                        contract_version: nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                        operation_id: operation.to_owned(),
                        store_epoch: harness.store_epoch.clone(),
                        intent,
                    },
                )
                .expect("workspace operation")
        };
        let mut input = definition();
        input.kind = AutomationExecutionKind::Heartbeat;
        input.project_id = None;
        input.cwds = None;
        input.target_session_id = Some("heartbeat-target".to_owned());
        apply(
            &harness,
            "heartbeat-create",
            AutomationIntent::CreateAutomation {
                automation_id: "heartbeat".to_owned(),
                automation: input,
            },
        )
        .unwrap();
        harness
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE automations SET next_run_at=0 WHERE automation_id='heartbeat'",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        let lease = apply(
            &harness,
            "claim-heartbeat",
            AutomationIntent::ClaimDue {
                work_token: definition_work_token(&harness),
                limit: 1,
                lease_duration_ms: 60_000,
            },
        )
        .unwrap()
        .committed
        .value
        .claimed_leases
        .remove(0);
        command(
            "new-project",
            ProjectWorkspaceIntent::CreateProject {
                project_id: "project:moved".to_owned(),
                name: "Moved".to_owned(),
                description: String::new(),
                appearance: None,
                source_roots: vec![],
                page_key_prefix: None,
            },
        );
        command(
            "move-target",
            ProjectWorkspaceIntent::MoveSession {
                session_id: "heartbeat-target".to_owned(),
                project_id: Some("project:moved".to_owned()),
                placement: None,
            },
        );
        let begin = |run_id: &str, session_id: Option<&str>| AutomationIntent::BeginRun {
            agent_selection: None,
            message_id: None,
            notification_policy: Default::default(),
            dispatch_id: None,
            run_id: run_id.to_owned(),
            automation_id: "heartbeat".to_owned(),
            session_id: session_id.map(str::to_owned),
            session_title: None,
            source_cwd: None,
        };
        let admitted = apply(
            &harness,
            "begin-moved",
            begin("run:moved", Some("heartbeat-target")),
        )
        .unwrap();
        assert_eq!(
            admitted.committed.value.runs[0].session_id.as_deref(),
            Some("heartbeat-target")
        );
        apply(&harness, "begin-unbound", begin("run:bind", None)).unwrap();
        let bind = AutomationIntent::BindRunSession {
            run_id: "run:bind".to_owned(),
            session_id: "heartbeat-target".to_owned(),
            expected_revision: 1,
        };
        let bound = apply(&harness, "bind-moved", bind.clone()).unwrap();
        let retry = apply(&harness, "bind-moved-retry", bind).unwrap();
        assert_eq!(retry.committed.value.runs, bound.committed.value.runs);
        assert!(retry.event.is_none());
        assert!(
            apply(
                &harness,
                "begin-other",
                begin("run:other", Some("other-target"))
            )
            .is_err()
        );
        let current = harness.kernel.readers().read_default(|connection| {
            connection.query_row("SELECT status, dispatch_id, automation_revision FROM automation_execution_leases WHERE lease_id=?1", [&lease.lease_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?))).map_err(Into::into)
        }).unwrap();
        assert_eq!(
            current,
            (
                "claimed".to_owned(),
                lease.dispatch_id,
                lease.automation_revision
            )
        );
        command(
            "archive-project",
            ProjectWorkspaceIntent::SetProjectLifecycle {
                project_id: "project:moved".to_owned(),
                lifecycle: ProjectLifecycle::Archived,
            },
        );
        assert!(
            apply(
                &harness,
                "begin-archived-project",
                begin("run:archived", Some("heartbeat-target"))
            )
            .is_err()
        );
    }

    #[test]
    fn notification_policy_round_trips_and_omission_preserves_it() {
        use nodex_core_contracts::automation::AutomationNotificationPolicy;
        let harness = harness();
        let mut muted = definition();
        muted.notification_policy = Some(AutomationNotificationPolicy::EveryRun);
        let created = apply(
            &harness,
            "create-muted",
            AutomationIntent::CreateAutomation {
                automation_id: "daily-report".to_owned(),
                automation: muted,
            },
        )
        .expect("create muted automation");
        assert_eq!(
            created.committed.value.automations[0].notification_policy,
            AutomationNotificationPolicy::EveryRun
        );
        let reopened = AutomationModule::new("profile-1", "library-1", &harness.kernel);
        let snapshot = reopened
            .read(
                &harness.context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::Automation {
                        automation_id: "daily-report".to_owned(),
                    },
                },
            )
            .expect("read saved preference");
        let AutomationReadValue::Automation { item: Some(saved) } = snapshot.value else {
            panic!("saved definition")
        };
        assert_eq!(
            saved.notification_policy,
            AutomationNotificationPolicy::EveryRun
        );
        let preserved = apply(
            &harness,
            "preserve-muted",
            AutomationIntent::UpdateAutomation {
                automation_id: "daily-report".to_owned(),
                expected_revision: 1,
                status: AutomationStatus::Active,
                automation: definition(),
            },
        )
        .expect("preserve preference");
        assert_eq!(
            preserved.committed.value.automations[0].notification_policy,
            AutomationNotificationPolicy::EveryRun
        );
        let mut clear = definition();
        clear.notification_policy = Some(AutomationNotificationPolicy::WhenReported);
        let unmuted = apply(
            &harness,
            "unmute",
            AutomationIntent::UpdateAutomation {
                automation_id: "daily-report".to_owned(),
                expected_revision: 2,
                status: AutomationStatus::Active,
                automation: clear,
            },
        )
        .expect("clear preference");
        assert_eq!(
            unmuted.committed.value.automations[0].notification_policy,
            AutomationNotificationPolicy::WhenReported
        );
    }

    #[test]
    fn a_clock_condition_reads_as_its_rule_and_survives_replacement() {
        let harness = harness();
        let created = apply(
            &harness,
            "create-unconditioned",
            AutomationIntent::CreateAutomation {
                automation_id: "daily-report".to_owned(),
                automation: definition(),
            },
        )
        .expect("create Automation");
        assert_eq!(
            created.committed.value.automations[0].condition_text,
            "FREQ=MINUTELY;INTERVAL=5"
        );
        let mut written = definition();
        written.condition_text = Some("Every few minutes while the report is open".to_owned());
        apply(
            &harness,
            "write-condition",
            AutomationIntent::UpdateAutomation {
                automation_id: "daily-report".to_owned(),
                expected_revision: 1,
                status: AutomationStatus::Active,
                automation: written,
            },
        )
        .expect("write condition");
        let mut rescheduled = definition();
        rescheduled.trigger = AutomationTriggerInput::Clock {
            rrule: "FREQ=HOURLY".to_owned(),
            timezone: None,
        };
        let kept = apply(
            &harness,
            "reschedule",
            AutomationIntent::UpdateAutomation {
                automation_id: "daily-report".to_owned(),
                expected_revision: 2,
                status: AutomationStatus::Active,
                automation: rescheduled,
            },
        )
        .expect("reschedule without restating the condition");
        assert_eq!(
            kept.committed.value.automations[0].condition_text,
            "Every few minutes while the report is open"
        );
    }

    #[test]
    fn definitions_are_typed_revisioned_and_exactly_replayed() {
        let harness = harness();
        let created = apply(
            &harness,
            "create-automation",
            AutomationIntent::CreateAutomation {
                automation_id: "daily-report".to_owned(),
                automation: definition(),
            },
        )
        .expect("create Automation");
        assert_eq!(
            created.committed.value.automations[0].automation_revision,
            1
        );
        assert!(next_run(&created.committed.value.automations[0]).is_some());

        let replay = apply(
            &harness,
            "create-automation",
            AutomationIntent::CreateAutomation {
                automation_id: "daily-report".to_owned(),
                automation: definition(),
            },
        )
        .expect("replay Automation");
        assert_eq!(
            replay.committed.event_sequence,
            created.committed.event_sequence
        );
        assert!(replay.committed.receipt.mutation.duplicate);
        assert!(replay.event.is_none());

        let snapshot = harness
            .module
            .read(
                &harness.context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::Automations {
                        search_query: None,
                        include_deleted: None,
                        window: Default::default(),
                    },
                },
            )
            .expect("read Automations");
        let AutomationReadValue::Automations { window } = snapshot.value else {
            panic!("definitions snapshot");
        };
        let items = window.items;
        assert_eq!(items, created.committed.value.automations);
        let definition = &items[0];
        assert_eq!(definition.model.as_deref(), Some("claude-opus-4-1"));
        assert_eq!(definition.reasoning_effort.as_deref(), Some("Thinking"));
        assert_eq!(definition.service_tier.as_deref(), Some("priority"));
    }

    #[test]
    fn trusted_host_manual_dispatch_advances_runtime_state_exactly_once() {
        let harness = harness();
        create(&harness);
        let dispatched = apply(
            &harness,
            "dispatch-now",
            AutomationIntent::DispatchNow {
                automation_id: "daily-report".to_owned(),
            },
        )
        .expect("dispatch Automation now");
        let definition = &dispatched.committed.value.automations[0];
        assert_eq!(definition.automation_revision, 1);
        assert!(definition.last_run_at_ms.is_some());
        assert!(next_run(definition).is_some());

        let replay = apply(
            &harness,
            "dispatch-now",
            AutomationIntent::DispatchNow {
                automation_id: "daily-report".to_owned(),
            },
        )
        .expect("replay manual dispatch");
        assert_eq!(
            replay.committed.event_sequence,
            dispatched.committed.event_sequence
        );
        assert_eq!(
            replay.committed.value.automations,
            dispatched.committed.value.automations
        );
        assert!(replay.committed.receipt.mutation.duplicate);
        assert!(replay.event.is_none());
    }

    #[test]
    fn durable_due_leases_reclaim_expiry_and_settle_once() {
        let harness = harness();
        create(&harness);
        harness
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE automations SET next_run_at = 0 \
                     WHERE automation_id = 'daily-report'",
                    [],
                )?;
                Ok(())
            })
            .expect("make Automation due");

        let first = apply(
            &harness,
            "claim-1",
            AutomationIntent::ClaimDue {
                work_token: definition_work_token(&harness),
                limit: 3,
                lease_duration_ms: 60_000,
            },
        )
        .expect("claim due Automation");
        let first_lease = first.committed.value.claimed_leases[0].clone();
        assert_eq!(first_lease.attempt, 1);

        harness
            .kernel
            .writer()
            .call({
                let lease_id = first_lease.lease_id.clone();
                move |connection| {
                    connection.execute(
                        "UPDATE automation_execution_leases SET claimed_at_ms = 0, expires_at_ms = 1 \
                         WHERE lease_id = ?1",
                        [lease_id],
                    )?;
                    Ok(())
                }
            })
            .expect("expire lease");
        let second = apply(
            &harness,
            "claim-2",
            AutomationIntent::ClaimDue {
                work_token: definition_work_token(&harness),
                limit: 3,
                lease_duration_ms: 60_000,
            },
        )
        .expect("reclaim due Automation");
        let second_lease = second.committed.value.claimed_leases[0].clone();
        assert_eq!(second_lease.attempt, 2);
        assert_eq!(second_lease.dispatch_id, first_lease.dispatch_id);

        let completed = apply(
            &harness,
            "complete-2",
            AutomationIntent::CompleteLease {
                lease_id: second_lease.lease_id.clone(),
            },
        )
        .expect("complete lease");
        assert!(
            completed.committed.value.automations[0]
                .last_run_at_ms
                .is_some()
        );
        assert!(next_run(&completed.committed.value.automations[0]).is_some());
        let duplicate = apply(
            &harness,
            "complete-2",
            AutomationIntent::CompleteLease {
                lease_id: second_lease.lease_id,
            },
        )
        .expect("replay completion");
        assert!(duplicate.committed.receipt.mutation.duplicate);
    }

    #[test]
    fn a_heartbeat_measures_its_interval_from_when_the_beat_started() {
        let harness = harness();
        seed_session(&harness, "session-target");
        let mut input = definition();
        input.kind = AutomationExecutionKind::Heartbeat;
        input.project_id = None;
        input.target_session_id = Some("session-target".to_owned());
        input.cwds = None;
        input.trigger = AutomationTriggerInput::Clock {
            rrule: "FREQ=MINUTELY;INTERVAL=30".to_owned(),
            timezone: None,
        };
        apply(
            &harness,
            "heartbeat-create",
            AutomationIntent::CreateAutomation {
                automation_id: "heartbeat".to_owned(),
                automation: input,
            },
        )
        .expect("heartbeat");
        // Each beat is claimed, then completes `ran_for_ms` after it started.
        let beat = |operation: &str, ran_for_ms: i64| {
            harness
                .kernel
                .writer()
                .call(|connection| {
                    connection.execute(
                        "UPDATE automations SET next_run_at = 0 WHERE automation_id = 'heartbeat'",
                        [],
                    )?;
                    Ok(())
                })
                .expect("make heartbeat due");
            let lease = apply(
                &harness,
                &format!("{operation}-claim"),
                AutomationIntent::ClaimDue {
                    work_token: definition_work_token(&harness),
                    limit: 1,
                    lease_duration_ms: 60_000,
                },
            )
            .expect("claim heartbeat")
            .committed
            .value
            .claimed_leases[0]
                .clone();
            let started_at_ms = lease.claimed_at_ms - ran_for_ms;
            harness
                .kernel
                .writer()
                .call({
                    let lease_id = lease.lease_id.clone();
                    move |connection| {
                        connection.execute(
                            "UPDATE automation_execution_leases SET claimed_at_ms = ?2 WHERE lease_id = ?1",
                            rusqlite::params![lease_id, started_at_ms],
                        )?;
                        Ok(())
                    }
                })
                .expect("backdate the beat's start");
            let completed = apply(
                &harness,
                &format!("{operation}-complete"),
                AutomationIntent::CompleteLease {
                    lease_id: lease.lease_id,
                },
            )
            .expect("complete beat");
            let automation = completed.committed.value.automations[0].clone();
            (
                started_at_ms,
                next_run(&automation).expect("next beat"),
                automation.last_run_at_ms.expect("completion time"),
            )
        };

        let (started, next, _) = beat("ten-minute-beat", 10 * 60_000);
        assert_eq!(next, started + 30 * 60_000);

        // A beat that outlasts its interval is followed at once instead of a full interval later.
        let (_, next, completed) = beat("forty-minute-beat", 40 * 60_000);
        assert_eq!(next, completed);
    }

    #[test]
    fn untrusted_execution_intents_do_not_consume_due_work() {
        let harness = harness();
        create(&harness);
        harness
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE automations SET next_run_at = 0 \
                     WHERE automation_id = 'daily-report'",
                    [],
                )?;
                Ok(())
            })
            .expect("make Automation due");
        let mut context = harness.context.clone();
        context.adapter = AdapterKind::Agent;
        let error = harness
            .module
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    operation_id: "untrusted-claim".to_owned(),
                    store_epoch: harness.store_epoch.clone(),
                    intent: AutomationIntent::ClaimDue {
                        work_token: definition_work_token(&harness),
                        limit: 1,
                        lease_duration_ms: 60_000,
                    },
                },
            )
            .expect_err("Agent cannot claim");
        assert_eq!(
            error.code,
            nodex_core_contracts::CoreErrorCode::Unauthorized
        );
        let run_error = harness
            .module
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    operation_id: "untrusted-run".to_owned(),
                    store_epoch: harness.store_epoch.clone(),
                    intent: AutomationIntent::BeginRun {
                        agent_selection: None,
                        message_id: None,
                        notification_policy: Default::default(),
                        dispatch_id: None,
                        session_id: None,
                        run_id: "pending:untrusted".to_owned(),
                        automation_id: "daily-report".to_owned(),
                        session_title: None,
                        source_cwd: Some(
                            nodex_platform::fixture_path!("/workspace/report").to_owned(),
                        ),
                    },
                },
            )
            .expect_err("Agent cannot record a Host run");
        assert_eq!(
            run_error.code,
            nodex_core_contracts::CoreErrorCode::Unauthorized
        );
        let next_run = harness
            .kernel
            .readers()
            .read_default(|connection| {
                connection
                    .query_row(
                        "SELECT next_run_at FROM automations \
                         WHERE automation_id = 'daily-report'",
                        [],
                        |row| row.get::<_, i64>(0),
                    )
                    .map_err(Into::into)
            })
            .expect("due timestamp");
        assert_eq!(next_run, 0);
    }

    #[test]
    fn pause_cancels_claims_and_revision_fences_delete() {
        let harness = harness();
        create(&harness);
        harness
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE automations SET next_run_at = 0 \
                     WHERE automation_id = 'daily-report'",
                    [],
                )?;
                Ok(())
            })
            .expect("make Automation due");
        let claim = apply(
            &harness,
            "claim-before-pause",
            AutomationIntent::ClaimDue {
                work_token: definition_work_token(&harness),
                limit: 1,
                lease_duration_ms: 60_000,
            },
        )
        .expect("claim Automation");
        let lease_id = claim.committed.value.claimed_leases[0].lease_id.clone();

        let paused = apply(
            &harness,
            "pause-automation",
            AutomationIntent::UpdateAutomation {
                automation_id: "daily-report".to_owned(),
                expected_revision: 1,
                status: AutomationStatus::Paused,
                automation: definition(),
            },
        )
        .expect("pause Automation");
        assert_eq!(paused.committed.value.automations[0].automation_revision, 2);
        assert_eq!(next_run(&paused.committed.value.automations[0]), None);
        assert_eq!(
            paused.committed.receipt.affected_lease_ids.as_slice(),
            std::slice::from_ref(&lease_id)
        );
        let leases = harness
            .module
            .read(
                &harness.context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::Leases {
                        automation_id: Some("daily-report".to_owned()),
                        include_settled: Some(true),
                        window: Default::default(),
                    },
                },
            )
            .expect("read leases");
        let AutomationReadValue::Leases { window } = leases.value else {
            panic!("lease snapshot");
        };
        let items = window.items;
        assert_eq!(items[0].status, AutomationLeaseStatus::Cancelled);

        let stale = apply(
            &harness,
            "stale-delete",
            AutomationIntent::DeleteAutomation {
                automation_id: "daily-report".to_owned(),
                expected_revision: 1,
            },
        )
        .expect_err("stale revision");
        assert_eq!(
            stale.code,
            nodex_core_contracts::CoreErrorCode::RevisionConflict
        );
        let deleted = apply(
            &harness,
            "delete-automation",
            AutomationIntent::DeleteAutomation {
                automation_id: "daily-report".to_owned(),
                expected_revision: 2,
            },
        )
        .expect("delete Automation");
        assert_eq!(
            deleted.committed.value.automations[0].automation_revision,
            3
        );
        assert_eq!(
            deleted.committed.value.automations[0].status,
            AutomationStatus::Deleted
        );
    }

    #[test]
    fn definition_reschedule_is_revision_fenced_and_exactly_replayed() {
        let harness = harness();
        create(&harness);

        let rescheduled = apply(
            &harness,
            "reschedule-automation",
            AutomationIntent::RescheduleAutomation {
                automation_id: "daily-report".to_owned(),
                expected_revision: 1,
                not_before_ms: Some(4_000_000_000_000),
                retry_within_ms: None,
            },
        )
        .expect("reschedule Automation");
        assert_eq!(
            next_run(&rescheduled.committed.value.automations[0]),
            Some(4_000_000_000_000)
        );
        assert_eq!(
            rescheduled.committed.value.automations[0].automation_revision,
            2
        );

        let replay = apply(
            &harness,
            "reschedule-automation",
            AutomationIntent::RescheduleAutomation {
                automation_id: "daily-report".to_owned(),
                expected_revision: 1,
                not_before_ms: Some(4_000_000_000_000),
                retry_within_ms: None,
            },
        )
        .expect("replay reschedule");
        assert!(replay.committed.receipt.mutation.duplicate);
        assert_eq!(
            replay.committed.event_sequence,
            rescheduled.committed.event_sequence
        );

        let stale = apply(
            &harness,
            "stale-reschedule",
            AutomationIntent::RescheduleAutomation {
                automation_id: "daily-report".to_owned(),
                expected_revision: 1,
                not_before_ms: Some(4_000_000_000_001),
                retry_within_ms: None,
            },
        )
        .expect_err("stale reschedule");
        assert_eq!(
            stale.code,
            nodex_core_contracts::CoreErrorCode::RevisionConflict
        );
    }

    #[test]
    fn automation_history_pages_failures_and_tracks_one_problem_until_recovery() {
        use nodex_core_contracts::automation::*;
        let harness = harness();
        create(&harness);
        let id = "daily-report";
        let attention = || {
            let snapshot = harness
                .module
                .read(
                    &harness.context,
                    ModuleReadRequest {
                        contract_version: AUTOMATION_CONTRACT_VERSION,
                        read: AutomationRead::AutomationAttention,
                    },
                )
                .unwrap();
            let AutomationReadValue::AutomationAttention { mut items, .. } = snapshot.value else {
                panic!("attention")
            };
            items.remove(0)
        };
        let claim = |op: &str| {
            let dispatch = if op == "schedule" {
                harness
                    .kernel
                    .writer()
                    .call(|c| {
                        c.execute("UPDATE automations SET next_run_at=0", [])?;
                        Ok(())
                    })
                    .unwrap();
                None
            } else {
                let result = apply(
                    &harness,
                    &format!("request-{op}"),
                    AutomationIntent::DispatchNow {
                        automation_id: id.into(),
                    },
                )
                .unwrap();
                Some(result.committed.value.dispatch_id.unwrap())
            };
            let lease = apply(
                &harness,
                &format!("claim-{op}"),
                AutomationIntent::ClaimDue {
                    work_token: definition_work_token(&harness),
                    limit: 1,
                    lease_duration_ms: 60000,
                },
            )
            .unwrap()
            .committed
            .value
            .claimed_leases
            .remove(0);
            if let Some(dispatch) = dispatch {
                assert_eq!(lease.dispatch_id, dispatch);
            }
            assert!(attention().running);
            lease
        };
        let failure = AutomationFailure {
            stage: AutomationFailureStage::Admission,
            code: AutomationFailureCode::ModelOff,
            params: [
                ("agent".into(), "Codex".into()),
                ("model".into(), "Sol".into()),
            ]
            .into(),
            detail: Some("猫".repeat(700)),
        };
        let fail = |op: &str, lease: &AutomationLease, failure: AutomationFailure| {
            let intent = AutomationIntent::FailLease {
                lease_id: lease.lease_id.clone(),
                failure,
                retry_delay_ms: None,
            };
            let result = apply(&harness, op, intent.clone()).unwrap().committed.value;
            assert!(
                apply(&harness, op, intent)
                    .unwrap()
                    .committed
                    .value
                    .problem_opened
                    .is_none()
            );
            assert!(!attention().running);
            result.problem_opened
        };
        let first = claim("schedule");
        let opened = fail("first", &first, failure.clone()).unwrap();
        assert_eq!(opened.automation_id, id);
        let second = claim("manual");
        assert!(fail("second", &second, failure.clone()).is_none());
        let problem = attention().problem.unwrap();
        assert_eq!(opened.problem_id, problem.problem_id);
        assert_eq!(problem.consecutive_failures, 2);
        let window = history(&harness, id, 1, None, false);
        let newest = &window.items[0];
        assert_eq!(newest.dispatch_id, second.dispatch_id);
        assert_eq!(newest.trigger, AutomationTriggerKind::Manual);
        assert_eq!(newest.outcome, AutomationOccurrenceOutcome::DidNotStart);
        assert_eq!(newest.failure.as_ref(), Some(&problem.failure));
        assert_eq!(problem.failure.detail.unwrap().len(), 1998);
        assert!(newest.settled_at_ms.is_some());
        assert_eq!(newest.attempts, 1);
        let older = history(&harness, id, 1, Some(window.next_cursor.unwrap()), false);
        assert_eq!(older.items[0].dispatch_id, first.dispatch_id);
        assert_eq!(older.items[0].trigger, AutomationTriggerKind::Schedule);
        assert_eq!(older.items[0].failure, newest.failure);
        assert!(older.next_cursor.is_none());
        apply(
            &harness,
            "archive",
            AutomationIntent::ArchiveOccurrence {
                dispatch_id: second.dispatch_id.clone(),
            },
        )
        .unwrap();
        assert_eq!(decisions(&harness, id), older.items);
        assert!(
            history(&harness, id, 1, None, true).items[0]
                .archived_at_ms
                .is_some()
        );
        assert!(attention().problem.is_some());
        apply(
            &harness,
            "unarchive",
            AutomationIntent::UnarchiveOccurrence {
                dispatch_id: second.dispatch_id,
            },
        )
        .unwrap();
        assert_eq!(decisions(&harness, id).len(), 2);

        let interrupted = claim("interrupt");
        assert!(
            fail(
                "failed-interrupted",
                &interrupted,
                AutomationFailure {
                    code: AutomationFailureCode::Interrupted,
                    stage: AutomationFailureStage::Running,
                    params: Default::default(),
                    detail: None
                }
            )
            .is_none()
        );
        assert_eq!(attention().problem.unwrap().consecutive_failures, 2);
        assert!(
            decisions(&harness, id)
                .iter()
                .any(|d| d.dispatch_id == interrupted.dispatch_id
                    && d.outcome == AutomationOccurrenceOutcome::Failed)
        );
        let success = claim("recovery");
        apply(
            &harness,
            "complete",
            AutomationIntent::CompleteLease {
                lease_id: success.lease_id,
            },
        )
        .unwrap();
        assert!(attention().problem.is_none());
        let after = claim("after");
        let reopened = fail("again", &after, failure).unwrap();
        assert_ne!(opened.problem_id, reopened.problem_id);
        apply(
            &harness,
            "pause",
            AutomationIntent::SetAutomationStatus {
                automation_id: id.into(),
                status: AutomationStatus::Paused,
                expected_revision: 1,
            },
        )
        .unwrap();
        assert!(attention().problem.is_none());
    }

    #[test]
    fn failed_lease_records_reason_and_bounded_retry_without_last_run() {
        let harness = harness();
        create(&harness);
        harness
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE automations SET next_run_at = 0 \
                     WHERE automation_id = 'daily-report'",
                    [],
                )?;
                Ok(())
            })
            .expect("make Automation due");
        let claim = apply(
            &harness,
            "claim-before-failure",
            AutomationIntent::ClaimDue {
                work_token: definition_work_token(&harness),
                limit: 1,
                lease_duration_ms: 60_000,
            },
        )
        .expect("claim Automation");
        let lease_id = claim.committed.value.claimed_leases[0].lease_id.clone();
        let failed = apply(
            &harness,
            "fail-automation",
            AutomationIntent::FailLease {
                lease_id: lease_id.clone(),
                retry_delay_ms: Some(5_000),
                failure: nodex_core_contracts::automation::AutomationFailure {
                    stage: nodex_core_contracts::automation::AutomationFailureStage::Admission,
                    code: nodex_core_contracts::automation::AutomationFailureCode::Unknown,
                    params: Default::default(),
                    detail: Some("host_unavailable".into()),
                },
            },
        )
        .expect("fail lease");
        assert_eq!(failed.committed.value.automations[0].last_run_at_ms, None);
        assert!(next_run(&failed.committed.value.automations[0]).is_some());
        let lease = harness
            .kernel
            .readers()
            .read_default(move |connection| super::read_lease(connection, &lease_id))
            .expect("failed lease")
            .expect("lease exists");
        assert_eq!(lease.status, AutomationLeaseStatus::Failed);
        assert_eq!(lease.reason_code.as_deref(), Some("unknown"));
        assert!(lease.retry_at_ms.is_some());
    }

    #[test]
    fn retry_claims_keep_the_logical_dispatch_until_the_definition_changes() {
        let harness = harness();
        create(&harness);
        harness
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE automations SET next_run_at = 0 WHERE automation_id = 'daily-report'",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        let claim = |operation: &str| {
            apply(
                &harness,
                operation,
                AutomationIntent::ClaimDue {
                    work_token: definition_work_token(&harness),
                    limit: 1,
                    lease_duration_ms: 60_000,
                },
            )
            .unwrap()
            .committed
            .value
            .claimed_leases[0]
                .clone()
        };
        let first = claim("logical-first");
        apply(
            &harness,
            "logical-failed",
            AutomationIntent::FailLease {
                lease_id: first.lease_id.clone(),
                retry_delay_ms: Some(0),
                failure: nodex_core_contracts::automation::AutomationFailure {
                    stage: nodex_core_contracts::automation::AutomationFailureStage::Admission,
                    code: nodex_core_contracts::automation::AutomationFailureCode::Unknown,
                    params: Default::default(),
                    detail: Some("provider_unavailable".into()),
                },
            },
        )
        .unwrap();
        let retry = claim("logical-retry");
        assert_ne!(retry.lease_id, first.lease_id);
        assert_ne!(retry.scheduled_for_ms, first.scheduled_for_ms);
        assert_eq!(retry.dispatch_id, first.dispatch_id);
        assert_eq!(retry.attempt, 2);
        apply(
            &harness,
            "retry-failed",
            AutomationIntent::FailLease {
                lease_id: retry.lease_id.clone(),
                retry_delay_ms: Some(0),
                failure: nodex_core_contracts::automation::AutomationFailure {
                    stage: nodex_core_contracts::automation::AutomationFailureStage::Admission,
                    code: nodex_core_contracts::automation::AutomationFailureCode::Unknown,
                    params: Default::default(),
                    detail: Some("provider_unavailable".into()),
                },
            },
        )
        .unwrap();
        let mut updated = definition();
        updated.prompt = Some("Use the newly selected request".to_owned());
        apply(
            &harness,
            "edit-before-retry",
            AutomationIntent::UpdateAutomation {
                automation_id: "daily-report".to_owned(),
                expected_revision: 1,
                status: AutomationStatus::Active,
                automation: updated,
            },
        )
        .unwrap();
        let new_dispatch = claim("logical-new-definition");
        assert_ne!(new_dispatch.dispatch_id, first.dispatch_id);
        assert_eq!(new_dispatch.automation_revision, 2);
        assert_eq!(new_dispatch.attempt, 1);
    }

    #[test]
    fn quiet_runs_settle_read_and_stay_out_of_unread_counts() {
        let harness = harness();
        create(&harness);
        for run_id in ["quiet-completed", "quiet-interrupted", "ordinary"] {
            apply(
                &harness,
                &format!("begin-{run_id}"),
                AutomationIntent::BeginRun {
                    run_id: run_id.to_owned(),
                    automation_id: "daily-report".to_owned(),
                    agent_selection: None,
                    message_id: None,
                    notification_policy: Default::default(),
                    dispatch_id: None,
                    session_id: None,
                    session_title: None,
                    source_cwd: None,
                },
            )
            .unwrap();
            let state = match run_id {
                "ordinary" => AutomationRunState::Reported,
                "quiet-interrupted" => AutomationRunState::Stopped,
                _ => AutomationRunState::Quiet,
            };
            let intent = AutomationIntent::SettleRun {
                run_id: run_id.into(),
                expected_revision: 1,
                state,
                summary: None,
            };
            let settlement = apply(&harness, &format!("settle-{run_id}"), intent).unwrap();
            let run = &settlement.committed.value.runs[0];
            assert_eq!(run.state, state);
            assert_eq!(
                run.read_at_ms.is_some(),
                state != AutomationRunState::Reported
            );
        }
        let attempt = apply(
            &harness,
            "mark-quiet-unread",
            AutomationIntent::SetRunReadState {
                run_id: "quiet-completed".to_owned(),
                expected_revision: 2,
                read: false,
            },
        )
        .unwrap();
        assert!(attempt.committed.value.runs[0].read_at_ms.is_some());

        let snapshot = harness
            .module
            .read(
                &harness.context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::AutomationAttention,
                },
            )
            .unwrap();
        let AutomationReadValue::AutomationAttention {
            items,
            unread_total,
        } = snapshot.value
        else {
            panic!("attention")
        };
        assert_eq!(unread_total, 1);
        assert_eq!(items[0].unread_runs[0].run_id, "ordinary");
        // Attention covers the entire ledger even when history needs multiple windows.
        harness.kernel.writer().call(|c|{
            c.execute_batch("WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<205)
                INSERT INTO automation_decisions(dispatch_id,automation_id,status,mode,first_scheduled_for_ms,last_scheduled_for_ms,hold_basis_json,created_at_ms,updated_at_ms,settled_at_ms)
                SELECT 'scheduled:'||n,'daily-report','completed','run',n,n,'{}',n,n,n FROM ids;
                INSERT INTO automation_execution_runs(run_id,automation_id,dispatch_id,state,created_at,updated_at,settled_at_ms,admission_hash)
                SELECT 'run:'||dispatch_id,automation_id,dispatch_id,'reported',created_at_ms,updated_at_ms,settled_at_ms,lower(hex(randomblob(32))) FROM automation_decisions;")?;
            Ok(())
        }).unwrap();
        let snapshot = harness
            .module
            .read(
                &harness.context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::AutomationAttention,
                },
            )
            .unwrap();
        let AutomationReadValue::AutomationAttention {
            items,
            unread_total,
        } = snapshot.value
        else {
            panic!("attention")
        };
        assert_eq!(unread_total, 206);
        assert_eq!(items[0].unread_runs.len(), 206);
        let recent = history(&harness, "daily-report", 200, None, false);
        let rest = history(&harness, "daily-report", 200, recent.next_cursor, false);
        assert_eq!(recent.items.len(), 200);
        assert_eq!(rest.items.len(), 5);
        assert_eq!(rest.items.last().unwrap().occurred_at_ms, 1);
        assert!(rest.items.iter().all(|item| item.outcome
            == nodex_core_contracts::automation::AutomationOccurrenceOutcome::Reported));
    }

    #[test]
    fn run_lifecycle_is_revisioned_projected_and_exactly_replayed() {
        let harness = harness();
        create(&harness);
        let begun = apply(
            &harness,
            "begin-run",
            AutomationIntent::BeginRun {
                agent_selection: None,
                message_id: None,
                notification_policy: Default::default(),
                dispatch_id: None,
                session_id: None,
                run_id: "run:review".to_owned(),
                automation_id: "daily-report".to_owned(),
                session_title: Some("Daily report run".to_owned()),
                source_cwd: Some(nodex_platform::fixture_path!("/workspace/report").to_owned()),
            },
        )
        .expect("begin pending run");
        assert_eq!(begun.committed.value.runs[0].run_revision, 1);
        assert_eq!(
            begun.committed.value.runs[0].state,
            AutomationRunState::Starting
        );
        let replay = apply(
            &harness,
            "begin-run",
            AutomationIntent::BeginRun {
                agent_selection: None,
                message_id: None,
                notification_policy: Default::default(),
                dispatch_id: None,
                session_id: None,
                run_id: "run:review".to_owned(),
                automation_id: "daily-report".to_owned(),
                session_title: Some("Daily report run".to_owned()),
                source_cwd: Some(nodex_platform::fixture_path!("/workspace/report").to_owned()),
            },
        )
        .expect("replay pending run");
        assert!(replay.committed.receipt.mutation.duplicate);
        assert_eq!(
            replay.committed.event_sequence,
            begun.committed.event_sequence
        );

        seed_session(&harness, "session:review");
        let replaced = apply(
            &harness,
            "bind-run-session",
            AutomationIntent::BindRunSession {
                run_id: "run:review".to_owned(),
                session_id: "session:review".to_owned(),
                expected_revision: 1,
            },
        )
        .expect("bind real Session");
        assert_eq!(replaced.committed.value.runs[0].run_revision, 2);
        assert_eq!(
            replaced.committed.receipt.affected_run_ids,
            vec!["run:review".to_owned()]
        );
        let titled = apply(
            &harness,
            "title-run",
            AutomationIntent::SetRunSessionTitle {
                run_id: "run:review".to_owned(),
                expected_revision: 2,
                session_title: Some("Daily report result".to_owned()),
            },
        )
        .expect("title run");
        assert_eq!(titled.committed.value.runs[0].run_revision, 3);
        assert_eq!(
            titled.committed.value.runs[0].session_title.as_deref(),
            Some("Daily report result")
        );
        let completed = apply(
            &harness,
            "complete-run",
            AutomationIntent::SettleRun {
                state: AutomationRunState::Reported,
                run_id: "run:review".to_owned(),
                expected_revision: 3,
                summary: Some("Review the generated summary.".to_owned()),
            },
        )
        .expect("complete run");
        assert_eq!(completed.committed.value.runs[0].run_revision, 4);
        assert_eq!(
            completed.committed.value.runs[0].state,
            AutomationRunState::Reported
        );
        assert_eq!(
            completed.committed.value.runs[0].summary.as_deref(),
            Some("Review the generated summary.")
        );
        let read = apply(
            &harness,
            "read-run",
            AutomationIntent::SetRunReadState {
                run_id: "run:review".to_owned(),
                expected_revision: 4,
                read: true,
            },
        )
        .expect("read run");
        assert!(read.committed.value.runs[0].read_at_ms.is_some());
        let deleted = apply(
            &harness,
            "delete-run",
            AutomationIntent::DeleteRun {
                run_id: "run:review".to_owned(),
                expected_revision: 5,
            },
        )
        .expect("delete run");
        assert_eq!(
            deleted.committed.value.deleted_run_ids,
            vec!["run:review".to_owned()]
        );
        let snapshot = harness
            .module
            .read(
                &harness.context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::Run {
                        run_id: "run:review".to_owned(),
                    },
                },
            )
            .expect("read deleted run");
        let AutomationReadValue::Run { item } = snapshot.value else {
            panic!("run snapshot");
        };
        assert!(item.is_none());
    }

    #[test]
    fn stable_run_admission_and_session_binding_reject_identity_reuse() {
        let harness = harness();
        create(&harness);
        seed_session(&harness, "session:first");
        seed_session(&harness, "session:other");
        let begin = AutomationIntent::BeginRun {
            agent_selection: None,
            message_id: None,
            notification_policy: Default::default(),
            dispatch_id: None,
            run_id: "run:stable".to_owned(),
            automation_id: "daily-report".to_owned(),
            session_id: None,
            session_title: Some("Report".to_owned()),
            source_cwd: None,
        };
        let admitted = apply(&harness, "admit-stable", begin.clone()).unwrap();
        let again = apply(&harness, "admit-reclaimed", begin.clone()).unwrap();
        assert!(again.event.is_none());
        assert_eq!(again.committed.commit_seq, admitted.committed.commit_seq);
        assert_eq!(
            again.committed.value.runs[0],
            admitted.committed.value.runs[0]
        );
        let mut changed = begin;
        if let AutomationIntent::BeginRun { session_title, .. } = &mut changed {
            *session_title = Some("Different admission".to_owned());
        }
        assert_eq!(
            apply(&harness, "alter-admission", changed)
                .unwrap_err()
                .code,
            nodex_core_contracts::CoreErrorCode::IdempotencyKeyReused
        );
        let bind = AutomationIntent::BindRunSession {
            run_id: "run:stable".to_owned(),
            session_id: "session:first".to_owned(),
            expected_revision: 1,
        };
        let bound = apply(&harness, "bind-stable", bind.clone()).unwrap();
        assert_eq!(
            bound.committed.value.runs[0].session_id.as_deref(),
            Some("session:first")
        );
        assert_eq!(bound.committed.value.runs[0].run_id, "run:stable");
        let rebound = apply(&harness, "bind-retry", bind).unwrap();
        assert!(rebound.event.is_none());
        assert_eq!(rebound.committed.commit_seq, bound.committed.commit_seq);
        assert_eq!(rebound.committed.value.runs[0].run_revision, 2);
        assert!(
            apply(
                &harness,
                "bind-other",
                AutomationIntent::BindRunSession {
                    run_id: "run:stable".to_owned(),
                    session_id: "session:other".to_owned(),
                    expected_revision: 2,
                }
            )
            .is_err()
        );
        let threads = harness
            .kernel
            .readers()
            .read_default(|connection| {
                connection
                    .query_row("SELECT count(*) FROM codex_threads", [], |row| {
                        row.get::<_, i64>(0)
                    })
                    .map_err(Into::into)
            })
            .unwrap();
        assert_eq!(
            threads, 0,
            "real Sessions do not require synthetic native Threads"
        );
    }

    #[test]
    fn unbound_run_retries_after_restart_but_a_bound_run_does_not() {
        let harness = harness();
        create(&harness);
        let begin = AutomationIntent::BeginRun {
            agent_selection: None,
            message_id: None,
            notification_policy: Default::default(),
            dispatch_id: None,
            run_id: "run:retry".to_owned(),
            automation_id: "daily-report".to_owned(),
            session_id: None,
            session_title: None,
            source_cwd: None,
        };
        let admitted = apply(&harness, "before-restart", begin.clone()).unwrap();
        apply(
            &harness,
            "settle-restart",
            AutomationIntent::SettleInterruptedRuns,
        )
        .unwrap();
        let restarted = AutomationModule::new("profile-1", "library-1", &harness.kernel);
        let resumed = restarted
            .apply(
                &harness.context,
                ModuleApplyRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    operation_id: "after-restart".to_owned(),
                    store_epoch: harness.store_epoch.clone(),
                    intent: begin.clone(),
                },
            )
            .unwrap();
        assert_eq!(
            resumed.committed.value.runs[0].state,
            AutomationRunState::Starting
        );
        assert_eq!(resumed.committed.value.runs[0].run_revision, 3);
        assert_eq!(
            resumed.committed.value.runs[0].created_at_ms,
            admitted.committed.value.runs[0].created_at_ms
        );
        seed_session(&harness, "session:retry");
        apply(
            &harness,
            "bind-after-restart",
            AutomationIntent::BindRunSession {
                run_id: "run:retry".to_owned(),
                session_id: "session:retry".to_owned(),
                expected_revision: 3,
            },
        )
        .unwrap();
        apply(
            &harness,
            "settle-bound",
            AutomationIntent::SettleInterruptedRuns,
        )
        .unwrap();
        let bound = apply(&harness, "repeat-bound-admission", begin).unwrap();
        assert_eq!(
            bound.committed.value.runs[0].state,
            AutomationRunState::Failed
        );
    }

    #[test]
    fn run_binding_is_project_authorized_and_rolls_back_with_its_receipt() {
        use nodex_core_contracts::workspace::{ProjectSessionIntent, ProjectWorkspaceIntent};
        let harness = harness();
        create(&harness);
        seed_session(&harness, "session:archived");
        seed_session(&harness, "session:valid");
        let workspace =
            ProjectWorkspaceModule::new("profile-1", "library-1", &harness.kernel).unwrap();
        let command = |operation: &str, intent| {
            workspace
                .apply(
                    &harness.context,
                    ModuleApplyRequest {
                        contract_version: nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                        operation_id: operation.to_owned(),
                        store_epoch: harness.store_epoch.clone(),
                        intent,
                    },
                )
                .unwrap()
        };
        command(
            "archive-target",
            ProjectWorkspaceIntent::MutateSession {
                session_id: "session:archived".to_owned(),
                intent: ProjectSessionIntent::SetArchived { archived: true },
            },
        );
        command(
            "projectless-target",
            ProjectWorkspaceIntent::CreateSession {
                session_id: "session:foreign".to_owned(),
                project_id: None,
                title: "Foreign Session".to_owned(),
                initial_page_ids: vec![],
            },
        );
        apply(
            &harness,
            "admit-guarded",
            AutomationIntent::BeginRun {
                agent_selection: None,
                message_id: None,
                notification_policy: Default::default(),
                dispatch_id: None,
                run_id: "run:guarded".to_owned(),
                automation_id: "daily-report".to_owned(),
                session_id: None,
                session_title: None,
                source_cwd: None,
            },
        )
        .unwrap();
        for session_id in ["session:archived", "session:missing", "session:foreign"] {
            assert!(
                apply(
                    &harness,
                    &format!("deny:{session_id}"),
                    AutomationIntent::BindRunSession {
                        run_id: "run:guarded".to_owned(),
                        session_id: session_id.to_owned(),
                        expected_revision: 1,
                    }
                )
                .is_err()
            );
        }
        harness.kernel.writer().call(|connection| {
            connection.execute_batch("CREATE TEMP TRIGGER fail_run_receipt BEFORE INSERT ON core_module_receipts
                WHEN NEW.operation_id = 'bind-atomic' BEGIN SELECT RAISE(ABORT, 'injected run receipt failure'); END;")?;
            Ok(())
        }).unwrap();
        let bind = AutomationIntent::BindRunSession {
            run_id: "run:guarded".to_owned(),
            session_id: "session:valid".to_owned(),
            expected_revision: 1,
        };
        assert!(apply(&harness, "bind-atomic", bind.clone()).is_err());
        let current = harness
            .kernel
            .readers()
            .read_default(|connection| super::super::run::read_run(connection, "run:guarded"))
            .unwrap()
            .unwrap();
        assert_eq!(current.session_id, None);
        assert_eq!(current.run_revision, 1);
        harness
            .kernel
            .writer()
            .call(|connection| {
                connection.execute_batch("DROP TRIGGER fail_run_receipt")?;
                Ok(())
            })
            .unwrap();
        let committed = apply(&harness, "bind-atomic", bind).unwrap();
        assert_eq!(
            committed.committed.value.runs[0].session_id.as_deref(),
            Some("session:valid")
        );
    }

    #[test]
    fn interrupted_and_bulk_read_transitions_are_bounded_and_definition_owned() {
        let harness = harness();
        create(&harness);
        seed_session(&harness, "session:interrupted");
        for (operation_id, thread_id) in [
            ("begin-pending-interrupted", "pending:interrupted"),
            ("begin-real-interrupted", "thread:interrupted"),
        ] {
            apply(
                &harness,
                operation_id,
                AutomationIntent::BeginRun {
                    agent_selection: None,
                    message_id: None,
                    notification_policy: Default::default(),
                    dispatch_id: None,
                    session_id: (thread_id == "thread:interrupted")
                        .then(|| "session:interrupted".to_owned()),
                    run_id: thread_id.to_owned(),
                    automation_id: "daily-report".to_owned(),
                    session_title: None,
                    source_cwd: Some(nodex_platform::fixture_path!("/workspace/report").to_owned()),
                },
            )
            .expect("begin interrupted run");
        }
        let settled = apply(
            &harness,
            "settle-interrupted",
            AutomationIntent::SettleInterruptedRuns,
        )
        .expect("settle interrupted runs");
        let bulk = settled
            .committed
            .value
            .run_bulk
            .as_ref()
            .expect("bulk result");
        assert_eq!(bulk.changed_count, 2);
        assert!(!bulk.has_more);
        assert_eq!(
            settled
                .committed
                .value
                .runs
                .iter()
                .map(|run| (run.run_id.clone(), run.state))
                .collect::<Vec<_>>(),
            vec![
                ("pending:interrupted".to_owned(), AutomationRunState::Failed),
                ("thread:interrupted".to_owned(), AutomationRunState::Failed),
            ]
        );
        let replay = apply(
            &harness,
            "settle-interrupted",
            AutomationIntent::SettleInterruptedRuns,
        )
        .expect("replay interrupted settlement");
        assert!(replay.committed.receipt.mutation.duplicate);

        let marked = apply(
            &harness,
            "mark-all-runs-read",
            AutomationIntent::MarkAllRunsRead,
        )
        .expect("mark all runs read");
        assert_eq!(
            marked
                .committed
                .value
                .run_bulk
                .as_ref()
                .expect("mark-all result")
                .changed_count,
            0
        );
        let stale = apply(
            &harness,
            "stale-run-read",
            AutomationIntent::SetRunReadState {
                run_id: "thread:interrupted".to_owned(),
                expected_revision: 1,
                read: false,
            },
        )
        .expect_err("stale run revision");
        assert_eq!(
            stale.code,
            nodex_core_contracts::CoreErrorCode::RevisionConflict
        );

        let deleted = apply(
            &harness,
            "delete-definition-with-runs",
            AutomationIntent::DeleteAutomation {
                automation_id: "daily-report".to_owned(),
                expected_revision: 1,
            },
        )
        .expect("delete definition aggregate");
        assert_eq!(
            deleted.committed.value.deleted_run_ids,
            vec![
                "pending:interrupted".to_owned(),
                "thread:interrupted".to_owned(),
            ]
        );
        assert_eq!(
            deleted.committed.receipt.affected_run_ids,
            deleted.committed.value.deleted_run_ids
        );
    }

    #[test]
    fn scheduled_page_occurrences_are_authorized_current_head_snapshots() {
        let harness = harness();
        seed_scheduled_page(
            &harness,
            "page:calendar",
            "Calendar authority",
            "2026-07-17T09:00:00Z".parse().expect("start"),
            "2026-07-17T10:00:00Z".parse().expect("end"),
            json!({ "frequency": "daily", "interval": 1 }),
            json!([{ "offsetMinutes": 30 }]),
        );
        let context = project_context(&harness);
        let snapshot = harness
            .module
            .read(
                &context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::Occurrences {
                        window_start_ms: "2026-07-18T00:00:00Z"
                            .parse::<chrono::DateTime<Utc>>()
                            .expect("window start")
                            .timestamp_millis(),
                        window_end_ms: "2026-07-20T00:00:00Z"
                            .parse::<chrono::DateTime<Utc>>()
                            .expect("window end")
                            .timestamp_millis(),
                        search_query: Some("nodex-1".to_owned()),
                        window: Default::default(),
                    },
                },
            )
            .expect("read occurrences");
        let AutomationReadValue::Occurrences { window } = snapshot.value else {
            panic!("occurrence snapshot");
        };
        let items = window.items;
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Calendar authority");
        assert_eq!(items[0].page_key.as_deref(), Some("NODEX-1"));
        assert_eq!(items[0].status.as_deref(), Some("triage"));
        assert_eq!(items[0].status_name.as_deref(), Some("Triage"));
        assert_eq!(items[0].reminders[0].offset_minutes, 30);
        assert!(items[0].is_recurring);
        assert!(!items[0].this_and_future_equivalent_to_all);

        harness
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE documents SET head_seq = head_seq + 1 \
                     WHERE id = 'document:page:calendar'",
                    [],
                )?;
                Ok(())
            })
            .expect("make materialization stale");
        let stale = harness
            .module
            .read(
                &context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::Occurrences {
                        window_start_ms: "2026-07-18T00:00:00Z"
                            .parse::<chrono::DateTime<Utc>>()
                            .expect("window start")
                            .timestamp_millis(),
                        window_end_ms: "2026-07-20T00:00:00Z"
                            .parse::<chrono::DateTime<Utc>>()
                            .expect("window end")
                            .timestamp_millis(),
                        search_query: None,
                        window: nodex_core_contracts::collection::CollectionWindowRequest {
                            after: None,
                            first: Some(10),
                        },
                    },
                },
            )
            .expect_err("stale materialization is rejected");
        assert_eq!(
            stale.code,
            nodex_core_contracts::CoreErrorCode::StoreCorrupt
        );
    }

    #[test]
    fn collection_occurrences_have_no_status_and_cannot_be_marked_done() {
        const PAGE: &str = "page:scheduled-collection";
        let harness = harness();
        let start = "2026-07-17T09:00:00Z"
            .parse::<chrono::DateTime<Utc>>()
            .unwrap();
        let end = "2026-07-17T10:00:00Z"
            .parse::<chrono::DateTime<Utc>>()
            .unwrap();
        seed_scheduled_page(
            &harness,
            PAGE,
            "Collection schedule",
            start,
            end,
            Value::Null,
            json!([]),
        );
        let context = project_context(&harness);
        let (source_id, source_revision, property_revision) = harness
            .kernel
            .readers()
            .read_default(|connection| {
                Ok(connection.query_row(
                    "SELECT source.id, source.schema_revision, property.schema_revision
                     FROM pages page JOIN data_sources source ON source.id = page.parent_id
                     JOIN data_source_properties property ON property.data_source_id = source.id
                     WHERE page.block_id = ?1 AND property.id = 'status'",
                    [PAGE],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, i64>(2)?,
                        ))
                    },
                )?)
            })
            .unwrap();
        crate::database::DatabaseModule::new("profile-1", "library-1", &harness.kernel)
            .apply(
                &context,
                ModuleApplyRequest {
                    contract_version: nodex_core_contracts::DATABASE_CONTRACT_VERSION,
                    operation_id: "occurrence:remove-status".into(),
                    store_epoch: harness.store_epoch.clone(),
                    intent: vec![
                        nodex_core_contracts::database::DatabaseIntent::DeleteProperty {
                            data_source_id: source_id,
                            property_id: "status".into(),
                            expected_data_source_revision: source_revision,
                            expected_property_revision: property_revision,
                        },
                    ],
                },
            )
            .unwrap();
        let snapshot = harness
            .module
            .read(
                &context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::Occurrences {
                        window_start_ms: start.timestamp_millis() - 1,
                        window_end_ms: end.timestamp_millis() + 1,
                        search_query: None,
                        window: Default::default(),
                    },
                },
            )
            .unwrap();
        let AutomationReadValue::Occurrences { window } = snapshot.value else {
            panic!("Scheduled occurrences");
        };
        assert_eq!(window.items.len(), 1);
        assert_eq!(window.items[0].status, None);
        assert_eq!(window.items[0].status_name, None);

        let completed = apply_with_context(
            &harness,
            &context,
            "occurrence:complete-collection",
            AutomationIntent::CompletePageOccurrence {
                page_id: PAGE.into(),
                occurrence_start_ms: start.timestamp_millis(),
                created_page_id: "018f1000-0000-7000-8000-000000000110".into(),
            },
        )
        .unwrap();
        let result = completed.committed.value.page_occurrence_mutation.unwrap();
        assert!(!result.success);
        assert!(result.created_page_id.is_none());
    }

    #[test]
    fn occurrence_order_preparation_survives_rollback_and_reaches_the_caller() {
        let harness = harness();
        let start = "2026-07-17T09:00:00Z"
            .parse::<chrono::DateTime<Utc>>()
            .unwrap();
        let end = "2026-07-17T10:00:00Z"
            .parse::<chrono::DateTime<Utc>>()
            .unwrap();
        seed_scheduled_page(
            &harness,
            "page:order-preparation",
            "Order preparation",
            start,
            end,
            json!({ "frequency": "daily", "interval": 1 }),
            json!([]),
        );
        // Physical pressure fixture: no rank remains after the canonical source row.
        harness.kernel.writer().call(|connection| {
            connection.execute_batch(
                "WITH RECURSIVE pressure(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM pressure WHERE n < 256) \
                 INSERT INTO blocks(id, library_id, type, lifecycle, created_at, updated_at) \
                 SELECT printf('a:retained:%03d', n), 'library-1', 'page', 'archived', 'created', 'updated' FROM pressure; \
                 INSERT INTO database_view_order_rows(view_id, generation, page_block_id, rank_key, default_epoch, revision, is_active, is_task_root, created_at, updated_at) \
                 SELECT position.view_id, position.generation, block.id, 'ffffffffffffffffffffffffffffffff', NULL, 1, 0, 1, 'created', 'updated' \
                 FROM database_view_order_rows position CROSS JOIN blocks block \
                 WHERE position.page_block_id = 'page:order-preparation' AND block.id LIKE 'a:retained:%';"
            )?;
            connection.execute("UPDATE database_view_order_rows SET rank_key = 'ffffffffffffffffffffffffffffffff' WHERE page_block_id = 'page:order-preparation'", [])?;
            Ok(())
        }).unwrap();
        let created_page_id = "018f1000-0000-7000-8000-000000000199";
        let error = apply_with_context(
            &harness,
            &project_context(&harness),
            "occurrence:order-preparation",
            AutomationIntent::CompletePageOccurrence {
                page_id: "page:order-preparation".into(),
                occurrence_start_ms: start.timestamp_millis(),
                created_page_id: created_page_id.into(),
            },
        )
        .expect_err("rank preparation required");
        assert_eq!(
            error.code,
            nodex_core_contracts::CoreErrorCode::MaintenanceInProgress
        );
        let nodex_core_contracts::CoreErrorRecovery::DatabaseViewOrderPreparation { view_id } =
            error.recovery
        else {
            panic!("Automation must preserve the exact preparation coordinate");
        };
        harness.kernel.readers().read_default(move |connection| {
            let phase: String = connection.query_row("SELECT phase FROM database_view_order_state WHERE view_id = ?1", [view_id], |row| row.get(0))?;
            assert_eq!(phase, "rebalance", "preparation survives semantic rollback");
            let created: i64 = connection.query_row("SELECT count(*) FROM pages WHERE block_id = ?1", [created_page_id], |row| row.get(0))?;
            assert_eq!(created, 0, "failed occurrence did not leave a copied Page");
            let receipt: i64 = connection.query_row("SELECT count(*) FROM core_module_receipts WHERE operation_id = 'occurrence:order-preparation'", [], |row| row.get(0))?;
            assert_eq!(receipt, 0, "failed occurrence has no success receipt");
            Ok(())
        }).unwrap();
    }

    #[test]
    fn occurrence_mutations_clone_advance_reject_and_replay_atomically() {
        for projectless in [false, true] {
            assert_occurrence_mutations(projectless);
        }
    }

    fn assert_occurrence_mutations(projectless: bool) {
        let harness = harness();
        let start = "2026-07-17T09:00:00Z"
            .parse::<chrono::DateTime<Utc>>()
            .expect("start");
        let end = "2026-07-17T10:00:00Z"
            .parse::<chrono::DateTime<Utc>>()
            .expect("end");
        seed_scheduled_page(
            &harness,
            "page:occurrence-mutation",
            "Occurrence authority",
            start,
            end,
            json!({ "frequency": "daily", "interval": 1 }),
            json!([{ "offsetMinutes": 30 }]),
        );
        let mut context = project_context(&harness);
        if projectless {
            context.project_id = None;
        }
        let created_page_id = "018f1000-0000-7000-8000-000000000101";
        let completed = apply_with_context(
            &harness,
            &context,
            "occurrence:complete",
            AutomationIntent::CompletePageOccurrence {
                page_id: "page:occurrence-mutation".to_owned(),
                occurrence_start_ms: start.timestamp_millis(),
                created_page_id: created_page_id.to_owned(),
            },
        )
        .expect("complete occurrence");
        let result = completed
            .committed
            .value
            .page_occurrence_mutation
            .as_ref()
            .expect("occurrence result");
        assert!(result.success);
        assert_eq!(result.created_page_id.as_deref(), Some(created_page_id));
        assert_eq!(result.commit_seq, Some(completed.committed.commit_seq));
        assert_eq!(
            completed.committed.receipt.affected_page_ids,
            vec![
                created_page_id.to_owned(),
                "page:occurrence-mutation".to_owned()
            ]
        );
        let manifest = harness
            .kernel
            .readers()
            .read_default(|connection| {
                crate::infrastructure::local_commit::read_manifest(
                    connection,
                    completed.committed.commit_seq,
                )
            })
            .expect("Page occurrence CommitManifest");
        assert!(manifest.projection_effects.iter().any(|effect| {
            matches!(
                &effect.scope.scope,
                nodex_core_contracts::LocalProjectionScope::Page {
                    project_id,
                    page_id,
                } if project_id == "project:default" && page_id == "page:occurrence-mutation"
            )
        }));
        assert!(manifest.projection_effects.iter().any(|effect| {
            matches!(
                &effect.scope.scope,
                nodex_core_contracts::LocalProjectionScope::DatabaseView {
                    project_id,
                    ..
                } if project_id == "project:default"
            )
        }));
        assert!(!manifest.projection_effects.iter().any(|effect| {
            matches!(
                &effect.scope.scope,
                nodex_core_contracts::LocalProjectionScope::Project { .. }
            )
        }));
        let authority = harness
            .kernel
            .readers()
            .read_default({
                let created_page_id = created_page_id.to_owned();
                move |connection| {
                    connection
                        .query_row(
                            "SELECT source.scheduled_start, source.scheduled_end, clone.lifecycle, \
                               clone_schedule.scheduled_start, clone_schedule.scheduled_end, \
                               clone_schedule.recurrence_json, clone_schedule.reminders_json, \
                               document.readiness, document.authority, materialization.title \
                             FROM scheduled_page_index source \
                             JOIN blocks clone ON clone.id = ?1 \
                             JOIN scheduled_page_index clone_schedule ON clone_schedule.page_block_id = clone.id \
                             JOIN block_documents ownership ON ownership.block_id = clone.id \
                             JOIN documents document ON document.id = ownership.document_id \
                             JOIN document_materializations materialization ON materialization.document_id = document.id \
                             WHERE source.page_block_id = 'page:occurrence-mutation'",
                            [created_page_id],
                            |row| {
                                Ok((
                                    row.get::<_, String>(0)?,
                                    row.get::<_, String>(1)?,
                                    row.get::<_, String>(2)?,
                                    row.get::<_, String>(3)?,
                                    row.get::<_, String>(4)?,
                                    row.get::<_, String>(5)?,
                                    row.get::<_, String>(6)?,
                                    row.get::<_, String>(7)?,
                                    row.get::<_, String>(8)?,
                                    row.get::<_, String>(9)?,
                                ))
                            },
                        )
                        .map_err(Into::into)
                }
            })
            .expect("read occurrence authority");
        assert_eq!(authority.0, "2026-07-18T09:00:00.000Z");
        assert_eq!(authority.1, "2026-07-18T10:00:00.000Z");
        assert_eq!(authority.2, "archived");
        assert_eq!(authority.3, "2026-07-17T09:00:00.000Z");
        assert_eq!(authority.4, "2026-07-17T10:00:00.000Z");
        assert_eq!(authority.5, "null");
        assert_eq!(authority.6, "[]");
        assert_eq!(authority.7, "ready");
        assert_eq!(authority.8, "ydoc_primary");
        assert_eq!(authority.9, "Occurrence authority");

        let replay = apply_with_context(
            &harness,
            &BoundModuleContext {
                editor_history_owner: None,
                agent_attribution: None,
                connection_id: "another-connection".to_owned(),
                adapter: AdapterKind::NativeCli,
                ..context.clone()
            },
            "occurrence:complete",
            AutomationIntent::CompletePageOccurrence {
                page_id: "page:occurrence-mutation".to_owned(),
                occurrence_start_ms: start.timestamp_millis(),
                created_page_id: created_page_id.to_owned(),
            },
        )
        .expect("cross-Adapter exact replay");
        assert!(replay.committed.receipt.mutation.duplicate);
        assert!(
            replay
                .committed
                .value
                .page_occurrence_mutation
                .expect("replay outcome")
                .duplicate
        );

        let rejected = apply_with_context(
            &harness,
            &context,
            "occurrence:rejected",
            AutomationIntent::UpdatePageOccurrence {
                page_id: "page:occurrence-mutation".to_owned(),
                occurrence_start_ms: start.timestamp_millis(),
                scope: PageOccurrenceUpdateScope::All,
                created_page_id: Some("018f1000-0000-7000-8000-000000000102".to_owned()),
                updates: PageOccurrenceSchedulePatch {
                    is_all_day: Some(false),
                    ..PageOccurrenceSchedulePatch::default()
                },
            },
        )
        .expect("durable rejection");
        assert!(rejected.event.is_none());
        assert!(
            !rejected
                .committed
                .value
                .page_occurrence_mutation
                .as_ref()
                .expect("rejection outcome")
                .success
        );
        let rejection_replay = apply_with_context(
            &harness,
            &context,
            "occurrence:rejected",
            AutomationIntent::UpdatePageOccurrence {
                page_id: "page:occurrence-mutation".to_owned(),
                occurrence_start_ms: start.timestamp_millis(),
                scope: PageOccurrenceUpdateScope::All,
                created_page_id: Some("018f1000-0000-7000-8000-000000000102".to_owned()),
                updates: PageOccurrenceSchedulePatch {
                    is_all_day: Some(false),
                    ..PageOccurrenceSchedulePatch::default()
                },
            },
        )
        .expect("replay rejection");
        assert!(
            rejection_replay
                .committed
                .value
                .page_occurrence_mutation
                .expect("replayed rejection")
                .duplicate
        );
    }

    #[test]
    fn occurrence_mutation_rolls_back_when_receipt_commit_fails() {
        let harness = harness();
        let start = "2026-07-17T09:00:00Z"
            .parse::<chrono::DateTime<Utc>>()
            .expect("start");
        let end = start + Duration::hours(1);
        seed_scheduled_page(
            &harness,
            "page:occurrence-rollback",
            "Rollback authority",
            start,
            end,
            json!({ "frequency": "daily", "interval": 1 }),
            json!([{ "offsetMinutes": 30 }]),
        );
        harness
            .kernel
            .writer()
            .call(|connection| {
                connection.execute_batch(
                    "CREATE TEMP TRIGGER fail_occurrence_receipt \
                     BEFORE INSERT ON core_module_receipts \
                     WHEN NEW.operation_id = 'occurrence:rollback' BEGIN \
                       SELECT RAISE(ABORT, 'injected occurrence receipt failure'); \
                     END;",
                )?;
                Ok(())
            })
            .expect("install receipt fault");
        let created_page_id = "018f1000-0000-7000-8000-000000000199";

        let error = apply_with_context(
            &harness,
            &project_context(&harness),
            "occurrence:rollback",
            AutomationIntent::CompletePageOccurrence {
                page_id: "page:occurrence-rollback".to_owned(),
                occurrence_start_ms: start.timestamp_millis(),
                created_page_id: created_page_id.to_owned(),
            },
        )
        .expect_err("receipt failure must roll back the occurrence aggregate");
        assert_eq!(
            error.code,
            nodex_core_contracts::CoreErrorCode::CoreUnavailable
        );

        let evidence = harness
            .kernel
            .readers()
            .read_default({
                let created_page_id = created_page_id.to_owned();
                move |connection| {
                    connection
                        .query_row(
                            "SELECT schedule.scheduled_start, schedule.scheduled_end, \
                               (SELECT count(*) FROM blocks WHERE id = ?1), \
                               (SELECT count(*) FROM scheduled_page_index WHERE page_block_id = ?1), \
                               (SELECT count(*) FROM core_module_receipts \
                                 WHERE operation_id = 'occurrence:rollback'), \
                               (SELECT count(*) FROM change_log \
                                 WHERE operation_id = 'occurrence:rollback') \
                             FROM scheduled_page_index schedule \
                             WHERE schedule.page_block_id = 'page:occurrence-rollback'",
                            [created_page_id],
                            |row| {
                                Ok((
                                    row.get::<_, String>(0)?,
                                    row.get::<_, String>(1)?,
                                    row.get::<_, i64>(2)?,
                                    row.get::<_, i64>(3)?,
                                    row.get::<_, i64>(4)?,
                                    row.get::<_, i64>(5)?,
                                ))
                            },
                        )
                        .map_err(Into::into)
                }
            })
            .expect("read occurrence rollback evidence");
        assert_eq!(evidence.0, "2026-07-17T09:00:00.000Z");
        assert_eq!(evidence.1, "2026-07-17T10:00:00.000Z");
        assert_eq!(
            (evidence.2, evidence.3, evidence.4, evidence.5),
            (0, 0, 0, 0)
        );
    }

    #[test]
    fn occurrence_update_scopes_and_skip_preserve_series_boundaries() {
        let harness = harness();
        let context = project_context(&harness);
        let start = "2026-07-17T09:00:00Z"
            .parse::<chrono::DateTime<Utc>>()
            .expect("start");
        let end = start + Duration::hours(1);

        seed_scheduled_page(
            &harness,
            "page:detach-occurrence",
            "Detach occurrence",
            start,
            end,
            json!({ "frequency": "daily", "interval": 1 }),
            json!([{ "offsetMinutes": 30 }]),
        );
        let detached_page_id = "018f1000-0000-7000-8000-000000000201";
        let detached_occurrence = start + Duration::days(1);
        let detached_start = detached_occurrence + Duration::hours(2);
        let detached = apply_with_context(
            &harness,
            &context,
            "occurrence:update-this",
            AutomationIntent::UpdatePageOccurrence {
                page_id: "page:detach-occurrence".to_owned(),
                occurrence_start_ms: detached_occurrence.timestamp_millis(),
                scope: PageOccurrenceUpdateScope::This,
                created_page_id: Some(detached_page_id.to_owned()),
                updates: PageOccurrenceSchedulePatch {
                    scheduled_start_ms: Some(Some(detached_start.timestamp_millis())),
                    scheduled_end_ms: Some(Some(
                        (detached_start + Duration::hours(1)).timestamp_millis(),
                    )),
                    ..PageOccurrenceSchedulePatch::default()
                },
            },
        )
        .expect("detach one occurrence");
        assert!(
            detached
                .committed
                .value
                .page_occurrence_mutation
                .expect("detach result")
                .success
        );

        seed_scheduled_page(
            &harness,
            "page:split-occurrence",
            "Split occurrence",
            start,
            end,
            json!({ "frequency": "daily", "interval": 1 }),
            json!([]),
        );
        let split_page_id = "018f1000-0000-7000-8000-000000000202";
        let split_occurrence = start + Duration::days(2);
        let split_start = split_occurrence + Duration::hours(4);
        let split = apply_with_context(
            &harness,
            &context,
            "occurrence:update-this-and-future",
            AutomationIntent::UpdatePageOccurrence {
                page_id: "page:split-occurrence".to_owned(),
                occurrence_start_ms: split_occurrence.timestamp_millis(),
                scope: PageOccurrenceUpdateScope::ThisAndFuture,
                created_page_id: Some(split_page_id.to_owned()),
                updates: PageOccurrenceSchedulePatch {
                    scheduled_start_ms: Some(Some(split_start.timestamp_millis())),
                    scheduled_end_ms: Some(Some(
                        (split_start + Duration::hours(1)).timestamp_millis(),
                    )),
                    ..PageOccurrenceSchedulePatch::default()
                },
            },
        )
        .expect("split series");
        assert_eq!(
            split
                .committed
                .value
                .page_occurrence_mutation
                .expect("split result")
                .created_page_id
                .as_deref(),
            Some(split_page_id)
        );

        seed_scheduled_page(
            &harness,
            "page:skip-once",
            "Skip once",
            start,
            end,
            Value::Null,
            json!([]),
        );
        let skipped = apply_with_context(
            &harness,
            &context,
            "occurrence:skip-once",
            AutomationIntent::SkipPageOccurrence {
                page_id: "page:skip-once".to_owned(),
                occurrence_start_ms: start.timestamp_millis(),
            },
        )
        .expect("skip one-time Page");
        assert!(
            skipped
                .committed
                .value
                .page_occurrence_mutation
                .expect("skip result")
                .success
        );

        let authority = harness
            .kernel
            .readers()
            .read_default({
                let detached_page_id = detached_page_id.to_owned();
                let split_page_id = split_page_id.to_owned();
                move |connection| {
                    let detached = connection.query_row(
                        "SELECT scheduled_start, recurrence_json FROM scheduled_page_index \
                         WHERE page_block_id = ?1",
                        [&detached_page_id],
                        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                    )?;
                    let exception_count =
                        connection.query_row(
                            "SELECT COUNT(*) FROM recurrence_exceptions \
                         WHERE page_id = 'page:detach-occurrence' \
                           AND occurrence_start = ?1 AND exception_type = 'skip'",
                            [detached_occurrence
                                .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)],
                            |row| row.get::<_, i64>(0),
                        )?;
                    let source_recurrence = connection.query_row(
                        "SELECT recurrence_json FROM scheduled_page_index \
                         WHERE page_block_id = 'page:split-occurrence'",
                        [],
                        |row| row.get::<_, String>(0),
                    )?;
                    let split_clone = connection.query_row(
                        "SELECT scheduled_start, recurrence_json FROM scheduled_page_index \
                         WHERE page_block_id = ?1",
                        [&split_page_id],
                        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                    )?;
                    let skipped_schedule = connection.query_row(
                        "SELECT scheduled_start, scheduled_end FROM scheduled_page_index \
                         WHERE page_block_id = 'page:skip-once'",
                        [],
                        |row| {
                            Ok((
                                row.get::<_, Option<String>>(0)?,
                                row.get::<_, Option<String>>(1)?,
                            ))
                        },
                    )?;
                    Ok((
                        detached,
                        exception_count,
                        source_recurrence,
                        split_clone,
                        skipped_schedule,
                    ))
                }
            })
            .expect("read occurrence scope authority");
        assert_eq!(authority.0.0, "2026-07-18T11:00:00.000Z");
        assert_eq!(authority.0.1, "null");
        assert_eq!(authority.1, 1);
        assert_eq!(
            serde_json::from_str::<Value>(&authority.2)
                .expect("source recurrence")
                .pointer("/endCondition/untilDate")
                .and_then(Value::as_str),
            Some("2026-07-18")
        );
        assert_eq!(authority.3.0, "2026-07-19T13:00:00.000Z");
        assert_eq!(
            serde_json::from_str::<Value>(&authority.3.1)
                .expect("clone recurrence")
                .get("frequency")
                .and_then(Value::as_str),
            Some("daily")
        );
        assert_eq!(authority.4, (None, None));
    }

    #[test]
    fn reminder_delivery_uses_reclaimable_leases_and_atomic_receipts() {
        let harness = harness();
        let now = Utc::now();
        let occurrence_start = now - Duration::minutes(5);
        seed_scheduled_page(
            &harness,
            "page:reminder",
            "Durable reminder",
            occurrence_start,
            occurrence_start + Duration::hours(1),
            serde_json::Value::Null,
            json!([{ "offsetMinutes": 0 }]),
        );

        let first_work_token = reminder_work_token(&harness);
        let first = apply(
            &harness,
            "claim-reminder-1",
            AutomationIntent::ClaimDueReminders {
                work_token: first_work_token.clone(),
                limit: 10,
                lease_duration_ms: 60_000,
            },
        )
        .expect("claim due reminder");
        assert_eq!(first.committed.value.reminder_leases.len(), 1);
        let first_lease = first.committed.value.reminder_leases[0].clone();
        assert_eq!(first_lease.attempt, 1);
        assert_eq!(first_lease.status, ReminderLeaseStatus::Claimed);
        assert_eq!(first_lease.title, "Durable reminder");
        let replay = apply(
            &harness,
            "claim-reminder-1",
            AutomationIntent::ClaimDueReminders {
                work_token: first_work_token,
                limit: 10,
                lease_duration_ms: 60_000,
            },
        )
        .expect("replay reminder claim");
        assert!(replay.committed.receipt.mutation.duplicate);
        assert_eq!(
            replay.committed.value.reminder_leases,
            vec![first_lease.clone()]
        );

        harness
            .kernel
            .writer()
            .call({
                let lease_id = first_lease.lease_id.clone();
                move |connection| {
                    connection.execute(
                        "UPDATE core_reminder_leases SET claimed_at_ms = 0, expires_at_ms = 1 \
                         WHERE lease_id = ?1",
                        [lease_id],
                    )?;
                    Ok(())
                }
            })
            .expect("expire reminder lease");
        let reclaimed = apply(
            &harness,
            "claim-reminder-2",
            AutomationIntent::ClaimDueReminders {
                work_token: reminder_work_token(&harness),
                limit: 10,
                lease_duration_ms: 60_000,
            },
        )
        .expect("reclaim reminder");
        let second_lease = reclaimed.committed.value.reminder_leases[0].clone();
        assert_eq!(second_lease.attempt, 2);
        assert!(
            reclaimed
                .committed
                .receipt
                .affected_reminder_lease_ids
                .contains(&first_lease.lease_id)
        );
        apply(
            &harness,
            "complete-reminder-2",
            AutomationIntent::CompleteReminderLease {
                lease_id: second_lease.lease_id,
            },
        )
        .expect("complete reminder lease");
        let completed_plan = harness
            .kernel
            .readers()
            .read_default(|connection| {
                crate::automation::reminder::plan_due_work(connection, "library-1")
            })
            .expect("plan completed Reminder");
        assert!(!completed_plan.due_now);
        assert!(completed_plan.work_token.is_none());

        let context = project_context(&harness);
        let snoozed = apply_with_context(
            &harness,
            &context,
            "snooze-reminder",
            AutomationIntent::SnoozeReminder {
                page_id: "page:reminder".to_owned(),
                occurrence_start_ms: occurrence_start.timestamp_millis(),
                snooze_minutes: 1,
            },
        )
        .expect("snooze reminder");
        let snooze_id = snoozed.committed.value.reminder_snoozes[0].snooze_id;
        harness
            .kernel
            .writer()
            .call(move |connection| {
                connection.execute(
                    "UPDATE reminder_snoozes SET due_at = \
                       strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 second') WHERE id = ?1",
                    [snooze_id],
                )?;
                Ok(())
            })
            .expect("make snooze due");
        let snooze_claim = apply(
            &harness,
            "claim-snooze-1",
            AutomationIntent::ClaimDueReminders {
                work_token: reminder_work_token(&harness),
                limit: 10,
                lease_duration_ms: 60_000,
            },
        )
        .expect("claim due snooze");
        let snooze_lease = snooze_claim
            .committed
            .value
            .reminder_leases
            .iter()
            .find(|lease| lease.reminder_offset_minutes == -1)
            .expect("snooze lease")
            .clone();
        apply(
            &harness,
            "fail-snooze-1",
            AutomationIntent::FailReminderLease {
                lease_id: snooze_lease.lease_id,
                retry_delay_ms: Some(0),
                reason_code: "notification_unavailable".to_owned(),
            },
        )
        .expect("fail snooze delivery");
        let retried = apply(
            &harness,
            "claim-snooze-2",
            AutomationIntent::ClaimDueReminders {
                work_token: reminder_work_token(&harness),
                limit: 10,
                lease_duration_ms: 60_000,
            },
        )
        .expect("retry snooze delivery");
        let retried_snooze = retried
            .committed
            .value
            .reminder_leases
            .iter()
            .find(|lease| lease.reminder_offset_minutes == -1)
            .expect("retried snooze")
            .clone();
        assert_eq!(retried_snooze.attempt, 2);
        let completed = apply(
            &harness,
            "complete-snooze-2",
            AutomationIntent::CompleteReminderLease {
                lease_id: retried_snooze.lease_id,
            },
        )
        .expect("complete snooze");
        assert!(
            completed
                .committed
                .value
                .reminder_snoozes
                .iter()
                .all(|snooze| snooze.consumed_at_ms.is_some())
        );

        let lease_snapshot = harness
            .module
            .read(
                &context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::ReminderLeases {
                        include_settled: Some(true),
                        window: nodex_core_contracts::collection::CollectionWindowRequest {
                            after: None,
                            first: Some(20),
                        },
                    },
                },
            )
            .expect("read reminder leases");
        let AutomationReadValue::ReminderLeases { window } = lease_snapshot.value else {
            panic!("reminder lease snapshot");
        };
        let items = window.items;
        assert_eq!(items.len(), 4);
    }

    #[test]
    fn one_chat_holds_several_active_heartbeats_and_archiving_it_pauses_each() {
        use nodex_core_contracts::workspace::{ProjectSessionIntent, ProjectWorkspaceIntent};
        let harness = harness();
        seed_session(&harness, "daily");
        let heartbeat = |rrule: &str| {
            let mut input = definition();
            input.kind = AutomationExecutionKind::Heartbeat;
            input.project_id = None;
            input.cwds = None;
            input.target_session_id = Some("daily".to_owned());
            input.trigger = AutomationTriggerInput::Clock {
                rrule: rrule.to_owned(),
                timezone: Some("UTC".to_owned()),
            };
            input
        };
        for (id, rrule) in [
            ("morning", "FREQ=DAILY;BYHOUR=8;BYMINUTE=30"),
            ("midday", "FREQ=DAILY;BYHOUR=13;BYMINUTE=0"),
        ] {
            apply(
                &harness,
                &format!("create:{id}"),
                AutomationIntent::CreateAutomation {
                    automation_id: id.to_owned(),
                    automation: heartbeat(rrule),
                },
            )
            .unwrap();
        }
        let mut evening = heartbeat("FREQ=DAILY;BYHOUR=21;BYMINUTE=30");
        evening.initial_status =
            Some(nodex_core_contracts::automation::AutomationInitialStatus::Paused);
        apply(
            &harness,
            "create:evening",
            AutomationIntent::CreateAutomation {
                automation_id: "evening".into(),
                automation: evening,
            },
        )
        .unwrap();
        apply(
            &harness,
            "resume:evening",
            AutomationIntent::UpdateAutomation {
                automation_id: "evening".into(),
                status: AutomationStatus::Active,
                expected_revision: 1,
                automation: heartbeat("FREQ=DAILY;BYHOUR=21;BYMINUTE=30"),
            },
        )
        .unwrap();
        let statuses = || {
            harness
                .kernel
                .readers()
                .read_default(|connection| {
                    Ok(connection
                        .prepare(
                            "SELECT status FROM automations WHERE target_session_id='daily' ORDER BY automation_id",
                        )?
                        .query_map([], |row| row.get::<_, String>(0))?
                        .collect::<rusqlite::Result<Vec<_>>>()?)
                })
                .unwrap()
        };
        assert_eq!(statuses(), ["ACTIVE", "ACTIVE", "ACTIVE"]);
        ProjectWorkspaceModule::new("profile-1", "library-1", &harness.kernel)
            .unwrap()
            .apply(
                &harness.context,
                ModuleApplyRequest {
                    contract_version: nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                    operation_id: "archive-daily".to_owned(),
                    store_epoch: harness.store_epoch.clone(),
                    intent: ProjectWorkspaceIntent::MutateSession {
                        session_id: "daily".into(),
                        intent: ProjectSessionIntent::SetArchived { archived: true },
                    },
                },
            )
            .unwrap();
        assert_eq!(statuses(), ["PAUSED", "PAUSED", "PAUSED"]);
    }

    #[test]
    fn target_session_archive_pauses_and_fences_heartbeat_while_restore_keeps_it_paused() {
        use nodex_core_contracts::workspace::{ProjectSessionIntent, ProjectWorkspaceIntent};
        let harness = harness();
        seed_session(&harness, "heartbeat-target");
        seed_session(&harness, "other-target");
        for (id, target) in [
            ("heartbeat", "heartbeat-target"),
            ("other-heartbeat", "other-target"),
        ] {
            let mut input = definition();
            input.kind = AutomationExecutionKind::Heartbeat;
            input.project_id = None;
            input.cwds = None;
            input.target_session_id = Some(target.to_owned());
            apply(
                &harness,
                &format!("create:{id}"),
                AutomationIntent::CreateAutomation {
                    automation_id: id.to_owned(),
                    automation: input,
                },
            )
            .unwrap();
        }
        let force_due = || {
            harness
                .kernel
                .writer()
                .call(|connection| {
                    connection.execute(
                        "UPDATE automations SET next_run_at=0 WHERE automation_id='heartbeat'",
                        [],
                    )?;
                    Ok(())
                })
                .unwrap()
        };
        force_due();
        let claimed = apply(
            &harness,
            "claim-heartbeat",
            AutomationIntent::ClaimDue {
                work_token: definition_work_token(&harness),
                limit: 10,
                lease_duration_ms: 60_000,
            },
        )
        .unwrap()
        .committed
        .value
        .claimed_leases
        .remove(0);
        let workspace =
            ProjectWorkspaceModule::new("profile-1", "library-1", &harness.kernel).unwrap();
        let workspace_apply = |operation: &str, intent| {
            workspace
                .apply(
                    &harness.context,
                    ModuleApplyRequest {
                        contract_version: nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                        operation_id: operation.to_owned(),
                        store_epoch: harness.store_epoch.clone(),
                        intent,
                    },
                )
                .unwrap()
        };
        harness.kernel.writer().call(|connection| {
            connection.execute_batch("CREATE TEMP TRIGGER fail_target_workspace_receipt BEFORE INSERT ON core_module_receipts
              WHEN NEW.operation_id='archive-target' BEGIN SELECT RAISE(ABORT, 'target lifecycle receipt fault'); END;")?;
            Ok(())
        }).unwrap();
        let archive_intent = ProjectWorkspaceIntent::MutateSession {
            session_id: "heartbeat-target".into(),
            intent: ProjectSessionIntent::SetArchived { archived: true },
        };
        assert!(
            workspace
                .apply(
                    &harness.context,
                    ModuleApplyRequest {
                        contract_version: nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                        operation_id: "archive-target".into(),
                        store_epoch: harness.store_epoch.clone(),
                        intent: archive_intent.clone(),
                    }
                )
                .is_err()
        );
        let rolled_back = harness.kernel.readers().read_default(|connection| {
            Ok(connection.query_row("SELECT session.archived, automation.status, automation.automation_revision,
              (SELECT count(*) FROM change_log WHERE operation_id='archive-target'), lease.status
              FROM project_sessions session, automations automation, automation_execution_leases lease
              WHERE session.id='heartbeat-target' AND automation.automation_id='heartbeat' AND lease.lease_id=?1",
              [&claimed.lease_id], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?, row.get::<_, i64>(3)?, row.get::<_, String>(4)?)))?)
        }).unwrap();
        assert_eq!(rolled_back, (0, "ACTIVE".into(), 1, 0, "claimed".into()));
        harness
            .kernel
            .writer()
            .call(|connection| {
                connection.execute_batch("DROP TRIGGER fail_target_workspace_receipt")?;
                Ok(())
            })
            .unwrap();
        let archived = workspace_apply(
            "archive-target",
            ProjectWorkspaceIntent::MutateSession {
                session_id: "heartbeat-target".into(),
                intent: ProjectSessionIntent::SetArchived { archived: true },
            },
        );
        let lifecycle_events = harness.kernel.readers().read_default(|connection| {
            let sequences = connection.prepare("SELECT seq FROM change_log WHERE operation_id='archive-target' ORDER BY seq")?
                .query_map([], |row| row.get::<_, i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            sequences.into_iter().map(|sequence| crate::infrastructure::event_log::load_committed_event_by_sequence(connection, sequence))
                .collect::<Result<Vec<_>, _>>()
        }).unwrap();
        assert_eq!(lifecycle_events.len(), 2);
        let effect_commits = harness.kernel.readers().read_default(|connection| {
            Ok(connection.prepare("SELECT commit_seq FROM local_commit_effects WHERE change_log_seq IN
              (SELECT seq FROM change_log WHERE operation_id='archive-target') ORDER BY effect_order")?
                .query_map([], |row| row.get::<_, i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?)
        }).unwrap();
        assert_eq!(effect_commits, vec![archived.committed.commit_seq; 2]);
        let heartbeat_delta = lifecycle_events
            .iter()
            .find_map(|event| match &event.payload {
                nodex_core_contracts::events::CoreModuleEventPayload::Automation(delta) => {
                    Some(delta)
                }
                _ => None,
            })
            .expect("canonical Automation delta beside Workspace delta");
        assert_eq!(heartbeat_delta.automation_ids, vec!["heartbeat"]);
        assert_eq!(heartbeat_delta.lease_ids, vec![claimed.lease_id.clone()]);
        let read_definition = |id: &str| {
            let read = harness
                .module
                .read(
                    &harness.context,
                    ModuleReadRequest {
                        contract_version: AUTOMATION_CONTRACT_VERSION,
                        read: AutomationRead::Automation {
                            automation_id: id.to_owned(),
                        },
                    },
                )
                .unwrap();
            let AutomationReadValue::Automation { item } = read.value else {
                panic!("definition")
            };
            item.unwrap()
        };
        let paused = read_definition("heartbeat");
        assert_eq!(paused.status, AutomationStatus::Paused);
        assert_eq!(paused.automation_revision, 2);
        assert_eq!(next_run(&paused), None);
        assert_eq!(
            read_definition("other-heartbeat").status,
            AutomationStatus::Active
        );
        let lease = harness
            .kernel
            .readers()
            .read_default(|connection| super::read_lease(connection, &claimed.lease_id))
            .unwrap()
            .unwrap();
        assert_eq!(lease.status, AutomationLeaseStatus::Cancelled);
        assert_eq!(
            lease.reason_code.as_deref(),
            Some("target_session_archived")
        );
        assert!(
            apply(
                &harness,
                "late-heartbeat-settlement",
                AutomationIntent::CompleteLease {
                    lease_id: claimed.lease_id.clone(),
                }
            )
            .is_err()
        );
        workspace_apply(
            "restore-target",
            ProjectWorkspaceIntent::MutateSession {
                session_id: "heartbeat-target".into(),
                intent: ProjectSessionIntent::SetArchived { archived: false },
            },
        );
        assert_eq!(read_definition("heartbeat"), paused);
        let resumed = apply(
            &harness,
            "resume-heartbeat",
            AutomationIntent::UpdateAutomation {
                automation_id: "heartbeat".into(),
                status: AutomationStatus::Active,
                expected_revision: 2,
                automation: {
                    let mut input = definition();
                    input.kind = AutomationExecutionKind::Heartbeat;
                    input.project_id = None;
                    input.cwds = None;
                    input.target_session_id = Some("heartbeat-target".into());
                    input
                },
            },
        )
        .unwrap();
        assert_eq!(
            resumed.committed.value.automations[0].automation_revision,
            3
        );
        force_due();
        let next = apply(
            &harness,
            "claim-resumed-heartbeat",
            AutomationIntent::ClaimDue {
                work_token: definition_work_token(&harness),
                limit: 10,
                lease_duration_ms: 60_000,
            },
        )
        .unwrap()
        .committed
        .value
        .claimed_leases
        .remove(0);
        assert_ne!(next.dispatch_id, claimed.dispatch_id);
        workspace_apply(
            "delete-target",
            ProjectWorkspaceIntent::DeleteSession {
                session_id: "heartbeat-target".into(),
            },
        );
        let deleted = read_definition("heartbeat");
        assert_eq!(deleted.status, AutomationStatus::Deleted);
        assert_eq!(deleted.automation_revision, 4);
        assert_eq!(next_run(&deleted), None);
        let lease = harness
            .kernel
            .readers()
            .read_default(|connection| super::read_lease(connection, &next.lease_id))
            .unwrap()
            .unwrap();
        assert_eq!(lease.status, AutomationLeaseStatus::Cancelled);
        assert_eq!(lease.reason_code.as_deref(), Some("target_session_deleted"));
        assert_eq!(read_definition("other-heartbeat").automation_revision, 1);
    }
    #[test]
    fn observe_records_one_overdue_clock_decision_without_work() {
        let harness = harness();
        let mut automation = definition();
        automation.mode = Some(AutomationMode::DryRun);
        apply(
            &harness,
            "observe-create",
            AutomationIntent::CreateAutomation {
                automation_id: "observe".into(),
                automation,
            },
        )
        .unwrap();
        let before = harness
            .kernel
            .writer()
            .call(|c| {
                Ok((
                    c.query_row("SELECT count(*) FROM pages", [], |r| r.get::<_, i64>(0))?,
                    c.query_row("SELECT count(*) FROM project_sessions", [], |r| {
                        r.get::<_, i64>(0)
                    })?,
                ))
            })
            .unwrap();
        harness
            .kernel
            .writer()
            .call(|c| {
                c.execute(
                    "UPDATE automations SET next_run_at=0 WHERE automation_id='observe'",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        let result = apply(
            &harness,
            "observe-due",
            AutomationIntent::ClaimDue {
                work_token: definition_work_token(&harness),
                limit: 10,
                lease_duration_ms: 60000,
            },
        )
        .unwrap();
        assert!(result.committed.value.claimed_leases.is_empty());
        assert_eq!(result.committed.value.automations.len(), 1);
        let decision = decisions(&harness, "observe").remove(0);
        assert_eq!(decision.first_due_at_ms, Some(0));
        assert_eq!(
            decision.outcome,
            nodex_core_contracts::automation::AutomationOccurrenceOutcome::DryRun
        );
        harness.kernel.writer().call(move |c| {
            assert_eq!(c.query_row("SELECT count(*) FROM automation_decisions WHERE automation_id='observe' AND mode='dry_run' AND status='completed'",[],|r|r.get::<_,i64>(0))?,1);
            assert_eq!(c.query_row("SELECT count(*) FROM automation_clock_triggers WHERE automation_id='observe'",[],|r|r.get::<_,i64>(0))?,1);
            assert_eq!(c.query_row("SELECT count(*) FROM automation_execution_leases",[],|r|r.get::<_,i64>(0))?,0);
            assert_eq!(c.query_row("SELECT count(*) FROM inbox_proposals",[],|r|r.get::<_,i64>(0))?,0);
            assert_eq!((c.query_row("SELECT count(*) FROM pages",[],|r|r.get::<_,i64>(0))?,c.query_row("SELECT count(*) FROM project_sessions",[],|r|r.get::<_,i64>(0))?),before);
            assert!(c.query_row("SELECT next_run_at>CAST(unixepoch('subsec')*1000 AS INTEGER) FROM automations WHERE automation_id='observe'",[],|r|r.get::<_,bool>(0))?);
            Ok(())
        }).unwrap();
    }
    #[test]
    fn prepared_clock_auto_requires_the_current_owner_grant_at_execution() {
        for mode in [AutomationMode::Run, AutomationMode::AskFirst] {
            let harness = harness();
            let mut automation = definition();
            automation.project_id = None;
            automation.cwds = None;
            automation.execution_environment = Some(AutomationExecutionEnvironment::Local);
            automation.mode = Some(AutomationMode::Run);
            apply(
                &harness,
                "create-clock",
                AutomationIntent::CreateAutomation {
                    automation_id: "clock".into(),
                    automation: automation.clone(),
                },
            )
            .unwrap();
            harness
                .kernel
                .writer()
                .call(|c| {
                    c.execute(
                        "UPDATE automations SET next_run_at=0 WHERE automation_id='clock'",
                        [],
                    )?;
                    Ok(())
                })
                .unwrap();
            let claim = apply(
                &harness,
                "claim-clock",
                AutomationIntent::ClaimDue {
                    work_token: definition_work_token(&harness),
                    limit: 1,
                    lease_duration_ms: 60_000,
                },
            )
            .unwrap();
            let lease = &claim.committed.value.claimed_leases[0];
            assert!(lease.admission.is_none());
            apply(
                &harness,
                "prepare-clock",
                AutomationIntent::BeginRun {
                    run_id: "prepared-clock".into(),
                    automation_id: "clock".into(),
                    dispatch_id: Some(lease.dispatch_id.clone()),
                    session_id: None,
                    session_title: None,
                    source_cwd: None,
                    message_id: None,
                    notification_policy: Default::default(),
                    agent_selection: None,
                },
            )
            .unwrap();
            let admitted = || {
                harness
                    .module
                    .read(
                        &harness.context,
                        ModuleReadRequest {
                            contract_version: AUTOMATION_CONTRACT_VERSION,
                            read: AutomationRead::AutomationExecutionAdmission {
                                run_id: "prepared-clock".into(),
                                lease_id: lease.lease_id.clone(),
                                dispatch_id: lease.dispatch_id.clone(),
                            },
                        },
                    )
                    .unwrap()
                    .value
            };
            assert!(matches!(
                admitted(),
                AutomationReadValue::AutomationExecutionAdmission { valid: true }
            ));
            automation.mode = Some(mode);
            automation.prompt = Some("The Owner changed this action".into());
            apply(
                &harness,
                "edit-clock",
                AutomationIntent::UpdateAutomation {
                    automation_id: "clock".into(),
                    expected_revision: 1,
                    status: AutomationStatus::Active,
                    automation,
                },
            )
            .unwrap();
            // The Run and lease already exist; their old snapshot cannot retain
            // standing Run authority after the Owner edits or revokes it.
            assert!(matches!(
                admitted(),
                AutomationReadValue::AutomationExecutionAdmission { valid: false }
            ));
        }
    }

    #[test]
    fn manual_automation_runs_keep_frozen_action_exact_message_policy_and_one_work_page() {
        let harness = harness();
        let mut automation = definition();
        automation.project_id = None;
        automation.cwds = None;
        automation.model = None;
        automation.reasoning_effort = None;
        automation.service_tier = None;
        automation.execution_environment = Some(AutomationExecutionEnvironment::Local);
        apply(
            &harness,
            "manual-create",
            AutomationIntent::CreateAutomation {
                automation_id: "manual".into(),
                automation,
            },
        )
        .unwrap();
        let command = AutomationIntent::DispatchNow {
            automation_id: "manual".into(),
        };
        apply(&harness, "manual-dispatch", command.clone()).unwrap();
        assert!(
            apply(&harness, "manual-dispatch", command)
                .unwrap()
                .committed
                .receipt
                .mutation
                .duplicate
        );
        let decision = decisions(&harness, "manual").remove(0);
        assert_eq!(
            decision.trigger,
            nodex_core_contracts::automation::AutomationTriggerKind::Manual
        );
        assert_eq!(decision.first_due_at_ms, None);
        assert!(decision.occurred_at_ms > 0);
        let claim = apply(
            &harness,
            "manual-claim",
            AutomationIntent::ClaimDue {
                work_token: definition_work_token(&harness),
                limit: 10,
                lease_duration_ms: 60000,
            },
        )
        .unwrap();
        let lease = &claim.committed.value.claimed_leases[0];
        assert_eq!(
            lease.execution_automation.as_ref().unwrap().prompt,
            "Prepare the report"
        );
        assert!(lease.admission.as_ref().unwrap().page_id.is_none());
        let begun = apply(
            &harness,
            "manual-begin",
            AutomationIntent::BeginRun {
                agent_selection: Some(nodex_core_contracts::library::AgentWorkSelection {
                    instance_id: "codex".into(),
                    model: "resolved-default".into(),
                    effort: Some("high".into()),
                }),
                run_id: "manual-run".into(),
                automation_id: "manual".into(),
                dispatch_id: Some(lease.dispatch_id.clone()),
                session_id: None,
                session_title: None,
                source_cwd: None,
                message_id: Some("message:manual".into()),
                notification_policy: AutomationNotificationPolicy::WhenReported,
            },
        )
        .unwrap();
        assert_eq!(
            begun.committed.value.runs[0]
                .agent_selection
                .as_ref()
                .unwrap()
                .model,
            "resolved-default"
        );
        let changed = apply(
            &harness,
            "changed-run-selection",
            AutomationIntent::BeginRun {
                agent_selection: Some(nodex_core_contracts::library::AgentWorkSelection {
                    instance_id: "codex".into(),
                    model: "different-model".into(),
                    effort: None,
                }),
                run_id: "manual-run".into(),
                automation_id: "manual".into(),
                dispatch_id: Some(lease.dispatch_id.clone()),
                session_id: None,
                session_title: None,
                source_cwd: None,
                message_id: Some("message:manual".into()),
                notification_policy: AutomationNotificationPolicy::WhenReported,
            },
        )
        .unwrap_err();
        assert_eq!(
            changed.code,
            nodex_core_contracts::CoreErrorCode::IdempotencyKeyReused
        );
        let page = begun.committed.value.runs[0].page_id.clone().unwrap();
        harness.kernel.writer().call(move |c| {
            let work:String=c.query_row("SELECT value_json FROM block_properties WHERE block_id=?1 AND property_key='work'",[page],|r|r.get(0))?;
            let work:nodex_core_contracts::library::PageWork=serde_json::from_str(&work).unwrap();
            assert!(!work.auto_start);assert!(matches!(work.assignee,Some(nodex_core_contracts::library::PageAssignee::Agent{..})));
            assert_eq!(c.query_row("SELECT count(*) FROM automation_decisions WHERE admitted_at_ms IS NOT NULL AND page_id IS NULL",[],|r|r.get::<_,i64>(0))?,1);
            assert_eq!(c.query_row("SELECT count(*) FROM inbox_entries",[],|r|r.get::<_,i64>(0))?,0);Ok(())
        }).unwrap();
        let policy = harness
            .module
            .read(
                &harness.context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::AutomationNotificationPolicy {
                        message_id: "message:manual".into(),
                    },
                },
            )
            .unwrap();
        assert!(matches!(
            policy.value,
            AutomationReadValue::AutomationNotificationPolicy {
                policy: Some(AutomationNotificationPolicy::WhenReported)
            }
        ));
        let admission = |lease_id: String| {
            harness
                .module
                .read(
                    &harness.context,
                    ModuleReadRequest {
                        contract_version: AUTOMATION_CONTRACT_VERSION,
                        read: AutomationRead::AutomationExecutionAdmission {
                            run_id: "manual-run".into(),
                            lease_id,
                            dispatch_id: lease.dispatch_id.clone(),
                        },
                    },
                )
                .unwrap()
                .value
        };
        assert!(matches!(
            admission(lease.lease_id.clone()),
            AutomationReadValue::AutomationExecutionAdmission { valid: true }
        ));
        assert!(matches!(
            admission("other-lease".into()),
            AutomationReadValue::AutomationExecutionAdmission { valid: false }
        ));
        let mut edited = definition();
        edited.project_id = None;
        edited.cwds = None;
        edited.execution_environment = Some(AutomationExecutionEnvironment::Local);
        edited.prompt = Some("A later manual action".into());
        edited.mode = Some(AutomationMode::AskFirst);
        apply(
            &harness,
            "edit-manual-after-admission",
            AutomationIntent::UpdateAutomation {
                automation_id: "manual".into(),
                expected_revision: 1,
                status: AutomationStatus::Active,
                automation: edited,
            },
        )
        .unwrap();
        assert!(matches!(
            admission(lease.lease_id.clone()),
            AutomationReadValue::AutomationExecutionAdmission { valid: true }
        ));
        let failed = apply(
            &harness,
            "manual-unbound-failure",
            AutomationIntent::SettleRun {
                run_id: "manual-run".into(),
                expected_revision: 1,
                state: AutomationRunState::Failed,
                summary: None,
            },
        )
        .unwrap();
        assert!(failed.committed.value.runs[0].page_id.is_none());
        let erased = begun.committed.value.runs[0].page_id.clone().unwrap();
        harness
            .kernel
            .readers()
            .read_default(move |c| {
                assert!(!c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM blocks WHERE id=?1 AND lifecycle='active')",
                    [erased],
                    |r| r.get::<_, bool>(0)
                )?);
                Ok(())
            })
            .unwrap();
        apply(
            &harness,
            "pause-manual",
            AutomationIntent::SetAutomationStatus {
                automation_id: "manual".into(),
                expected_revision: 2,
                status: AutomationStatus::Paused,
            },
        )
        .unwrap();
        assert!(matches!(
            admission(lease.lease_id.clone()),
            AutomationReadValue::AutomationExecutionAdmission { valid: false }
        ));
    }

    fn script_definition(mode: AutomationMode) -> AutomationInput {
        AutomationInput {
            trigger: AutomationTriggerInput::Script {
                command: "scripts/new-issues.sh".to_owned(),
                interval_ms: 300_000,
                working_directory: None,
            },
            mode: Some(mode),
            ..definition()
        }
    }

    fn script_work(
        harness: &Harness,
    ) -> Vec<nodex_core_contracts::automation::AutomationScriptTriggerWork> {
        let snapshot = harness
            .module
            .read(
                &harness.context,
                ModuleReadRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    read: AutomationRead::ScriptTriggers,
                },
            )
            .expect("script work list");
        let AutomationReadValue::ScriptTriggers { items } = snapshot.value else {
            panic!("script triggers response")
        };
        items
    }

    fn script_records(ids: &[&str]) -> nodex_core_contracts::automation::AutomationScriptCheck {
        nodex_core_contracts::automation::AutomationScriptCheck::Records {
            records: ids
                .iter()
                .map(
                    |id| nodex_core_contracts::automation::AutomationScriptRecord {
                        id: (*id).to_owned(),
                        title: Some(format!("Issue {id}")),
                        url: Some(format!("https://issues.example/{id}")),
                        body: None,
                    },
                )
                .collect(),
        }
    }

    fn check_script(
        harness: &Harness,
        operation_id: &str,
        automation_id: &str,
        trigger_revision: i64,
        check: nodex_core_contracts::automation::AutomationScriptCheck,
    ) -> crate::automation::AutomationApplyOutcome {
        apply(
            harness,
            operation_id,
            AutomationIntent::RecordScriptCheck {
                automation_id: automation_id.to_owned(),
                trigger_revision,
                check,
            },
        )
        .expect("record script check")
    }

    fn update_script(
        harness: &Harness,
        operation_id: &str,
        automation_id: &str,
        status: AutomationStatus,
        command: &str,
        interval_ms: u64,
    ) {
        let current = harness
            .kernel
            .readers()
            .read_default({
                let automation_id = automation_id.to_owned();
                move |connection| super::read_definition(connection, &automation_id)
            })
            .unwrap()
            .unwrap();
        let mut automation = script_definition(current.mode);
        automation.trigger = AutomationTriggerInput::Script {
            command: command.to_owned(),
            interval_ms,
            working_directory: None,
        };
        apply(
            harness,
            operation_id,
            AutomationIntent::UpdateAutomation {
                automation_id: automation_id.to_owned(),
                expected_revision: current.automation_revision,
                status,
                automation,
            },
        )
        .expect("update script Automation");
    }

    fn recorded_ids(harness: &Harness, automation_id: &str) -> Vec<String> {
        let mut ids = history(harness, automation_id, 50, None, false)
            .items
            .into_iter()
            .map(|occurrence| {
                assert_eq!(
                    occurrence.trigger,
                    nodex_core_contracts::automation::AutomationTriggerKind::Script
                );
                occurrence.record.expect("script record").id
            })
            .collect::<Vec<_>>();
        ids.sort();
        ids
    }

    #[test]
    fn a_script_record_fires_once_per_trigger_revision_across_restarts() {
        let harness = harness();
        apply(
            &harness,
            "create-script",
            AutomationIntent::CreateAutomation {
                automation_id: "issues".to_owned(),
                automation: script_definition(AutomationMode::DryRun),
            },
        )
        .expect("create script Automation");
        let work = script_work(&harness);
        assert_eq!(work.len(), 1);
        assert_eq!(
            work[0].working_directory,
            nodex_platform::fixture_path!("/workspace/report")
        );
        let first = work[0].trigger_revision;

        check_script(
            &harness,
            "check-1",
            "issues",
            first,
            script_records(&["a", "b", "a"]),
        );
        assert_eq!(recorded_ids(&harness, "issues"), ["a", "b"]);
        // Repeated output, a replayed report and a fresh Core never fire a seen record again.
        let replay = check_script(
            &harness,
            "check-1",
            "issues",
            first,
            script_records(&["a", "b", "a"]),
        );
        assert!(replay.committed.receipt.mutation.duplicate);
        let restarted =
            crate::automation::AutomationModule::new("profile-1", "library-1", &harness.kernel);
        restarted
            .apply(
                &harness.context,
                ModuleApplyRequest {
                    contract_version: AUTOMATION_CONTRACT_VERSION,
                    operation_id: "check-2".to_owned(),
                    store_epoch: harness.store_epoch.clone(),
                    intent: AutomationIntent::RecordScriptCheck {
                        automation_id: "issues".to_owned(),
                        trigger_revision: first,
                        check: script_records(&["b", "a", "c"]),
                    },
                },
            )
            .expect("check after restart");
        assert_eq!(recorded_ids(&harness, "issues"), ["a", "b", "c"]);
        let next_check = script_work(&harness)[0].next_check_at_ms;
        assert!(
            next_check > work[0].next_check_at_ms,
            "a check schedules the next one"
        );

        // Pausing, resuming and changing only the interval keep what the trigger has seen.
        update_script(
            &harness,
            "pause",
            "issues",
            AutomationStatus::Paused,
            "scripts/new-issues.sh",
            300_000,
        );
        assert!(script_work(&harness).is_empty());
        update_script(
            &harness,
            "resume",
            "issues",
            AutomationStatus::Active,
            "scripts/new-issues.sh",
            600_000,
        );
        assert_eq!(script_work(&harness)[0].trigger_revision, first);
        check_script(
            &harness,
            "check-3",
            "issues",
            first,
            script_records(&["a", "b", "c"]),
        );
        assert_eq!(recorded_ids(&harness, "issues").len(), 3);

        // A new command starts a new revision: its records are new, and a report from the
        // previous command changes nothing.
        update_script(
            &harness,
            "edit",
            "issues",
            AutomationStatus::Active,
            "scripts/other.sh",
            600_000,
        );
        let second = script_work(&harness)[0].trigger_revision;
        assert!(second > first);
        let stale = check_script(
            &harness,
            "check-stale",
            "issues",
            first,
            script_records(&["d"]),
        );
        assert!(stale.event.is_none());
        check_script(
            &harness,
            "check-4",
            "issues",
            second,
            script_records(&["a"]),
        );
        assert_eq!(recorded_ids(&harness, "issues"), ["a", "a", "b", "c"]);
    }

    #[test]
    fn script_records_run_or_wait_in_the_inbox_like_clock_occurrences() {
        use nodex_core_contracts::automation::{AutomationLeasePurpose, AutomationTriggerKind};
        let harness = harness();
        for (id, mode) in [
            ("run", AutomationMode::Run),
            ("ask", AutomationMode::AskFirst),
        ] {
            apply(
                &harness,
                &format!("create-{id}"),
                AutomationIntent::CreateAutomation {
                    automation_id: id.to_owned(),
                    automation: script_definition(mode),
                },
            )
            .expect("create script Automation");
        }
        let revision = |id: &str| {
            script_work(&harness)
                .into_iter()
                .find(|work| work.automation_id == id)
                .unwrap()
                .trigger_revision
        };
        check_script(
            &harness,
            "run-check",
            "run",
            revision("run"),
            script_records(&["1", "2"]),
        );
        check_script(
            &harness,
            "ask-check-1",
            "ask",
            revision("ask"),
            script_records(&["x"]),
        );
        check_script(
            &harness,
            "ask-check-2",
            "ask",
            revision("ask"),
            script_records(&["x", "y"]),
        );
        // Ask first keeps one waiting decision; later records join it.
        let waiting = decisions(&harness, "ask");
        assert_eq!(waiting.len(), 1);
        assert_eq!(waiting[0].missed_count, 1);

        let leases = apply(
            &harness,
            "claim-script-work",
            AutomationIntent::ClaimDue {
                work_token: definition_work_token(&harness),
                limit: 10,
                lease_duration_ms: 60_000,
            },
        )
        .expect("claim script decisions")
        .committed
        .value
        .claimed_leases;
        let mut runs = leases
            .iter()
            .filter(|lease| lease.automation_id == "run")
            .map(|lease| {
                assert_eq!(lease.purpose, AutomationLeasePurpose::Run);
                assert_eq!(lease.trigger, AutomationTriggerKind::Script);
                assert_eq!(
                    lease.admission.as_ref().expect("standing admission").prompt,
                    "Prepare the report"
                );
                lease
                    .script_records
                    .iter()
                    .map(|record| record.id.clone())
                    .collect::<Vec<_>>()
            })
            .collect::<Vec<_>>();
        runs.sort();
        assert_eq!(runs, [vec!["1".to_owned()], vec!["2".to_owned()]]);
        let hold = leases
            .iter()
            .find(|lease| lease.automation_id == "ask")
            .expect("Ask first places its record in the Inbox");
        assert_eq!(hold.purpose, AutomationLeasePurpose::Hold);
        assert_eq!(
            hold.script_records
                .iter()
                .map(|record| record.id.as_str())
                .collect::<Vec<_>>(),
            ["x", "y"]
        );
        // Placing it in the Inbox never moves the trigger's checks.
        let before = script_work(&harness);
        apply(
            &harness,
            "fail-hold",
            AutomationIntent::FailLease {
                lease_id: hold.lease_id.clone(),
                retry_delay_ms: Some(1_000),
                failure: nodex_core_contracts::automation::AutomationFailure {
                    stage: nodex_core_contracts::automation::AutomationFailureStage::Admission,
                    code: nodex_core_contracts::automation::AutomationFailureCode::Unknown,
                    params: Default::default(),
                    detail: None,
                },
            },
        )
        .expect("retry the Inbox placement");
        assert_eq!(script_work(&harness), before);
        assert_eq!(
            decisions(&harness, "ask")[0].outcome,
            nodex_core_contracts::automation::AutomationOccurrenceOutcome::Waiting
        );
    }

    #[test]
    fn repeated_script_failures_open_the_problem_and_a_clean_check_resolves_it() {
        use nodex_core_contracts::automation::{AutomationFailureCode, AutomationScriptCheck};
        let harness = harness();
        apply(
            &harness,
            "create-script",
            AutomationIntent::CreateAutomation {
                automation_id: "issues".to_owned(),
                automation: script_definition(AutomationMode::DryRun),
            },
        )
        .expect("create script Automation");
        let revision = script_work(&harness)[0].trigger_revision;
        let problem = || {
            let snapshot = harness
                .module
                .read(
                    &harness.context,
                    ModuleReadRequest {
                        contract_version: AUTOMATION_CONTRACT_VERSION,
                        read: AutomationRead::AutomationAttention,
                    },
                )
                .unwrap();
            let AutomationReadValue::AutomationAttention { items, .. } = snapshot.value else {
                panic!("attention")
            };
            items
                .into_iter()
                .find(|item| item.automation_id == "issues")
                .unwrap()
                .problem
        };
        let fail = |operation: &str| {
            check_script(
                &harness,
                operation,
                "issues",
                revision,
                AutomationScriptCheck::Failed {
                    error: "exited with status 2: could not resolve host".to_owned(),
                },
            )
            .committed
            .value
            .problem_opened
        };
        assert!(fail("fail-1").is_none());
        assert!(fail("fail-2").is_none());
        assert!(problem().is_none(), "one flaky check opens nothing");
        let opened = fail("fail-3").expect("the third failure in a row opens the Problem");
        assert_eq!(opened.automation_id, "issues");
        let open = problem().expect("open Problem");
        assert_eq!(open.consecutive_failures, 3);
        assert_eq!(open.failure.code, AutomationFailureCode::ScriptFailed);
        assert_eq!(
            open.failure.params.get("error").map(String::as_str),
            Some("exited with status 2: could not resolve host")
        );
        assert!(fail("fail-4").is_none(), "an open Problem notifies once");
        check_script(
            &harness,
            "clean",
            "issues",
            revision,
            AutomationScriptCheck::Nothing,
        );
        assert!(problem().is_none());
    }

    #[test]
    fn a_failed_run_opens_and_announces_the_problem_a_flaky_check_began() {
        use nodex_core_contracts::automation::{
            AutomationFailure, AutomationFailureCode, AutomationFailureStage, AutomationScriptCheck,
        };
        let harness = harness();
        apply(
            &harness,
            "create-script",
            AutomationIntent::CreateAutomation {
                automation_id: "issues".to_owned(),
                automation: script_definition(AutomationMode::Run),
            },
        )
        .expect("create script Automation");
        let revision = script_work(&harness)[0].trigger_revision;
        let fail_check = |operation: &str| {
            check_script(
                &harness,
                operation,
                "issues",
                revision,
                AutomationScriptCheck::Failed {
                    error: "exited with status 2".to_owned(),
                },
            )
            .committed
            .value
            .problem_opened
        };
        check_script(
            &harness,
            "new-record",
            "issues",
            revision,
            script_records(&["1"]),
        );
        assert!(fail_check("flaky-check").is_none());
        let lease = apply(
            &harness,
            "claim",
            AutomationIntent::ClaimDue {
                work_token: definition_work_token(&harness),
                limit: 1,
                lease_duration_ms: 60_000,
            },
        )
        .expect("claim the run")
        .committed
        .value
        .claimed_leases
        .remove(0);
        let opened = apply(
            &harness,
            "fail-run",
            AutomationIntent::FailLease {
                lease_id: lease.lease_id,
                retry_delay_ms: None,
                failure: AutomationFailure {
                    stage: AutomationFailureStage::Admission,
                    code: AutomationFailureCode::ModelOff,
                    params: Default::default(),
                    detail: None,
                },
            },
        )
        .expect("fail the run")
        .committed
        .value
        .problem_opened;
        assert_eq!(
            opened
                .expect("the failed run opens the Problem")
                .automation_id,
            "issues"
        );
        assert!(
            fail_check("later-check").is_none(),
            "an open Problem notifies once"
        );
    }

    #[test]
    fn a_script_trigger_runs_in_its_projects_folder() {
        let harness = harness();
        let mut outside = script_definition(AutomationMode::DryRun);
        outside.trigger = AutomationTriggerInput::Script {
            command: "true".to_owned(),
            interval_ms: 60_000,
            working_directory: Some(nodex_platform::fixture_path!("/elsewhere").to_owned()),
        };
        let mut projectless = script_definition(AutomationMode::DryRun);
        projectless.project_id = None;
        projectless.cwds = None;
        projectless.execution_environment = Some(AutomationExecutionEnvironment::Local);
        let mut too_often = script_definition(AutomationMode::DryRun);
        too_often.trigger = AutomationTriggerInput::Script {
            command: "true".to_owned(),
            interval_ms: 1_000,
            working_directory: None,
        };
        for (operation, automation) in [
            ("outside", outside),
            ("projectless", projectless),
            ("too-often", too_often),
        ] {
            let error = apply(
                &harness,
                operation,
                AutomationIntent::CreateAutomation {
                    automation_id: operation.to_owned(),
                    automation,
                },
            )
            .expect_err("invalid script trigger");
            assert_eq!(
                error.code,
                nodex_core_contracts::CoreErrorCode::InvalidInput
            );
        }
    }
}
