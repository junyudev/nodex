//! Member advice is scoped to a Turn episode. Decisions retain the advice they used.
use super::*;
use nodex_core_contracts::inbox::{
    InboxDueTurnAdvice, InboxSettledTurnAdvice, InboxTurnAdvice, InboxTurnAdviceAction,
    ProjectWorkspaceInboxSuggestionState, ProjectWorkspaceInboxTurnInput,
};
use nodex_core_contracts::{
    Actor, ServiceKind,
    workspace::{PageTurn, TurnActor, TurnReason},
};

pub(super) fn reply_reason(reason: Option<TurnReason>) -> bool {
    matches!(
        reason,
        Some(
            TurnReason::Review
                | TurnReason::Reply
                | TurnReason::Question
                | TurnReason::Blocked
                | TurnReason::Failed
                | TurnReason::Stalled
        )
    )
}

pub(in crate::workspace) fn accept_reason(reason: Option<TurnReason>) -> bool {
    matches!(reason, Some(TurnReason::Review | TurnReason::Reply))
}

/// Turns that only say the Page's Active chat stopped: settling the chat answers them. The
/// Agent's explicit asks and reports wait for their own decisions.
pub(in crate::workspace) fn settle_reason(reason: Option<TurnReason>) -> bool {
    matches!(reason, Some(TurnReason::Reply | TurnReason::Failed))
}

pub(super) fn advisable(reason: Option<TurnReason>) -> bool {
    reply_reason(reason) || reason == Some(TurnReason::ReadyToStart)
}

fn automatic_reply_reason(reason: Option<TurnReason>) -> bool {
    reply_reason(reason) && reason != Some(TurnReason::Review)
}

pub(in crate::workspace) fn current(
    connection: &Connection,
    member: &str,
    page: &str,
    episode: &str,
) -> Result<Option<InboxTurnAdvice>, StoreError> {
    let row = connection.query_row(
        "SELECT advice_id, action_json, summary, rationale, produced_by, decision_session_id, created_at
         FROM inbox_turn_advice WHERE member_id=?1 AND page_id=?2 AND episode=?3",
        params![member, page, episode],
        |r| Ok((r.get(0)?, r.get::<_, Option<String>>(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
    ).optional()?;
    row.map(
        |(advice_id, action, summary, rationale, produced_by, decision_session_id, created_at)| {
            Ok(InboxTurnAdvice {
                advice_id,
                episode: episode.to_owned(),
                action: action
                    .map(|json| {
                        serde_json::from_str(&json)
                            .map_err(|_| corrupt("Saved Turn advice is invalid"))
                    })
                    .transpose()?,
                summary,
                rationale,
                produced_by,
                decision_session_id,
                created_at,
            })
        },
    )
    .transpose()
}

pub(in crate::workspace) fn for_confirmation(
    connection: &Connection,
    page: &str,
    turn: &PageTurn,
    advice_id: &str,
) -> Result<InboxTurnAdvice, StoreError> {
    let TurnActor::Member { member_id } = &turn.actor else {
        return Err(conflict("This Turn is no longer yours in the Inbox"));
    };
    current(connection, member_id, page, &turn.episode)?
        .filter(|advice| advice.advice_id == advice_id)
        .ok_or_else(|| conflict("This Turn advice changed; refresh the Inbox before acting"))
}

pub(in crate::workspace) fn request_state(
    connection: &Connection,
    library: &str,
    member: &str,
    page: &str,
    episode: &str,
    has_advice: bool,
) -> Result<(ProjectWorkspaceInboxSuggestionState, Option<String>), StoreError> {
    use ProjectWorkspaceInboxSuggestionState::*;
    let live = reliable::pending_request_filter();
    let latest = connection
        .query_row(
            &format!(
                "SELECT state, failure FROM inbox_suggestion_request_turns turn
         JOIN inbox_suggestion_requests USING(request_id)
         WHERE turn.page_id=?2 AND turn.episode=?3 AND inbox_suggestion_requests.member_id=?4 AND (
           ({live}) OR (library_id=?1 AND state='failed')
         ) ORDER BY updated_at DESC,request_id DESC LIMIT 1"
            ),
            params![library, page, episode, member],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
        )
        .optional()?;
    Ok(match latest.as_ref().map(|(state, _)| state.as_str()) {
        Some("pending") => (Pending, Option::None),
        Some("failed") => (Failed, latest.and_then(|(_, failure)| failure)),
        _ if has_advice => (Settled, Option::None),
        _ => (None, Option::None),
    })
}

#[allow(clippy::too_many_arguments)]
pub(super) fn settle(
    connection: &Connection,
    request: &str,
    library: &str,
    member: &str,
    inputs: &[ProjectWorkspaceInboxTurnInput],
    advice: &[InboxSettledTurnAdvice],
    produced_by: Option<&str>,
    decision_session_id: &str,
    now: &str,
) -> Result<(), StoreError> {
    let mut seen = BTreeSet::new();
    for item in advice {
        validate_id("advice_id", &item.advice_id)?;
        if !seen.insert(&item.page_id)
            || !inputs
                .iter()
                .any(|input| input.page_id == item.page_id && input.turn.episode == item.episode)
        {
            return Err(invalid(
                "Turn advice must cover the request's exact episodes",
            ));
        }
    }
    if seen.len() != inputs.len() {
        return Err(invalid("Every requested Turn needs advice"));
    }
    for item in advice {
        let input = inputs
            .iter()
            .find(|input| input.page_id == item.page_id)
            .ok_or_else(|| corrupt("Saved Turn input is unavailable"))?;
        let live: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM inbox_member_rows WHERE row_kind='turn'
             AND library_id=?1 AND member_id=?2 AND page_id=?3 AND episode=?4)",
            params![library, member, item.page_id, item.episode],
            |row| row.get(0),
        )?;
        if !live {
            continue;
        }
        if matches!(
            item.action,
            Some(InboxTurnAdviceAction::Reply { .. } | InboxTurnAdviceAction::Settle)
        ) && !connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM page_active_chats active
                 JOIN project_sessions session ON session.id=active.session_id AND session.archived=0
                 WHERE active.page_id=?1)", [&item.page_id], |r| r.get::<_,bool>(0),
            )?
        {
            return Err(invalid("A reply or settlement needs an active chat"));
        }
        let action = validate_action(input, item.action.as_ref(), now)?;
        let summary = bounded_text("summary", &item.summary, MAX_SUMMARY_CHARS)?;
        let rationale = item
            .rationale
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(|text| bounded_text("rationale", text, MAX_RATIONALE_CHARS))
            .transpose()?;
        let produced_by = produced_by
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(|text| truncate_chars(text, MAX_PRODUCED_BY_CHARS));
        let duplicate: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM inbox_turn_advice WHERE advice_id=?1)
             OR EXISTS(SELECT 1 FROM page_turn_decisions WHERE advice_id=?1)",
            [&item.advice_id],
            |r| r.get(0),
        )?;
        if duplicate {
            return Err(conflict("Turn advice identity already exists"));
        }
        connection.execute(
            "INSERT INTO inbox_turn_advice(member_id,page_id,episode,advice_id,request_id,action_json,summary,
             rationale,produced_by,decision_session_id,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
             ON CONFLICT(member_id,page_id,episode) DO UPDATE SET advice_id=excluded.advice_id,
             request_id=excluded.request_id,action_json=excluded.action_json,summary=excluded.summary,
             rationale=excluded.rationale,produced_by=excluded.produced_by,
             decision_session_id=excluded.decision_session_id,created_at=excluded.created_at",
            params![member,item.page_id,item.episode,item.advice_id,request,action,summary,
                rationale,produced_by,decision_session_id,now],
        )?;
    }
    Ok(())
}

