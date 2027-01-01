//! The sender's per-message permission to start work.
use super::*;
use crate::infrastructure::durable_mutation::DurableMutationScope;
use crate::workspace::inbox_content::{MessageContentLimit, read_message_content};
use nodex_core_contracts::inbox::ProjectWorkspaceInboxSuggestionMode;
use std::path::Path;

#[allow(clippy::too_many_arguments)]
pub(super) fn admit(
    connection: &Connection,
    library_id: &str,
    context: &BoundModuleContext,
    scope: &DurableMutationScope<'_>,
    operation_id: &str,
    request_hash: &str,
    page_id: &str,
    message: &MessagePage,
    project_id: Option<&str>,
    request: &ProjectWorkspaceInboxStartRequest,
    assets_root: &Path,
    now: &str,
) -> Result<Option<WorkspaceMutationEffects>, StoreError> {
    use ProjectWorkspaceInboxStartRequest::*;
    let (selection, preparation_error) = match request {
        Routed {
            suggestions_off: false,
            preparation_error: None,
            ..
        } => {
            // An explicit start request gets its own routing request, even when Main
            // would discard the ordinary automatic-suggestion queue.
            let content = read_message_content(connection, page_id, MessageContentLimit::Message)?;
            connection.execute(
                "INSERT INTO inbox_start_requests(page_id, consent_basis) VALUES (?1, ?2)",
                params![page_id, content.fingerprint()],
            )?;
            if let Err(error) = content.require_suggestion_budget() {
                connection.execute(
                    "UPDATE inbox_entries SET suggestion_state='failed',suggestion_error=?2 WHERE page_id=?1",
                    params![page_id, failure_text(&error.message)],
                )?;
                return Ok(None);
            }
            let request_id = capture_identity()?;
            reliable::create_request(
                connection,
                library_id,
                &request_id,
                ProjectWorkspaceInboxSuggestionMode::Auto,
                &[page_id.to_owned()],
                None,
                None,
                None,
                now,
            )?;
            return Ok(None);
        }
        NewChat {
            execution_selection,
            preparation_error,
        }
        | Routed {
            execution_selection,
            preparation_error,
            ..
        } => (execution_selection, preparation_error),
    };
    let Some(selection) = selection else {
        let reason = preparation_error
            .as_deref()
            .unwrap_or("The Inbox could not resolve the Agent for this chat.");
        connection.execute(
            "INSERT INTO inbox_start_requests(page_id, preparation_error) VALUES (?1, ?2)",
            params![page_id, failure_text(reason)],
        )?;
        // This explicit start already had an outcome. Do not queue ordinary automatic advice.
        connection.execute(
            "UPDATE inbox_entries SET suggestion_state='none' WHERE page_id=?1",
            [page_id],
        )?;
        return Ok(None);
    };

    let blocks = nodex_markdown::read(&message.body_markdown, ReadOptions::EXACT)
        .map_err(|_| corrupt("Captured Inbox message is unreadable"))?;
    let body: Vec<_> = blocks
        .into_iter()
        .filter(|block| !contains_image(block))
        .collect();
    // Images, including an image-only capture, are frozen by the shared dispatch composer.
    let prompt = serialize_markdown(&body);
    let prompt = if prompt.trim().is_empty() {
        "See the attached Inbox message.".to_owned()
    } else {
        prompt
    };
    let action = ProjectWorkspaceInboxDispatchAction::NewChat {
        project_id: project_id.map(str::to_owned),
        prompt,
        additions: Vec::new(),
        skills: Vec::new(),
        agent: None,
    };
    let pages = [page_id.to_owned()];
    let proposal_id = capture_identity()?;
    let session_id = capture_identity()?;
    let (decision, _) = reliable::decide_direct(
        connection,
        library_id,
        context,
        scope,
        operation_id,
        request_hash,
        &proposal_id,
        &pages,
        &current_basis(connection, &pages)?,
        &action,
        Some(&session_id),
        Some(selection),
        assets_root,
        now,
        None,
    )?;
    connection.execute(
        "INSERT INTO inbox_start_requests(page_id, proposal_id) VALUES (?1, ?2)",
        params![page_id, proposal_id],
    )?;
    Ok(Some(decision))
}

// These IDs can appear inside downstream operation identities, which read the UUID's issue time.
fn capture_identity() -> Result<String, StoreError> {
    crate::domain::identity::random_uuid_v7()
        .map_err(|_| internal("Capture identity is unavailable"))
}

