//! One owner for the decision transaction and its immutable delivery evidence.
use super::*;
use crate::infrastructure::durable_mutation::DurableMutationScope;
use crate::workspace::inbox_content::{
    MAX_SUGGESTION_IMAGES, MessageContentLimit, agent_markdown, read_message_content,
};
use crate::workspace::mutation::run_mutation_with_result;
use nodex_core_contracts::inbox::*;
use nodex_core_contracts::library::{LibraryBlockTransferUndoToken, LibraryPageWriteDestination};
use nodex_core_contracts::workspace::{
    NodexDecisionRunKind, ProjectWorkspaceIntent, ProjectWorkspaceSessionExecutionRef,
};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;

#[path = "inbox_tidy.rs"]
mod tidy;
pub(in crate::workspace) use tidy::turn_input;

pub(in crate::workspace) const FORK_LAUNCH_PREFIX: &str = "inbox-fork:";

pub(in crate::workspace) fn handoff_identity(
    proposal_id: &str,
    role: &str,
    store_epoch: &str,
) -> String {
    stable_uuid_v7(proposal_id, &format!("inbox-{role}"), store_epoch)
}
/// Freeze the requesting Member with the exact message the Host will deliver.
pub(super) fn accept_handoff_message(
    connection: &Connection,
    context: &BoundModuleContext,
    session: &str,
    message: &str,
    now: &str,
) -> Result<bool, StoreError> {
    let member = match &context.authorizing_member_id {
        Some(member) => member.clone(),
        None => crate::infrastructure::actors::requesting_member(connection, context)?,
    };
    super::super::session_mutation::accept_person_message(
        connection, session, message, &member, now,
    )
}

pub(in crate::workspace) fn stored_handoff_identity(
    connection: &Connection,
    proposal_id: &str,
    role: &str,
) -> Result<String, StoreError> {
    let sql = match role {
        "launch" => "SELECT launch_id FROM inbox_handoffs WHERE proposal_id=?1",
        "message" => "SELECT message_id FROM inbox_handoffs WHERE proposal_id=?1",
        _ => return Err(internal("Unknown delivery identity")),
    };
    Ok(connection
        .query_row(sql, [proposal_id], |row| row.get::<_, String>(0))
        .optional()?
        .unwrap_or(handoff_identity(
            proposal_id,
            role,
            &crate::document::read_store_epoch(connection)?,
        )))
}
pub(in crate::workspace) fn read_handoff_json<T: serde::de::DeserializeOwned>(
    connection: &Connection,
    proposal_id: &str,
    column: &str,
) -> Result<Option<T>, StoreError> {
    let sql = match column {
        "execution_selection_json" => {
            "SELECT execution_selection_json FROM inbox_handoffs WHERE proposal_id=?1"
        }
        "question_response_json" => {
            "SELECT question_response_json FROM inbox_handoffs WHERE proposal_id=?1"
        }
        "target_execution_ref_json" => {
            "SELECT target_execution_ref_json FROM inbox_handoffs WHERE proposal_id=?1"
        }
        "unavailable_skills_json" => {
            "SELECT unavailable_skills_json FROM inbox_handoffs WHERE proposal_id=?1"
        }
        "skill_invocations_json" => {
            "SELECT skill_invocations_json FROM inbox_handoffs WHERE proposal_id=?1"
        }
        "images_json" => "SELECT images_json FROM inbox_handoffs WHERE proposal_id=?1",
        _ => return Err(internal("Unknown handoff field")),
    };
    let json: Option<String> = connection
        .query_row(sql, [proposal_id], |r| r.get(0))
        .optional()?
        .flatten();
    json.map(|j| serde_json::from_str(&j).map_err(|_| corrupt("Stored Inbox handoff is invalid")))
        .transpose()
}

/// An Agent takes at most this many images with one message; the rest stay on their Pages.
const MAX_HANDOFF_IMAGES: usize = MAX_SUGGESTION_IMAGES;
pub(super) const DELIVERY_AWAITING_CONFIRMATION: &str = "Delivery is awaiting confirmation";