fn validate_action(
    input: &ProjectWorkspaceInboxTurnInput,
    action: Option<&InboxTurnAdviceAction>,
    now: &str,
) -> Result<Option<String>, StoreError> {
    use InboxTurnAdviceAction::*;
    let Some(action) = action else {
        return Ok(None);
    };
    let reason = input.turn.reason;
    let action = match action {
        Reply { body } if reply_reason(reason) && input.active_chat.is_some() => {
            if body.trim().is_empty() || body.len() > MAX_MESSAGE_BYTES {
                return Err(invalid("Reply is empty or too large"));
            }
            action.clone()
        }
        Accept if accept_reason(reason) => action.clone(),
        Start if reason == Some(TurnReason::ReadyToStart) => action.clone(),
        Settle if settle_reason(reason) && input.active_chat.is_some() => action.clone(),
        Snooze { snoozed_until } => {
            let until = snooze::normalize_time(snoozed_until)?;
            if until <= snooze::normalize_time(now)? {
                return Err(invalid("Choose a return time in the future"));
            }
            Snooze {
                snoozed_until: until,
            }
        }
        _ => return Err(invalid("This action cannot be advised for the Turn")),
    };
    serde_json::to_string(&action)
        .map(Some)
        .map_err(|_| internal("Cannot encode Turn advice"))
}

