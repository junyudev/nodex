use std::collections::BTreeSet;

use nodex_core_contracts::BoundModuleContext;
use nodex_core_contracts::automation::{
    AutomationExecutionKind, AutomationHistoricalRunInput, AutomationIntent,
    AutomationNotificationPolicy, AutomationRun, AutomationRunBulkResult, AutomationRunState,
    AutomationTrigger,
};
use nodex_core_contracts::collection::{
    CollectionWindow, CollectionWindowAuthority, CollectionWindowRequest,
};
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

use crate::infrastructure::collection_window::{WindowCandidate, assemble, normalize_request};
use crate::infrastructure::cursor::{
    self, CollectionCursorSubject, CursorDirection, KeysetCoordinate, KeysetValue,
};
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

const MAX_ID_LENGTH: usize = 512;
const MAX_BULK_RUNS: usize = 1_000;
const MAX_TITLE_BYTES: usize = 16 * 1024;
pub(super) struct RunMutationEffects {
    pub operation_kind: &'static str,
    pub automation_ids: Vec<String>,
    pub runs: Vec<AutomationRun>,
    pub deleted_run_ids: Vec<String>,
    pub run_ids: Vec<String>,
    pub bulk: Option<AutomationRunBulkResult>,
    pub committed_at: String,
}

pub(super) fn read_run(
    connection: &Connection,
    run_id: &str,
) -> Result<Option<AutomationRun>, StoreError> {
    validate_id("run_id", run_id)?;
    let run = connection
        .query_row(
            "SELECT run_id, automation_id, run_revision, state, read_at, session_title, source_cwd, summary, settled_at_ms, notification_policy, created_at, updated_at, session_id, dispatch_id, page_id, agent_selection_json, maintained_page_id \
             FROM automation_execution_runs WHERE run_id = ?1",
            [run_id],
            run_from_row,
        )
        .optional()
        .map_err(|_| corrupt("Automation run column types are invalid"))?;
    run.map(|run| validate_run(connection, run)).transpose()
}

pub(super) fn read_runs_window(
    connection: &Connection,
    library_id: &str,
    commit_head: i64,
    automation_id: Option<&str>,
    include_archived: bool,
    request: &CollectionWindowRequest,
) -> Result<CollectionWindow<AutomationRun>, StoreError> {
    if let Some(automation_id) = automation_id {
        validate_id("automation_id", automation_id)?;
    }
    let normalized = normalize_request(request)?;
    let fingerprint = cursor::query_fingerprint(&(
        "automation_runs_session_v2",
        automation_id,
        include_archived,
    ))?;
    let subject = CollectionCursorSubject {
        kind: "automation_runs",
        library_id,
        query_fingerprint: &fingerprint,
    };
    let after = normalized
        .after
        .map(|encoded| cursor::decode(connection, encoded, subject))
        .transpose()?
        .map(|(direction, coordinate)| {
            if direction != CursorDirection::Forward || coordinate.values.len() != 1 {
                return Err(invalid("Automation run cursor is incompatible"));
            }
            let [
                KeysetValue::Integer {
                    value: created_at_ms,
                },
            ] = coordinate.values.as_slice()
            else {
                return Err(invalid("Automation run cursor coordinate is invalid"));
            };
            Ok((*created_at_ms, coordinate.stable_id))
        })
        .transpose()?;
    let mut statement = connection.prepare(
        "SELECT run_id, automation_id, run_revision, state, read_at, session_title, source_cwd, summary, settled_at_ms, notification_policy, created_at, updated_at, session_id, dispatch_id, page_id, agent_selection_json, maintained_page_id \
         FROM automation_execution_runs \
         WHERE (?1 IS NULL OR automation_id = ?1) AND (?2 OR NOT EXISTS(SELECT 1 FROM automation_decisions d WHERE d.dispatch_id=automation_execution_runs.dispatch_id AND d.archived_at_ms IS NOT NULL)) \
           AND (?3 IS NULL OR created_at < ?3 OR (created_at = ?3 AND run_id > ?4)) \
         ORDER BY created_at DESC, run_id LIMIT ?5",
    )?;
    let rows = statement
        .query_map(
            params![
                automation_id,
                include_archived,
                after.as_ref().map(|value| value.0),
                after.as_ref().map(|value| value.1.as_str()),
                i64::try_from(normalized.first + 1)
                    .map_err(|_| invalid("Automation run window size is invalid"))?,
            ],
            run_from_row,
        )?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| corrupt("Automation run column types are invalid"))?
        .into_iter()
        .map(|run| validate_run(connection, run))
        .collect::<Result<Vec<_>, _>>()?;
    let candidates = rows.into_iter().map(|item| WindowCandidate {
        coordinate: KeysetCoordinate {
            values: vec![KeysetValue::Integer {
                value: item.created_at_ms,
            }],
            stable_id: item.run_id.clone(),
        },
        item,
    });
    assemble(
        candidates,
        normalized.first,
        CollectionWindowAuthority {
            projection_revision: commit_head,
        },
        |coordinate| {
            cursor::mint(
                connection,
                subject,
                CursorDirection::Forward,
                coordinate.clone(),
            )
        },
    )
}