fn encode<T: Serialize + ?Sized>(value: &T) -> Result<String, StoreError> {
    serde_json::to_string(value).map_err(|_| internal("Inbox value cannot be encoded"))
}
fn revision(proposal: &StoredProposal, expected: i64) -> Result<(), StoreError> {
    if proposal.revision != expected {
        return Err(StoreError::new(
            StoreErrorCode::RevisionConflict,
            "The Inbox decision changed; review it again",
            true,
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub(in crate::workspace) fn apply_reliable(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    intent: ProjectWorkspaceIntent,
    assets_root: &Path,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    let now = sqlite_now(connection)?;
    if let ProjectWorkspaceIntent::PrepareInboxSuggestions { automatic, .. } = &intent {
        require_host(context)?;
        if !needs_preparation(connection, library_id, *automatic)? {
            return super::super::mutation::finish_no_op(
                connection,
                context,
                store_epoch,
                operation_id,
                request_hash,
                "inbox_prepare_suggestions",
                Vec::new(),
                Vec::new(),
                &now,
            );
        }
    }
    if let ProjectWorkspaceIntent::EditInboxMessage {
        page_id,
        basis,
        original_body,
        body,
    } = &intent
    {
        require_edit_basis(connection, basis, page_id)?;
        let edit = super::super::inbox_read::read_message_edit(
            connection,
            context,
            library_id,
            page_id,
            original_body,
            body,
        )?;
        if edit.body_markdown.is_none() && edit.title_markdown.is_none() {
            return super::super::mutation::finish_no_op(
                connection,
                context,
                store_epoch,
                operation_id,
                request_hash,
                "inbox_edit_message",
                Vec::new(),
                Vec::new(),
                &now,
            );
        }
    }
    run_mutation_with_result(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        &now,
        |scope, value| {
            match intent {
                ProjectWorkspaceIntent::BeginInboxRouting {
                    request_id,
                    generation,
                    decision_session_id,
                    skill_offers,
                } => {
                    require_host(context)?;
                    if super::super::execution_holds::routing_held(connection, &request_id)? {
                        return Err(conflict("Routing work is paused"));
                    }
                    if read_request(connection, context, library_id, &request_id)?
                        .is_none_or(|request| request.generation != generation)
                    {
                        return Err(conflict("This request is no longer pending"));
                    }
                    super::super::decision_run::require(
                        connection,
                        &decision_session_id,
                        NodexDecisionRunKind::Routing,
                        &request_id,
                        generation,
                    )?;
                    let (routing, _) =
                        super::super::decision_run::reservations(connection, library_id)?;
                    if routing >= 16 {
                        return Err(conflict("Too many routing requests are already pending"));
                    }
                    let offers = encode(&skill_offers)?;
                    if offers.len() > 16384 {
                        return Err(invalid("Inbox skill offers exceed the routing budget"));
                    }
                    connection.execute("INSERT INTO inbox_routing_deliveries(request_id,generation,decision_session_id,handed_over_at_ms,skill_offers_json) VALUES(?1,?2,?3,CAST(unixepoch('subsec')*1000 AS INTEGER),?4)",params![request_id,generation,decision_session_id,offers])?;
                    Ok(simple_effects("inbox_begin_routing", &now))
                }
                ProjectWorkspaceIntent::RecordInboxRoutingRefusal {
                    request_id,
                    generation,
                    decision_session_id,
                    reason,
                } => {
                    require_host(context)?;
                    if reason.is_empty() || reason.chars().count() > 2048 {
                        return Err(invalid("A routing refusal must contain 1–2048 characters"));
                    }
                    if read_request(connection, context, library_id, &request_id)?
                        .is_none_or(|request| request.generation != generation)
                    {
                        return Err(conflict("This routing request is no longer pending"));
                    }
                    let changed = connection.execute("UPDATE inbox_routing_deliveries SET last_refusal=?4 WHERE request_id=?1 AND generation=?2 AND decision_session_id=?3", params![request_id,generation,decision_session_id,reason])?;
                    if changed == 0 {
                        return Err(conflict("The routing delivery changed"));
                    }
                    Ok(simple_effects("inbox_routing_refusal", &now))
                }
                ProjectWorkspaceIntent::StartInboxRoutingRun {
                    request_id,
                    generation,
                    decision_session_id,
                    run_started_at_ms,
                } => {
                    require_host(context)?;
                    if run_started_at_ms < 0
                        || read_request(connection, context, library_id, &request_id)?
                            .is_none_or(|request| request.generation != generation)
                    {
                        return Err(conflict("This routing request is no longer pending"));
                    }
                    let changed = connection.execute("UPDATE inbox_routing_deliveries SET run_started_at_ms=COALESCE(run_started_at_ms,?4) WHERE request_id=?1 AND generation=?2 AND decision_session_id=?3", params![request_id,generation,decision_session_id,run_started_at_ms])?;
                    if changed == 0 {
                        return Err(conflict("The routing delivery changed"));
                    }
                    Ok(simple_effects("inbox_start_routing_run", &now))
                }
                ProjectWorkspaceIntent::ConfirmInboxDispatch {
                    confirmed_by,
                    skill_invocations,
                    expected_store_epoch,
                    proposal_id,
                    expected_revision,
                    action,
                    session_id,
                    basis,
                    execution_selection,
                } => {
                    require_decision_authority(context)?;
                    require_epoch(store_epoch, &expected_store_epoch)?;
                    let proposal = require_proposal(connection, library_id, &proposal_id)?;
                    revision(&proposal, expected_revision)?;
                    if proposal.state != "open" {
                        return Err(conflict("This Inbox suggestion is no longer open"));
                    }
                    require_open_entries(connection, library_id, &proposal.page_ids)?;
                    let assigned: i64 = connection.query_row(
                        "SELECT count(*) FROM inbox_entries WHERE current_proposal_id=?1",
                        [&proposal_id],
                        |row| row.get(0),
                    )?;
                    if assigned != proposal.page_ids.len() as i64 {
                        return Err(conflict("The suggestion membership changed"));
                    }
                    require_basis(connection, &proposal.page_ids, &basis)?;
                    if confirmed_by == InboxConfirmedBy::User {
                        require_member_waiting(
                            connection,
                            library_id,
                            context,
                            &proposal.page_ids,
                        )?;
                    }
                    if confirmed_by == InboxConfirmedBy::Nodex {
                        if let Some(ProjectWorkspaceInboxDispatchAction::NewChat {
                            project_id: Some(project_id),
                            ..
                        }) = &action
                            && connection.query_row("SELECT EXISTS(SELECT 1 FROM execution_holds WHERE scope_kind='project' AND scope_id=?1)",[project_id],|r|r.get::<_,bool>(0))? {return Err(conflict("Project work is paused"));}

                        for page in &proposal.page_ids {
                            if !super::super::execution_holds::for_page(connection, page)?
                                .is_empty()
                            {
                                return Err(conflict("Work is paused"));
                            }
                        }
                        if let Some(
                            ProjectWorkspaceInboxDispatchAction::SendToChat { session_id, .. }
                            | ProjectWorkspaceInboxDispatchAction::ForkChat { session_id, .. },
                        ) = &action
                            && !super::super::execution_holds::for_session(connection, session_id)?
                                .is_empty()
                        {
                            return Err(conflict("The chat is paused"));
                        }

                        if matches!(
                            proposal.action,
                            ProjectWorkspaceInboxDispatchAction::Plan { .. }
                        ) || matches!(
                            action,
                            Some(ProjectWorkspaceInboxDispatchAction::Plan { .. })
                        ) {
                            return Err(invalid("Only the user may confirm a plan"));
                        }
                        require_host(context)?;
                        if context.actor
                            != (nodex_core_contracts::Actor::Service {
                                kind: nodex_core_contracts::ServiceKind::InboxRouting,
                            })
                        {
                            return Err(invalid("Only Nodex may confirm automatically"));
                        }
                        require_automatic_confirmation(
                            connection,
                            &proposal_id,
                            &proposal,
                            action.as_ref(),
                        )?;
                    }
                    let reviewed_action = action.as_ref().unwrap_or(&proposal.action);
                    let reviewed_skills = action_skills(reviewed_action);
                    let stored_skills = action_skills(&proposal.action);
                    if reviewed_skills
                        .iter()
                        .any(|skill| !stored_skills.contains(skill))
                        || (confirmed_by == InboxConfirmedBy::Nodex
                            && !skill_invocations.is_empty())
                        || skill_invocations.iter().any(|binding| {
                            !reviewed_skills
                                .iter()
                                .any(|skill| skill.name == binding.name)
                        })
                        || skill_invocations
                            .iter()
                            .map(|binding| &binding.name)
                            .collect::<std::collections::HashSet<_>>()
                            .len()
                            != skill_invocations.len()
                    {
                        return Err(invalid(
                            "Dispatch skills must match the reviewed suggestion",
                        ));
                    }
                    let inbox_scope =
                        decision_scope(connection, &proposal.page_ids, reviewed_action)?;
                    let chat_scope = if (confirmed_by == InboxConfirmedBy::User
                        && reviewed_action != &proposal.action)
                        || batches::shared(connection, &proposal.page_ids)?.is_some()
                    {
                        InboxChatScope::Any
                    } else {
                        InboxChatScope::OwningProject
                    };
                    let action = normalize_action(
                        connection,
                        library_id,
                        inbox_scope.as_deref(),
                        reviewed_action,
                        chat_scope,
                    )?;
                    if confirmed_by == InboxConfirmedBy::Nodex {
                        start::record_routed_dispatch(
                            connection,
                            &proposal.page_ids,
                            &proposal_id,
                        )?;
                    }
                    let (effects, notes) = decide(
                        connection,
                        library_id,
                        context,
                        scope,
                        operation_id,
                        request_hash,
                        &proposal_id,
                        &proposal.page_ids,
                        &action,
                        session_id.as_deref(),
                        execution_selection.as_ref(),
                        &skill_invocations,
                        assets_root,
                        &now,
                        None,
                    )?;
                    value.inbox_notes = notes;
                    connection.execute("UPDATE inbox_proposals SET confirmed_by=?2,auto_confirm_pending=0 WHERE proposal_id=?1", params![proposal_id, if confirmed_by==InboxConfirmedBy::Nodex { "nodex" } else { "user" }])?;
                    Ok(effects)
                }
                ProjectWorkspaceIntent::DispatchInboxEntries {
                    expected_store_epoch,
                    proposal_id,
                    page_ids,
                    action,
                    session_id,
                    basis,
                    execution_selection,
                } => {
                    require_decision_authority(context)?;
                    require_epoch(store_epoch, &expected_store_epoch)?;
                    let pages = unique_page_ids(&page_ids, MAX_PROPOSAL_PAGES)?;
                    require_member_waiting(connection, library_id, context, &pages)?;
                    require_basis(connection, &pages, &basis)?;
                    let inbox_scope = decision_scope(connection, &pages, &action)?;
                    let action = normalize_action(
                        connection,
                        library_id,
                        inbox_scope.as_deref(),
                        &action,
                        InboxChatScope::Any,
                    )?;
                    if let ProjectWorkspaceInboxDispatchAction::Snooze { snoozed_until } = &action {
                        snooze::set_entries(
                            connection,
                            context,
                            &pages,
                            Some(snoozed_until),
                            &now,
                        )?;
                        let mut effects = simple_effects("inbox_set_snooze", &now);
                        effects.page_ids = pages;
                        return Ok(effects);
                    }
                    let unknown = connection.prepare("SELECT DISTINCT proposal.proposal_id FROM inbox_proposals proposal JOIN inbox_proposal_pages member USING(proposal_id) WHERE proposal.state='dispatching' AND proposal.failure_kind='unknown' AND member.page_id IN (SELECT value FROM json_each(?1))")?.query_map([encode(&pages)?], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
                    for previous in &unknown {
                        if proposal_page_ids(connection, previous)?
                            .iter()
                            .any(|page| !pages.contains(page))
                        {
                            return Err(conflict(
                                "Review all messages in the previous delivery together",
                            ));
                        }
                    }
                    let previous = decision_basis(connection, &pages)?;
                    let recovery = release_failed_delivery(
                        connection,
                        library_id,
                        context,
                        operation_id,
                        &pages,
                        &now,
                    )?;
                    connection.execute("UPDATE inbox_proposals SET state='superseded',revision=revision+1,updated_at=?2 WHERE proposal_id IN (SELECT value FROM json_each(?1))",params![encode(&unknown)?,now])?;
                    let (mut decision, notes) = decide_direct(
                        connection,
                        library_id,
                        context,
                        scope,
                        operation_id,
                        request_hash,
                        &proposal_id,
                        &pages,
                        &basis,
                        &action,
                        session_id.as_deref(),
                        execution_selection.as_ref(),
                        assets_root,
                        &now,
                        Some(previous),
                    )?;
                    value.inbox_notes = notes;
                    if let Some(receipt) = recovery {
                        decision.absorb_database(receipt);
                    }
                    Ok(decision)
                }
                ProjectWorkspaceIntent::EditInboxMessage {
                    page_id,
                    basis,
                    original_body,
                    body,
                } => {
                    require_edit_basis(connection, &basis, &page_id)?;
                    let edit = super::super::inbox_read::read_message_edit(
                        connection,
                        context,
                        library_id,
                        &page_id,
                        &original_body,
                        &body,
                    )?;
                    let (generation, head_seq) = document_head(connection, &page_id)?;
                    crate::document::edit_page_in_scope(
                        connection,
                        scope,
                        context,
                        library_id,
                        &page_id,
                        generation,
                        head_seq,
                        edit.body_markdown.as_deref(),
                        edit.title_markdown.as_deref(),
                        operation_id,
                    )?;
                    if !scheduled::refence(connection, &page_id, &now)? {
                        connection.execute("UPDATE inbox_entries SET suggestion_state=CASE WHEN source_kind='nodex' OR suggest_on_request THEN 'none' ELSE 'waiting' END,suggestion_error=NULL,revision=revision+1,updated_at=?2 WHERE page_id=?1",params![page_id,now])?;
                    }
                    if edit.title_markdown.is_some() {
                        connection.execute("UPDATE inbox_entries SET provisional_title=(SELECT title FROM document_materializations WHERE document_id=(SELECT document_id FROM pages WHERE block_id=?1)) WHERE page_id=?1",[&page_id])?;
                    }
                    let mut effects = simple_effects("inbox_edit_message", &now);
                    effects.page_ids.push(page_id);
                    Ok(effects)
                }
                ProjectWorkspaceIntent::PrepareInboxSuggestions {
                    request_id,
                    limit,
                    automatic,
                } => {
                    require_host(context)?;
                    reconcile_advice(connection, library_id, &now)?;
                    if !automatic {
                        // A message goes without advice it was not given in time. Follow-ups gather
                        // for up to a day, so they wait through a pause or a restart.
                        connection.execute("UPDATE inbox_entries SET suggestion_state='none',revision=revision+1,updated_at=?2 WHERE library_id=?1 AND suggestion_state='waiting' AND source_kind NOT IN ('automation','nodex')
                           AND NOT EXISTS(SELECT 1 FROM inbox_intake intake WHERE intake.page_id=inbox_entries.page_id AND intake.follow_up)",params![library_id,now])?;
                        return Ok(simple_effects("inbox_prepare_suggestions", &now));
                    }
                    let pages=connection.prepare("WITH waiting AS (SELECT entry.page_id,entry.seq,intake.project_id AS scope_project_id,json_extract(work.value_json,'$.owner') AS author_member_id FROM inbox_entries entry JOIN inbox_intake intake ON intake.page_id=entry.page_id JOIN block_properties work ON work.block_id=entry.page_id AND work.property_key='work' WHERE entry.library_id=?1 AND EXISTS(SELECT 1 FROM inbox_intake intake WHERE intake.page_id=entry.page_id AND intake.triage AND NOT intake.follow_up) AND entry.suggestion_state='waiting' AND entry.source_kind NOT IN ('automation','nodex')), oldest AS (SELECT scope_project_id,author_member_id FROM waiting ORDER BY seq LIMIT 1) SELECT waiting.page_id FROM waiting,oldest WHERE waiting.scope_project_id IS oldest.scope_project_id AND waiting.author_member_id IS oldest.author_member_id ORDER BY waiting.seq LIMIT ?2")?.query_map(params![library_id,i64::from(limit.clamp(1,8))],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
                    let mut complete = Vec::new();
                    let mut image_count = 0;
                    for page in pages {
                        match read_message_content(connection, &page, MessageContentLimit::Message)
                            .and_then(|content| {
                                content.require_suggestion_budget()?;
                                Ok(content)
                            }) {
                            Ok(content) => {
                                if image_count + content.images.len() > MAX_SUGGESTION_IMAGES {
                                    break;
                                }
                                image_count += content.images.len();
                                complete.push(page);
                            }
                            Err(error) => {
                                connection.execute("UPDATE inbox_entries SET suggestion_state='failed',suggestion_error=?2,revision=revision+1,updated_at=?3 WHERE page_id=?1",params![page,failure_text(&error.message),now])?;
                            }
                        }
                    }
                    let pages = complete;
                    if !pages.is_empty() {
                        create_request(
                            connection,
                            library_id,
                            &request_id,
                            ProjectWorkspaceInboxSuggestionMode::Auto,
                            &pages,
                            None,
                            None,
                            None,
                            &now,
                        )?;
                    }
                    batches::gather(connection, library_id, &now)?;
                    batches::offer_start(connection, library_id, &request_id, &now)?;
                    Ok(simple_effects("inbox_prepare_suggestions", &now))
                }
                ProjectWorkspaceIntent::RequestInboxSuggestion {
                    request_id,
                    mode,
                    page_ids,
                    basis,
                    proposal_id,
                    expected_revision,
                    correction,
                } => {
                    let pages = unique_page_ids(&page_ids, MAX_PROPOSAL_PAGES)?;
                    require_live_entries(connection, library_id, &pages)?;
                    require_basis(connection, &pages, &basis)?;
                    if has_in_flight_dispatch(connection, &pages)? {
                        return Err(conflict("Wait for the current dispatch to finish"));
                    }
                    for page in &pages {
                        if connection.query_row(
                            "SELECT source_kind='nodex' FROM inbox_entries WHERE page_id=?1",
                            [page],
                            |r| r.get::<_, bool>(0),
                        )? {
                            return Err(invalid("Nodex posts do not receive routing suggestions"));
                        }
                        if crate::automation::firing::item(connection, page)?.is_some() {
                            return Err(conflict("An Automation decision uses its saved action."));
                        }
                    }
                    if mode == ProjectWorkspaceInboxSuggestionMode::Refine {
                        let id = proposal_id
                            .as_deref()
                            .ok_or_else(|| invalid("Refine requires a suggestion"))?;
                        let proposal = require_proposal(connection, library_id, id)?;
                        revision(
                            &proposal,
                            expected_revision
                                .ok_or_else(|| invalid("Refine requires a suggestion revision"))?,
                        )?;
                        if proposal.state != "open"
                            || pages.iter().any(|p| !proposal.page_ids.contains(p))
                        {
                            return Err(conflict("The suggestion membership changed"));
                        }
                    }
                    if mode == ProjectWorkspaceInboxSuggestionMode::Batch {
                        require_member_waiting(connection, library_id, context, &pages)?;
                        let member =
                            crate::infrastructure::actors::requesting_member(connection, context)?;
                        batches::request(
                            connection,
                            library_id,
                            &member,
                            &request_id,
                            &pages,
                            &now,
                        )?;
                        return Ok(simple_effects("inbox_request_suggestion", &now));
                    }
                    create_request(
                        connection,
                        library_id,
                        &request_id,
                        mode,
                        &pages,
                        proposal_id.as_deref(),
                        expected_revision,
                        correction.as_deref(),
                        &now,
                    )?;
                    Ok(simple_effects("inbox_request_suggestion", &now))
                }
                ProjectWorkspaceIntent::RequestInboxTidy {
                    request_id,
                    scope,
                    instruction,
                    page_ids,
                } => {
                    let (result, effects) = tidy::request(
                        connection,
                        context,
                        library_id,
                        &request_id,
                        &scope,
                        instruction.as_deref(),
                        page_ids.as_deref(),
                        &now,
                    )?;
                    value.inbox_tidy = Some(result);
                    Ok(effects)
                }
                ProjectWorkspaceIntent::SettleInboxSuggestion {
                    decision_session_id,
                    automatic_dispatch,
                    request_id,
                    generation,
                    titles,
                    suggestions,
                    batches,
                    turn_advice,
                    produced_by,
                    error,
                } => {
                    require_host(context)?;
                    settle_request(
                        connection,
                        library_id,
                        scope,
                        context,
                        operation_id,
                        &request_id,
                        generation,
                        &titles,
                        &suggestions,
                        &batches,
                        &turn_advice,
                        produced_by.as_deref(),
                        decision_session_id.as_deref(),
                        error.as_deref(),
                        &now,
                    )?;
                    if error.is_none() {
                        let member: Option<String> = connection.query_row(
                            "SELECT member_id FROM inbox_suggestion_requests WHERE request_id=?1",
                            [&request_id],
                            |r| r.get(0),
                        )?;
                        for suggestion in &suggestions {
                            start::enable_automatic_confirmation(
                                connection,
                                &suggestion.proposal_id,
                                member.as_deref(),
                                automatic_dispatch,
                            )?;
                        }
                    }
                    let mut effects = simple_effects("inbox_settle_suggestion", &now);
                    effects.page_ids = tidy::affected_pages(connection, &request_id)?;
                    Ok(effects)
                }
                ProjectWorkspaceIntent::RecordInboxStartPreparationFailure {
                    expected_store_epoch,
                    proposal_id,
                    expected_revision,
                    message,
                } => {
                    require_host(context)?;
                    require_epoch(store_epoch, &expected_store_epoch)?;
                    let proposal = require_proposal(connection, library_id, &proposal_id)?;
                    revision(&proposal, expected_revision)?;
                    let pending: bool = connection.query_row(
                        "SELECT auto_confirm_pending FROM inbox_proposals WHERE proposal_id=?1",
                        [&proposal_id],
                        |row| row.get(0),
                    )?;
                    if !pending || !start::automatic_consent(connection, &proposal_id)? {
                        return Err(conflict("This suggested start is no longer pending"));
                    }
                    require_basis(connection, &proposal.page_ids, &proposal.basis)?;
                    let reason = failure_text(&message);
                    let mut effects = simple_effects("inbox_start_preparation_failed", &now);
                    // An offered batch start stays with its batch, where the person can start it.
                    if connection.execute(
                        "UPDATE inbox_proposals SET auto_confirm_pending=0,failure_message=?2,
                           revision=revision+1,updated_at=?3 WHERE proposal_id=?1 AND batch_id IS NOT NULL",
                        params![proposal_id, reason, now],
                    )? > 0
                    {
                        effects.page_ids = proposal.page_ids;
                        return Ok(effects);
                    }
                    for basis in &proposal.basis {
                        let changed = connection.execute(
                            "UPDATE inbox_start_requests SET preparation_error=?3
                             WHERE page_id=?1 AND consent_basis=?2 AND EXISTS (
                                 SELECT 1 FROM inbox_entries WHERE page_id=?1 AND suggestion_state='settled'
                             )",
                            params![basis.page_id, basis.content_hash, reason],
                        )?;
                        if changed > 0 {
                            effects.page_ids.push(basis.page_id.clone());
                        }
                    }
                    if effects.page_ids.is_empty() {
                        return Err(conflict("This proposal has no pending Capture start"));
                    }
                    connection.execute(
                        "UPDATE inbox_proposals SET auto_confirm_pending=0 WHERE proposal_id=?1",
                        [&proposal_id],
                    )?;
                    Ok(effects)
                }
                ProjectWorkspaceIntent::BeginInboxDispatch {
                    proposal_id,
                    expected_revision,
                    message_id,
                } => {
                    require_host(context)?;
                    dispatch_fence(
                        connection,
                        library_id,
                        store_epoch,
                        &proposal_id,
                        expected_revision,
                        &message_id,
                    )?;
                    connection.execute("UPDATE inbox_proposals SET failure_kind='unknown',failure_message=?3,revision=revision+1,updated_at=?2 WHERE proposal_id=?1",params![proposal_id,now,DELIVERY_AWAITING_CONFIRMATION])?;
                    super::chat_start_effects(
                        connection,
                        "inbox_begin_dispatch",
                        &proposal_id,
                        &now,
                    )
                }
                ProjectWorkspaceIntent::CompleteInboxDispatch {
                    proposal_id,
                    expected_revision,
                    message_id,
                    dispatched_thread_id,
                    unavailable_skill_names,
                } => {
                    require_host(context)?;
                    let proposal = dispatch_fence(
                        connection,
                        library_id,
                        store_epoch,
                        &proposal_id,
                        expected_revision,
                        &message_id,
                    )?;
                    let thread = dispatched_thread_id
                        .as_deref()
                        .ok_or_else(|| invalid("Accepted delivery requires a Thread identity"))?;
                    validate_id("thread_id", thread)?;
                    connection.execute("UPDATE inbox_proposals SET state='completed',dispatch_thread_id=?2,failure_kind=NULL,failure_message=NULL,revision=revision+1,updated_at=?3 WHERE proposal_id=?1",params![proposal_id,thread,now])?;
                    for page in proposal.page_ids {
                        connection.execute("UPDATE inbox_entries SET suggestion_state='settled',suggestion_request_id=NULL,revision=revision+1,updated_at=?2 WHERE page_id=?1",params![page,now])?;
                    }
                    let mut unavailable = read_handoff_json::<Vec<String>>(
                        connection,
                        &proposal_id,
                        "unavailable_skills_json",
                    )?
                    .unwrap_or_default();
                    for skill in action_skills(&proposal.action) {
                        if unavailable_skill_names.contains(&skill.name)
                            && !unavailable.contains(&skill.name)
                        {
                            unavailable.push(skill.name.clone());
                        }
                    }
                    // Accepted transcript belongs to Agent Runtime; Core retains only its receipt identity.
                    connection.execute(
                        "UPDATE inbox_handoffs SET final_text='',question_response_json=json_set(question_response_json,'$.answer',''),unavailable_skills_json=?2 WHERE proposal_id=?1",
                        params![proposal_id,encode(&unavailable)?],
                    )?;
                    // A reply has no Page of its own, so its decision is the only other copy, and
                    // the chat can have less of it than was written.
                    connection.execute(
                        "UPDATE inbox_proposals SET action_json=json_set(action_json,'$.prompt','') WHERE proposal_id=?1 AND EXISTS(SELECT 1 FROM page_turn_replies WHERE proposal_id=?1)",
                        [&proposal_id],
                    )?;
                    super::chat_start_effects(
                        connection,
                        "inbox_complete_dispatch",
                        &proposal_id,
                        &now,
                    )
                }
                ProjectWorkspaceIntent::FailInboxDispatch {
                    proposal_id,
                    expected_revision,
                    message_id,
                    failure_kind,
                    message,
                } => {
                    require_host(context)?;
                    dispatch_fence(
                        connection,
                        library_id,
                        store_epoch,
                        &proposal_id,
                        expected_revision,
                        &message_id,
                    )?;
                    let kind = match failure_kind {
                        ProjectWorkspaceInboxFailureKind::Rejected => "rejected",
                        ProjectWorkspaceInboxFailureKind::Unavailable => "unavailable",
                        ProjectWorkspaceInboxFailureKind::Unknown => "unknown",
                    };
                    let state = if failure_kind == ProjectWorkspaceInboxFailureKind::Unknown {
                        "dispatching"
                    } else {
                        "failed"
                    };
                    connection.execute("UPDATE inbox_proposals SET state=?2,failure_kind=?3,failure_message=?4,revision=revision+1,updated_at=?5 WHERE proposal_id=?1",params![proposal_id,state,kind,failure_text(&message),now])?;
                    let mut effects = super::chat_start_effects(
                        connection,
                        "inbox_fail_dispatch",
                        &proposal_id,
                        &now,
                    )?;
                    if state == "failed" {
                        effects
                            .page_ids
                            .extend(restore_refused_reply(connection, Some(&proposal_id))?);
                    }
                    Ok(effects)
                }
                ProjectWorkspaceIntent::UndoInboxDecision { undo_token } => undo_decision(
                    connection,
                    library_id,
                    context,
                    scope,
                    operation_id,
                    request_hash,
                    &undo_token,
                    assets_root,
                    &now,
                ),
                _ => Err(internal("Unsupported reliable Inbox mutation")),
            }
        },
    )
}

/// Record and confirm a person's direct action in the same mutation scope.
#[allow(clippy::too_many_arguments)]
pub(super) fn decide_direct(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    scope: &DurableMutationScope<'_>,
    operation_id: &str,
    request_hash: &str,
    proposal_id: &str,
    pages: &[String],
    basis: &[ProjectWorkspaceInboxPageBasis],
    action: &ProjectWorkspaceInboxDispatchAction,
    session_id: Option<&str>,
    selection: Option<&ProjectWorkspaceInboxExecutionSelection>,
    assets_root: &Path,
    now: &str,
    previous: Option<Vec<DecisionPage>>,
) -> Result<(WorkspaceMutationEffects, Option<InboxNotesResult>), StoreError> {
    insert_proposal(
        connection,
        library_id,
        NewProposal {
            proposal_id,
            origin: ProjectWorkspaceInboxProposalOrigin::User,
            page_ids: pages,
            basis,
            action,
            entry_kind: None,
            summary: &user_summary(action),
            rationale: None,
            produced_by: None,
        },
        now,
    )?;
    if let Some((batch, _)) = batches::shared(connection, pages)? {
        connection.execute(
            "UPDATE inbox_proposals SET batch_id=?2 WHERE proposal_id=?1",
            params![proposal_id, batch],
        )?;
    }
    decide(
        connection,
        library_id,
        context,
        scope,
        operation_id,
        request_hash,
        proposal_id,
        pages,
        action,
        session_id,
        selection,
        &[],
        assets_root,
        now,
        previous,
    )
}

#[allow(clippy::too_many_arguments)]
fn decide(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    scope: &DurableMutationScope<'_>,
    operation_id: &str,
    request_hash: &str,
    proposal_id: &str,
    pages: &[String],
    action: &ProjectWorkspaceInboxDispatchAction,
    session_id: Option<&str>,
    selection: Option<&ProjectWorkspaceInboxExecutionSelection>,
    skill_invocations: &[nodex_core_contracts::inbox::InboxSkillInvocation],
    assets_root: &Path,
    now: &str,
    previous: Option<Vec<DecisionPage>>,
) -> Result<(WorkspaceMutationEffects, Option<InboxNotesResult>), StoreError> {
    require_live_entries(connection, library_id, pages)?;
    let inbox_scope = decision_scope(connection, pages, action)?;
    let mixed = page_scopes(connection, pages)?.len() > 1;
    for page in pages {
        start::withdraw(connection, page)?;
    }
    if let ProjectWorkspaceInboxDispatchAction::Snooze { snoozed_until } = action {
        snooze::set_entries(connection, context, pages, Some(snoozed_until), now)?;
        finish_proposal(connection, proposal_id, &action_json(action)?, now)?;
        let mut effects = simple_effects("inbox_confirm_snooze", now);
        effects.page_ids = pages.to_vec();
        return Ok((effects, None));
    }
    if let ProjectWorkspaceInboxDispatchAction::Plan { summary, steps } = action {
        require_decision_authority(context)?;
        return super::plan::confirm(
            connection,
            library_id,
            context,
            scope,
            operation_id,
            proposal_id,
            pages,
            summary,
            steps,
            selection,
            now,
        )
        .map(|effects| (effects, None));
    }

    if let Some(selection) = selection
        && (selection.model_selection.instance_id.trim().is_empty()
            || selection.model_selection.model.trim().is_empty()
            || encode(selection)?.len() > 16_384)
    {
        return Err(invalid("The resolved Agent selection is invalid"));
    }
    if matches!(action, ProjectWorkspaceInboxDispatchAction::NewChat { .. }) && selection.is_none()
    {
        return Err(invalid("A new chat requires its resolved Agent selection"));
    }
    if matches!(action, ProjectWorkspaceInboxDispatchAction::ForkChat { .. }) && selection.is_some()
    {
        return Err(invalid("A fork uses the source chat's Agent selection"));
    }
    let home = filing_home(connection, library_id, operation_id, action, now)?;
    let undoable = matches!(
        action,
        ProjectWorkspaceInboxDispatchAction::Keep
            | ProjectWorkspaceInboxDispatchAction::SaveToNotes { .. }
            | ProjectWorkspaceInboxDispatchAction::MoveToProject { .. }
            | ProjectWorkspaceInboxDispatchAction::MarkDone
    );
    let previous = if undoable {
        Some(match previous {
            Some(previous) => previous,
            None => decision_basis(connection, pages)?,
        })
    } else {
        None
    };
    let mut tokens = Vec::new();
    let saved = if let ProjectWorkspaceInboxDispatchAction::SaveToNotes { parent_page_id } = action
    {
        let saved = notes::save(
            connection,
            library_id,
            context,
            scope,
            operation_id,
            request_hash,
            inbox_scope.as_deref(),
            pages,
            parent_page_id.as_deref(),
            assets_root,
            now,
        )?;
        tokens = saved.undo_tokens;
        Some((saved.effects, saved.notes))
    } else {
        None
    };

    if let Some((home, _)) = &home {
        for (position, page_id) in pages.iter().enumerate() {
            let current_source = connection.query_row(
                "SELECT data_source_id FROM data_source_page_memberships WHERE page_block_id=?1 AND removed_at IS NULL",
                [page_id], |row| row.get::<_, String>(0),
            ).optional()?;
            if current_source.as_deref() == Some(home.data_source_id.as_str()) {
                continue;
            }
            // One chat can work for several Projects. Each Project keeps its own Pages, and only
            // a message without a Project is filed with the chat.
            if mixed
                && !matches!(
                    action,
                    ProjectWorkspaceInboxDispatchAction::MoveToProject { .. }
                )
                && page_scopes(connection, std::slice::from_ref(page_id))?
                    .iter()
                    .any(Option::is_some)
            {
                continue;
            }
            let move_id = format!("{operation_id}:inbox-move:{position}");
            let outcome = crate::library::move_inbox_page_in_scope(
                connection,
                context,
                scope.store_epoch(),
                library_id,
                &move_id,
                &crate::document::sha256(format!("{request_hash}:{position}").as_bytes()),
                page_id,
                &LibraryPageWriteDestination::DataSource {
                    data_source_id: home.data_source_id.clone(),
                    view_id: Some(home.view_id.clone()),
                    group: None,
                    at: None,
                },
                None,
                assets_root,
                Some(scope),
            )?;
            if matches!(
                action,
                ProjectWorkspaceInboxDispatchAction::MoveToProject { .. }
            ) && let Some(token) = outcome
                .committed
                .value
                .block_transfer
                .and_then(|result| result.undo_token)
            {
                tokens.push(token);
            }
        }
    }
    // A reviewed decision consumes outstanding advice work, including a queued rewrite.
    supersede_requests(connection, pages, now)?;
    let mut effects = apply_confirmation(
        connection,
        context,
        scope.evidence(),
        library_id,
        ConfirmedProposal {
            proposal_id,
            page_ids: pages,
            action,
            session_id,
        },
        now,
    )?;
    if let Some((home, true)) = home {
        effects.block_ids.push(home.database_id.clone());
        effects.database_ids.push(home.database_id);
        effects.data_source_ids.push(home.data_source_id);
        effects.view_ids.push(home.view_id);
    }
    let notes = if let Some((saved, notes)) = saved {
        effects = saved;
        supersede_open_proposals(connection, pages, "superseded", now)?;
        Some(notes)
    } else {
        None
    };
    let receiving_agent = match action {
        ProjectWorkspaceInboxDispatchAction::NewChat { .. } => Some(
            selection
                .ok_or_else(|| invalid("A new chat requires its resolved Agent selection"))?
                .model_selection
                .agent_selection(),
        ),
        ProjectWorkspaceInboxDispatchAction::SendToChat { session_id, .. }
        | ProjectWorkspaceInboxDispatchAction::ForkChat { session_id, .. } => {
            super::super::page_chat::session_agent_selection(connection, session_id)?
        }
        _ => None,
    };
    if let Some(agent) = receiving_agent {
        for page in pages {
            crate::library::members::assign_agent_if_unassigned(
                connection,
                library_id,
                context,
                scope.evidence(),
                page,
                &agent,
            )?;
        }
    }
    for page in pages {
        connection.execute("UPDATE inbox_entries SET suggestion_state='settled',suggestion_request_id=NULL,suggestion_error=NULL WHERE page_id=?1",[page])?;
    }
    match action {
        ProjectWorkspaceInboxDispatchAction::NewChat {
            prompt, additions, ..
        }
        | ProjectWorkspaceInboxDispatchAction::SendToChat {
            prompt, additions, ..
        }
        | ProjectWorkspaceInboxDispatchAction::ForkChat {
            prompt, additions, ..
        } => {
            require_decision_authority(context)?;
            let mut text = prompt.trim().to_owned();
            for addition in additions {
                text.push_str("\n\n");
                text.push_str(addition);
            }
            if pages.len() > 1 && batches::shared(connection, pages)?.is_some() {
                text.push_str("\n\n");
                text.push_str(batches::START_NOTE);
            }
            text.push_str("\n\nOriginal Inbox messages:\n");
            let mut images = Vec::new();
            let mut numbers = HashMap::new();
            for (index, page_id) in pages.iter().enumerate() {
                let content =
                    read_message_content(connection, page_id, MessageContentLimit::Message)?;
                for image in &content.images {
                    if numbers.contains_key(&image.source) {
                        continue;
                    }
                    images.push(image.clone());
                    numbers.insert(image.source.clone(), images.len());
                }
                let body = agent_markdown(&content, &numbers, MAX_HANDOFF_IMAGES)?;
                let title: String = connection.query_row(
                    "SELECT COALESCE(body.title,'') FROM pages page LEFT JOIN document_materializations body ON body.document_id=page.document_id WHERE page.block_id=?1",
                    [page_id], |row| row.get(0),
                )?;
                text.push_str(&format!(
                    "\n{}. {}",
                    index + 1,
                    title.replace(['\r', '\n'], " ")
                ));
                if let Some(key) =
                    crate::database::current_page_key_for_page(connection, library_id, page_id)?
                {
                    text.push_str(&format!(" ({key})"));
                }
                text.push('\n');
                for line in body.split('\n') {
                    text.push_str("> ");
                    text.push_str(line);
                    text.push('\n');
                }
            }
            if text.len() > 1_179_648 {
                return Err(invalid(
                    "The complete dispatch exceeds the delivery size limit",
                ));
            }
            let target=match action{
                ProjectWorkspaceInboxDispatchAction::SendToChat{session_id,..}=>connection.query_row("SELECT runtime_id,runtime_thread_id FROM project_session_execution_bindings WHERE session_id=?1",[session_id],|r|Ok(ProjectWorkspaceSessionExecutionRef{runtime_id:r.get(0)?,thread_id:r.get(1)?})).optional()?,
                _=>None,
            };
            images.truncate(MAX_HANDOFF_IMAGES);
            let unavailable = action_skills(action)
                .iter()
                .filter(|skill| {
                    !skill_invocations
                        .iter()
                        .any(|binding| binding.name == skill.name)
                })
                .map(|skill| &skill.name)
                .collect::<Vec<_>>();
            let launch = handoff_identity(proposal_id, "launch", scope.store_epoch());
            let launch = if matches!(action, ProjectWorkspaceInboxDispatchAction::ForkChat { .. }) {
                format!("{FORK_LAUNCH_PREFIX}{launch}")
            } else {
                launch
            };
            let message = handoff_identity(proposal_id, "message", scope.store_epoch());
            let session = match action {
                ProjectWorkspaceInboxDispatchAction::SendToChat { session_id, .. } => session_id,
                _ => {
                    session_id.ok_or_else(|| invalid("Starting a new chat requires its Session"))?
                }
            };
            accept_handoff_message(connection, context, session, &message, now)?;
            connection.execute("INSERT INTO inbox_handoffs(proposal_id,store_epoch,final_text,launch_id,message_id,execution_selection_json,target_execution_ref_json,images_json,skill_invocations_json,unavailable_skills_json) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",params![proposal_id,scope.store_epoch(),text,launch,message,selection.map(encode).transpose()?,target.as_ref().map(encode).transpose()?,encode(&images)?,encode(&skill_invocations)?,encode(&unavailable)?])?;
        }
        _ => {}
    }
    for page in pages {
        if !effects.page_ids.contains(page) {
            effects.page_ids.push(page.clone());
        }
    }
    match action {
        ProjectWorkspaceInboxDispatchAction::Keep => keep_message_status(
            connection,
            library_id,
            context,
            operation_id,
            pages,
            &mut effects,
        )?,
        ProjectWorkspaceInboxDispatchAction::MarkDone => move_message_status(
            connection,
            library_id,
            context,
            operation_id,
            pages,
            "done",
            true,
            &mut effects,
        )?,
        ProjectWorkspaceInboxDispatchAction::MoveToProject { .. } => move_message_status(
            connection,
            library_id,
            context,
            operation_id,
            pages,
            "plan",
            true,
            &mut effects,
        )?,
        ProjectWorkspaceInboxDispatchAction::ExecuteDecision { .. } => move_message_status(
            connection,
            library_id,
            context,
            operation_id,
            pages,
            "doing",
            false,
            &mut effects,
        )?,
        ProjectWorkspaceInboxDispatchAction::NewChat { .. }
        | ProjectWorkspaceInboxDispatchAction::SendToChat { .. }
        | ProjectWorkspaceInboxDispatchAction::ForkChat { .. } => {
            let fences = pages.iter().map(|page| {
                connection.query_row("SELECT link.status_fence FROM page_active_chats active
                    JOIN project_session_pages link ON link.page_id=active.page_id AND link.session_id=active.session_id
                    WHERE active.page_id=?1", [page], |r| r.get::<_,i64>(0)).map_err(StoreError::from)
            }).collect::<Result<Vec<_>,_>>()?;
            let steps = pages
                .iter()
                .zip(fences)
                .map(|(page_id, person_revision)| WorkflowStatusStep {
                    page_id,
                    person_revision,
                    predecessors: &["triage", "plan"],
                    to: "doing",
                })
                .collect::<Vec<_>>();
            if let Some(receipt) =
                follow_workflow_status(connection, library_id, context, operation_id, &steps, now)?
            {
                effects.absorb_database(receipt);
            }
        }
        _ => {}
    }
    if let Some(previous) = previous {
        save_decision_undo(
            connection,
            context,
            library_id,
            scope.store_epoch(),
            operation_id,
            previous,
            tokens,
        )?;
    }
    Ok((effects, notes))
}

/// Resolve filing by the work's destination, regardless of the message's current placement.
fn filing_home(
    connection: &Connection,
    library_id: &str,
    operation_id: &str,
    action: &ProjectWorkspaceInboxDispatchAction,
    now: &str,
) -> Result<Option<(InboxHome, bool)>, StoreError> {
    let project = match action {
        ProjectWorkspaceInboxDispatchAction::MoveToProject { project_id } => {
            Some(project_id.clone())
        }
        ProjectWorkspaceInboxDispatchAction::NewChat { project_id, .. } => project_id.clone(),
        ProjectWorkspaceInboxDispatchAction::SendToChat { session_id, .. }
        | ProjectWorkspaceInboxDispatchAction::ForkChat { session_id, .. } => {
            super::super::session_mutation::require_session(connection, library_id, session_id)?
                .project_id
        }
        _ => return Ok(None),
    };
    let home = match project {
        Some(project_id) => (
            project_home(connection, library_id, &project_id)?
                .ok_or_else(|| not_found("The Project has no active Database"))?,
            false,
        ),
        None => ensure_registry(connection, library_id, operation_id, now)?,
    };
    Ok(Some(home))
}

fn dispatch_fence(
    connection: &Connection,
    library_id: &str,
    _epoch: &str,
    id: &str,
    expected: i64,
    message: &str,
) -> Result<StoredProposal, StoreError> {
    let proposal = require_proposal(connection, library_id, id)?;
    revision(&proposal, expected)?;
    if proposal.state != "dispatching" {
        return Err(conflict("This dispatch is no longer in flight"));
    }
    if stored_handoff_identity(connection, id, "message")? != message {
        return Err(conflict(
            "Delivery identity does not match the confirmed dispatch",
        ));
    }
    Ok(proposal)
}

#[derive(serde::Serialize, serde::Deserialize)]
struct DecisionUndo {
    member_id: String,
    tokens: Vec<LibraryBlockTransferUndoToken>,
    previous: Vec<DecisionPage>,
    decided: Vec<DecisionPage>,
}

#[derive(serde::Serialize, serde::Deserialize, PartialEq)]
pub(super) struct DecisionPage {
    page: String,
    stage: Option<String>,
    entry_revision: i64,
    person_revision: i64,
    status_revision: Option<i64>,
    proposal: Option<(String, i64, String, String)>,
}

pub(super) fn decision_basis(
    connection: &Connection,
    pages: &[String],
) -> Result<Vec<DecisionPage>, StoreError> {
    pages.iter().map(|page| {
        Ok(connection.query_row("SELECT intake.stage, entry.revision, page.status_person_revision,
             value.revision, proposal.proposal_id,proposal.revision,proposal.state,proposal.action_json
             FROM inbox_intake intake JOIN pages page ON page.block_id=intake.page_id
             JOIN inbox_entries entry ON entry.page_id=page.block_id
             LEFT JOIN data_source_page_memberships membership ON membership.page_block_id=page.block_id
               AND membership.data_source_id=page.parent_id AND membership.removed_at IS NULL
             LEFT JOIN data_source_property_values value ON value.data_source_id=membership.data_source_id
               AND value.membership_id=membership.id AND value.property_id='status' AND intake.stage IS NOT NULL
             LEFT JOIN inbox_proposals proposal ON proposal.proposal_id=entry.current_proposal_id
             WHERE page.block_id=?1", [page], |r| {
             Ok(DecisionPage {
                 page: page.clone(), stage:r.get(0)?, entry_revision:r.get(1)?, person_revision:r.get(2)?,
                 status_revision:r.get(3)?,
                 proposal:r.get::<_,Option<String>>(4)?.zip(r.get::<_,Option<i64>>(5)?).zip(r.get::<_,Option<String>>(6)?).zip(r.get::<_,Option<String>>(7)?).map(|(((id,revision),state),action)|(id,revision,state,action)),
             })
        })?)
    }).collect()
}

pub(super) fn save_decision_undo(
    connection: &Connection,
    context: &BoundModuleContext,
    library: &str,
    epoch: &str,
    operation: &str,
    previous: Vec<DecisionPage>,
    tokens: Vec<LibraryBlockTransferUndoToken>,
) -> Result<(), StoreError> {
    let pages = previous
        .iter()
        .map(|item| item.page.clone())
        .collect::<Vec<_>>();
    let decided = decision_basis(connection, &pages)?;
    let token = stable_uuid_v7(operation, "inbox-decision-undo", library);
    let recipe = DecisionUndo {
        member_id: crate::infrastructure::actors::requesting_member(connection, context)?,
        tokens,
        previous,
        decided,
    };
    connection.execute("INSERT INTO inbox_decision_undo(token,operation_id,library_id,store_epoch,recipe_json) VALUES (?1,?2,?3,?4,?5)",
        params![token,operation,library,epoch,encode(&recipe)?])?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn undo_decision(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    scope: &DurableMutationScope<'_>,
    operation_id: &str,
    request_hash: &str,
    token: &str,
    assets_root: &Path,
    now: &str,
) -> Result<WorkspaceMutationEffects, StoreError> {
    let (epoch,json,consumed):(String,String,bool)=connection.query_row("SELECT store_epoch,recipe_json,consumed FROM inbox_decision_undo WHERE token=?1 AND library_id=?2",params![token,library_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?.ok_or_else(||not_found("Inbox Undo is unavailable"))?;
    if epoch != scope.store_epoch() || consumed {
        return Err(conflict("Inbox Undo is no longer available"));
    }
    let recipe: DecisionUndo =
        serde_json::from_str(&json).map_err(|_| corrupt("Inbox Undo is invalid"))?;
    if recipe.member_id != crate::infrastructure::actors::requesting_member(connection, context)? {
        return Err(conflict("This Inbox decision belongs to another Member"));
    }
    let pages = recipe
        .previous
        .iter()
        .map(|item| item.page.clone())
        .collect::<Vec<_>>();
    if decision_basis(connection, &pages)? != recipe.decided {
        return Err(conflict("An Inbox message changed after this decision"));
    }
    for (index, token) in recipe.tokens.iter().rev().enumerate() {
        crate::library::undo_inbox_page_in_scope(
            connection,
            context,
            library_id,
            &format!("{operation_id}:inbox-undo:{index}"),
            scope.store_epoch(),
            &crate::document::sha256(format!("{request_hash}:{index}").as_bytes()),
            token,
            assets_root,
            Some(scope),
        )?;
    }
    connection.execute(
        "UPDATE inbox_decision_undo SET consumed=1 WHERE token=?1",
        [token],
    )?;
    let mut effects = simple_effects("inbox_undo_decision", now);
    effects.page_ids = pages;
    for before in &recipe.previous {
        if connection.execute(
            "DELETE FROM inbox_note_saves WHERE page_id=?1",
            [&before.page],
        )? > 0
        {
            record_routing_fact(connection, &before.page, "open", now)?;
        }
        if let Some(stage) = &before.stage {
            move_message_status(
                connection,
                library_id,
                context,
                operation_id,
                std::slice::from_ref(&before.page),
                stage,
                true,
                &mut effects,
            )?;
        }
    }
    for (before, after) in recipe.previous.into_iter().zip(recipe.decided) {
        if let Some((proposal, _, _, _)) = after.proposal.filter(|(id, _, _, _)| {
            before
                .proposal
                .as_ref()
                .is_none_or(|(previous, _, _, _)| previous != id)
        }) {
            connection.execute("UPDATE inbox_proposals SET state='superseded',revision=revision+1,updated_at=?2 WHERE proposal_id=?1",params![proposal,now])?;
        }
        let restore = before
            .proposal
            .filter(|(_, _, state, _)| state == "open")
            .map(|(id, _, _, action)| (id, action));
        if let Some((id, action)) = &restore {
            connection.execute("UPDATE inbox_proposals SET state='open',auto_confirm_pending=0,confirmed_at=NULL,confirmed_by=NULL,revision=revision+1,updated_at=?2,action_json=?4
                WHERE proposal_id=?1 AND NOT EXISTS(SELECT 1 FROM inbox_proposal_pages link
                   JOIN inbox_entries entry ON entry.page_id=link.page_id
                   JOIN inbox_intake intake ON intake.page_id=link.page_id
                   WHERE link.proposal_id=?1 AND (NOT intake.triage OR (entry.current_proposal_id IS NOT ?1
                     AND link.page_id NOT IN (SELECT value FROM json_each(?3)))))",
                params![id,now,encode(&effects.page_ids)?,action])?;
        }
        connection.execute("UPDATE inbox_entries SET
            current_proposal_id=(SELECT proposal_id FROM inbox_proposals WHERE proposal_id=?3 AND state='open'),
            suggestion_state=CASE WHEN EXISTS(SELECT 1 FROM inbox_proposals WHERE proposal_id=?3 AND state='open') THEN 'settled' ELSE 'none' END,
            suggestion_request_id=NULL,suggestion_error=NULL,revision=revision+1,updated_at=?2 WHERE page_id=?1",
            params![before.page,now,restore.map(|(id, _)| id)])?;
    }
    scheduled::reopen(connection, &effects.page_ids, now)?;
    Ok(effects)
}

/// Losing a member withdraws the entire suggestion/request without asking for more advice.
fn invalidate(connection: &Connection, pages: &[String], now: &str) -> Result<(), StoreError> {
    let pages = pages
        .iter()
        .filter_map(|page| match scheduled::refence(connection, page, now) {
            Ok(true) => None,
            Ok(false) => Some(Ok(page.clone())),
            Err(error) => Some(Err(error)),
        })
        .collect::<Result<Vec<_>, StoreError>>()?;
    let pages = pages.as_slice();
    let ids = encode(pages)?;
    connection.execute("UPDATE inbox_suggestion_requests SET state='superseded',generation=generation+1,updated_at=?2 WHERE state IN ('pending','failed') AND request_id IN (SELECT request_id FROM inbox_suggestion_request_pages WHERE page_id IN (SELECT value FROM json_each(?1)))",params![ids,now])?;
    connection.execute("UPDATE inbox_entries SET suggestion_request_id=NULL,suggestion_state='none',suggestion_error=NULL,current_proposal_id=NULL,revision=revision+1,updated_at=?2 WHERE (page_id IN (SELECT value FROM json_each(?1)) OR suggestion_request_id IN (SELECT request_id FROM inbox_suggestion_requests WHERE state='superseded') OR current_proposal_id IN (SELECT proposal_id FROM inbox_proposal_pages WHERE page_id IN (SELECT value FROM json_each(?1))))",params![ids,now])?;
    supersede_open_proposals(connection, pages, "superseded", now)
}
fn supersede_request(connection: &Connection, id: &str, now: &str) -> Result<(), StoreError> {
    connection.execute(
        "UPDATE inbox_suggestion_requests SET state='superseded',generation=generation+1,updated_at=?2
         WHERE request_id=?1 AND state IN ('pending','failed')",
        params![id, now],
    )?;
    Ok(())
}

pub(in crate::workspace) fn stop_suggestion(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    page_id: &str,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    validate_id("page_id", page_id)?;
    let member = crate::infrastructure::actors::requesting_member(connection, context)?;
    let now = sqlite_now(connection)?;
    let tidy_request: Option<String> = connection.query_row(
        "SELECT request.request_id FROM inbox_member_rows row
         JOIN inbox_suggestion_requests request ON request.library_id=row.library_id
         WHERE row.library_id=?1 AND row.page_id=?2 AND row.member_id=?3
           AND request.state='pending' AND request.mode='tidy' AND request.member_id=?3
           AND ((row.row_kind='intake' AND request.request_id=(
                SELECT suggestion_request_id FROM inbox_entries WHERE page_id=row.page_id))
             OR (row.row_kind='turn' AND EXISTS(SELECT 1 FROM inbox_suggestion_request_turns turn
               WHERE turn.request_id=request.request_id AND turn.page_id=row.page_id AND turn.episode=row.episode)))
         ORDER BY request.created_at DESC,request.request_id DESC LIMIT 1",
        params![library_id,page_id,member], |r| r.get(0),
    ).optional()?;
    if let Some(id) = tidy_request {
        return run_mutation(
            connection,
            context,
            store_epoch,
            operation_id,
            request_hash,
            &now,
            |_| {
                let mut effects = simple_effects("inbox_stop_suggestion", &now);
                effects.page_ids = tidy::affected_pages(connection, &id)?;
                for page in request_pages(connection, &id)? {
                    start::withdraw(connection, &page)?;
                }
                supersede_request(connection, &id, &now)?;
                clear_superseded_pointers(connection, &now)?;
                Ok(effects)
            },
        );
    }
    let owns_turn: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM inbox_member_rows WHERE library_id=?1 AND page_id=?2 AND member_id=?3 AND row_kind='turn')",
        params![library_id,page_id,member], |r| r.get(0),
    )?;
    if !owns_turn {
        require_live_entries(connection, library_id, &[page_id.to_owned()])?;
    }
    let target: Option<(Option<String>, bool)> = connection
        .query_row(
            "SELECT request.request_id, COALESCE(request.mode='auto', FALSE)
             FROM inbox_entries entry
             LEFT JOIN inbox_suggestion_requests request
               ON request.request_id=entry.suggestion_request_id
               AND request.library_id=entry.library_id AND request.state='pending'
             WHERE entry.library_id=?1 AND entry.page_id=?2 AND EXISTS(SELECT 1 FROM inbox_intake intake WHERE intake.page_id=entry.page_id AND intake.triage)
               AND entry.suggestion_state IN ('waiting','pending')
               AND (request.mode IS NULL OR request.mode<>'tidy')",
            params![library_id, page_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((request_id, automatic)) = target else {
        return super::super::mutation::finish_no_op(
            connection,
            context,
            store_epoch,
            operation_id,
            request_hash,
            "inbox_stop_suggestion",
            Vec::new(),
            Vec::new(),
            &now,
        );
    };
    run_mutation(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        &now,
        |_| {
            start::withdraw(connection, page_id)?;
            if let Some(id) = &request_id {
                supersede_request(connection, id, &now)?;
            }
            let mut effects = simple_effects("inbox_stop_suggestion", &now);
            effects.page_ids = connection
                .prepare(
                    "UPDATE inbox_entries AS entry SET
               suggestion_request_id=NULL, suggestion_error=NULL,
               suggestion_state=CASE
                 WHEN page_id<>?2 AND ?4 AND EXISTS (
                   SELECT 1 FROM inbox_intake intake WHERE intake.page_id=entry.page_id AND intake.triage
                 ) THEN 'waiting'
                 WHEN suggestion_state='pending' AND EXISTS (
                   SELECT 1 FROM inbox_proposals
                   WHERE proposal_id=entry.current_proposal_id AND state='open'
                 ) THEN 'settled'
                 ELSE 'none'
               END,
               revision=revision+1, updated_at=?5
             WHERE library_id=?1 AND (page_id=?2 OR suggestion_request_id=?3)
             RETURNING page_id",
                )?
                .query_map(
                    params![library_id, page_id, request_id, automatic, now],
                    |row| row.get(0),
                )?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            effects.page_ids.sort();
            Ok(effects)
        },
    )
}

/// A new request replaces prior work, while each member keeps its last visible advice. The rest of
/// an interrupted grouping run waits for the next one.
pub(super) fn supersede_requests(
    connection: &Connection,
    pages: &[String],
    now: &str,
) -> Result<(), StoreError> {
    let ids = encode(pages)?;
    connection.execute("UPDATE inbox_suggestion_requests SET state='superseded',generation=generation+1,updated_at=?2 WHERE state IN ('pending','failed') AND request_id IN (SELECT request_id FROM inbox_suggestion_request_pages WHERE page_id IN (SELECT value FROM json_each(?1)))",params![ids,now])?;
    clear_superseded_pointers(connection, now)
}
fn clear_superseded_pointers(connection: &Connection, now: &str) -> Result<(), StoreError> {
    connection.execute("UPDATE inbox_entries SET suggestion_request_id=NULL,
        suggestion_state=CASE WHEN EXISTS(SELECT 1 FROM inbox_proposals proposal
            WHERE proposal.proposal_id=inbox_entries.current_proposal_id AND proposal.state='open')
            THEN 'settled'
          WHEN EXISTS(SELECT 1 FROM inbox_suggestion_requests request
            WHERE request.request_id=inbox_entries.suggestion_request_id AND request.mode='batch')
            THEN 'waiting' ELSE 'none' END,
        suggestion_error=NULL,revision=revision+1,updated_at=?1
        WHERE suggestion_request_id IN (SELECT request_id FROM inbox_suggestion_requests WHERE state='superseded')",[now])?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub(super) fn create_request(
    connection: &Connection,
    library_id: &str,
    id: &str,
    mode: ProjectWorkspaceInboxSuggestionMode,
    pages: &[String],
    proposal: Option<&str>,
    revision: Option<i64>,
    correction: Option<&str>,
    now: &str,
) -> Result<(), StoreError> {
    validate_id("request_id", id)?;
    let inbox_scope = if mode == ProjectWorkspaceInboxSuggestionMode::Batch {
        None
    } else {
        require_one_scope(connection, pages)?
    };
    let inputs = super::super::inbox_read::frozen_suggestion_inputs(connection, library_id, pages)?;
    if inputs
        .iter()
        .map(|frozen| frozen.content.images.len())
        .sum::<usize>()
        > MAX_SUGGESTION_IMAGES
    {
        return Err(conflict("Select messages with at most 20 images in all"));
    }
    let basis = inputs
        .iter()
        .map(|frozen| frozen.input.basis.clone())
        .collect::<Vec<_>>();
    if correction.is_some_and(|s| s.len() > 16_384) {
        return Err(invalid("The correction is too long"));
    }
    let mode = match mode {
        ProjectWorkspaceInboxSuggestionMode::Auto => "auto",
        ProjectWorkspaceInboxSuggestionMode::Grouped => "grouped",
        ProjectWorkspaceInboxSuggestionMode::Refine => "refine",
        ProjectWorkspaceInboxSuggestionMode::Batch => "batch",
        ProjectWorkspaceInboxSuggestionMode::Tidy => {
            return Err(invalid("Use RequestInboxTidy to advise the Inbox"));
        }
    };
    supersede_requests(connection, pages, now)?;
    connection.execute("INSERT INTO inbox_suggestion_requests(request_id,library_id,scope_project_id,mode,state,basis_json,proposal_id,expected_revision,correction,created_at,updated_at,inputs_json) VALUES (?1,?2,?3,?4,'pending',?5,?6,?7,?8,?9,?9,?10)",params![id,library_id,inbox_scope,mode,encode(&basis)?,proposal,revision,correction,now,encode(&inputs)?])?;
    attach_intake(connection, id, pages.iter().map(String::as_str), now)
}
fn attach_intake<'a>(
    connection: &Connection,
    id: &str,
    pages: impl Iterator<Item = &'a str>,
    now: &str,
) -> Result<(), StoreError> {
    for (position, page) in pages.enumerate() {
        start::clear_preparation_failure(connection, page)?;
        connection.execute("INSERT INTO inbox_suggestion_request_pages(request_id,page_id,position) VALUES (?1,?2,?3)",params![id,page,position as i64])?;
        connection.execute("UPDATE inbox_entries SET suggestion_state='pending',suggestion_request_id=?2,suggestion_error=NULL,revision=revision+1,updated_at=?3 WHERE page_id=?1",params![page,id,now])?;
    }
    Ok(())
}
fn request_pages(connection: &Connection, id: &str) -> Result<Vec<String>, StoreError> {
    Ok(connection.prepare("SELECT page_id FROM inbox_suggestion_request_pages WHERE request_id=?1 ORDER BY position")?.query_map([id],|r|r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?)
}
pub(super) fn require_routing_delivery(
    connection: &Connection,
    library: &str,
    request_id: &str,
    generation: i64,
    session_id: &str,
) -> Result<(), StoreError> {
    super::super::decision_run::require(
        connection,
        session_id,
        NodexDecisionRunKind::Routing,
        request_id,
        generation,
    )?;
    let delivery = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM inbox_routing_deliveries delivery
         JOIN inbox_suggestion_requests request USING(request_id)
         WHERE request.library_id=?1 AND request.request_id=?2
         AND delivery.generation=?3 AND delivery.decision_session_id=?4)",
        params![library, request_id, generation, session_id],
        |row| row.get::<_, bool>(0),
    )?;
    if !delivery {
        return Err(super::super::decision_run::denied());
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn settle_request(
    connection: &Connection,
    library_id: &str,
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    operation_id: &str,
    id: &str,
    generation: i64,
    titles: &[ProjectWorkspaceInboxSuggestionTitle],
    suggestions: &[ProjectWorkspaceInboxSuggestedDispatch],
    settled_batches: &[InboxSettledBatch],
    turn_advice: &[InboxSettledTurnAdvice],
    produced_by: Option<&str>,
    decision_session_id: Option<&str>,
    error: Option<&str>,
    now: &str,
) -> Result<(), StoreError> {
    let (state,actual,mode,json,request_member):(String,i64,String,String,Option<String>)=connection.query_row("SELECT state,generation,mode,basis_json,member_id FROM inbox_suggestion_requests WHERE request_id=?1 AND library_id=?2",params![id,library_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional()?.ok_or_else(||not_found("Suggestion request is unavailable"))?;
    if mode != "tidy" && !turn_advice.is_empty() {
        return Err(invalid("Only a tidy can settle Turn advice"));
    }
    if mode != "batch" && !settled_batches.is_empty() {
        return Err(invalid("Only a grouping run can settle batches"));
    }
    if state != "pending" || actual != generation {
        return Err(conflict("This suggestion request has been replaced"));
    }
    let stale = connection.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM ({STALE_REQUESTS}) WHERE request_id=?2)"),
        params![library_id, id],
        |row| row.get::<_, bool>(0),
    )?;
    if stale {
        return Err(conflict("This suggestion request is no longer current"));
    }
    let pages = request_pages(connection, id)?;
    let basis: Vec<ProjectWorkspaceInboxPageBasis> =
        serde_json::from_str(&json).map_err(|_| corrupt("Suggestion basis is invalid"))?;
    require_open_entries(connection, library_id, &pages)?;
    let assigned = connection.query_row(
        "SELECT count(*) FROM inbox_entries WHERE suggestion_request_id=?1",
        [id],
        |r| r.get::<_, i64>(0),
    )?;
    if assigned != pages.len() as i64 {
        return Err(conflict("Suggestion members changed"));
    }
    if let Some(error) = error {
        fail_request(connection, id, error, now)?;
        return Ok(());
    }
    let decision = decision_session_id.ok_or_else(super::super::decision_run::denied)?;
    require_routing_delivery(connection, library_id, id, generation, decision)?;
    if mode == "tidy" {
        let member = request_member
            .as_deref()
            .ok_or_else(|| corrupt("Saved tidy Member is unavailable"))?;
        turn_advice::settle(
            connection,
            id,
            library_id,
            member,
            &tidy::inputs(connection, id)?,
            turn_advice,
            produced_by,
            decision,
            now,
        )?;
    }
    if matches!(mode.as_str(), "grouped" | "refine") && suggestions.len() != 1 {
        return Err(invalid(
            "A grouped request requires one suggestion for all selected messages",
        ));
    }
    let mut covered = BTreeSet::new();
    for suggestion in suggestions {
        validate_id("proposal_id", &suggestion.proposal_id)?;
        unique_page_ids(&suggestion.page_ids, MAX_PROPOSAL_PAGES)?;
        if mode == "batch" && (suggestion.page_ids.len() > 1 || suggestion.explicit_request) {
            return Err(invalid(
                "Messages that belong together form a batch; a suggestion here advises one message, and nobody asked for it to start",
            ));
        }
    }
    for page in suggestions
        .iter()
        .flat_map(|suggestion| &suggestion.page_ids)
        .chain(settled_batches.iter().flat_map(|batch| &batch.page_ids))
    {
        if !pages.contains(page) || !covered.insert(page.clone()) {
            return Err(invalid("Suggestion memberships must partition the request"));
        }
    }
    if covered.len() != pages.len() {
        return Err(invalid(
            "Every requested message needs a concrete suggestion",
        ));
    }
    let mut named = BTreeSet::new();
    for title in titles {
        if !pages.contains(&title.page_id) || !named.insert(&title.page_id) {
            return Err(invalid("Title result does not belong to this request"));
        }
        let current = super::super::inbox_read::message_basis(connection, &title.page_id)?;
        if !basis.contains(&current) {
            continue;
        }
        let entry =
            super::super::inbox_read::suggestion_input(connection, library_id, &title.page_id)?;
        if entry.title_provisional {
            let (generation, head_seq) = document_head(connection, &title.page_id)?;
            let text = bounded_text("title", &title.title, MAX_GIVEN_TITLE_CHARS)?;
            crate::document::edit_page_in_scope(
                connection,
                scope,
                context,
                library_id,
                &title.page_id,
                generation,
                head_seq,
                None,
                Some(&title_markdown(&text)),
                operation_id,
            )?;
            connection.execute(
                "UPDATE inbox_entries SET provisional_title=NULL WHERE page_id=?1",
                [&title.page_id],
            )?;
        }
    }
    if mode == "batch" {
        let member = request_member
            .as_deref()
            .ok_or_else(|| corrupt("Saved grouping Member is unavailable"))?;
        batches::settle(
            connection,
            library_id,
            member,
            settled_batches,
            produced_by,
            now,
        )?;
    }
    for suggestion in suggestions {
        let inbox_scope = require_one_scope(connection, &suggestion.page_ids)?;
        if suggestion.explicit_request {
            for page in &suggestion.page_ids {
                if super::handback::context(connection, library_id, page)?.is_some()
                    || connection.query_row(
                        "SELECT source_kind='github' FROM inbox_entries WHERE page_id=?1",
                        [page],
                        |r| r.get::<_, bool>(0),
                    )?
                {
                    return Err(invalid(
                        "External and handed-back messages require a new decision from the person; explicit_request must be false",
                    ));
                }
            }
        }
        if suggestion.explicit_request
            && matches!(
                suggestion.action,
                ProjectWorkspaceInboxDispatchAction::Plan { .. }
            )
        {
            return Err(invalid("A plan always requires user confirmation"));
        }
        if suggestion.explicit_request
            && matches!(
                suggestion.action,
                ProjectWorkspaceInboxDispatchAction::ForkChat { .. }
            )
        {
            return Err(invalid("Forking a chat always requires user confirmation"));
        }
        if matches!(
            suggestion.action,
            ProjectWorkspaceInboxDispatchAction::MarkDone
        ) {
            let routed_start: bool = connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM inbox_start_requests
                 WHERE consent_basis IS NOT NULL AND page_id IN (SELECT value FROM json_each(?1)))",
                [encode(&suggestion.page_ids)?],
                |r| r.get(0),
            )?;
            if suggestion.explicit_request || routed_start {
                return Err(invalid("A request to start work cannot be advised as done"));
            }
        }
        let action = normalize_action(
            connection,
            library_id,
            inbox_scope.as_deref(),
            &suggestion.action,
            InboxChatScope::OwningProject,
        )?;
        let written_basis = basis
            .iter()
            .filter(|member| suggestion.page_ids.contains(&member.page_id))
            .cloned()
            .collect::<Vec<_>>();
        insert_proposal(
            connection,
            library_id,
            NewProposal {
                proposal_id: &suggestion.proposal_id,
                origin: ProjectWorkspaceInboxProposalOrigin::Agent,
                page_ids: &suggestion.page_ids,
                basis: &written_basis,
                action: &action,
                entry_kind: suggestion.entry_kind,
                summary: &bounded_text("summary", &suggestion.summary, MAX_SUMMARY_CHARS)?,
                rationale: suggestion
                    .rationale
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(|value| bounded_text("rationale", value, MAX_RATIONALE_CHARS))
                    .transpose()?
                    .as_deref(),
                produced_by: produced_by
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(|value| truncate_chars(value, MAX_PRODUCED_BY_CHARS))
                    .as_deref(),
            },
            now,
        )?;
        connection.execute(
            "UPDATE inbox_proposals SET explicit_request=?2,decision_session_id=?3 WHERE proposal_id=?1",
            params![suggestion.proposal_id, suggestion.explicit_request, decision_session_id],
        )?;
    }
    connection.execute("UPDATE inbox_suggestion_requests SET state='settled',correction=NULL,updated_at=?2 WHERE request_id=?1",params![id,now])?;
    Ok(())
}

fn fail_request(
    connection: &Connection,
    id: &str,
    error: &str,
    now: &str,
) -> Result<(), StoreError> {
    connection.execute("UPDATE inbox_suggestion_requests SET state='failed',updated_at=?2,failure=?3 WHERE request_id=?1 AND state='pending'",params![id,now,failure_text(error)])?;
    connection.execute("UPDATE inbox_entries SET suggestion_state='failed',suggestion_error=?2,revision=revision+1,updated_at=?3 WHERE suggestion_request_id=?1",params![id,failure_text(error),now])?;
    Ok(())
}

struct PendingRequest {
    id: String,
    generation: i64,
    mode: String,
    basis: String,
    proposal_id: Option<String>,
    expected_revision: Option<i64>,
    correction: Option<String>,
    instruction: Option<String>,
    scope_project_id: Option<String>,
}

fn pending_requests(
    connection: &Connection,
    library_id: &str,
) -> Result<Vec<PendingRequest>, StoreError> {
    // Filter lifecycle changes before windowing; bad inputs are handled per request below.
    let live = pending_request_filter();
    Ok(connection.prepare(&format!("SELECT request_id,generation,mode,basis_json,proposal_id,expected_revision,correction,instruction,scope_project_id FROM inbox_suggestion_requests WHERE {live} ORDER BY EXISTS (
        SELECT 1 FROM inbox_routing_deliveries delivery
        WHERE delivery.request_id=inbox_suggestion_requests.request_id
          AND delivery.generation=inbox_suggestion_requests.generation
    ) DESC,created_at,request_id"))?.query_map([library_id],|row|Ok(PendingRequest {
        id:row.get(0)?,generation:row.get(1)?,mode:row.get(2)?,basis:row.get(3)?,proposal_id:row.get(4)?,expected_revision:row.get(5)?,correction:row.get(6)?,instruction:row.get(7)?,scope_project_id:row.get(8)?,
    }))?.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub(in crate::workspace) fn pending_request_filter() -> String {
    format!(
        "inbox_suggestion_requests.library_id=?1 AND inbox_suggestion_requests.state='pending' AND inbox_suggestion_requests.request_id NOT IN ({STALE_REQUESTS})"
    )
}

pub(in crate::workspace) fn read_pending_request_ids(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    request_ids: &[String],
) -> Result<Vec<String>, StoreError> {
    require_host(context)?;
    if request_ids.len() > 16 {
        return Err(invalid(
            "At most 16 suggestion requests can be checked at once",
        ));
    }
    for id in request_ids {
        validate_id("request_id", id)?;
    }
    let ids = encode(request_ids)?;
    let pending = pending_request_filter();
    Ok(connection
        .prepare(&format!(
            "SELECT request_id FROM inbox_suggestion_requests
         WHERE {pending} AND request_id IN (SELECT value FROM json_each(?2))
         ORDER BY created_at,request_id"
        ))?
        .query_map(params![library_id, ids], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

fn pickup_request(
    connection: &Connection,
    library_id: &str,
    row: &PendingRequest,
) -> Result<ProjectWorkspaceInboxSuggestionRequest, StoreError> {
    let page_ids = request_pages(connection, &row.id)?;
    // Load one bounded frozen payload at a time, even when many requests are queued.
    let saved_inputs: String = connection.query_row(
        "SELECT inputs_json FROM inbox_suggestion_requests WHERE request_id=?1",
        [&row.id],
        |row| row.get(0),
    )?;
    let inputs: Vec<super::super::inbox_read::FrozenSuggestionInput> =
        serde_json::from_str(&saved_inputs)
            .map_err(|_| corrupt("Saved suggestion inputs are unreadable"))?;
    let basis: Vec<ProjectWorkspaceInboxPageBasis> = serde_json::from_str(&row.basis)
        .map_err(|_| corrupt("Saved suggestion basis is unreadable"))?;
    let turn_inputs = tidy::inputs(connection, &row.id)?;
    let turns = turn_inputs
        .iter()
        .map(|input| InboxTurnBasis {
            page_id: input.page_id.clone(),
            episode: input.turn.episode.clone(),
        })
        .collect::<Vec<_>>();
    if (page_ids.is_empty() && turns.is_empty())
        || inputs.len() != page_ids.len()
        || basis.len() != page_ids.len()
        || inputs.len() + turns.len() > MAX_PROPOSAL_PAGES
    {
        return Err(corrupt(
            "Saved suggestion inputs do not cover every message",
        ));
    }
    let mut image_offset = 0;
    for ((frozen, page), written) in inputs.iter().zip(&page_ids).zip(&basis) {
        let input = &frozen.input;
        let projected = agent_markdown(
            &frozen.content,
            &super::super::inbox_read::image_numbers(&frozen.content, image_offset),
            usize::MAX,
        )?;
        image_offset += frozen.content.images.len();
        if input.page_id != *page
            || input.basis != *written
            || written.page_id != *page
            || frozen.content.markdown.len() > MAX_MESSAGE_BYTES
            || image_offset > MAX_SUGGESTION_IMAGES
            || input.images != frozen.content.images
            || input.body != projected
            || frozen.content.fingerprint() != written.content_hash
        {
            return Err(corrupt(
                "Saved suggestion input does not match its content fingerprint",
            ));
        }
    }
    let mut context = super::super::inbox_read::dispatch_context_for_inputs(
        connection,
        library_id,
        inputs.into_iter().map(|frozen| frozen.input).collect(),
        turn_inputs,
        Some(if row.mode == "batch" {
            ProjectWorkspaceInboxScope::All
        } else {
            row.scope_project_id
                .clone()
                .map_or(ProjectWorkspaceInboxScope::Library, |project_id| {
                    ProjectWorkspaceInboxScope::Project { project_id }
                })
        }),
    )?;
    if row.mode == "batch" {
        let member: Option<String> = connection.query_row(
            "SELECT member_id FROM inbox_suggestion_requests WHERE request_id=?1",
            [&row.id],
            |row| row.get(0),
        )?;
        context.batches = batches::context(
            connection,
            library_id,
            member
                .as_deref()
                .ok_or_else(|| corrupt("Saved grouping Member is unavailable"))?,
        )?;
    }
    if let Some(id) = row.proposal_id.as_deref() {
        let proposal = require_proposal(connection, library_id, id)?;
        let summary: String = connection.query_row(
            "SELECT summary FROM inbox_proposals WHERE proposal_id=?1",
            [id],
            |row| row.get(0),
        )?;
        context.open_proposals = vec![ProjectWorkspaceInboxContextProposal {
            proposal_id: id.into(),
            page_ids: proposal.page_ids,
            page_keys: Vec::new(),
            action: proposal.action,
            summary,
        }];
    }
    Ok(ProjectWorkspaceInboxSuggestionRequest {
        delivery: connection.query_row("SELECT decision_session_id,handed_over_at_ms,run_started_at_ms,last_refusal,skill_offers_json FROM inbox_routing_deliveries WHERE request_id=?1 AND generation=?2",params![row.id,row.generation],|r|Ok((InboxRoutingDelivery {paused_ms:connection.query_row("SELECT elapsed_ms + CASE WHEN paused_at_ms IS NULL THEN 0 ELSE MAX(0,CAST(unixepoch('subsec')*1000 AS INTEGER)-paused_at_ms) END FROM execution_hold_routing_clocks WHERE request_id=?1 AND generation=?2",params![row.id,row.generation],|clock|clock.get(0)).optional()?,decision_session_id:r.get(0)?,handed_over_at_ms:r.get(1)?,run_started_at_ms:r.get(2)?,last_refusal:r.get(3)?,skill_offers:vec![]}, r.get::<_, String>(4)?))).optional()?.map(|(mut delivery, raw)| -> Result<_, StoreError> {
            delivery.skill_offers = serde_json::from_str(&raw).map_err(|_| corrupt("Invalid Inbox skill offers"))?;
            Ok(delivery)
        }).transpose()?,
        context,
        request_id: row.id.clone(),
        generation: row.generation,
        mode: serde_json::from_value(serde_json::Value::String(row.mode.clone()))
            .map_err(|_| corrupt("Saved suggestion mode is unreadable"))?,
        page_ids,
        basis,
        proposal_id: row.proposal_id.clone(),
        expected_revision: row.expected_revision,
        correction: row.correction.clone(),
        instruction: row.instruction.clone(),
        turns,
    })
}

pub(in crate::workspace) fn read_request(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    id: &str,
) -> Result<Option<ProjectWorkspaceInboxSuggestionRequest>, StoreError> {
    require_host(context)?;
    validate_id("request_id", id)?;
    let row = connection.query_row(&format!("SELECT request_id,generation,mode,basis_json,proposal_id,expected_revision,correction,instruction,scope_project_id FROM inbox_suggestion_requests WHERE library_id=?1 AND request_id=?2 AND state='pending' AND request_id NOT IN ({STALE_REQUESTS})"),params![library_id,id],|r| Ok(PendingRequest { id:r.get(0)?, generation:r.get(1)?, mode:r.get(2)?, basis:r.get(3)?, proposal_id:r.get(4)?, expected_revision:r.get(5)?, correction:r.get(6)?, instruction:r.get(7)?, scope_project_id:r.get(8)? })).optional()?;
    row.map(|row| pickup_request(connection, library_id, &row))
        .transpose()
}

fn require_automatic_confirmation(
    connection: &Connection,
    id: &str,
    proposal: &StoredProposal,
    supplied: Option<&ProjectWorkspaceInboxDispatchAction>,
) -> Result<(), StoreError> {
    if !start::automatic_consent(connection, id)? {
        return Err(invalid(
            "Nodex may only act within the Member's Inbox consent",
        ));
    }
    require_basis(connection, &proposal.page_ids, &proposal.basis)?;
    let mut expected = proposal.action.clone();
    let chat = match &mut expected {
        ProjectWorkspaceInboxDispatchAction::NewChat {
            additions, skills, ..
        }
        | ProjectWorkspaceInboxDispatchAction::SendToChat {
            additions, skills, ..
        }
        | ProjectWorkspaceInboxDispatchAction::ForkChat {
            additions, skills, ..
        } => {
            additions.clear();
            skills.clear();
            true
        }
        _ => false,
    };
    if chat && supplied != Some(&expected) {
        return Err(invalid(
            "Automatic dispatch must preserve the request and omit additions and optional skills",
        ));
    }
    if supplied.is_some_and(|action| action != &expected) {
        return Err(invalid(
            "Automatic dispatch must preserve the advised action",
        ));
    }
    Ok(())
}

/// Preparation records durable failures; reads skip the same bad requests, including a
/// failure that appears after preparation, so it can never hide later eligible work.
fn unreadable_requests(
    connection: &Connection,
    library_id: &str,
) -> Result<Vec<(String, String)>, StoreError> {
    let mut failures = Vec::new();
    for row in pending_requests(connection, library_id)? {
        match pickup_request(connection, library_id, &row) {
            Ok(_) => {}
            Err(error) if error.retryable => return Err(error),
            Err(error) => failures.push((
                row.id,
                format!("Cannot read this suggestion request: {}", error.message),
            )),
        }
    }
    Ok(failures)
}

pub(in crate::workspace) fn read_requests(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    limit: u32,
) -> Result<Vec<ProjectWorkspaceInboxSuggestionRequest>, StoreError> {
    require_host(context)?;
    let mut output = Vec::new();
    let mut encoded_bytes = 0;
    for row in pending_requests(connection, library_id)? {
        if super::super::execution_holds::routing_held(connection, &row.id)? {
            continue;
        }
        let request = match pickup_request(connection, library_id, &row) {
            Ok(request) => request,
            Err(error) if error.retryable => return Err(error),
            Err(_) => continue,
        };
        let bytes = encode(&request)?.len();
        if !output.is_empty() && encoded_bytes + bytes > 12 * 1024 * 1024 {
            break;
        }
        encoded_bytes += bytes;
        output.push(request);
        if output.len() >= limit.clamp(1, 16) as usize {
            break;
        }
    }
    Ok(output)
}

// Workspace owns suggestion eligibility, including changes made through Library and
// Document. A group is current only while every member is available and still owns
// the same advice/request. Preparation retires stale groups atomically; reads and
// settlement use the same request fence without making Library write Inbox state.
const STALE_ADVICE: &str = "
    SELECT DISTINCT proposal.proposal_id
    FROM inbox_proposals proposal
    LEFT JOIN json_each(proposal.basis_json) basis
    LEFT JOIN inbox_proposal_pages member
      ON member.proposal_id=proposal.proposal_id
      AND member.page_id=json_extract(basis.value,'$.page_id')
    LEFT JOIN inbox_entries entry ON entry.page_id=member.page_id
    LEFT JOIN pages page ON page.block_id=member.page_id
    LEFT JOIN documents document ON document.id=page.document_id
    LEFT JOIN blocks block ON block.id=member.page_id
    WHERE proposal.library_id=?1 AND proposal.state='open' AND (
        entry.library_id IS NOT proposal.library_id
        OR NOT EXISTS(SELECT 1 FROM inbox_intake intake WHERE intake.page_id=entry.page_id AND intake.triage)
        OR entry.current_proposal_id IS NOT proposal.proposal_id
        OR block.lifecycle IS NOT 'active'
        OR document.id IS NULL
    )";
const STALE_REQUESTS: &str = "
    SELECT DISTINCT request.request_id
    FROM inbox_suggestion_requests request
    LEFT JOIN json_each(request.basis_json) basis
    LEFT JOIN inbox_suggestion_request_pages member
      ON member.request_id=request.request_id
      AND member.page_id=json_extract(basis.value,'$.page_id')
    LEFT JOIN inbox_entries entry ON entry.page_id=member.page_id
    LEFT JOIN pages page ON page.block_id=member.page_id
    LEFT JOIN documents document ON document.id=page.document_id
    LEFT JOIN blocks block ON block.id=member.page_id
    WHERE request.library_id=?1 AND request.state IN ('pending','failed')
      AND (request.mode<>'tidy' OR basis.value IS NOT NULL) AND (
        entry.library_id IS NOT request.library_id
        OR NOT EXISTS(SELECT 1 FROM inbox_intake intake WHERE intake.page_id=entry.page_id AND intake.triage)
        OR entry.suggestion_request_id IS NOT request.request_id
        OR (request.mode='tidy' AND NOT EXISTS(SELECT 1 FROM inbox_member_rows row
            WHERE row.page_id=entry.page_id AND row.row_kind='intake' AND row.in_inbox=1
              AND row.member_id=request.member_id AND row.project_id IS request.scope_project_id))
        OR block.lifecycle IS NOT 'active'
        OR document.id IS NULL
    )";
fn needs_preparation(
    connection: &Connection,
    library_id: &str,
    automatic: bool,
) -> Result<bool, StoreError> {
    // Follow-ups gather on their own schedule instead of asking for advice as they arrive.
    let waiting: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM inbox_entries entry WHERE entry.library_id=?1
           AND entry.suggestion_state='waiting' AND entry.source_kind NOT IN ('automation','nodex')
           AND NOT EXISTS(SELECT 1 FROM inbox_intake intake WHERE intake.page_id=entry.page_id AND intake.follow_up))",
        [library_id],
        |r| r.get(0),
    )?;
    if waiting
        || (automatic && batches::needs_gathering(connection, library_id)?)
        || (automatic && batches::needs_start(connection, library_id)?)
    {
        return Ok(true);
    }
    for sql in [STALE_ADVICE, STALE_REQUESTS] {
        if connection
            .query_row(sql, [library_id], |_| Ok(()))
            .optional()?
            .is_some()
        {
            return Ok(true);
        }
    }
    Ok(!unreadable_requests(connection, library_id)?.is_empty())
}
fn reconcile_advice(
    connection: &Connection,
    library_id: &str,
    now: &str,
) -> Result<(), StoreError> {
    connection.execute("UPDATE inbox_entries SET suggestion_state='none',suggestion_error=NULL,revision=revision+1,updated_at=?2 WHERE library_id=?1 AND suggestion_state='waiting' AND (NOT EXISTS(SELECT 1 FROM inbox_intake intake WHERE intake.page_id=inbox_entries.page_id AND intake.triage))",params![library_id,now])?;
    let proposals = connection
        .prepare(STALE_ADVICE)?
        .query_map([library_id], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in proposals {
        invalidate(connection, &proposal_page_ids(connection, &id)?, now)?;
        if connection.query_row(
            "SELECT origin='automation' FROM inbox_proposals WHERE proposal_id=?1",
            [&id],
            |r| r.get::<_, bool>(0),
        )? {
            continue;
        }
        // Page collection can already have removed every member through foreign keys.
        connection.execute(
            "UPDATE inbox_proposals SET state='superseded',revision=revision+1,updated_at=?2 \
             WHERE proposal_id=?1 AND state='open'",
            params![id, now],
        )?;
    }
    let requests = connection
        .prepare(STALE_REQUESTS)?
        .query_map([library_id], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in requests {
        let grouping: bool = connection.query_row(
            "SELECT mode='batch' FROM inbox_suggestion_requests WHERE request_id=?1",
            [&id],
            |row| row.get(0),
        )?;
        if grouping {
            // One follow-up decided meanwhile leaves the others to the next run.
            supersede_request(connection, &id, now)?;
            clear_superseded_pointers(connection, now)?;
            continue;
        }
        invalidate(connection, &request_pages(connection, &id)?, now)?;
        supersede_request(connection, &id, now)?;
    }
    for (id, reason) in unreadable_requests(connection, library_id)? {
        fail_request(connection, &id, &reason, now)?;
    }
    Ok(())
}

fn require_epoch(actual: &str, expected: &str) -> Result<(), StoreError> {
    if actual != expected {
        return Err(StoreError::new(
            StoreErrorCode::StaleStoreEpoch,
            "The Store changed; review this decision again",
            true,
        ));
    }
    Ok(())
}

/// Recover the prior Turn for a refused reply only while that reply still owns the scope.
fn restore_refused_reply(
    connection: &Connection,
    proposal: Option<&str>,
) -> Result<Vec<String>, StoreError> {
    let mut statement = connection.prepare(
        "UPDATE page_active_chats AS active SET borrowed_scope_id=reply.previous_scope_id,
          borrowed_scope_kind=reply.previous_scope_kind,
          revision=active.revision+1
         FROM page_turn_replies reply JOIN inbox_proposals proposal USING(proposal_id)
         JOIN inbox_handoffs handoff USING(proposal_id)
         WHERE (?1 IS NULL OR reply.proposal_id=?1) AND proposal.state='failed'
           AND reply.page_id=active.page_id AND active.session_id=proposal.dispatch_session_id
           AND active.borrowed_scope_kind='delivery' AND active.borrowed_scope_id=handoff.message_id
           AND reply.previous_scope_id IS NOT NULL
           AND NOT EXISTS(SELECT 1 FROM session_scoped_observations observed
             WHERE observed.session_id=active.session_id AND observed.scope_kind='delivery' AND observed.scope_id=handoff.message_id)
         RETURNING page_id",
    )?;
    Ok(statement
        .query_map([proposal], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

/// A replaced Store cannot authorize another delivery with old confirmation evidence.
pub(crate) fn discard_replaced_dispatches(connection: &Connection) -> Result<(), StoreError> {
    connection.execute("UPDATE inbox_proposals SET state='failed',failure_kind='rejected',failure_message='The Store was restored; review this decision again',revision=revision+1 WHERE state='dispatching'",[])?;
    restore_refused_reply(connection, None)?;
    connection.execute("DELETE FROM inbox_handoffs WHERE proposal_id IN (SELECT proposal_id FROM inbox_proposals WHERE state='failed' AND failure_kind='rejected')",[])?;
    connection.execute("DELETE FROM inbox_decision_undo", [])?;
    Ok(())
}

fn action_skills(
    action: &ProjectWorkspaceInboxDispatchAction,
) -> &[nodex_core_contracts::inbox::InboxSuggestedSkill] {
    match action {
        ProjectWorkspaceInboxDispatchAction::NewChat { skills, .. }
        | ProjectWorkspaceInboxDispatchAction::SendToChat { skills, .. }
        | ProjectWorkspaceInboxDispatchAction::ForkChat { skills, .. } => skills,
        _ => &[],
    }
}
