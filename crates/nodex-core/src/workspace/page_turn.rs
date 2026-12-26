//! One transactional projection owns whose Turn it is. SQL triggers collect changed inputs;
//! LocalCommit reconciles the dirty set before sealing, including reverse prerequisites.
use crate::infrastructure::{
    local_commit::CommitContext,
    sqlite::{StoreError, StoreErrorCode},
};
use nodex_core_contracts::{
    ProjectionImpact,
    library::{PageAssignee, PageWork},
    workspace::*,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};

fn invalid(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
}
fn decode<T: serde::de::DeserializeOwned>(value: String) -> rusqlite::Result<T> {
    serde_json::from_str(&value).map_err(|_| rusqlite::Error::InvalidQuery)
}

struct Facts {
    question_member: Option<String>,
    intake: Option<TurnReason>,
    owner_available: bool,
    delivery_attempt: Option<(String, String)>,
    work: PageWork,
    stage: Option<String>,
    active: Option<(String, Option<i64>)>,
    borrowed: bool,
    awaiting_delivery: bool,
    active_agent: Option<PageAssignee>,
    observation: Option<SessionExecutionObservation>,
    report: Option<String>,
    report_awaits_quiet: bool,
    blocker: Option<nodex_core_contracts::database::DatabaseWorkPage>,
    /// The time planned for the Page is still to come.
    scheduled_ahead: bool,
    holds: Vec<ExecutionHold>,
    waits: super::waits::TurnWaits,
}

/// Terminal stages retire work; otherwise the most specific effective hold owns the Turn.
fn choose(facts: &Facts) -> (TurnActor, Option<TurnReason>) {
    use TurnReason::*;
    if matches!(facts.stage.as_deref(), Some("done" | "canceled")) {
        return (TurnActor::None, None);
    }
    if let Some(reason) = facts.intake.filter(|reason| {
        *reason == Triage
            || !facts.observation.as_ref().is_some_and(|observation| {
                observation.pending_requests.iter().any(|request| {
                    matches!(
                        request.kind,
                        SessionExecutionRequestKind::Question
                            | SessionExecutionRequestKind::Approval
                    )
                })
            })
    }) {
        let actor = if facts.owner_available {
            TurnActor::Member {
                member_id: facts.work.owner.clone(),
            }
        } else {
            TurnActor::Members
        };
        return (actor, Some(reason));
    }
    if let Some(hold) = facts.holds.first() {
        return (
            TurnActor::Member {
                member_id: hold.actor.clone(),
            },
            Some(Paused),
        );
    }
    let owner = || TurnActor::Member {
        member_id: facts.work.owner.clone(),
    };
    let assigned = || match &facts.work.assignee {
        Some(PageAssignee::Member { member_id }) => TurnActor::Member {
            member_id: member_id.clone(),
        },
        Some(assignee @ PageAssignee::Agent { .. }) => TurnActor::Agent {
            assignee: assignee.clone(),
        },
        None => TurnActor::None,
    };
    let executing = || {
        facts
            .active_agent
            .as_ref()
            .map(|assignee| TurnActor::Agent {
                assignee: assignee.clone(),
            })
            .unwrap_or_else(assigned)
    };
    if let Some(observation) = &facts.observation {
        if observation
            .pending_requests
            .iter()
            .any(|request| request.kind == SessionExecutionRequestKind::Question)
        {
            return (
                facts
                    .question_member
                    .as_ref()
                    .map_or_else(owner, |member| TurnActor::Member {
                        member_id: member.clone(),
                    }),
                Some(Question),
            );
        }
        if observation
            .pending_requests
            .iter()
            .any(|request| request.kind == SessionExecutionRequestKind::Approval)
        {
            return (owner(), Some(Approval));
        }
        // A stalled execution no longer supplies healthy working progress.
        if observation.state == SessionExecutionState::Working && !observation.stalled {
            let actor = executing();
            if actor == TurnActor::None {
                return (TurnActor::None, None);
            }
            return (actor, Some(Working));
        }
        if observation.state == SessionExecutionState::Queued {
            if let Some(assignee) = &facts.active_agent {
                return (
                    TurnActor::Agent {
                        assignee: assignee.clone(),
                    },
                    Some(Queued),
                );
            }
            if let Some(queue) = &observation.queue {
                return (
                    TurnActor::Queue {
                        position: queue.position,
                    },
                    Some(Queued),
                );
            }
        }
    }
    // The chat has taken a message for this Page, or its Wait's wake, that no observed Run shows yet.
    if facts.awaiting_delivery || facts.waits.arriving {
        return (executing(), Some(Queued));
    }
    // A wake that could not reach the quiet chat is its Owner's until something answers it.
    if facts.waits.stranded {
        return (owner(), Some(Stalled));
    }
    if let Some(wait) = &facts.waits.live {
        return (
            TurnActor::Wait {
                wait_id: wait.id.clone(),
                label: wait.label.clone(),
                condition: wait.condition,
            },
            Some(Waiting),
        );
    }
    if facts.report.as_deref() == Some("blocked") {
        return (owner(), Some(Blocked));
    }
    if facts.report.as_deref() == Some("failed")
        || facts.observation.as_ref().is_some_and(|observation| {
            observation.state == SessionExecutionState::Failed && !observation.person_stopped
        })
    {
        return (owner(), Some(Failed));
    }
    if facts
        .observation
        .as_ref()
        .is_some_and(|observation| observation.stalled)
    {
        return (owner(), Some(Stalled));
    }
    if facts.stage.as_deref() == Some("review") {
        if facts.report_awaits_quiet || (facts.borrowed && facts.observation.is_none()) {
            return (TurnActor::None, None);
        }
        return (owner(), Some(Review));
    }
    if facts.stage.as_deref() == Some("doing")
        && matches!(facts.work.assignee, Some(PageAssignee::Agent { .. }))
        && facts.report.is_none()
        && facts.observation.as_ref().is_some_and(|observation| {
            observation.state == SessionExecutionState::Idle
                && observation.run_id.is_some()
                && (facts.borrowed
                    || facts.active.as_ref().is_some_and(|(_, selected_at)| {
                        observation
                            .run_started_at
                            .zip(*selected_at)
                            .is_some_and(|(started, selected_at)| started > selected_at)
                    }))
                && observation.terminal_status == Some(SessionExecutionTerminalStatus::Completed)
                && !observation.person_stopped
                && !observation.stalled
                && observation.pending_request_ids.is_empty()
                && observation.pending_requests.is_empty()
        })
    {
        return (owner(), Some(Reply));
    }
    if let Some(page) = &facts.blocker {
        return (
            TurnActor::Page {
                page_id: page.page_id.clone(),
                key: page.page_key.clone(),
            },
            Some(WaitingOnPrerequisite),
        );
    }
    if facts.active.is_none()
        && matches!(facts.stage.as_deref(), Some("triage" | "plan"))
        && matches!(facts.work.assignee, Some(PageAssignee::Agent { .. }))
    {
        return if facts.work.auto_start && facts.scheduled_ahead {
            (assigned(), Some(Scheduled))
        } else if facts.work.auto_start {
            (assigned(), Some(Starting))
        } else {
            (owner(), Some(ReadyToStart))
        };
    }
    if facts.stage.as_deref() == Some("doing")
        && matches!(facts.work.assignee, Some(PageAssignee::Member { .. }))
    {
        return (assigned(), Some(Working));
    }
    (TurnActor::None, None)
}