// Use the same durable gates at pickup and confirmation. Confirmation additionally checks
// the supplied body, live chat, holds and the current question against its delivery payload.
const DUE_REPLY: &str = "
    json_extract(advice.action_json,'$.type')='reply'
    AND json_extract(episode.signature,'$[1]') IN ('reply','question','blocked','failed','stalled')
    AND EXISTS (SELECT 1 FROM member_inbox_preferences preference, json_each(preference.auto_handle)
       WHERE preference.member_id=advice.member_id AND value='answer_chats')
    AND NOT EXISTS(SELECT 1 FROM page_turn_decisions decision WHERE decision.advice_id=advice.advice_id)
    AND NOT EXISTS(SELECT 1 FROM inbox_suggestion_request_turns turn
       JOIN inbox_suggestion_requests request USING(request_id) WHERE turn.page_id=advice.page_id
         AND turn.episode=advice.episode AND request.member_id=advice.member_id AND request.state='pending')
";
// Check the active chat by identity. With early Profile statistics a join can instead
// scan the entire Inbox once for each unarchived chat, even with no advice due.
fn live_advice() -> String {
    let deferred = crate::workspace::inbox_read::deferred_sql(":now");
    format!(
        "
    FROM inbox_turn_advice advice
    JOIN inbox_member_rows row ON row.page_id=advice.page_id AND row.row_kind='turn'
      AND row.member_id=advice.member_id AND row.episode=advice.episode
    JOIN page_turn_episodes episode ON episode.page_id=advice.page_id
    JOIN page_active_chats active ON active.page_id=advice.page_id
    LEFT JOIN inbox_deferrals deferral ON deferral.page_id=advice.page_id
       AND deferral.member_id=advice.member_id AND deferral.episode=advice.episode
    WHERE row.library_id=:library AND NOT {deferred}
      AND (SELECT session.archived FROM project_sessions session WHERE session.id=active.session_id)=0
"
    )
}

pub(in crate::workspace) fn due_replies_sql() -> String {
    format!(
        "SELECT advice.member_id,advice.page_id,advice.episode {} AND {DUE_REPLY}
         ORDER BY advice.created_at,advice.advice_id LIMIT :limit",
        live_advice(),
    )
}

pub(in crate::workspace) fn due_replies(
    connection: &Connection,
    library: &str,
    limit: u32,
) -> Result<Vec<InboxDueTurnAdvice>, StoreError> {
    let identities = connection
        .prepare(&due_replies_sql())?
        .query_map(
            rusqlite::named_params! {
                ":library":library, ":now":snooze::now(connection)?, ":limit":limit.clamp(1,100)
            },
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    identities
        .into_iter()
        .map(|(member_id, page_id, episode)| {
            let advice = current(connection, &member_id, &page_id, &episode)?
                .ok_or_else(|| corrupt("Due Turn advice is unavailable"))?;
            Ok(InboxDueTurnAdvice {
                member_id,
                page_id,
                advice,
            })
        })
        .collect()
}

pub(super) fn require_automatic_reply(
    connection: &Connection,
    context: &BoundModuleContext,
    library: &str,
    turn: &PageTurn,
    advice: &InboxTurnAdvice,
    body: &str,
) -> Result<(), StoreError> {
    let due = context.actor == (Actor::Service { kind: ServiceKind::InboxRouting })
        && automatic_reply_reason(turn.reason)
        && matches!(&advice.action, Some(InboxTurnAdviceAction::Reply { body: advised }) if advised == body)
        && connection.query_row(
            &format!("SELECT EXISTS(SELECT 1 {} AND advice.advice_id=:id AND {DUE_REPLY})",live_advice()),
            rusqlite::named_params! {":library":library,":id":advice.advice_id,":now":snooze::now(connection)?},
            |r| r.get::<_, bool>(0),
        )?;
    if !due {
        return Err(conflict(
            "Nodex may only send the current advised reply with the Member's consent",
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub(in crate::workspace) fn record_decision(
    connection: &Connection,
    context: &BoundModuleContext,
    operation: &str,
    page: &str,
    episode: Option<&str>,
    action: &str,
    session: Option<&str>,
    advice: Option<&InboxTurnAdvice>,
    now: &str,
) -> Result<(), StoreError> {
    let actor = serde_json::to_string(&context.actor)
        .map_err(|_| internal("Cannot encode Turn decision actor"))?;
    let member = crate::infrastructure::actors::requesting_member(connection, context)?;
    connection.execute(
        "INSERT INTO page_turn_decisions(id,library_id,project_id,page_id,member_id,episode,action,
         session_id,actor_json,advice_id,rationale,decision_session_id,created_at)
         SELECT ?1,library_id,project_id,page_id,?3,?4,?5,?6,?7,?8,?9,?10,?11
         FROM activity_page_scopes WHERE page_id=?2",
        params![
            stable_uuid_v7(operation, "turn-decision", page),
            page,
            member,
            episode,
            action,
            session,
            actor,
            advice.map(|a| &a.advice_id),
            advice.and_then(|a| a.rationale.as_deref()),
            advice.and_then(|a| a.decision_session_id.as_deref()),
            now
        ],
    )?;
    Ok(())
}