pub(super) fn apply(
    connection: &Connection,
    context: &BoundModuleContext,
    intent: &AutomationIntent,
) -> Result<RunMutationEffects, StoreError> {
    match intent {
        AutomationIntent::BeginRun {
            agent_selection,
            message_id,
            notification_policy,
            run_id,
            automation_id,
            dispatch_id,
            session_id,
            session_title,
            source_cwd,
        } => begin_run(
            connection,
            RunAdmission {
                run_id,
                automation_id,
                dispatch_id: dispatch_id.as_deref(),
                session_id: session_id.as_deref(),
                session_title: session_title.as_deref(),
                source_cwd: source_cwd.as_deref(),
                message_id: message_id.as_deref(),
                notification_policy: *notification_policy,
                agent_selection: agent_selection.as_ref(),
            },
        ),
        AutomationIntent::RecordHistoricalRun { run } => {
            record_historical_run(connection, context, run)
        }
        AutomationIntent::BindRunSession {
            run_id,
            session_id,
            expected_revision,
        } => bind_run_session(connection, run_id, session_id, *expected_revision),
        AutomationIntent::SetRunSessionTitle {
            run_id,
            expected_revision,
            session_title,
        } => set_session_title(
            connection,
            run_id,
            *expected_revision,
            session_title.as_deref(),
        ),
        AutomationIntent::SettleRun {
            run_id,
            expected_revision,
            state,
            summary,
        } => settle_run(
            connection,
            run_id,
            *expected_revision,
            *state,
            summary.as_deref(),
        ),
        AutomationIntent::SetRunReadState {
            run_id,
            expected_revision,
            read,
        } => set_read_state(connection, run_id, *expected_revision, *read),
        AutomationIntent::MarkAllRunsRead => mark_all_read(connection),
        AutomationIntent::ArchiveOccurrence { dispatch_id }
        | AutomationIntent::UnarchiveOccurrence { dispatch_id } => {
            validate_id("dispatch_id", dispatch_id)?;
            let (now, committed_at) = core_now(connection)?;
            let archive = matches!(intent, AutomationIntent::ArchiveOccurrence { .. });
            let automation_id=connection.query_row("UPDATE automation_decisions SET archived_at_ms=?2 WHERE dispatch_id=?1 RETURNING automation_id",params![dispatch_id,archive.then_some(now)],|r|r.get(0)).optional()?.ok_or_else(||not_found("Automation occurrence unavailable"))?;
            Ok(RunMutationEffects {
                operation_kind: if archive {
                    "archive_occurrence"
                } else {
                    "unarchive_occurrence"
                },
                automation_ids: vec![automation_id],
                runs: vec![],
                deleted_run_ids: vec![],
                run_ids: vec![],
                bulk: None,
                committed_at,
            })
        }
        AutomationIntent::DeleteRun {
            run_id,
            expected_revision,
        } => delete_run(connection, run_id, *expected_revision),
        AutomationIntent::SettleInterruptedRuns => settle_interrupted(connection),
        _ => Err(internal("Automation intent is not a run mutation")),
    }
}

