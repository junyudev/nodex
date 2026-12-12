//! Person replies commit their decision and delivery evidence with capture.
use super::*;
use nodex_core_contracts::inbox::{InboxConfirmedBy, InboxReplyDispatch, InboxTurnAdviceAction};
use nodex_core_contracts::workspace::ProjectWorkspaceSessionExecutionRef;

/// Person replies reuse the durable handoff owner without creating an intake entry.
#[allow(clippy::too_many_arguments)]
pub(super) fn turn_reply(
    connection: &Connection,
    context: &BoundModuleContext,
    library: &str,
    epoch: &str,
    operation: &str,
    page: &str,
    episode: &str,
    body: &str,
    advice_id: Option<&str>,
    confirmed_by: InboxConfirmedBy,
    dispatch: &InboxReplyDispatch,
    now: &str,
) -> Result<WorkspaceMutationEffects, StoreError> {
    let turn = super::super::inbox_projection::require_member_turn(
        connection,
        context,
        library,
        page,
        Some(episode),
    )?;
    if body.trim().is_empty() || body.len() > MAX_MESSAGE_BYTES {
        return Err(invalid("Reply is empty or too large"));
    }
    if !turn_advice::reply_reason(turn.reason) {
        return Err(conflict("Open the active chat for this Turn"));
    }
    let advice = advice_id
        .map(|id| turn_advice::for_confirmation(connection, page, &turn, id))
        .transpose()?;
    if advice
        .as_ref()
        .is_some_and(|advice| !matches!(advice.action, Some(InboxTurnAdviceAction::Reply { .. })))
    {
        return Err(conflict("The current Turn advice is not a reply"));
    }
    if confirmed_by == InboxConfirmedBy::Nodex {
        let advice = advice
            .as_ref()
            .ok_or_else(|| invalid("Automatic replies require current Turn advice"))?;
        turn_advice::require_automatic_reply(connection, context, library, &turn, advice, body)?;
    } else if context.actor.member_id().is_none() {
        return Err(invalid("A Member or their Agent must confirm the reply"));
    }
    let (session, project_id, previous_scope_id, previous_scope_kind): (String, Option<String>, Option<String>, Option<String>) = connection
        .query_row(
            "SELECT active.session_id, session.project_id, active.borrowed_scope_id, active.borrowed_scope_kind FROM page_active_chats active
         JOIN project_sessions session ON session.id=active.session_id AND session.archived=0
         WHERE active.page_id=?1",
            [page],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?
        .ok_or_else(|| conflict("No active chat can receive this reply; open the Page"))?;
    if !super::super::execution_holds::for_session(connection, &session)?.is_empty() {
        return Err(conflict("Resume work before replying"));
    }
    let observation: Option<String> = connection.query_row(
        "SELECT observed_json FROM page_active_chat_execution WHERE page_id=?1",
        [page],
        |r| r.get(0),
    )?;
    let observation: Option<nodex_core_contracts::workspace::SessionExecutionObservation> =
        observation
            .map(|value| {
                serde_json::from_str(&value).map_err(|_| corrupt("Invalid execution observation"))
            })
            .transpose()?;
    let requests = observation
        .as_ref()
        .map(|o| o.pending_requests.as_slice())
        .unwrap_or_default();
    let response = match dispatch {
        InboxReplyDispatch::Send => {
            if !requests.is_empty() {
                return Err(conflict(
                    "The chat has a pending request; open the chat to answer it",
                ));
            }
            None
        }
        InboxReplyDispatch::Answer { response } => {
            if requests.len() != 1
                || requests[0].kind
                    != nodex_core_contracts::workspace::SessionExecutionRequestKind::Question
                || requests[0].id != response.request_id
                || observation.as_ref().and_then(|o| o.run_id.as_ref()) != response.run_id.as_ref()
            {
                return Err(conflict(
                    "The chat's pending question changed; open the chat",
                ));
            }
            if confirmed_by == InboxConfirmedBy::Nodex
                && response.answer != body
                && !requests[0].options.iter().any(|option| {
                    option == &response.answer
                        && option.to_lowercase() == body.trim().to_lowercase()
                })
            {
                return Err(invalid("An automatic answer must match the advised reply"));
            }
            Some(response)
        }
    };
    let projected = (response.is_none() && confirmed_by != InboxConfirmedBy::Nodex)
        .then(|| nodex_markdown::project_agent_skill_mentions(body))
        .flatten();
    let body = projected.as_deref().unwrap_or(body);
    let proposal = stable_uuid_v7(operation, "turn-reply", page);
    let action = ProjectWorkspaceInboxDispatchAction::SendToChat {
        session_id: session.clone(),
        prompt: body.into(),
        skills: vec![],
        additions: vec![],
    };
    connection.execute("INSERT INTO inbox_proposals(proposal_id,library_id,origin,state,action_json,summary,basis_json,dispatch_session_id,confirmed_at,confirmed_by,attempt,created_at,updated_at) VALUES(?1,?2,'user','dispatching',?3,'Reply to the active chat','[]',?4,?5,?6,1,?5,?5)",params![proposal,library,action_json(&action)?,session,now,
        if confirmed_by == InboxConfirmedBy::Nodex { "nodex" } else { "user" }])?;
    connection.execute(
        "INSERT INTO page_turn_replies(proposal_id,page_id,episode,previous_scope_id,previous_scope_kind) VALUES(?1,?2,?3,?4,?5)",
        params![proposal, page, episode, previous_scope_id, previous_scope_kind],
    )?;
    let message = reliable::handoff_identity(&proposal, "message", epoch);
    let target=connection.query_row("SELECT runtime_id,runtime_thread_id FROM project_session_execution_bindings WHERE session_id=?1",[&session],|r|Ok(ProjectWorkspaceSessionExecutionRef{runtime_id:r.get(0)?,thread_id:r.get(1)?})).optional()?;
    connection.execute("INSERT INTO inbox_handoffs(proposal_id,store_epoch,final_text,launch_id,message_id,target_execution_ref_json,question_response_json) VALUES(?1,?2,?3,?4,?5,?6,?7)",params![proposal,epoch,body,reliable::handoff_identity(&proposal,"launch",epoch),message,target.map(|v|serde_json::to_string(&v)).transpose().map_err(|_|internal("Reply target cannot be encoded"))?,response.map(serde_json::to_string).transpose().map_err(|_|internal("Answer cannot be encoded"))?])?;
    if previous_scope_id.is_some() {
        super::super::page_chat::bind_active_chats(
            connection,
            &session,
            &[page.into()],
            Some(&message),
            now,
        )?;
    }
    // The accepted handoff is the continuation's input, even after its original
    // native Turn and the Member's Host invocation have ended.
    let changed = reliable::accept_handoff_message(connection, context, &session, &message, now)?;
    turn_advice::record_decision(
        connection,
        context,
        operation,
        page,
        Some(episode),
        if response.is_some() {
            "answer"
        } else {
            "reply"
        },
        Some(&session),
        advice.as_ref(),
        now,
    )?;
    let mut effects = simple_effects("inbox_turn_reply", now);
    effects.page_ids.push(page.into());
    if changed {
        effects
            .session_summary_scopes
            .push(super::super::mutation::project_session_scope(
                project_id.as_deref(),
            ));
    }
    effects.session_ids.push(session);
    Ok(effects)
}
