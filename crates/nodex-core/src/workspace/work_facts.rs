//! Work reports and execution observations are the facts behind Page Turns.
use super::{
    ProjectWorkspaceApplyOutcome,
    mutation::{WorkspaceMutationEffects, finish_mutation},
    session_mutation::{require_session, sqlite_now, validate_id},
};
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};
use nodex_core_contracts::{BoundModuleContext, agent::AgentTurnProvenance, workspace::*};
use rusqlite::{Connection, OptionalExtension, params};

fn invalid(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
}
fn conflict(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::RevisionConflict, message, true)
}
fn denied(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::Unauthorized, message, false)
}
fn literal<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_value(value)
        .expect("enum")
        .as_str()
        .expect("literal")
        .to_owned()
}
fn decode<T: serde::de::DeserializeOwned>(value: String) -> rusqlite::Result<T> {
    serde_json::from_str(&value).map_err(|_| rusqlite::Error::InvalidQuery)
}
#[allow(clippy::too_many_arguments)]
pub(super) fn apply(
    connection: &Connection,
    context: &BoundModuleContext,
    library: &str,
    epoch: &str,
    operation: &str,
    hash: &str,
    intent: &ProjectWorkspaceIntent,
    provenance: Option<&AgentTurnProvenance>,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    let now = sqlite_now(connection)?;
    let mut sessions = Vec::new();
    let mut pages = Vec::new();
    let mut status_receipt = None;
    let mut opened = Vec::new();
    let mut catalog_changed = true;
    if !matches!(
        intent,
        ProjectWorkspaceIntent::ReportPageWork { .. }
            | ProjectWorkspaceIntent::AcceptPageWork { .. }
    ) && (provenance.is_some()
        || !matches!(
            context.adapter,
            nodex_core_contracts::AdapterKind::ElectronHost
                | nodex_core_contracts::AdapterKind::Test
        ))
    {
        return Err(denied("Execution observations belong to the Desktop Host"));
    }
    match intent {
        ProjectWorkspaceIntent::AcceptPageWork {
            page_id,
            expected_turn_episode,
            advice_id,
        } => {
            use super::inbox::turn_advice;
            let turn = if expected_turn_episode.is_some() || advice_id.is_some() {
                let turn = super::inbox_projection::require_member_turn(
                    connection,
                    context,
                    library,
                    page_id,
                    expected_turn_episode.as_deref(),
                )?;
                if !turn_advice::accept_reason(turn.reason) {
                    return Err(conflict("This Turn cannot be accepted"));
                }
                Some(turn)
            } else {
                None
            };
            let advice = match (advice_id, &turn) {
                (Some(id), Some(turn)) => {
                    let advice = turn_advice::for_confirmation(connection, page_id, turn, id)?;
                    if advice.action
                        != Some(nodex_core_contracts::inbox::InboxTurnAdviceAction::Accept)
                    {
                        return Err(conflict("The current Turn advice does not accept work"));
                    }
                    Some(advice)
                }
                _ => None,
            };
            // A person accepts, or an Agent accepts for its Member; its instructions say when.
            if context.actor.member_id().is_none()
                || !matches!(
                    context.adapter,
                    nodex_core_contracts::AdapterKind::RemoteMember
                        | nodex_core_contracts::AdapterKind::ElectronHost
                        | nodex_core_contracts::AdapterKind::NativeCli
                        | nodex_core_contracts::AdapterKind::LoopbackHttp
                        | nodex_core_contracts::AdapterKind::Test
                )
            {
                return Err(denied("Accepting work acts for a Member"));
            }
            validate_id("page_id", page_id)?;
            crate::library::require_page_read_access(connection, library, page_id)?;
            status_receipt = crate::database::follow_workflow_status(
                connection,
                library,
                context,
                operation,
                &[crate::database::WorkflowStatusStep {
                    page_id,
                    predecessors: if turn.as_ref().and_then(|turn| turn.reason)
                        == Some(TurnReason::Reply)
                    {
                        &["doing"]
                    } else {
                        &["review"]
                    },
                    to: "done",
                    person_revision: crate::database::status_person_revision(connection, page_id)?,
                }],
                &now,
            )?;
            // Like its other Status edits, an Agent's acceptance is not a person's move.
            if status_receipt.is_some()
                && matches!(context.actor, nodex_core_contracts::Actor::Member { .. })
            {
                crate::database::record_person_status_edit(connection, page_id)?;
            }
            if status_receipt.is_some() {
                turn_advice::record_decision(
                    connection,
                    context,
                    operation,
                    page_id,
                    turn.as_ref().map(|turn| turn.episode.as_str()),
                    "accept",
                    None,
                    advice.as_ref(),
                    &now,
                )?;
            } else if advice.is_some() {
                return Err(conflict("The advised work can no longer be accepted"));
            }
            pages.push(page_id.clone());
        }
        ProjectWorkspaceIntent::ReportPageWork {
            page_id,
            outcome,
            summary,
        } => {
            let provenance = provenance
                .ok_or_else(|| denied("Work reports require verified Agent provenance"))?;
            super::execution::require_root_agent(provenance)?;
            let session = match &provenance.authority.runtime {
                Some(runtime) => Some(runtime.session_id.clone()),
                None => connection
                    .query_row(
                        "SELECT session_id FROM project_session_threads WHERE thread_id=?1",
                        [&provenance.authority.root_thread_id],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()?,
            }
            .ok_or_else(|| denied("The reporting Agent has no linked Session"))?;
            // A Runtime native connection is verified authority without a causal Run.
            let report_run_id = match &provenance.authority.runtime {
                Some(runtime) if runtime.turn_kind != ProjectWorkspaceAgentRuntimeTurnKind::Run => {
                    None
                }
                _ => Some(provenance.authority.turn_id.as_str()),
            };
            let authority = require_session(connection, library, &session)?;
            if authority.archived {
                return Err(invalid("The reporting Session is archived"));
            }
            if summary.trim().is_empty() || summary.chars().count() > 4000 {
                return Err(invalid("Work summary must contain 1–4000 characters"));
            }
            let page = reported_page(connection, library, &session, page_id.as_deref())?;
            crate::library::require_page_read_access(connection, library, &page)?;
            let (fence, previous_ready_move): (Option<i64>, bool) = connection.query_row(
                "SELECT status_fence, COALESCE(report_outcome='ready' AND report_status_moved
                     AND status_fence=(SELECT status_person_revision FROM pages WHERE block_id=?1)
                     AND EXISTS(SELECT 1 FROM pages page JOIN data_source_properties property
                       ON property.data_source_id=page.parent_id AND property.id='status' AND property.lifecycle='active'
                       WHERE page.block_id=?1 AND page.parent_kind='data_source'),0)
                 FROM project_session_pages WHERE page_id=?1 AND session_id=?2",
                params![page, session],
                |r| Ok((r.get(0)?, r.get(1)?)),
            ).optional()?.ok_or_else(|| denied("The reporting Session is not linked to this Page"))?;
            if let Some(run) = report_run_id {
                super::page_chat::scope_borrowed_chat_to_run(connection, &page, &session, run)?;
            }
            let transition = match outcome {
                WorkReportOutcome::Ready => Some((&["doing"][..], "review")),
                WorkReportOutcome::Dropped => Some((&["triage", "plan", "doing"][..], "canceled")),
                WorkReportOutcome::Blocked | WorkReportOutcome::Failed => None,
            };
            // An older chat keeps its evidence, but cannot move a newer attempt's Page.
            let active = super::page_chat::active_chat(connection, &page)?
                .is_some_and(|active| active.session_id == session);
            if let Some(((predecessors, to), fence)) = transition.filter(|_| active).zip(fence) {
                status_receipt = crate::database::follow_workflow_status(
                    connection,
                    library,
                    context,
                    operation,
                    &[crate::database::WorkflowStatusStep {
                        page_id: &page,
                        predecessors,
                        to,
                        person_revision: fence,
                    }],
                    &now,
                )?;
            }
            // A fresh ready report can arrive before the observer saw its Run start.
            // It inherits responsibility for the Review stage the previous claim opened.
            let status_moved = status_receipt.is_some()
                || (active && previous_ready_move && *outcome == WorkReportOutcome::Ready);
            connection.execute(
                "UPDATE project_session_pages SET report_outcome=?3,report_summary=?4,report_at=?5,
                 report_run_id=?6,report_status_moved=?7,report_revision=report_revision+1
                 WHERE session_id=?1 AND page_id=?2",
                params![
                    session,
                    page,
                    literal(outcome),
                    summary,
                    now,
                    report_run_id,
                    status_moved
                ],
            )?;
            // A connection-level report has no Run to join against the observation. Require
            // a fresh quiet read and reject any capture already in flight when the claim changed.
            if status_moved && *outcome == WorkReportOutcome::Ready && report_run_id.is_none() {
                connection.execute(
                    "UPDATE session_execution_observations
                     SET revision=revision+1,
                         observed_json=CASE WHEN json_extract(observed_json,'$.state') IN ('idle','failed')
                           THEN json_set(observed_json,'$.state','unavailable','$.terminalStatus',NULL)
                           ELSE observed_json END
                     WHERE session_id=?1",
                    [&session],
                )?;
            }
            sessions.push(session);
            pages.push(page);
        }
        ProjectWorkspaceIntent::RecordSessionExecution {
            session_id,
            expected_revision,
            observation,
            scoped_observations,
        } => {
            require_session(connection, library, session_id)?;
            if super::decision_run::read(connection, session_id)?.is_some() {
                return Err(invalid(
                    "Decision runs are outside chat execution observation",
                ));
            }
            validate_observation(observation)?;
            if scoped_observations.len() > 100 {
                return Err(invalid("Execution capture is bounded to 100 scopes"));
            }
            let mut recorded = observation.clone();
            if recorded.agent.is_none() {
                recorded.agent = super::page_chat::session_agent_selection(connection, session_id)?;
            }
            let encoded = encode_observation(&recorded)?;
            let previous = connection
                .query_row(
                    "SELECT revision, observed_json FROM session_execution_observations WHERE session_id=?1",
                    [session_id],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?;
            let revision = previous.as_ref().map_or(0, |(revision, _)| *revision);
            catalog_changed = match previous {
                Some((_, json)) => changed_chat_observation(decode(json)?, &recorded),
                None => true,
            };
            if revision != *expected_revision {
                return Err(conflict("Session execution observation revision changed"));
            }
            if let Some(run) = &observation.run_id {
                catalog_changed |= connection.execute("INSERT OR IGNORE INTO session_run_members(session_id,run_id,member_id) SELECT ?1,?2,member_id FROM session_requesting_members WHERE session_id=?1 ORDER BY accepted_at DESC,message_id DESC LIMIT 1",params![session_id,run])? != 0;
            }
            connection.execute("INSERT INTO session_execution_observations(session_id,revision,observed_json,observed_at) VALUES(?1,1,?2,?3) ON CONFLICT(session_id) DO UPDATE SET revision=revision+1,observed_json=excluded.observed_json,observed_at=excluded.observed_at",params![session_id,encoded,now])?;
            pages.extend(
                connection
                    .prepare("SELECT page_id FROM page_active_chats WHERE session_id=?1 AND borrowed_scope_id IS NULL")?
                    .query_map([session_id], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?,
            );
            let mut captures = vec![(None, observation)];
            for scoped in scoped_observations {
                let changed = record_scoped_observation(connection, session_id, scoped)?;
                if changed.is_empty() {
                    continue;
                }
                catalog_changed = true;
                pages.extend(changed);
                captures.push((Some(scoped.scope.key()), &scoped.observation));
            }
            status_receipt = supersede_ready_reports(
                connection, library, context, operation, session_id, &captures, &now,
            )?;
            if let Some(receipt) = super::inbox::event_automation::observe_event(
                connection,
                context,
                operation,
                session_id,
                observation,
                &mut opened,
                &now,
            )? {
                status_receipt = Some(receipt);
            }
            catalog_changed |= status_receipt.is_some();
            sessions.push(session_id.clone());
        }
        _ => return Err(invalid("Not a work facts command")),
    }
    let session_detail_ids = if catalog_changed {
        sessions.clone()
    } else {
        vec![]
    };
    let session_summary_scopes = session_detail_ids
        .iter()
        .map(|id| {
            require_session(connection, library, id).map(|authority| {
                super::mutation::project_session_scope(authority.project_id.as_deref())
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let mut effects = WorkspaceMutationEffects {
        operation_kind: match intent {
            ProjectWorkspaceIntent::AcceptPageWork { .. } => "accept_page_work",
            ProjectWorkspaceIntent::ReportPageWork { .. } => "report_page_work",
            _ => "record_session_execution",
        },
        project_catalog_change: None,
        change_project_id: None,
        project_ids: vec![],
        session_ids: sessions.clone(),
        thread_ids: vec![],
        session_summary_scopes,
        session_detail_ids,
        block_ids: pages.clone(),
        document_ids: vec![],
        database_ids: vec![],
        page_ids: pages,
        data_source_ids: vec![],
        view_ids: vec![],
        document_heads: vec![],
        committed_at: now,
    };
    if let Some(receipt) = status_receipt {
        effects.absorb_database(receipt);
    }
    finish_mutation(connection, context, epoch, operation, hash, effects)
        .map(|result| result.with_automation_problems(opened))
}

fn validate_observation(observation: &SessionExecutionObservation) -> Result<(), StoreError> {
    if observation.pending_requests.len() > 100 || observation.pending_request_ids.len() > 100 {
        return Err(invalid("Execution capture is bounded to 100 requests"));
    }
    if observation
        .last_reply_excerpt
        .as_ref()
        .is_some_and(|text| text.chars().count() > 400)
    {
        return Err(invalid("Last reply excerpt exceeds 400 characters"));
    }
    if observation.state == SessionExecutionState::Queued
        && observation
            .queue
            .as_ref()
            .is_none_or(|queue| queue.position == 0)
    {
        return Err(invalid(
            "Queued execution requires a positive queue position",
        ));
    }
    for request in &observation.pending_requests {
        validate_id("request_id", &request.id)?;
    }
    if let Some(agent) = &observation.agent {
        crate::library::validate_agent_selection(agent)?;
    }
    Ok(())
}

/// Keep durable stall-clock progress without waking chat catalogs. A partial
/// reply is only shown in the Inbox after the Run comes back to its Member.
fn changed_chat_observation(
    mut previous: SessionExecutionObservation,
    next: &SessionExecutionObservation,
) -> bool {
    previous
        .progress_fingerprint
        .clone_from(&next.progress_fingerprint);
    previous.progress_since = next.progress_since;
    if previous.state == SessionExecutionState::Working
        && next.state == SessionExecutionState::Working
    {
        previous
            .last_reply_excerpt
            .clone_from(&next.last_reply_excerpt);
    }
    &previous != next
}

fn encode_observation(observation: &SessionExecutionObservation) -> Result<String, StoreError> {
    let encoded =
        serde_json::to_string(observation).map_err(|_| invalid("Invalid execution observation"))?;
    if encoded.len() > 16000 {
        return Err(invalid("Observation exceeds 16000 bytes"));
    }
    Ok(encoded)
}

fn record_scoped_observation(
    connection: &Connection,
    session: &str,
    scoped: &SessionScopedObservation,
) -> Result<Vec<String>, StoreError> {
    let (kind, id) = scoped.scope.key();
    validate_id("scope id", id)?;
    validate_observation(&scoped.observation)?;
    let Some(run) = &scoped.observation.run_id else {
        return Err(invalid("Scoped observations require a Run"));
    };
    validate_id("run_id", run)?;
    let encoded = encode_observation(&scoped.observation)?;
    let changed = connection.execute(
        "INSERT INTO session_scoped_observations(session_id,scope_kind,scope_id,observed_json)
         SELECT ?1,?2,?3,?4 WHERE EXISTS(SELECT 1 FROM page_active_chats
           WHERE session_id=?1 AND borrowed_scope_kind=?2 AND borrowed_scope_id=?3)
         ON CONFLICT(session_id,scope_kind,scope_id) DO UPDATE SET observed_json=excluded.observed_json
         WHERE session_scoped_observations.observed_json<>excluded.observed_json",
        params![session, kind, id, encoded],
    )?;
    if changed == 0 {
        return Ok(vec![]);
    }
    super::page_chat::record_scope_run(connection, session, (kind, id), run)?;
    connection.execute(
        "INSERT OR IGNORE INTO page_turn_dirty
         SELECT page_id FROM page_active_chats WHERE session_id=?1 AND borrowed_scope_kind=?2 AND borrowed_scope_id=?3",
        params![session, kind, id],
    )?;
    Ok(connection
        .prepare(
            "SELECT page_id FROM page_active_chats WHERE session_id=?1 AND borrowed_scope_kind=?2 AND borrowed_scope_id=?3",
        )?
        .query_map(params![session, kind, id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

/// A later root Run invalidates the active chat's earlier claim, even if the
/// Run already ended by the time the Host observed it. The person still owns Status.
fn supersede_ready_reports(
    connection: &Connection,
    library: &str,
    context: &BoundModuleContext,
    operation: &str,
    session: &str,
    captures: &[(Option<(&str, &str)>, &SessionExecutionObservation)],
    now: &str,
) -> Result<Option<nodex_core_contracts::database::DatabaseReceipt>, StoreError> {
    let mut candidates = Vec::new();
    let mut statement = connection.prepare(
        "SELECT report.page_id, CASE WHEN report.report_status_moved THEN report.status_fence END
         FROM page_active_chats active
         JOIN project_session_pages report USING (page_id, session_id)
         WHERE active.session_id=?1 AND active.borrowed_scope_kind IS ?4 AND active.borrowed_scope_id IS ?5 AND report.report_outcome='ready'
           AND report.report_run_id IS NOT ?2
           AND CAST(round(unixepoch(report.report_at, 'subsec') * 1000) AS INTEGER) < ?3",
    )?;
    for (scope, observation) in captures {
        if observation.state == SessionExecutionState::Unavailable {
            continue;
        }
        let start = observation
            .run_id
            .as_deref()
            .zip(observation.run_started_at)
            .or_else(|| {
                scope
                    .is_none()
                    .then_some(observation.earlier_run_start.as_ref())
                    .flatten()
                    .map(|start| (start.run_id.as_str(), start.started_at))
            });
        let Some((run, started_at)) = start else {
            continue;
        };
        let (kind, id) = scope.map_or((None, None), |(kind, id)| (Some(kind), Some(id)));
        candidates.extend(
            statement
                .query_map(params![session, run, started_at, kind, id], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?,
        );
    }
    let steps = candidates
        .iter()
        .filter_map(|(page, fence)| {
            Some(crate::database::WorkflowStatusStep {
                page_id: page,
                predecessors: &["review"],
                to: "doing",
                person_revision: (*fence)?,
            })
        })
        .collect::<Vec<_>>();
    let receipt = crate::database::follow_workflow_status(
        connection, library, context, operation, &steps, now,
    )?;
    for (page, _) in candidates {
        connection.execute(
            "UPDATE project_session_pages
             SET report_outcome=NULL,report_summary=NULL,report_at=NULL,
                 report_run_id=NULL,report_status_moved=NULL
             WHERE page_id=?1 AND session_id=?2",
            params![page, session],
        )?;
    }
    Ok(receipt)
}

pub(super) fn managed_chat(
    connection: &Connection,
    session_id: &str,
) -> Result<Option<ManagedChat>, StoreError> {
    validate_id("session_id", session_id)?;
    Ok(connection
        .query_row(
            "SELECT since FROM managed_chats WHERE session_id=?1",
            [session_id],
            |row| {
                Ok(ManagedChat {
                    session_id: session_id.into(),
                    since: row.get(0)?,
                })
            },
        )
        .optional()?)
}

/// Dispatch and Page start transfer attention to the Page's Turn.
pub(super) fn mark_chat_managed(
    connection: &Connection,
    session_id: &str,
    now: &str,
) -> Result<(), StoreError> {
    if super::decision_run::read(connection, session_id)?.is_some() {
        return Err(invalid("A decision run cannot be a managed chat"));
    }
    connection.execute(
        "INSERT INTO managed_chats(session_id,since) VALUES(?1,?2) ON CONFLICT DO NOTHING",
        params![session_id, now],
    )?;
    Ok(())
}

pub(super) fn work_descriptor(
    connection: &Connection,
    page: &str,
) -> Result<PageWorkDescriptor, StoreError> {
    // Reports remain evidence after a work chat is archived; unlinking removes that evidence.
    let latest_report=connection.query_row("SELECT session_id,report_outcome,report_at,report_revision,report_status_moved FROM project_session_pages relation WHERE page_id=?1 AND report_outcome IS NOT NULL AND NOT EXISTS(SELECT 1 FROM nodex_decision_runs WHERE session_id=relation.session_id) ORDER BY report_at DESC,report_revision DESC,session_id LIMIT 1",[page],|r| Ok(PageLatestWorkReport { status_moved:r.get(4)?, session_id:r.get(0)?,outcome:decode(format!("\"{}\"",r.get::<_,String>(1)?))?,at:r.get(2)?,revision:r.get(3)? })).optional()?;
    let managed_session_count=connection.query_row("SELECT count(*) FROM project_session_pages relation JOIN managed_chats managed ON managed.session_id=relation.session_id WHERE relation.page_id=?1",[page],|r| r.get(0))?;
    Ok(PageWorkDescriptor {
        effective_hold: super::execution_holds::for_page(connection, page)?,
        active_chat: super::page_chat::active_chat(connection, page)?,
        latest_report,
        managed_session_count,
    })
}

/// A chat reports on one of its own linked Pages, named by ID or by the Page key it was given in
/// its brief; when it names none or one it is not linked to, the refusal lists what it may name.
fn reported_page(
    connection: &Connection,
    library: &str,
    session: &str,
    named: Option<&str>,
) -> Result<String, StoreError> {
    let linked = connection
        .prepare("SELECT page_id FROM project_session_pages WHERE session_id=?1 ORDER BY linked_at, page_id LIMIT 50")?
        .query_map([session], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut keyed = Vec::with_capacity(linked.len());
    for id in linked {
        let key = crate::database::current_page_key_for_page(connection, library, &id)?;
        keyed.push((id, key));
    }
    let found = match named {
        Some(value) => {
            let value = value.trim();
            keyed.iter().find(|(id, key)| {
                id == value
                    || key
                        .as_deref()
                        .is_some_and(|key| key.eq_ignore_ascii_case(value))
            })
        }
        None if keyed.len() == 1 => keyed.first(),
        None => {
            let active = connection.prepare("SELECT page_id FROM page_active_chats WHERE session_id=?1 ORDER BY page_id LIMIT 2")?.query_map([session],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            // A run without a work Page reports on the Page it maintains.
            let maintained = match active.len() {
                0 => connection
                    .query_row(
                        "SELECT maintained_page_id FROM automation_execution_runs WHERE session_id=?1 AND maintained_page_id IS NOT NULL ORDER BY created_at DESC,run_id LIMIT 1",
                        [session],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()?,
                _ => None,
            };
            let own = match active.as_slice() {
                [page] => Some(page),
                _ => maintained.as_ref(),
            };
            own.and_then(|own| keyed.iter().find(|(id, _)| id == own))
        }
    };
    if let Some((id, _)) = found {
        return Ok(id.clone());
    }
    let choices = keyed
        .iter()
        .map(|(id, key)| key.clone().unwrap_or_else(|| id.clone()))
        .collect::<Vec<_>>();
    Err(invalid(&match (named, choices.is_empty()) {
        (_, true) => "This chat is not linked to a Page to report on".to_owned(),
        (None, false) => format!(
            "This chat works on several Pages; pass pageId as one of: {}",
            choices.join(", ")
        ),
        (Some(value), false) => format!(
            "This chat is not linked to {value}; pass pageId as one of: {}",
            choices.join(", ")
        ),
    }))
}