pub(super) fn bound_sessions(
    connection: &Connection,
    automation_id: &str,
) -> Result<Vec<String>, StoreError> {
    Ok(connection
        .prepare(
            "SELECT DISTINCT session_id FROM automation_execution_runs
         WHERE automation_id=?1 AND session_id IS NOT NULL ORDER BY session_id",
        )?
        .query_map([automation_id], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

pub(super) fn delete_for_automation(
    connection: &Connection,
    automation_id: &str,
) -> Result<Vec<String>, StoreError> {
    let mut statement = connection.prepare(
        "SELECT run_id FROM automation_execution_runs \
         WHERE automation_id = ?1 ORDER BY run_id",
    )?;
    let ids = statement
        .query_map([automation_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(statement);
    connection.execute(
        "DELETE FROM automation_execution_runs WHERE automation_id = ?1",
        [automation_id],
    )?;
    Ok(ids)
}

/// The run an admitted Automation dispatch begins: its identities, the chat it may start in, and how it notifies.
struct RunAdmission<'a> {
    run_id: &'a str,
    automation_id: &'a str,
    dispatch_id: Option<&'a str>,
    session_id: Option<&'a str>,
    session_title: Option<&'a str>,
    source_cwd: Option<&'a str>,
    message_id: Option<&'a str>,
    notification_policy: AutomationNotificationPolicy,
    agent_selection: Option<&'a nodex_core_contracts::library::AgentWorkSelection>,
}

fn begin_run(
    connection: &Connection,
    run_admission: RunAdmission<'_>,
) -> Result<RunMutationEffects, StoreError> {
    let RunAdmission {
        run_id,
        automation_id,
        dispatch_id,
        session_id,
        session_title,
        source_cwd,
        message_id,
        notification_policy,
        agent_selection,
    } = run_admission;
    validate_id("run_id", run_id)?;
    validate_id("automation_id", automation_id)?;
    if let Some(selection) = agent_selection {
        crate::library::validate_agent_selection(selection)?;
    }
    let selection_json = agent_selection
        .map(serde_json::to_string)
        .transpose()
        .map_err(|_| invalid("Automation Agent selection cannot be encoded"))?;
    if let Some(message) = message_id {
        validate_id("message_id", message)?;
    }
    require_definition(connection, automation_id)?;
    if let Some(dispatch) = dispatch_id {
        validate_id("dispatch_id", dispatch)?;
        super::firing::require_admitted(connection, dispatch)?;
        let mismatched: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM automation_decisions WHERE dispatch_id=?1 AND automation_id<>?2)",
            params![dispatch, automation_id],
            |row| row.get(0),
        )?;
        if mismatched {
            return Err(conflict("The Run does not match this Automation's firing"));
        }
    }
    let session_title = normalize_text(session_title, MAX_TITLE_BYTES, "run Session title")?;
    let source_cwd = source_cwd
        .map(|value| super::mutation::normalize_absolute_path(value, "run source cwd"))
        .transpose()?;
    let payload = serde_json::to_vec(&(
        run_id,
        automation_id,
        dispatch_id,
        session_id,
        &session_title,
        &source_cwd,
    ))
    .map_err(|_| internal("Automation run admission cannot be fingerprinted"))?;
    let request_hash = hex::encode(Sha256::digest(payload));
    let (now_ms, committed_at) = core_now(connection)?;
    let existing: Option<String> = connection
        .query_row(
            "SELECT admission_hash FROM automation_execution_runs WHERE run_id = ?1",
            [run_id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(existing) = existing {
        if existing != request_hash {
            return Err(StoreError::new(
                StoreErrorCode::IdempotencyKeyReused,
                "Automation run identity is bound to another admission",
                false,
            ));
        }
        let (bound_message,bound_policy,bound_selection):(Option<String>,Option<String>,Option<String>)=connection.query_row("SELECT message_id,notification_policy,agent_selection_json FROM automation_execution_runs WHERE run_id=?1",[run_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        let policy = notification_policy.as_str();
        if message_id.is_some()
            && bound_message.as_deref().is_some_and(|bound| {
                Some(bound) != message_id || bound_policy.as_deref() != Some(policy)
            })
        {
            return Err(StoreError::new(
                StoreErrorCode::IdempotencyKeyReused,
                "Automation Run message identity or notification preference changed",
                false,
            ));
        }
        if let (Some(bound), Some(selection)) = (&bound_selection, agent_selection) {
            let bound: nodex_core_contracts::library::AgentWorkSelection =
                serde_json::from_str(bound)
                    .map_err(|_| corrupt("Stored Automation Agent selection is invalid"))?;
            if bound != *selection {
                return Err(StoreError::new(
                    StoreErrorCode::IdempotencyKeyReused,
                    "Automation Run Agent selection changed",
                    false,
                ));
            }
        }
        let metadata_changed = (bound_message.is_none() && message_id.is_some())
            || (bound_selection.is_none() && agent_selection.is_some());
        if metadata_changed {
            connection.execute("UPDATE automation_execution_runs SET notification_policy=CASE WHEN message_id IS NULL THEN ?3 ELSE notification_policy END,message_id=COALESCE(message_id,?2),agent_selection_json=COALESCE(agent_selection_json,?4),run_revision=run_revision+1 WHERE run_id=?1",params![run_id,message_id,policy,selection_json])?;
        }
        let changed = connection.execute(
            "UPDATE automation_execution_runs SET state='starting', summary=NULL,settled_at_ms=NULL,read_at=NULL,
               updated_at = ?1, run_revision = run_revision + 1 \
             WHERE run_id = ?2 AND session_id IS NULL AND state='failed'",
            params![now_ms, run_id],
        )?;
        let (existing_page, existing_session): (Option<String>, Option<String>) = connection
            .query_row(
                "SELECT page_id,session_id FROM automation_execution_runs WHERE run_id=?1",
                [run_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
        let needs_page = existing_page.is_none()
            && existing_session.is_none()
            && dispatch_id
                .map(|id| super::clock::execution_automation(connection, id))
                .transpose()?
                .flatten()
                .is_some_and(|automation| {
                    automation.kind
                        == nodex_core_contracts::automation::AutomationExecutionKind::Cron
                        && automation.maintained_page_id.is_none()
                });
        if needs_page {
            connection.execute("UPDATE automation_execution_runs SET run_revision=run_revision+1,updated_at=?2 WHERE run_id=?1",params![run_id,now_ms])?;
        }
        let kind = if changed == 1 || needs_page {
            "resume_run_admission"
        } else if metadata_changed {
            "bind_run_message"
        } else {
            "run_admission_unchanged"
        };
        return single_run_effects(connection, kind, run_id, committed_at);
    }
    if let Some(session_id) = session_id {
        require_session(connection, automation_id, dispatch_id, session_id)?;
    }
    let standing = standing_pages(connection, automation_id, dispatch_id)?;
    connection.execute(
        "INSERT INTO automation_execution_runs(\
           run_id, automation_id, session_id, state, session_title, source_cwd, created_at, updated_at, \
           run_revision, admission_hash, dispatch_id, message_id, notification_policy, agent_selection_json, maintained_page_id\
         ) VALUES (?1, ?2, ?3, CASE WHEN ?3 IS NULL THEN 'starting' ELSE 'running' END, ?4, ?5, ?6, ?6, 1, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            run_id,
            automation_id,
            session_id,
            session_title,
            source_cwd,
            now_ms,
            request_hash,
            dispatch_id,
            message_id,
            notification_policy.as_str(),
            selection_json,
            standing.maintained,
        ],
    )?;
    if let Some(session) = session_id {
        link_run_pages(
            connection,
            automation_id,
            dispatch_id,
            session,
            &committed_at,
        )?;
    }
    single_run_effects(connection, "begin_run", run_id, committed_at)
}

fn record_historical_run(
    connection: &Connection,
    context: &BoundModuleContext,
    input: &AutomationHistoricalRunInput,
) -> Result<RunMutationEffects, StoreError> {
    use nodex_core_contracts::automation::{AutomationFailureStage, AutomationHistoricalOutcome};
    let AutomationHistoricalRunInput {
        scheduled_for_ms,
        outcome,
        run_id,
        automation_id,
        session_id,
        session_title,
        source_cwd,
        created_at_ms,
        updated_at_ms,
    } = input;
    validate_id("run_id", run_id)?;
    validate_id("automation_id", automation_id)?;
    validate_id("session_id", session_id)?;
    let definition = super::read::read_definition(connection, automation_id)?
        .ok_or_else(|| not_found("Automation is unavailable"))?;
    if context
        .project_id
        .as_ref()
        .is_some_and(|project| Some(&project.0) != definition.project_id.as_ref())
    {
        return Err(StoreError::new(
            StoreErrorCode::Unauthorized,
            "Automation does not belong to the selected Project",
            false,
        ));
    }
    // Domain-separate imported identities from live admissions. Mutable presentation
    // metadata is deliberately excluded so a retry returns the original record.
    let identity = serde_json::to_vec(&("historical_run", run_id, automation_id, session_id))
        .map_err(|_| internal("Historical run identity cannot be fingerprinted"))?;
    let admission_hash = hex::encode(Sha256::digest(identity));
    let existing: Option<String> = connection
        .query_row(
            "SELECT admission_hash FROM automation_execution_runs WHERE run_id=?1",
            [run_id],
            |row| row.get(0),
        )
        .optional()?;
    let (_, committed_at) = core_now(connection)?;
    if let Some(existing) = existing {
        if existing != admission_hash {
            return Err(StoreError::new(
                StoreErrorCode::IdempotencyKeyReused,
                "Automation run identity is bound to another admission",
                false,
            ));
        }
        return single_run_effects(connection, "historical_run_unchanged", run_id, committed_at);
    }
    require_definition(connection, automation_id)?;
    if definition.kind != AutomationExecutionKind::Cron
        || !matches!(definition.trigger, AutomationTrigger::Clock { .. })
    {
        return Err(invalid("Historical runs belong to clock Cron Automations"));
    }
    require_session(connection, automation_id, None, session_id)?;
    crate::workspace::require_root_chat_session(connection, session_id)?;
    let pending: Option<String> = connection
        .query_row(
            "SELECT run_id FROM pending_historical_automation_runs WHERE session_id=?1",
            [session_id],
            |row| row.get(0),
        )
        .optional()?;
    if pending.as_ref().is_some_and(|expected| expected != run_id) {
        return Err(conflict("Session is reserved for another historical run"));
    }
    let due = scheduled_for_ms.unwrap_or(*created_at_ms);
    if due < 0 || due > *created_at_ms || updated_at_ms < created_at_ms {
        return Err(invalid("Historical run timestamps are invalid"));
    }
    let title = normalize_text(
        session_title.as_deref(),
        MAX_TITLE_BYTES,
        "run Session title",
    )?;
    let cwd = source_cwd
        .as_deref()
        .map(|value| super::mutation::normalize_absolute_path(value, "run source cwd"))
        .transpose()?;
    let (state, summary, failure) = match outcome {
        None | Some(AutomationHistoricalOutcome::Quiet) => ("quiet", None, None),
        Some(AutomationHistoricalOutcome::Reported { summary }) => {
            if summary.trim().is_empty() {
                return Err(invalid("Historical report requires a summary"));
            }
            (
                "reported",
                Some(summary.chars().take(2000).collect::<String>()),
                None,
            )
        }
        Some(AutomationHistoricalOutcome::Failed { failure }) => {
            if failure.stage != AutomationFailureStage::Running {
                return Err(invalid("A historical run with a Session must have started"));
            }
            let failure = super::failure::normalize(failure)?;
            ("failed", None, Some(serde_json::json!(failure).to_string()))
        }
    };
    let dispatch = format!("import:{admission_hash}");
    connection.execute(
        "INSERT INTO automation_decisions(
            dispatch_id,automation_id,automation_name,mode,status,first_scheduled_for_ms,
            last_scheduled_for_ms,hold_basis_json,created_at_ms,updated_at_ms,settled_at_ms,failure_json
         ) VALUES(?1,?2,?3,'run',?4,?5,?5,'{}',?6,?7,?7,?8)",
        params![dispatch,automation_id,definition.name,if failure.is_some() {"failed"} else {"completed"},due,created_at_ms,updated_at_ms,failure],
    )?;
    connection.execute(
        "INSERT INTO automation_execution_runs(
           run_id, automation_id, session_id, state, session_title, source_cwd,
           created_at, updated_at, read_at, settled_at_ms, admission_hash,dispatch_id,notification_policy,summary
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?8, ?9, ?10, ?11, ?12)",
        params![
            run_id, automation_id, session_id, state, title, cwd, created_at_ms, updated_at_ms,
            admission_hash, dispatch, definition.notification_policy.as_str(), summary
        ],
    )?;
    connection.execute(
        "DELETE FROM pending_historical_automation_runs WHERE session_id=?1",
        [session_id],
    )?;
    single_run_effects(connection, "record_historical_run", run_id, committed_at)
}

fn bind_run_session(
    connection: &Connection,
    run_id: &str,
    session_id: &str,
    expected_revision: i64,
) -> Result<RunMutationEffects, StoreError> {
    validate_id("run_id", run_id)?;
    validate_expected_revision(expected_revision)?;
    let current =
        read_run(connection, run_id)?.ok_or_else(|| not_found("Automation run is unavailable"))?;
    let (now_ms, committed_at) = core_now(connection)?;
    if let Some(bound) = current.session_id.as_deref() {
        if bound != session_id {
            return Err(StoreError::new(
                StoreErrorCode::Conflict,
                "Automation run Session binding is immutable",
                false,
            ));
        }
        if expected_revision > current.run_revision {
            return Err(conflict("Automation run revision changed"));
        }
        return single_run_effects(connection, "run_binding_unchanged", run_id, committed_at);
    }
    if current.run_revision != expected_revision || current.state != AutomationRunState::Starting {
        return Err(conflict("Pending Automation run changed concurrently"));
    }
    if let Some(dispatch) = &current.dispatch_id {
        super::firing::require_admitted(connection, dispatch)?;
    }
    require_session(
        connection,
        &current.automation_id,
        current.dispatch_id.as_deref(),
        session_id,
    )?;
    update_one(
        connection,
        "UPDATE automation_execution_runs SET session_id = ?1, state='running', updated_at = ?2, run_revision = run_revision + 1 \
         WHERE run_id = ?3 AND run_revision = ?4 AND state = 'starting' AND session_id IS NULL",
        params![session_id, now_ms, run_id, expected_revision],
        "Pending Automation run changed concurrently",
    )?;
    link_run_pages(
        connection,
        &current.automation_id,
        current.dispatch_id.as_deref(),
        session_id,
        &committed_at,
    )?;
    single_run_effects(connection, "bind_run_session", run_id, committed_at)
}

fn set_session_title(
    connection: &Connection,
    run_id: &str,
    expected_revision: i64,
    session_title: Option<&str>,
) -> Result<RunMutationEffects, StoreError> {
    require_run_revision(connection, run_id, expected_revision)?;
    let title = normalize_text(session_title, MAX_TITLE_BYTES, "run Session title")?;
    let (now_ms, committed_at) = core_now(connection)?;
    update_one(
        connection,
        "UPDATE automation_execution_runs SET session_title = ?1, updated_at = ?2, \
           run_revision = run_revision + 1 WHERE run_id = ?3 AND run_revision = ?4",
        params![title, now_ms, run_id, expected_revision],
        "Automation run changed concurrently",
    )?;
    single_run_effects(connection, "set_run_session_title", run_id, committed_at)
}

fn settle_run(
    connection: &Connection,
    run_id: &str,
    expected_revision: i64,
    state: AutomationRunState,
    summary: Option<&str>,
) -> Result<RunMutationEffects, StoreError> {
    use AutomationRunState::*;
    let current = require_run_revision(connection, run_id, expected_revision)?;
    if !matches!(current.state, Starting | Running) {
        return Err(conflict("Automation run already settled"));
    }
    let literal = match state {
        Starting | Running => return Err(invalid("Run settlement requires a terminal state")),
        Quiet => "quiet",
        Reported => "reported",
        Failed => "failed",
        Stopped => "stopped",
    };
    let summary = summary.map(|s| s.chars().take(2000).collect::<String>());
    let (now, committed_at) = core_now(connection)?;
    update_one(
        connection,
        "UPDATE automation_execution_runs SET state=?1,summary=?2,settled_at_ms=?3,updated_at=?3,read_at=?4,run_revision=run_revision+1 WHERE run_id=?5 AND run_revision=?6",
        params![
            literal,
            summary,
            now,
            (state != Reported).then_some(now),
            run_id,
            expected_revision
        ],
        "Automation run changed before settlement",
    )?;
    single_run_effects(connection, "settle_run", run_id, committed_at)
}

fn set_read_state(
    connection: &Connection,
    run_id: &str,
    expected_revision: i64,
    read: bool,
) -> Result<RunMutationEffects, StoreError> {
    let current = require_run_revision(connection, run_id, expected_revision)?;
    let (now_ms, committed_at) = core_now(connection)?;
    if current.state != AutomationRunState::Reported && !read {
        return single_run_effects(connection, "set_run_read_state", run_id, committed_at);
    }
    let read_at = read.then_some(now_ms);
    update_one(
        connection,
        "UPDATE automation_execution_runs SET read_at = ?1, run_revision = run_revision + 1 \
         WHERE run_id = ?2 AND run_revision = ?3",
        params![read_at, run_id, expected_revision],
        "Automation run changed before read-state update",
    )?;
    single_run_effects(connection, "set_run_read_state", run_id, committed_at)
}

fn mark_all_read(connection: &Connection) -> Result<RunMutationEffects, StoreError> {
    let (now_ms, committed_at) = core_now(connection)?;
    let selected = select_run_ids(
        connection,
        "SELECT run_id FROM automation_execution_runs \
         WHERE read_at IS NULL AND state='reported' \
           AND updated_at <= ?1 \
         ORDER BY updated_at, run_id LIMIT ?2",
        params![
            now_ms,
            i64::try_from(MAX_BULK_RUNS).expect("bound fits i64")
        ],
    )?;
    for run_id in &selected {
        connection.execute(
            "UPDATE automation_execution_runs SET read_at = ?1, run_revision = run_revision + 1 \
             WHERE run_id = ?2 AND read_at IS NULL",
            params![now_ms, run_id],
        )?;
    }
    let runs = read_selected_runs(connection, &selected)?;
    let has_more = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM automation_execution_runs \
         WHERE read_at IS NULL AND state='reported' \
           AND updated_at <= ?1)",
        [now_ms],
        |row| row.get::<_, bool>(0),
    )?;
    bulk_effects(
        "mark_all_runs_read",
        runs,
        AutomationRunBulkResult {
            changed_count: u32::try_from(selected.len()).expect("bounded selection fits u32"),
            has_more,
        },
        committed_at,
    )
}

fn delete_run(
    connection: &Connection,
    run_id: &str,
    expected_revision: i64,
) -> Result<RunMutationEffects, StoreError> {
    let current = require_run_revision(connection, run_id, expected_revision)?;
    let (_, committed_at) = core_now(connection)?;
    let changed = connection.execute(
        "DELETE FROM automation_execution_runs WHERE run_id = ?1 AND run_revision = ?2",
        params![run_id, expected_revision],
    )?;
    if changed != 1 {
        return Err(conflict("Automation run changed before deletion"));
    }
    Ok(RunMutationEffects {
        operation_kind: "delete_run",
        automation_ids: vec![current.automation_id],
        runs: Vec::new(),
        deleted_run_ids: vec![run_id.to_owned()],
        run_ids: vec![run_id.to_owned()],
        bulk: None,
        committed_at,
    })
}

fn settle_interrupted(connection: &Connection) -> Result<RunMutationEffects, StoreError> {
    let (now_ms, committed_at) = core_now(connection)?;
    // Page launches are recovered by the Page work outbox. The scheduler reconciles
    // accepted messages on reclaimed leases before deciding their terminal state.
    let mut selected = select_run_ids(
        connection,
        "SELECT run_id FROM automation_execution_runs r
         WHERE r.state IN ('starting','running') AND NOT EXISTS(
           SELECT 1 FROM automation_decisions d WHERE d.dispatch_id=r.dispatch_id
           AND (d.trigger='event' OR (d.status='admitted' AND EXISTS(
             SELECT 1 FROM automation_execution_leases l WHERE l.dispatch_id=d.dispatch_id AND l.status='claimed'))))
         ORDER BY created_at, run_id LIMIT ?1",
        [i64::try_from(MAX_BULK_RUNS + 1).expect("bound fits i64")],
    )?;
    let has_more = selected.len() > MAX_BULK_RUNS;
    selected.truncate(MAX_BULK_RUNS);
    for run_id in &selected {
        connection.execute("UPDATE automation_execution_runs SET state='failed', read_at=?1, settled_at_ms=?1, updated_at=?1, run_revision=run_revision+1 WHERE run_id=?2",params![now_ms,run_id])?;
    }
    let runs = read_selected_runs(connection, &selected)?;
    let failure = nodex_core_contracts::automation::AutomationFailure {
        stage: nodex_core_contracts::automation::AutomationFailureStage::Running,
        code: nodex_core_contracts::automation::AutomationFailureCode::Interrupted,
        params: Default::default(),
        detail: None,
    };
    let evidence = serde_json::json!(failure).to_string();
    for dispatch in runs.iter().filter_map(|r| r.dispatch_id.as_ref()) {
        connection.execute("UPDATE automation_decisions SET status='failed',failure_json=?2,updated_at_ms=?3,due_at_ms=NULL
            WHERE dispatch_id=?1 AND status='admitted' AND NOT EXISTS(
                SELECT 1 FROM automation_execution_runs WHERE dispatch_id=?1 AND state IN ('starting','running'))",params![dispatch,evidence,now_ms])?;
    }
    bulk_effects(
        "settle_interrupted_runs",
        runs,
        AutomationRunBulkResult {
            changed_count: u32::try_from(selected.len()).expect("bounded selection fits u32"),
            has_more,
        },
        committed_at,
    )
}

fn single_run_effects(
    connection: &Connection,
    operation_kind: &'static str,
    run_id: &str,
    committed_at: String,
) -> Result<RunMutationEffects, StoreError> {
    let run = read_run(connection, run_id)?
        .ok_or_else(|| corrupt("Committed Automation run is unavailable"))?;
    Ok(RunMutationEffects {
        operation_kind,
        automation_ids: vec![run.automation_id.clone()],
        runs: vec![run],
        deleted_run_ids: Vec::new(),
        run_ids: vec![run_id.to_owned()],
        bulk: None,
        committed_at,
    })
}

fn bulk_effects(
    operation_kind: &'static str,
    runs: Vec<AutomationRun>,
    bulk: AutomationRunBulkResult,
    committed_at: String,
) -> Result<RunMutationEffects, StoreError> {
    let automation_ids = runs
        .iter()
        .map(|run| run.automation_id.clone())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let run_ids = runs.iter().map(|run| run.run_id.clone()).collect();
    Ok(RunMutationEffects {
        operation_kind,
        automation_ids,
        runs,
        deleted_run_ids: Vec::new(),
        run_ids,
        bulk: Some(bulk),
        committed_at,
    })
}

fn require_run_revision(
    connection: &Connection,
    run_id: &str,
    expected_revision: i64,
) -> Result<AutomationRun, StoreError> {
    validate_id("run_id", run_id)?;
    validate_expected_revision(expected_revision)?;
    let run =
        read_run(connection, run_id)?.ok_or_else(|| not_found("Automation run is unavailable"))?;
    if run.run_revision != expected_revision {
        return Err(conflict("Automation run revision changed"));
    }
    Ok(run)
}

fn require_definition(connection: &Connection, automation_id: &str) -> Result<(), StoreError> {
    if let Some(automation) = super::read::read_definition(connection, automation_id)? {
        super::clock::require_owner_available(connection, &automation)?;
    }
    let status = connection
        .query_row(
            "SELECT status FROM automations WHERE automation_id = ?1",
            [automation_id],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    match status.as_deref() {
        Some("ACTIVE" | "PAUSED") => Ok(()),
        Some("DELETED") => Err(conflict("Deleted Automation cannot start a run")),
        Some(_) => Err(corrupt("Automation status is invalid")),
        None => Err(not_found("Automation is unavailable")),
    }
}

fn require_session(
    connection: &Connection,
    automation_id: &str,
    dispatch_id: Option<&str>,
    session_id: &str,
) -> Result<(), StoreError> {
    validate_id("session_id", session_id)?;
    let session = connection
        .query_row(
            "SELECT project_id, archived, is_default_draft FROM project_sessions WHERE id = ?1",
            [session_id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, bool>(1)?,
                    row.get::<_, bool>(2)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| not_found("Automation run target Session is unavailable"))?;
    if session.1 || session.2 {
        return Err(conflict(
            "Automation run target Session is archived or a draft",
        ));
    }
    let definition = match dispatch_id
        .map(|id| super::clock::execution_automation(connection, id))
        .transpose()?
        .flatten()
    {
        Some(automation) => *automation,
        None => super::read::read_definition(connection, automation_id)?
            .ok_or_else(|| not_found("Automation is unavailable"))?,
    };
    super::clock::require_owner_available(connection, &definition)?;
    if definition.kind == nodex_core_contracts::automation::AutomationExecutionKind::Heartbeat {
        if definition.target_session_id.as_deref() != Some(session_id) {
            return Err(conflict(
                "Automation run Session does not match its Heartbeat target",
            ));
        }
    } else if definition.project_id != session.0 {
        return Err(StoreError::new(
            StoreErrorCode::Unauthorized,
            "Automation run Session does not belong to its Definition Project",
            false,
        ));
    }
    if let Some(project_id) = session.0 {
        let active = connection.query_row(
            "SELECT lifecycle = 'active' FROM projects WHERE id = ?1",
            [project_id],
            |row| row.get::<_, bool>(0),
        )?;
        if !active {
            return Err(conflict("Automation run Project is unavailable"));
        }
    }
    Ok(())
}

fn read_selected_runs(
    connection: &Connection,
    run_ids: &[String],
) -> Result<Vec<AutomationRun>, StoreError> {
    run_ids
        .iter()
        .map(|run_id| {
            read_run(connection, run_id)?
                .ok_or_else(|| corrupt("Selected Automation run disappeared"))
        })
        .collect()
}

fn select_run_ids<P: rusqlite::Params>(
    connection: &Connection,
    sql: &str,
    params: P,
) -> Result<Vec<String>, StoreError> {
    let mut statement = connection.prepare(sql)?;
    statement
        .query_map(params, |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(Into::into)
}

fn run_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AutomationRun> {
    Ok(AutomationRun {
        agent_selection: row
            .get::<_, Option<String>>(15)?
            .map(|value| serde_json::from_str(&value))
            .transpose()
            .map_err(|_| conversion("Stored Automation Agent selection is invalid".into()))?,
        page_id: row.get(14)?,
        maintained_page_id: row.get(16)?,
        run_id: row.get(0)?,
        session_id: row.get(12)?,
        automation_id: row.get(1)?,
        dispatch_id: row.get(13)?,
        run_revision: row.get(2)?,
        state: serde_json::from_value(serde_json::Value::String(row.get(3)?))
            .map_err(|_| conversion("Invalid Automation run state".into()))?,
        read_at_ms: row.get(4)?,
        session_title: row.get(5)?,
        source_cwd: row.get(6)?,
        summary: row.get(7)?,
        settled_at_ms: row.get(8)?,
        notification_policy: super::read::parse_policy(&row.get::<_, String>(9)?)?,
        created_at_ms: row.get(10)?,
        updated_at_ms: row.get(11)?,
    })
}

fn validate_run(connection: &Connection, run: AutomationRun) -> Result<AutomationRun, StoreError> {
    if run.run_revision < 1
        || run.created_at_ms < 0
        || run.updated_at_ms < run.created_at_ms
        || run.read_at_ms.is_some_and(|value| value < 0)
    {
        return Err(corrupt("Stored Automation run is invalid"));
    }
    validate_id("stored Automation run id", &run.run_id)
        .map_err(|_| corrupt("Stored Automation run id is invalid"))?;
    validate_id("stored Automation id", &run.automation_id)
        .map_err(|_| corrupt("Stored Automation run definition id is invalid"))?;
    let definition_exists = connection
        .query_row(
            "SELECT 1 FROM automations WHERE automation_id = ?1",
            [&run.automation_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if !definition_exists {
        return Err(corrupt("Automation run definition is unavailable"));
    }
    Ok(run)
}

fn normalize_text(
    value: Option<&str>,
    max_bytes: usize,
    label: &str,
) -> Result<Option<String>, StoreError> {
    let value = value.unwrap_or_default().trim();
    if value.is_empty() {
        return Ok(None);
    }
    if value.len() > max_bytes {
        return Err(invalid(&format!("Automation {label} exceeds its bound")));
    }
    Ok(Some(value.to_owned()))
}

fn validate_expected_revision(value: i64) -> Result<(), StoreError> {
    if value >= 1 {
        return Ok(());
    }
    Err(invalid("expected_revision must be positive"))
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

fn update_one<P: rusqlite::Params>(
    connection: &Connection,
    sql: &str,
    params: P,
    conflict_message: &str,
) -> Result<(), StoreError> {
    if connection.execute(sql, params)? == 1 {
        return Ok(());
    }
    Err(conflict(conflict_message))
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

fn conversion(message: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(
        0,
        rusqlite::types::Type::Text,
        Box::new(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            message,
        )),
    )
}

fn invalid(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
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

/// The Pages an Automation names for every run: the runbook it follows and the Page it maintains.
/// An admitted decision keeps the ones frozen with it.
struct StandingPages {
    runbook: Option<String>,
    maintained: Option<String>,
}

fn standing_pages(
    connection: &Connection,
    automation: &str,
    dispatch: Option<&str>,
) -> Result<StandingPages, StoreError> {
    let frozen = dispatch
        .map(|id| super::clock::execution_automation(connection, id))
        .transpose()?
        .flatten();
    if let Some(automation) = frozen {
        return Ok(StandingPages {
            runbook: automation.runbook_page_id,
            maintained: automation.maintained_page_id,
        });
    }
    Ok(connection.query_row(
        "SELECT runbook_page_id, maintained_page_id FROM automations WHERE automation_id=?1",
        [automation],
        |r| {
            Ok(StandingPages {
                runbook: r.get(0)?,
                maintained: r.get(1)?,
            })
        },
    )?)
}

fn link_run_pages(
    connection: &Connection,
    automation: &str,
    dispatch: Option<&str>,
    session: &str,
    now: &str,
) -> Result<(), StoreError> {
    let mut pages = Vec::new();
    if let Some(page) = connection
        .query_row(
            "SELECT page_id FROM automation_decisions WHERE dispatch_id=?1 AND page_id IS NOT NULL",
            [dispatch],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        pages.push(page);
    }
    let standing = standing_pages(connection, automation, dispatch)?;
    pages.extend(standing.runbook);
    pages.extend(standing.maintained);
    let run_pages = connection
        .prepare(
            "SELECT page_id FROM automation_execution_runs WHERE session_id=?1 AND page_id IS NOT NULL",
        )?
        .query_map([session], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    pages.extend(run_pages.iter().cloned());
    pages.sort();
    pages.dedup();
    crate::workspace::bind_automation_run_pages(connection, session, &pages, &run_pages, now)
}