pub(crate) fn withdraw(connection: &Connection, page_id: &str) -> Result<(), StoreError> {
    connection.execute(
        "UPDATE inbox_start_requests SET consent_basis=NULL,preparation_error=NULL
         WHERE page_id=?1 AND (consent_basis IS NOT NULL OR preparation_error IS NOT NULL)",
        [page_id],
    )?;
    Ok(())
}

pub(super) fn record_routed_dispatch(
    connection: &Connection,
    pages: &[String],
    proposal_id: &str,
) -> Result<(), StoreError> {
    for page in pages {
        connection.execute(
            "UPDATE inbox_start_requests SET consent_basis=NULL,proposal_id=?2 WHERE page_id=?1
             AND consent_basis = (
                 SELECT json_extract(basis.value,'$.content_hash')
                 FROM inbox_proposals proposal, json_each(proposal.basis_json) basis
                 WHERE proposal.proposal_id=?2 AND json_extract(basis.value,'$.page_id')=?1
             )",
            params![page, proposal_id],
        )?;
    }
    Ok(())
}

pub(super) fn clear_preparation_failure(
    connection: &Connection,
    page_id: &str,
) -> Result<(), StoreError> {
    connection.execute(
        "UPDATE inbox_start_requests SET preparation_error=NULL WHERE page_id=?1 AND preparation_error IS NOT NULL",
        [page_id],
    )?;
    Ok(())
}