/// The Pages whose planned time is still to come.
fn scheduled_ahead(connection: &Connection, ids: &[&str]) -> Result<BTreeSet<String>, StoreError> {
    // Historical migrations also initialize episodes before a Page could have a schedule.
    let has_schedules: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='page_schedules')",
        [],
        |r| r.get(0),
    )?;
    if !has_schedules {
        return Ok(BTreeSet::new());
    }
    Ok(connection
        .prepare(&format!(
            "SELECT selected.value FROM json_each(?1) selected WHERE {}",
            crate::schedule::store::ahead_sql("selected.value")
        ))?
        .query_map([json!(ids).to_string()], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

fn facts(connection: &Connection, ids: &[&str]) -> Result<BTreeMap<String, Facts>, StoreError> {
    // Historical migrations also initialize episodes before intake became a Turn input.
    let has_intake: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='inbox_intake')",
        [],
        |r| r.get(0),
    )?;
    let intake = if has_intake {
        connection.prepare("SELECT intake.page_id,intake.triage,intake.recovery,
            EXISTS(SELECT 1 FROM members member WHERE member.id=json_extract(work.value_json,'$.owner')
              AND member.lifecycle='active' AND member.library_id=intake.library_id),
            proposal.proposal_id,proposal.state
            FROM json_each(?1) selected JOIN inbox_intake intake ON intake.page_id=selected.value
            JOIN block_properties work ON work.block_id=intake.page_id AND work.property_key='work'
            JOIN inbox_entries entry ON entry.page_id=intake.page_id
            LEFT JOIN inbox_proposals proposal ON proposal.proposal_id=entry.current_proposal_id
            WHERE intake.triage OR intake.recovery")?
            .query_map([json!(ids).to_string()], |r| {
                let recovery: bool = r.get(2)?;
                let attempt = if recovery { Some((r.get(4)?, r.get(5)?)) } else { None };
                Ok((r.get::<_, String>(0)?, (if recovery { TurnReason::DeliveryRecovery } else { TurnReason::Triage }, r.get::<_, bool>(3)?, attempt)))
            })?
            .collect::<rusqlite::Result<BTreeMap<_, _>>>()?
    } else {
        BTreeMap::new()
    };
    let ahead = scheduled_ahead(connection, ids)?;
    let blockers = crate::database::work_graph::summaries(connection, ids)?;
    let wait_pages = super::waits::wait_pages_sql(connection)?;
    let mut holds = super::execution_holds::for_pages(connection, ids)?;
    // Older schema upgrades initialize Turn episodes before delivery-scoped facts exist.
    let scoped: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='page_active_chat_execution')",
        [],
        |r| r.get(0),
    )?;
    let (scope_columns, observation_join, report_filter) = if scoped {
        (
            "observation.borrowed_scope_kind, observation.borrowed_scope_id",
            "LEFT JOIN page_active_chat_execution observation ON observation.page_id=active.page_id",
            "AND (active.borrowed_scope_id IS NULL OR report.report_run_id=COALESCE(json_extract(observation.observed_json,'$.runId'),CASE WHEN active.borrowed_scope_kind='run' THEN active.borrowed_scope_id END))",
        )
    } else {
        (
            "NULL, NULL",
            "LEFT JOIN session_execution_observations observation ON observation.session_id=active.session_id",
            "",
        )
    };
    let rows = connection.prepare(&format!("SELECT page.block_id,work.value_json,json_extract(status.value_json,'$'),active.session_id,CAST(round(unixepoch(active.set_at,'subsec')*1000) AS INTEGER),observation.observed_json,report.report_outcome,
        CASE WHEN report.report_outcome='ready' AND report.report_status_moved
            AND report.status_fence=page.status_person_revision THEN
          NOT COALESCE((json_extract(observation.observed_json,'$.state') IN ('idle','failed')
               OR (json_extract(observation.observed_json,'$.state')='unavailable'
                 AND (json_extract(observation.observed_json,'$.terminalStatus')='completed'
                   OR (json_extract(observation.observed_json,'$.terminalStatus')='interrupted'
                     AND json_extract(observation.observed_json,'$.personStopped')=1))
                 AND json_array_length(observation.observed_json,'$.pendingRequestIds')=0))
            AND (report.report_run_id IS NULL
                OR report.report_run_id=json_extract(observation.observed_json,'$.runId')
                OR (json_extract(observation.observed_json,'$.personStopped')=1
                    AND json_extract(observation.observed_json,'$.runStartedAt') IS NULL)),0)
        ELSE 0 END, {scope_columns}
        FROM json_each(?1) selected JOIN pages page ON page.block_id=selected.value JOIN blocks block ON block.id=page.block_id JOIN block_properties work ON work.block_id=page.block_id AND work.property_key='work' LEFT JOIN data_source_page_memberships membership ON membership.page_block_id=page.block_id AND membership.data_source_id=page.parent_id AND page.parent_kind='data_source' AND membership.removed_at IS NULL LEFT JOIN data_source_properties status_property ON status_property.data_source_id=membership.data_source_id AND status_property.id='status' AND status_property.lifecycle='active' LEFT JOIN data_source_property_values status ON status.data_source_id=membership.data_source_id AND status.membership_id=membership.id AND status.property_id=status_property.id LEFT JOIN page_active_chats active ON active.page_id=page.block_id {observation_join} LEFT JOIN project_session_pages report ON report.page_id=page.block_id AND report.session_id=active.session_id {report_filter}"))?
        .query_map([json!(ids).to_string()], |row| Ok((row.get::<_,String>(0)?, row.get::<_,String>(1)?, row.get::<_,Option<String>>(2)?, row.get::<_,Option<String>>(3)?, row.get::<_,Option<i64>>(4)?, row.get::<_,Option<String>>(5)?, row.get::<_,Option<String>>(6)?, row.get::<_,bool>(7)?, row.get::<_,Option<String>>(8)?, row.get::<_,Option<String>>(9)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter()
        .map(
            |(
                id,
                work,
                stage,
                active,
                selected_at,
                observation,
                report,
                report_awaits_quiet,
                scope_kind,
                scope_id,
            )| {
                let work = crate::library::parse_page_work(&decode(work)?)?;
                let observation: Option<SessionExecutionObservation> =
                    observation.map(decode).transpose()?;
                let borrowed = scope_kind.is_some();
                let awaiting_delivery = scope_kind.as_deref() == Some("delivery") && observation.is_none();
                let selection = if borrowed {
                    observation.as_ref().and_then(|observation| observation.agent.clone())
                } else if let Some(session) = &active {
                    super::page_chat::session_agent_selection(connection, session)?
                } else {
                    None
                };
                let active_agent = selection.map(|agent| PageAssignee::Agent {
                    instance_id: agent.instance_id,
                    model: agent.model,
                    effort: agent.effort,
                });
                let blocker = blockers
                    .get(&id)
                    .and_then(|summary| summary.blockers.first())
                    .cloned();
                let waits = match wait_pages {
                    Some(wait_pages) if active.is_some() => {
                        super::waits::turn_waits(connection, &id, wait_pages)?
                    }
                    _ => Default::default(),
                };
                let observed_run = observation.as_ref().and_then(|o| o.run_id.as_deref());
                let question_member = match (active.as_deref(), scope_kind.as_deref(), scope_id.as_deref()) {
                    (Some(session), Some("delivery"), Some(message)) => connection.query_row(
                        "SELECT member_id FROM session_requesting_members WHERE session_id=?1 AND message_id=?2",
                        params![session,message],
                        |r| r.get(0),
                    ).optional()?,
                    (Some(session), Some("run"), _) => connection.query_row(
                        "SELECT member_id FROM session_run_members WHERE session_id=?1 AND run_id=?2 AND message_id IS NOT NULL",
                        params![session,observed_run],
                        |r| r.get(0),
                    ).optional()?,
                    (Some(session), _, _) => crate::infrastructure::actors::session_requester(
                        connection, session, observed_run,
                    )?,
                    _ => None,
                };
                Ok((
                    id.clone(),
                    Facts {
                        intake: intake.get(&id).map(|(reason, _, _)| *reason),
                        owner_available: intake.get(&id).is_some_and(|(_, owner, _)| *owner),
                        delivery_attempt: intake
                            .get(&id)
                            .and_then(|(_, _, attempt)| attempt.clone()),
                        question_member,
                        scheduled_ahead: ahead.contains(&id),
                        holds: holds.remove(&id).unwrap_or_default(),
                        work,
                        stage,
                        active: active.map(|id| (id, selected_at)),
                        active_agent,
                        borrowed,
                        awaiting_delivery,
                        observation,
                        report,
                        report_awaits_quiet,
                        blocker,
                        waits,
                    },
                ))
            },
        )
        .collect()
}

// Leave room in a workspace event for both Session and Project identities.
const MAX_CHAT_TURN_INVALIDATIONS: usize = 128;
const CHAT_ATTENTION_REASON: &str = "(episode.signature ->> '$[1]' IN ('question','approval','review','blocked','failed','stalled','reply'))";

/// The persisted episode contains everything an attention Turn needs. Snoozing that episode
/// changes when the Inbox shows it, while the chat still has the same current Turn.
pub(super) fn chat_turn_column(session: &str, library: &str, member: &str) -> String {
    format!(
        "(SELECT json_object('page_id', episode.page_id, 'actor', json(episode.signature -> '$[0]'),
                  'reason', episode.signature ->> '$[1]', 'since', episode.since,
                  'episode', episode.episode, 'hold', NULL)
          FROM page_active_chats active
          JOIN page_turn_episodes episode ON episode.page_id = active.page_id
          JOIN blocks block ON block.id = active.page_id
          WHERE active.session_id = {session} AND block.library_id = {library}
            AND block.lifecycle = 'active'
            AND (episode.signature ->> '$[0].kind' = 'members'
              OR (episode.signature ->> '$[0].kind' = 'member'
                AND episode.signature ->> '$[0].member_id' = {member}))
            AND {CHAT_ATTENTION_REASON}
          ORDER BY (episode.signature ->> '$[1]' IN ('question','approval')) DESC,
            episode.since DESC, episode.page_id
          LIMIT 1) AS page_turn"
    )
}

pub(super) fn chat_turn_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Option<PageTurn>> {
    row.get::<_, Option<String>>("page_turn")?
        .map(decode)
        .transpose()
}

fn signature(actor: &TurnActor, reason: Option<TurnReason>, facts: &Facts) -> String {
    // Page key is presentation metadata, not a new actor; queue position is part of its actor.
    let actor = match actor {
        TurnActor::Page { page_id, .. } => json!({"kind":"page", "page_id":page_id}),
        actor => json!(actor),
    };
    let hold = (reason == Some(TurnReason::Paused)).then(|| {
        facts
            .holds
            .iter()
            .map(|hold| json!([hold.scope, hold.revision]))
            .collect::<Vec<_>>()
    });
    if let Some(attempt) = facts
        .delivery_attempt
        .as_ref()
        .filter(|_| reason == Some(TurnReason::DeliveryRecovery))
    {
        return json!([actor, reason, hold, attempt]).to_string();
    }
    if reason == Some(TurnReason::Reply) {
        let session_id = facts.active.as_ref().map(|(id, _)| id);
        let run_id = facts.observation.as_ref().and_then(|o| o.run_id.as_ref());
        return json!([actor, reason, hold, [session_id, run_id]]).to_string();
    }
    if facts.borrowed && matches!(reason, Some(TurnReason::Question | TurnReason::Approval)) {
        let observation = facts.observation.as_ref();
        return json!([
            actor,
            reason,
            hold,
            observation.map(|o| (&o.run_id, &o.pending_request_ids))
        ])
        .to_string();
    }
    json!([actor, reason, hold]).to_string()
}

fn episode_id(page: &str, reason: Option<TurnReason>, signature: &str, change: &str) -> String {
    // A completed Run asks its Owner once, even when a hold briefly hides its Turn.
    if reason == Some(TurnReason::Reply) {
        return crate::domain::identity::stable_uuid_v7("page-turn-reply", signature, page);
    }
    crate::domain::identity::stable_uuid_v7("page-turn", change, page)
}

pub(super) fn read_turns(
    connection: &Connection,
    library_id: &str,
    page_ids: &[String],
) -> Result<Vec<PageTurn>, StoreError> {
    if page_ids.len() > 200 {
        return Err(invalid("Turn window is bounded to 200 Pages"));
    }
    for id in page_ids {
        super::session_mutation::validate_id("page_id", id)?;
    }
    let count:i64=connection.query_row("SELECT count(DISTINCT page.block_id) FROM json_each(?1) selected JOIN pages page ON page.block_id=selected.value AND page.library_id=?2",params![json!(page_ids).to_string(),library_id],|row|row.get(0))?;
    if count as usize
        != page_ids
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
            .len()
    {
        return Err(StoreError::new(
            StoreErrorCode::NotFound,
            "Turn Page is unavailable",
            false,
        ));
    }
    turns(connection, page_ids)
}

pub(crate) fn turns(
    connection: &Connection,
    page_ids: &[String],
) -> Result<Vec<PageTurn>, StoreError> {
    if page_ids.len() > 200 {
        return Err(invalid("Turn window is bounded to 200 Pages"));
    }
    for id in page_ids {
        super::session_mutation::validate_id("page_id", id)?;
    }
    let ids = page_ids.iter().map(String::as_str).collect::<Vec<_>>();
    let facts = facts(connection, &ids)?;
    let episodes=connection.prepare("SELECT page_id,signature,episode,since FROM page_turn_episodes WHERE page_id IN (SELECT value FROM json_each(?1))")?.query_map([json!(page_ids).to_string()],|r|Ok((r.get::<_,String>(0)?,(r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?))))?.collect::<rusqlite::Result<BTreeMap<_,_>>>()?;
    let open:Option<(String,String)>=connection.query_row("SELECT store_epoch||':'||commit_seq,committed_at FROM local_commits WHERE commit_seq=(SELECT max(commit_seq) FROM local_commits) AND finalized=0",[],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    page_ids
        .iter()
        .map(|id| {
            let facts = facts.get(id).ok_or_else(|| {
                StoreError::new(StoreErrorCode::NotFound, "Turn Page is unavailable", false)
            })?;
            let (actor, reason) = choose(facts);
            let persisted = episodes.get(id).cloned();
            let current_signature = signature(&actor, reason, facts);
            let (episode, since) = match persisted {
                Some((signature, episode, since)) if signature == current_signature => {
                    (episode, since)
                }
                _ => {
                    // Projection patches may be assembled before the commit seals. Use the exact
                    // forthcoming episode without mutating from a read or publishing an old episode.
                    let (identity, now) = open
                        .clone()
                        .unwrap_or_else(|| ("initial".into(), "1970-01-01T00:00:00.000Z".into()));
                    (episode_id(id, reason, &current_signature, &identity), now)
                }
            };
            Ok(PageTurn {
                page_id: id.clone(),
                actor,
                reason,
                episode,
                since,
                hold: facts
                    .holds
                    .first()
                    .cloned()
                    .filter(|_| reason == Some(TurnReason::Paused)),
            })
        })
        .collect()
}

#[derive(Default)]
pub(crate) struct TurnRefresh {
    pub(crate) affected: Vec<String>,
    changed: Vec<String>,
}

/// Migrations and commits derive episodes from the same durable facts.
pub(crate) fn initialize(
    connection: &Connection,
    identity: &str,
    now: &str,
) -> Result<TurnRefresh, StoreError> {
    let dirty = connection
        .prepare("SELECT page_id FROM page_turn_dirty ORDER BY page_id")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if dirty.is_empty() {
        return Ok(TurnRefresh::default());
    }
    let mut affected = dirty.clone();
    let reverse = connection.prepare("SELECT DISTINCT membership.page_block_id FROM json_each(?1) dirty JOIN data_source_relation_edges edge ON edge.target_page_block_id=dirty.value AND edge.property_id='blocked_by' JOIN data_source_page_memberships membership ON membership.id=edge.source_membership_id")?.query_map([json!(dirty).to_string()], |r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    affected.extend(reverse);
    affected.sort();
    affected.dedup();
    // Non-Page Blocks also participate in lifecycle writes; they have no Turn.
    affected=connection.prepare("SELECT page.block_id FROM json_each(?1) selected JOIN pages page ON page.block_id=selected.value ORDER BY page.block_id")?.query_map([json!(affected).to_string()],|row|row.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut changed = Vec::new();
    // Derive in bounded batches, even for a Source lifecycle mutation.
    for chunk in affected.chunks(200) {
        let ids = chunk.iter().map(String::as_str).collect::<Vec<_>>();
        let current = facts(connection, &ids)?;
        for (id, facts) in current {
            let (actor, reason) = choose(&facts);
            let signature = signature(&actor, reason, &facts);
            let episode = episode_id(&id, reason, &signature, identity);
            let updated = connection.execute("INSERT INTO page_turn_episodes(page_id,signature,episode,since) VALUES(?1,?2,?3,?4) ON CONFLICT(page_id) DO UPDATE SET signature=excluded.signature,episode=excluded.episode,since=excluded.since WHERE page_turn_episodes.signature<>excluded.signature",params![id,signature,episode,now])?;
            if updated > 0 {
                changed.push(id);
            }
        }
    }
    if connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='page_turn_notification_intents')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        connection.execute("INSERT INTO page_turn_notification_intents(member_id,page_id,episode,created_at) SELECT member.id,episode.page_id,episode.episode,episode.since FROM page_turn_episodes episode JOIN inbox_rows rows ON rows.page_id=episode.page_id AND rows.row_kind='turn' JOIN members member ON member.id=json_extract(episode.signature,'$[0].member_id') AND member.library_id=rows.library_id AND member.lifecycle='active' WHERE json_extract(episode.signature,'$[1]') IN ('question','approval','review','blocked','failed','reply') AND episode.page_id IN (SELECT value FROM json_each(?1)) ON CONFLICT DO NOTHING",[json!(affected).to_string()])?;
    }
    connection.execute("DELETE FROM page_turn_dirty", [])?;
    Ok(TurnRefresh { affected, changed })
}

/// Runs once at the semantic commit boundary, before LocalCommit evidence is sealed.
pub(crate) fn reconcile(connection: &Connection, commit: &CommitContext) -> Result<(), StoreError> {
    if !connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='page_turn_dirty')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        return Ok(());
    }
    let TurnRefresh {
        affected: mut ids,
        changed,
    } = initialize(
        connection,
        &format!("{}:{}", commit.store_epoch(), commit.commit_seq()),
        commit.committed_at(),
    )?;
    if ids.is_empty() {
        return Ok(());
    }
    super::inbox::snooze::retire_episodes(connection, &ids)?;
    // Related chats can have held this Turn before the Active chat changed. Refresh their
    // lists too. Scope by the chat's Project, which can differ from the Page's Project.
    let chats = connection
        .prepare(&format!(
            "SELECT DISTINCT session.id, session.project_id
         FROM json_each(?1) affected
         JOIN page_turn_episodes episode ON episode.page_id=affected.value
         JOIN project_session_pages link ON link.page_id=episode.page_id
         JOIN project_sessions session ON session.id=link.session_id
         WHERE {CHAT_ATTENTION_REASON} OR episode.page_id IN (SELECT value FROM json_each(?2))
         ORDER BY session.id LIMIT {limit}",
            limit = MAX_CHAT_TURN_INVALIDATIONS + 1,
        ))?
        .query_map(
            params![json!(ids).to_string(), json!(changed).to_string()],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let scopes = if chats.len() > MAX_CHAT_TURN_INVALIDATIONS {
        vec![ProjectSessionInvalidationScope::All]
    } else {
        chats
            .iter()
            .map(|(_, project)| project.as_deref())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .map(super::mutation::project_session_scope)
            .collect()
    };
    let sessions: Vec<_> = chats
        .into_iter()
        .take(MAX_CHAT_TURN_INVALIDATIONS)
        .map(|(id, _)| id)
        .collect();

    let impacts=connection.prepare("SELECT projection_impact_json FROM local_commit_effects WHERE store_epoch=?1 AND commit_seq=?2")?.query_map(params![commit.store_epoch(),commit.commit_seq()],|r|decode::<ProjectionImpact>(r.get(0)?))?.collect::<rusqlite::Result<Vec<_>>>()?;
    if impacts
        .iter()
        .any(|impact| matches!(impact, ProjectionImpact::All))
    {
        ids.clear();
    } else {
        ids.retain(|id| !impacts.iter().any(|impact|matches!(impact,ProjectionImpact::Resources { page_ids,.. } if page_ids.contains(id))));
    }
    if ids.is_empty() && scopes.is_empty() {
        return Ok(());
    }
    let impact = if ids.is_empty() {
        ProjectionImpact::None
    } else {
        let impact = crate::infrastructure::projection_impact::expand_database_coordinates(
            connection,
            ProjectionImpact::Resources {
                page_ids: ids.clone(),
                database_ids: vec![],
                data_source_ids: vec![],
                view_ids: vec![],
                document_heads: vec![],
            },
        )?;
        // Supplemental Turn changes need authority-scoped read repairs, not row patches:
        // metadata mutations such as Page-key renames intentionally avoid per-row payloads.
        let libraries = connection.prepare("SELECT DISTINCT page.library_id FROM json_each(?1) selected JOIN pages page ON page.block_id=selected.value")?.query_map([json!(ids).to_string()], |row| row.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        for library in libraries {
            crate::database::record_local_projection_read_repairs(
                connection, commit, &library, &impact,
            )?;
        }
        impact
    };
    crate::infrastructure::event_log::append_change_log(connection, crate::infrastructure::event_log::NewChangeLogEntry {
        project_id:None, store_epoch:commit.store_epoch(),kind:"project_workspace.changed",operation_id:Some(commit.operation_id()),block_ids:&ids,document_ids:&[],database_block_ids:&[],
        payload_json:&json!({"module":"project_workspace","kind":"workspace_changed","operationKind":"page_turn","inboxChanged":true,"projectIds":[],"sessionIds":[],"threadIds":[],"sessionSummaryScopes":scopes,"sessionDetailIds":sessions}).to_string(),
        projection_impact:&impact,committed_at:commit.committed_at(),
    }, commit)?;
    Ok(())
}

pub(super) fn observer(
    connection: &Connection,
    id: &str,
) -> Result<Option<SessionExecutionObserver>, StoreError> {
    super::session_mutation::validate_id("session_id", id)?;
    let row: Option<(String,i64,Option<String>,bool)> = connection.query_row("SELECT session.created_at,COALESCE(observation.revision,0),observation.observed_json,EXISTS(SELECT 1 FROM managed_chats WHERE session_id=session.id) FROM project_sessions session LEFT JOIN session_execution_observations observation ON observation.session_id=session.id WHERE session.id=?1 AND session.archived=0 AND NOT EXISTS (SELECT 1 FROM nodex_decision_runs WHERE session_id=session.id) AND (EXISTS (SELECT 1 FROM managed_chats WHERE session_id=session.id) OR EXISTS (SELECT 1 FROM page_active_chats WHERE session_id=session.id) OR EXISTS (SELECT 1 FROM project_session_execution_bindings WHERE session_id=session.id))",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?;
    row.map(|(since, revision, observation, managed)| {
        Ok(SessionExecutionObserver {
            session_id: id.into(),
            since,
            revision,
            observation: observation.map(decode).transpose()?,
            managed,
            scopes: scope_observers(connection, id)?,
        })
    })
    .transpose()
}
fn scope_observers(
    connection: &Connection,
    session: &str,
) -> Result<Vec<SessionScopedObserver>, StoreError> {
    let mut statement = connection.prepare(
        "SELECT DISTINCT active.borrowed_scope_kind, active.borrowed_scope_id, active.observed_json,
                json_extract(handoff.question_response_json,'$.request_id'),
                json_extract(handoff.question_response_json,'$.run_id')
         FROM page_active_chat_execution active
         LEFT JOIN inbox_handoffs handoff ON active.borrowed_scope_kind='delivery'
           AND handoff.message_id=active.borrowed_scope_id
         LEFT JOIN inbox_proposals proposal USING(proposal_id)
         WHERE active.session_id=?1 AND active.borrowed_scope_id IS NOT NULL
           AND (proposal.state IS NULL OR proposal.state IN ('dispatching','completed'))
         ORDER BY active.borrowed_scope_kind,active.borrowed_scope_id",
    )?;
    Ok(statement
        .query_map([session], |r| {
            let kind: String = r.get(0)?;
            let id = r.get(1)?;
            let scope = if kind == "run" {
                SessionExecutionScope::Run { id }
            } else {
                SessionExecutionScope::Delivery { id }
            };
            Ok(SessionScopedObserver {
                scope,
                observation: r.get::<_, Option<String>>(2)?.map(decode).transpose()?,
                question_request_id: r.get(3)?,
                question_run_id: r.get(4)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

pub(super) fn observers(
    connection: &Connection,
    after: Option<&str>,
    limit: u32,
) -> Result<Vec<SessionExecutionObserver>, StoreError> {
    if !(1..=100).contains(&limit) {
        return Err(invalid("Observation window is bounded to 100 Sessions"));
    }
    let ids=connection.prepare("SELECT id FROM project_sessions session WHERE archived=0 AND NOT EXISTS (SELECT 1 FROM nodex_decision_runs WHERE session_id=session.id) AND (?1 IS NULL OR id>?1) AND (EXISTS (SELECT 1 FROM managed_chats WHERE session_id=session.id) OR EXISTS (SELECT 1 FROM page_active_chats WHERE session_id=session.id) OR EXISTS (SELECT 1 FROM project_session_execution_bindings WHERE session_id=session.id)) ORDER BY id LIMIT ?2")?.query_map(params![after,limit],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    ids.iter()
        .map(|id| observer(connection, id)?.ok_or_else(|| invalid("Observed Session disappeared")))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn base() -> Facts {
        Facts {
            intake: None,
            owner_available: true,
            delivery_attempt: None,
            question_member: None,
            work: PageWork {
                owner: "owner".into(),
                assignee: Some(PageAssignee::Agent {
                    instance_id: "codex".into(),
                    model: "gpt".into(),
                    effort: None,
                }),
                auto_start: false,
            },
            stage: Some("plan".into()),
            active: None,
            borrowed: false,
            awaiting_delivery: false,
            active_agent: None,
            observation: None,
            report: None,
            report_awaits_quiet: false,
            blocker: None,
            scheduled_ahead: false,
            holds: vec![],
            waits: Default::default(),
        }
    }
    #[test]
    fn reply_requires_an_idle_completed_run_without_other_attention_or_report() {
        use SessionExecutionState as State;
        use TurnReason::*;
        let mut facts = base();
        facts.stage = Some("doing".into());
        facts.active = Some(("chat".into(), Some(0)));
        let mut completed = observation(State::Idle);
        completed.run_id = Some("run".into());
        completed.run_started_at = Some(1);
        completed.terminal_status = Some(SessionExecutionTerminalStatus::Completed);
        facts.observation = Some(completed.clone());
        facts.blocker = Some(nodex_core_contracts::database::DatabaseWorkPage {
            page_id: "blocker".into(),
            page_key: None,
            title: "Prerequisite".into(),
            status: None,
        });
        assert_eq!(
            choose(&facts),
            (
                TurnActor::Member {
                    member_id: "owner".into()
                },
                Some(Reply)
            )
        );

        let (owner, reason) = choose(&facts);
        let first = signature(&owner, reason, &facts);
        assert_eq!(
            episode_id("page", reason, &first, "before"),
            episode_id("page", reason, &first, "after")
        );
        facts.observation.as_mut().unwrap().run_id = Some("next".into());
        let next = signature(&owner, reason, &facts);
        assert_ne!(
            episode_id("page", reason, &first, "before"),
            episode_id("page", reason, &next, "before")
        );
        facts.observation = Some(completed.clone());
        facts.active = Some(("another-chat".into(), Some(0)));
        assert_ne!(signature(&owner, reason, &facts), first);
        facts.active = Some(("chat".into(), Some(1)));
        assert_eq!(choose(&facts).1, Some(WaitingOnPrerequisite));
        facts.active = Some(("chat".into(), Some(0)));
        let agent = facts.work.assignee.replace(PageAssignee::Member {
            member_id: "assignee".into(),
        });
        facts.blocker = None;
        assert_eq!(
            choose(&facts),
            (
                TurnActor::Member {
                    member_id: "assignee".into()
                },
                Some(Working)
            )
        );
        facts.work.assignee = agent;
        facts.blocker = Some(nodex_core_contracts::database::DatabaseWorkPage {
            page_id: "blocker".into(),
            page_key: None,
            title: "Prerequisite".into(),
            status: None,
        });

        let mut stopped = completed.clone();
        stopped.person_stopped = true;
        let mut failed = completed.clone();
        failed.state = State::Failed;
        let mut stalled = completed.clone();
        stalled.stalled = true;
        let mut pending = completed.clone();
        pending.pending_requests = vec![SessionExecutionRequest {
            id: "question".into(),
            kind: SessionExecutionRequestKind::Question,
            question: None,
            options: vec![],
        }];
        let mut pending_identity_only = completed.clone();
        pending_identity_only.pending_request_ids = vec!["request".into()];
        for (fact, reason) in [
            (stopped, WaitingOnPrerequisite),
            (failed, Failed),
            (stalled, Stalled),
            (pending, Question),
            (pending_identity_only, WaitingOnPrerequisite),
        ] {
            facts.observation = Some(fact);
            assert_eq!(choose(&facts).1, Some(reason));
        }
        facts.observation = Some(completed);
        facts.report = Some("ready".into());
        assert_eq!(choose(&facts).1, Some(WaitingOnPrerequisite));
        facts.stage = Some("review".into());
        assert_eq!(choose(&facts).1, Some(Review));
    }

    #[test]
    fn a_wait_holds_the_quiet_chats_turn_and_a_stranded_wake_goes_to_the_owner() {
        use SessionExecutionState as E;
        use TurnReason::*;
        let mut f = base();
        f.stage = Some("doing".into());
        f.active = Some(("chat".into(), Some(0)));
        let mut completed = observation(E::Idle);
        completed.run_started_at = Some(1);
        completed.terminal_status = Some(SessionExecutionTerminalStatus::Completed);
        f.observation = Some(completed.clone());
        assert_eq!(choose(&f).1, Some(Reply));
        f.waits.live = Some(super::super::waits::TurnWait {
            id: "wait".into(),
            label: "PR #374".into(),
            condition: nodex_core_contracts::waits::WaitConditionKind::Checks,
        });
        let waiting = (
            TurnActor::Wait {
                wait_id: "wait".into(),
                label: "PR #374".into(),
                condition: nodex_core_contracts::waits::WaitConditionKind::Checks,
            },
            Some(Waiting),
        );
        assert_eq!(choose(&f), waiting);
        // The Wait's identity is the actor's: the same Wait keeps one episode.
        let first = signature(&waiting.0, waiting.1, &f);
        f.observation.as_mut().unwrap().run_id = Some("later".into());
        assert_eq!(signature(&waiting.0, waiting.1, &f), first);
        for (stage, report) in [("doing", Some("blocked")), ("review", None)] {
            f.stage = Some(stage.into());
            f.report = report.map(Into::into);
            assert_eq!(choose(&f), waiting);
        }
        f.report = None;
        f.stage = Some("doing".into());
        for (state, reason) in [(E::Working, Working), (E::Queued, Queued)] {
            f.observation = Some(observation(state));
            f.active_agent = Some(f.work.assignee.clone().unwrap());
            assert_eq!(choose(&f).1, Some(reason));
        }
        f.active_agent = None;
        f.observation = Some(completed.clone());
        f.observation
            .as_mut()
            .unwrap()
            .pending_requests
            .push(SessionExecutionRequest {
                id: "q".into(),
                question: None,
                options: vec![],
                kind: SessionExecutionRequestKind::Question,
            });
        assert_eq!(choose(&f).1, Some(Question));

        f.observation = Some(completed.clone());
        f.waits.stranded = true;
        let owner = TurnActor::Member {
            member_id: "owner".into(),
        };
        assert_eq!(choose(&f), (owner, Some(Stalled)));
    }

    fn observation(state: SessionExecutionState) -> SessionExecutionObservation {
        SessionExecutionObservation {
            agent: None,
            state,
            run_id: Some("run".into()),
            run_started_at: Some(0),
            earlier_run_start: None,
            failure_reason: None,
            last_reply_excerpt: None,
            pending_request_ids: vec![],
            pending_requests: vec![],
            queue: None,
            terminal_status: None,
            person_stopped: false,
            stalled: false,
            progress_fingerprint: None,
            progress_since: 0,
        }
    }
    #[test]
    fn precedence_matrix_covers_every_turn_and_overlapping_facts() {
        use SessionExecutionState as E;
        use TurnReason::*;
        let mut f = base();
        assert_eq!(choose(&f).1, Some(ReadyToStart));
        f.work.auto_start = true;
        assert_eq!(choose(&f).1, Some(Starting));
        f.active = Some(("chat".into(), Some(0)));
        assert_eq!(choose(&f), (TurnActor::None, None));
        f.work.assignee = Some(PageAssignee::Member {
            member_id: "person".into(),
        });
        f.stage = Some("doing".into());
        assert_eq!(
            choose(&f),
            (
                TurnActor::Member {
                    member_id: "person".into()
                },
                Some(Working)
            )
        );
        f.blocker = Some(nodex_core_contracts::database::DatabaseWorkPage {
            page_id: "blocker".into(),
            page_key: Some("NODEX-2".into()),
            title: "Prerequisite".into(),
            status: None,
        });
        assert_eq!(choose(&f).1, Some(WaitingOnPrerequisite));
        f.stage = Some("review".into());
        assert_eq!(choose(&f).1, Some(Review));
        f.observation = Some(observation(E::Working));
        f.observation.as_mut().unwrap().stalled = true;
        assert_eq!(choose(&f).1, Some(Stalled));
        f.observation = Some(observation(E::Failed));
        assert_eq!(choose(&f).1, Some(Failed));
        f.observation.as_mut().unwrap().person_stopped = true;
        assert_eq!(choose(&f).1, Some(Review));
        f.observation = Some(observation(E::Unavailable));
        assert_eq!(choose(&f).1, Some(Review));
        f.report = Some("failed".into());
        assert_eq!(choose(&f).1, Some(Failed));
        f.report = Some("blocked".into());
        assert_eq!(choose(&f).1, Some(Blocked));
        f.observation = Some(observation(E::Queued));
        f.observation.as_mut().unwrap().queue = Some(SessionExecutionQueue {
            run_id: "run".into(),
            position: 2,
            waiting_since: "now".into(),
        });
        assert_eq!(choose(&f), (TurnActor::Queue { position: 2 }, Some(Queued)));
        f.observation = Some(observation(E::Working));
        assert_eq!(choose(&f).1, Some(Working));
        f.observation
            .as_mut()
            .unwrap()
            .pending_requests
            .push(SessionExecutionRequest {
                id: "a".into(),
                question: None,
                options: vec![],
                kind: SessionExecutionRequestKind::Approval,
            });
        assert_eq!(choose(&f).1, Some(Approval));
        f.observation
            .as_mut()
            .unwrap()
            .pending_requests
            .push(SessionExecutionRequest {
                id: "q".into(),
                question: None,
                options: vec![],
                kind: SessionExecutionRequestKind::Question,
            });
        assert_eq!(
            choose(&f),
            (
                TurnActor::Member {
                    member_id: "owner".into()
                },
                Some(Question)
            )
        );
        let mut unassigned = base();
        unassigned.work.assignee = None;
        unassigned.observation = Some(observation(E::Working));
        assert_eq!(choose(&unassigned), (TurnActor::None, None));
        f.holds.push(ExecutionHold {
            scope: ExecutionHoldScope::Space,
            actor: "pauser".into(),
            revision: 1,
            paused_at: "now".into(),
        });
        assert_eq!(
            choose(&f),
            (
                TurnActor::Member {
                    member_id: "pauser".into()
                },
                Some(Paused)
            )
        );
        for stage in ["done", "canceled"] {
            f.stage = Some(stage.into());
            assert_eq!(choose(&f), (TurnActor::None, None));
        }
    }
}