/// The deciding Member is frozen at settlement, and remains available for exact receipt replay.
pub(crate) fn automatic_member(
    connection: &Connection,
    proposal_id: &str,
) -> Result<Option<String>, StoreError> {
    Ok(connection
        .query_row(
            "SELECT auto_confirm_member_id FROM inbox_proposals WHERE proposal_id=?1",
            [proposal_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten())
}

const AUTOMATIC_CONSENT: &str = "
    proposal.origin='agent' AND proposal.state='open'
    AND EXISTS (SELECT 1 FROM inbox_proposal_pages WHERE proposal_id=proposal.proposal_id)
    AND NOT EXISTS (
        SELECT 1 FROM inbox_proposal_pages link JOIN inbox_entries entry USING(page_id)
        WHERE link.proposal_id=proposal.proposal_id AND (
            entry.require_confirmation=1
            OR entry.current_proposal_id IS NOT proposal.proposal_id
            OR NOT EXISTS(
                SELECT 1 FROM inbox_member_rows row JOIN page_turn_episodes episode ON episode.page_id=row.page_id
                WHERE row.page_id=entry.page_id AND row.member_id=candidate.id
                  AND row.row_kind='intake' AND row.in_inbox=1 AND json_extract(episode.signature,'$[1]')='triage')
            OR EXISTS(
                SELECT 1 FROM inbox_deferrals deferral JOIN page_turn_episodes episode USING(page_id)
                WHERE deferral.page_id=entry.page_id AND deferral.member_id=candidate.id
                  AND deferral.episode=episode.episode AND COALESCE(deferral.until_at>:now,1))
        )
    )
    AND (
        (json_extract(proposal.action_json,'$.type') IN ('new_chat','send_to_chat') AND NOT EXISTS (
            SELECT 1 FROM inbox_proposal_pages link JOIN inbox_entries entry USING(page_id)
            LEFT JOIN inbox_start_requests request USING(page_id)
            WHERE link.proposal_id=proposal.proposal_id AND (
              json_extract(entry.actor_json,'$.type') IS NOT 'member'
              OR entry.author_member_id IS NOT candidate.id
              OR EXISTS(SELECT 1 FROM chat_message_handback_pages returned WHERE returned.page_id=entry.page_id)
              OR NOT (EXISTS (
                 SELECT 1 FROM json_each(proposal.basis_json) basis
                 WHERE json_extract(basis.value,'$.page_id')=entry.page_id
                   AND json_extract(basis.value,'$.content_hash')=request.consent_basis
              ) OR (:standing AND proposal.explicit_request=1 AND EXISTS(
                 SELECT 1 FROM json_each(preference.auto_handle) WHERE value='start_my_requests')))
            )
        ))
        OR (:standing AND json_extract(proposal.action_json,'$.type') IN ('send_to_chat','fork_chat')
            AND EXISTS(SELECT 1 FROM json_each(preference.auto_handle) WHERE value='return_follow_ups')
            AND NOT EXISTS (
                SELECT 1 FROM inbox_proposal_pages link JOIN inbox_entries entry USING(page_id)
                WHERE link.proposal_id=proposal.proposal_id AND (
                  entry.source_kind IS NOT 'agent' OR entry.source_session_id IS NULL
                  OR entry.source_session_id IS NOT json_extract(proposal.action_json,'$.session_id')
                  OR EXISTS(SELECT 1 FROM chat_message_handback_pages returned WHERE returned.page_id=entry.page_id)
                )
            ))
        OR (:standing AND proposal.batch_id IS NOT NULL
            AND json_extract(proposal.action_json,'$.type') IN ('new_chat','send_to_chat')
            AND EXISTS(SELECT 1 FROM json_each(preference.auto_handle) WHERE value='start_batches')
            AND NOT EXISTS (
                SELECT 1 FROM inbox_proposal_pages link JOIN inbox_entries entry USING(page_id)
                JOIN inbox_intake intake ON intake.page_id=entry.page_id
                WHERE link.proposal_id=proposal.proposal_id
                  AND (entry.batch_id IS NOT proposal.batch_id OR NOT intake.follow_up)
            ))
        OR (:standing AND json_extract(proposal.action_json,'$.type') IN ('keep','save_to_notes','move_to_project','mark_done')
            AND EXISTS(SELECT 1 FROM json_each(preference.auto_handle) WHERE value='file_messages'))
    )";

/// The tidy belongs to its requesting Member. Other advice follows the intake's current Member,
/// using the original author first when an unowned intake is shared among the Members.
pub(super) fn enable_automatic_confirmation(
    connection: &Connection,
    proposal_id: &str,
    tidy_member: Option<&str>,
    standing: bool,
) -> Result<(), StoreError> {
    let member = connection.query_row(
        &format!("SELECT candidate.id FROM inbox_proposals proposal
           JOIN members candidate ON candidate.library_id=proposal.library_id AND candidate.lifecycle='active'
           LEFT JOIN member_inbox_preferences preference ON preference.member_id=candidate.id
           WHERE proposal.proposal_id=:id AND (:tidy IS NULL OR candidate.id=:tidy) AND {AUTOMATIC_CONSENT}
           ORDER BY EXISTS(SELECT 1 FROM inbox_proposal_pages link JOIN inbox_entries entry USING(page_id)
                    WHERE link.proposal_id=proposal.proposal_id AND entry.author_member_id=candidate.id) DESC,
                    candidate.id LIMIT 1"),
        rusqlite::named_params!{":id":proposal_id,":tidy":tidy_member,":standing":standing,":now":snooze::now(connection)?},
        |row| row.get::<_,String>(0),
    ).optional()?;
    if let Some(member) = member {
        connection.execute(
            "UPDATE inbox_proposals SET auto_confirm_pending=1,auto_confirm_member_id=?2 WHERE proposal_id=?1",
            params![proposal_id,member],
        )?;
    }
    Ok(())
}

const BOUND_CANDIDATE: &str = "
    FROM inbox_proposals proposal
    JOIN members candidate ON candidate.id=proposal.auto_confirm_member_id
      AND candidate.library_id=proposal.library_id AND candidate.lifecycle='active'
    LEFT JOIN member_inbox_preferences preference ON preference.member_id=candidate.id
    WHERE proposal.auto_confirm_pending=1
";

pub(super) fn automatic_consent(
    connection: &Connection,
    proposal_id: &str,
) -> Result<bool, StoreError> {
    Ok(connection.query_row(
        &format!("SELECT EXISTS(SELECT 1 {BOUND_CANDIDATE} AND proposal_id=:id AND {AUTOMATIC_CONSENT})"),
        rusqlite::named_params! {":id": proposal_id, ":standing": true, ":now": snooze::now(connection)?},
        |row| row.get(0),
    )?)
}

pub(in crate::workspace) fn automatic_dispatch_ids(
    connection: &Connection,
    library: &str,
    limit: u32,
) -> Result<Vec<String>, StoreError> {
    Ok(connection.prepare(&format!(
        "SELECT proposal_id {BOUND_CANDIDATE} AND proposal.library_id=:library
         AND {AUTOMATIC_CONSENT} ORDER BY proposal.created_at,proposal_id LIMIT :limit"
    ))?.query_map(
        rusqlite::named_params! {
            ":library": library, ":limit": i64::from(limit.clamp(1, 100)), ":standing": true, ":now": snooze::now(connection)?,
        },
        |row| row.get(0),
    )?.collect::<rusqlite::Result<_>>()?)
}
