//! Follow-ups wait beside the Inbox, in batches that one change can finish together.
//!
//! A batch is a Member's arrangement of ordinary messages, never a container: each member keeps its
//! own Page, Status and advice, and leaves by being decided. Whether a message is a follow-up at all
//! comes from its verified source (`inbox_intake.follow_up`); only the Member's move into the Inbox
//! is stored. Nodex fills batches and adds to them. It never moves what a person placed.
use super::*;
use crate::workspace::inbox_content::{
    MAX_SUGGESTION_IMAGES, MessageContentLimit, read_message_content,
};
use crate::workspace::inbox_read::{DEFERRAL_JOIN, deferred_sql};
use nodex_core_contracts::inbox::{
    InboxBatchDraft, InboxContextBatch, InboxFollowUpDestination, InboxSettledBatch,
    ProjectWorkspaceInboxSuggestionMode,
};

/// One dispatch delivers a whole batch.
const MAX_BATCH_PAGES: usize = MAX_PROPOSAL_PAGES;
const MAX_BATCH_NAME_CHARS: usize = 80;
/// Grouping one message at a time finds nothing to group, so a run waits for a few of them, but
/// never leaves one unread for more than a day.
const GATHER_COUNT: i64 = 5;
const GATHER_AGE: &str = "-1 day";
const MAX_CONTEXT_BATCHES: i64 = 20;
const MAX_CONTEXT_TITLE_CHARS: usize = 120;

pub(super) const START_NOTE: &str = "These are separate follow-ups that belong to one batch, left by Agents while they did other work. Check first that each problem still exists. Then handle every message, and call report_work for each Page on its own, including the ones that turn out to be fixed already.";

/// The Member's follow-ups that wait now, without the ones set aside.
fn waiting_sql(clock: &str) -> String {
    format!(
        "FROM inbox_member_rows rows {DEFERRAL_JOIN}
         JOIN inbox_entries entry ON entry.page_id=rows.page_id
         WHERE rows.row_kind='intake' AND rows.in_inbox=1 AND rows.place='follow_ups' AND NOT {}",
        deferred_sql(clock)
    )
}

/// The follow-ups a start would deliver, oldest first.
pub(in crate::workspace) fn members(
    connection: &Connection,
    member: &str,
    batch: &str,
) -> Result<Vec<String>, StoreError> {
    Ok(connection
        .prepare(&format!(
            "SELECT rows.page_id {} AND rows.member_id=?2 AND entry.batch_id=?3
             ORDER BY entry.seq LIMIT {MAX_BATCH_PAGES}",
            waiting_sql("?1")
        ))?
        .query_map(params![snooze::now(connection)?, member, batch], |row| {
            row.get(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

/// The Project every message of the batch came to, when they share one.
pub(in crate::workspace) fn shared_project(
    connection: &Connection,
    batch: &str,
) -> Result<Option<String>, StoreError> {
    Ok(connection.query_row(
        "SELECT CASE WHEN count(*)=count(rows.project_id) AND count(DISTINCT rows.project_id)=1
           THEN max(rows.project_id) END
         FROM inbox_entries entry JOIN inbox_rows rows ON rows.page_id=entry.page_id AND rows.row_kind='intake'
         WHERE entry.batch_id=?1 AND rows.place='follow_ups'",
        [batch],
        |row| row.get(0),
    )?)
}

/// The batch every one of these messages waits in, with its name.
pub(super) fn shared(
    connection: &Connection,
    pages: &[String],
) -> Result<Option<(String, String)>, StoreError> {
    let encoded = page_json(pages)?;
    Ok(connection
        .query_row(
            "SELECT batch.batch_id,batch.name FROM inbox_batches batch
             JOIN inbox_entries entry ON entry.batch_id=batch.batch_id
             WHERE entry.page_id IN (SELECT value FROM json_each(?1))
             GROUP BY batch.batch_id HAVING count(*)=?2",
            params![encoded, pages.len() as i64],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?)
}

fn page_json(pages: &[String]) -> Result<String, StoreError> {
    serde_json::to_string(pages).map_err(|_| internal("Inbox Page IDs cannot be encoded"))
}

fn batch_name(name: &str) -> Result<String, StoreError> {
    bounded_text("name", name, MAX_BATCH_NAME_CHARS)
}

fn require_batch(
    connection: &Connection,
    library: &str,
    member: &str,
    batch: &str,
) -> Result<(), StoreError> {
    validate_id("batch_id", batch)?;
    let owned = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM inbox_batches WHERE batch_id=?1 AND library_id=?2 AND member_id=?3)",
        params![batch, library, member],
        |row| row.get::<_, bool>(0),
    )?;
    if !owned {
        return Err(not_found("This batch is no longer available"));
    }
    Ok(())
}

/// How many more follow-ups fit, counting the ones set aside: they come back to it.
fn room(connection: &Connection, batch: &str) -> Result<usize, StoreError> {
    let held: i64 = connection.query_row(
        "SELECT count(*) FROM inbox_entries entry JOIN inbox_intake intake ON intake.page_id=entry.page_id
         WHERE entry.batch_id=?1 AND intake.follow_up",
        [batch],
        |row| row.get(0),
    )?;
    Ok(MAX_BATCH_PAGES.saturating_sub(held as usize))
}

struct NewBatch<'a> {
    batch: &'a str,
    origin: &'a str,
    draft: &'a InboxBatchDraft,
    produced_by: Option<&'a str>,
}

fn insert_batch(
    connection: &Connection,
    library: &str,
    member: &str,
    new: &NewBatch<'_>,
    now: &str,
) -> Result<(), StoreError> {
    let NewBatch {
        batch,
        origin,
        draft,
        produced_by,
    } = *new;
    validate_id("batch_id", batch)?;
    let action = draft
        .action
        .as_ref()
        .map(|action| {
            if !matches!(
                action,
                ProjectWorkspaceInboxDispatchAction::NewChat { .. }
                    | ProjectWorkspaceInboxDispatchAction::SendToChat { .. }
            ) {
                return Err(invalid("A batch starts a chat or continues one"));
            }
            // A batch may gather several Projects' follow-ups, so none of them limits its chat.
            action_json(&normalize_action(
                connection,
                library,
                None,
                action,
                InboxChatScope::Any,
            )?)
        })
        .transpose()?;
    let rationale = draft
        .rationale
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(|text| bounded_text("rationale", text, MAX_RATIONALE_CHARS))
        .transpose()?;
    connection.execute(
        "INSERT INTO inbox_batches(batch_id,library_id,member_id,name,origin,action_json,rationale,produced_by,created_at,updated_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?9)",
        params![
            batch,
            library,
            member,
            batch_name(&draft.name)?,
            origin,
            action,
            rationale,
            produced_by
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|value| truncate_chars(value, MAX_PRODUCED_BY_CHARS)),
            now
        ],
    )?;
    Ok(())
}

/// A batch exists while a message names it, so an Undo finds the arrangement it left.
fn drop_empty(connection: &Connection, library: &str, member: &str) -> Result<(), StoreError> {
    connection.execute(
        "DELETE FROM inbox_batches AS batch WHERE library_id=?1 AND member_id=?2
         AND NOT EXISTS(SELECT 1 FROM inbox_entries WHERE batch_id=batch.batch_id)",
        params![library, member],
    )?;
    Ok(())
}

fn withdraw_proposals(
    connection: &Connection,
    proposals: &[String],
    now: &str,
) -> Result<(), StoreError> {
    let encoded = page_json(proposals)?;
    connection.execute(
        "UPDATE inbox_entries SET current_proposal_id=NULL,revision=revision+1,updated_at=?2
         WHERE current_proposal_id IN (SELECT value FROM json_each(?1))",
        params![encoded, now],
    )?;
    connection.execute(
        "UPDATE inbox_proposals SET state='superseded',updated_at=?2
         WHERE state='open' AND proposal_id IN (SELECT value FROM json_each(?1))",
        params![encoded, now],
    )?;
    Ok(())
}

/// A batch that gained a message offers its start again, so the newcomer is part of it.
fn withdraw_offer(connection: &Connection, batch: &str, now: &str) -> Result<(), StoreError> {
    let offers = connection
        .prepare("SELECT proposal_id FROM inbox_proposals WHERE batch_id=?1 AND state='open'")?
        .query_map([batch], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    withdraw_proposals(connection, &offers, now)
}

/// A batch's start, and advice that also speaks for messages that stay, ends when a message leaves
/// for the Inbox. Advice for the leaving messages alone goes with them.
fn withdraw_shared_advice(
    connection: &Connection,
    leaving: &[String],
    now: &str,
) -> Result<(), StoreError> {
    let shared = connection
        .prepare(
            "SELECT DISTINCT proposal.proposal_id FROM inbox_proposals proposal
             JOIN inbox_proposal_pages member USING(proposal_id)
             WHERE proposal.state='open' AND member.page_id IN (SELECT value FROM json_each(?1))
               AND (proposal.batch_id IS NOT NULL OR EXISTS(
                 SELECT 1 FROM inbox_proposal_pages other WHERE other.proposal_id=proposal.proposal_id
                   AND other.page_id NOT IN (SELECT value FROM json_each(?1))))",
        )?
        .query_map([page_json(leaving)?], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    withdraw_proposals(connection, &shared, now)
}

/// Advice for one message no longer speaks for it once a person places it. Other members of the
/// same advice lose it with the group, as when any member is decided.
fn withdraw_advice(connection: &Connection, pages: &[String], now: &str) -> Result<(), StoreError> {
    reliable::supersede_requests(connection, pages, now)?;
    let encoded = page_json(pages)?;
    connection.execute(
        "UPDATE inbox_entries SET current_proposal_id=NULL,suggestion_state='none',suggestion_error=NULL,
           revision=revision+1,updated_at=?2
         WHERE page_id IN (SELECT value FROM json_each(?1)) OR current_proposal_id IN (
           SELECT proposal_id FROM inbox_proposals JOIN inbox_proposal_pages USING(proposal_id)
           WHERE state='open' AND page_id IN (SELECT value FROM json_each(?1)))",
        params![encoded, now],
    )?;
    supersede_open_proposals(connection, pages, "superseded", now)
}

/// The person decides these one by one from now on, beside their own messages.
pub(super) fn enter_inbox(
    connection: &Connection,
    pages: &[String],
    now: &str,
) -> Result<(), StoreError> {
    let moving = connection
        .prepare("SELECT page_id FROM inbox_intake WHERE follow_up AND page_id IN (SELECT value FROM json_each(?1))")?
        .query_map([page_json(pages)?], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if moving.is_empty() {
        return Ok(());
    }
    reliable::supersede_requests(connection, &moving, now)?;
    withdraw_shared_advice(connection, &moving, now)?;
    connection.execute(
        "UPDATE inbox_entries SET moved_to_inbox=1,revision=revision+1,updated_at=?2
         WHERE page_id IN (SELECT value FROM json_each(?1))",
        params![page_json(&moving)?, now],
    )?;
    Ok(())
}

fn require_follow_ups(connection: &Connection, pages: &[String]) -> Result<(), StoreError> {
    let waiting: i64 = connection.query_row(
        "SELECT count(*) FROM inbox_intake WHERE follow_up AND page_id IN (SELECT value FROM json_each(?1))",
        [page_json(pages)?],
        |row| row.get(0),
    )?;
    if waiting != pages.len() as i64 {
        return Err(invalid(
            "Only messages an Agent or the command line left on their own wait in Follow-ups",
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub(in crate::workspace) fn arrange(
    connection: &Connection,
    library: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    page_ids: &[String],
    destination: &InboxFollowUpDestination,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    let pages = unique_page_ids(page_ids, MAX_BULK_PAGES)?;
    require_live_entries(connection, library, &pages)?;
    let now = sqlite_now(connection)?;
    run_mutation(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        &now,
        |_| {
            require_decision_authority(context)?;
            require_member_waiting(connection, library, context, &pages)?;
            if has_in_flight_dispatch(connection, &pages)? {
                return Err(conflict("Wait for the current dispatch to finish"));
            }
            let member = crate::infrastructure::actors::requesting_member(connection, context)?;
            let encoded = page_json(&pages)?;
            let place = |batch: Option<&str>| -> Result<(), StoreError> {
                require_follow_ups(connection, &pages)?;
                if let Some(batch) = batch {
                    let joining: i64 = connection.query_row(
                        "SELECT count(*) FROM inbox_entries WHERE batch_id IS NOT ?2
                         AND page_id IN (SELECT value FROM json_each(?1))",
                        params![encoded, batch],
                        |row| row.get(0),
                    )?;
                    if joining as usize > room(connection, batch)? {
                        return Err(StoreError::new(
                            StoreErrorCode::ResourceExhausted,
                            format!("A batch holds at most {MAX_BATCH_PAGES} follow-ups"),
                            false,
                        ));
                    }
                }
                withdraw_advice(connection, &pages, &now)?;
                if let Some(batch) = batch {
                    withdraw_offer(connection, batch, &now)?;
                }
                connection.execute(
                    "UPDATE inbox_entries SET batch_id=?2,revision=revision+1,updated_at=?3
                     WHERE page_id IN (SELECT value FROM json_each(?1))",
                    params![encoded, batch, now],
                )?;
                Ok(())
            };
            match destination {
                InboxFollowUpDestination::Inbox => enter_inbox(connection, &pages, &now)?,
                InboxFollowUpDestination::FollowUps => {
                    connection.execute(
                        "UPDATE inbox_entries SET moved_to_inbox=0,important=0,revision=revision+1,updated_at=?2
                         WHERE moved_to_inbox=1 AND page_id IN (SELECT value FROM json_each(?1))",
                        params![encoded, now],
                    )?;
                    require_follow_ups(connection, &pages)?;
                    let rejoined = connection
                        .prepare(
                            "SELECT DISTINCT batch_id FROM inbox_entries WHERE batch_id IS NOT NULL
                             AND page_id IN (SELECT value FROM json_each(?1))",
                        )?
                        .query_map([&encoded], |row| row.get(0))?
                        .collect::<rusqlite::Result<Vec<String>>>()?;
                    for batch in rejoined {
                        withdraw_offer(connection, &batch, &now)?;
                    }
                }
                InboxFollowUpDestination::Batch { batch_id } => {
                    require_batch(connection, library, &member, batch_id)?;
                    place(Some(batch_id))?;
                }
                InboxFollowUpDestination::NewBatch { batch_id, name } => {
                    insert_batch(
                        connection,
                        library,
                        &member,
                        &NewBatch {
                            batch: batch_id,
                            origin: "user",
                            draft: &InboxBatchDraft {
                                name: name.clone(),
                                action: None,
                                rationale: None,
                            },
                            produced_by: None,
                        },
                        &now,
                    )?;
                    place(Some(batch_id))?;
                }
                InboxFollowUpDestination::Ungrouped => place(None)?,
            }
            drop_empty(connection, library, &member)?;
            let mut effects = simple_effects("inbox_arrange_follow_ups", &now);
            effects.page_ids = pages.clone();
            Ok(effects)
        },
    )
}

#[allow(clippy::too_many_arguments)]
pub(in crate::workspace) fn rename(
    connection: &Connection,
    library: &str,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    batch: &str,
    name: &str,
) -> Result<ProjectWorkspaceApplyOutcome, StoreError> {
    let now = sqlite_now(connection)?;
    run_mutation(
        connection,
        context,
        store_epoch,
        operation_id,
        request_hash,
        &now,
        |_| {
            require_decision_authority(context)?;
            let member = crate::infrastructure::actors::requesting_member(connection, context)?;
            require_batch(connection, library, &member, batch)?;
            connection.execute(
                "UPDATE inbox_batches SET name=?2,updated_at=?3 WHERE batch_id=?1",
                params![batch, batch_name(name)?, now],
            )?;
            Ok(simple_effects("inbox_rename_batch", &now))
        },
    )
}

/// The Member whose follow-ups have gathered long enough for one grouping run. A run already on
/// its way takes no newcomers; they wait for the next.
fn due_member(connection: &Connection, library: &str) -> Result<Option<String>, StoreError> {
    Ok(connection
        .query_row(
            &format!(
                "SELECT rows.member_id {} AND rows.library_id=?2 AND entry.batch_id IS NULL
                   AND entry.suggestion_state='waiting'
                   AND NOT EXISTS(SELECT 1 FROM inbox_suggestion_requests request
                     WHERE request.library_id=?2 AND request.mode='batch' AND request.state='pending'
                       AND request.member_id=rows.member_id)
                 GROUP BY rows.member_id
                 HAVING count(*)>=?3 OR min(entry.submitted_at)<=strftime('%Y-%m-%dT%H:%M:%fZ',?1,?4)
                 ORDER BY min(entry.seq) LIMIT 1",
                waiting_sql("?1")
            ),
            params![snooze::now(connection)?, library, GATHER_COUNT, GATHER_AGE],
            |row| row.get(0),
        )
        .optional()?)
}

pub(super) fn needs_gathering(connection: &Connection, library: &str) -> Result<bool, StoreError> {
    Ok(due_member(connection, library)?.is_some())
}

/// Ask Nodex to group what has gathered, beside any advice the same pass asks for, so messages that
/// keep arriving in the Inbox never hold a grouping run back. Earlier singles take part again,
/// because a newcomer can belong with one of them; what a person took out of a batch, or was
/// advised as finished, does not.
pub(super) fn gather(connection: &Connection, library: &str, now: &str) -> Result<(), StoreError> {
    let Some(member) = due_member(connection, library)? else {
        return Ok(());
    };
    let candidates = connection
        .prepare(&format!(
            "SELECT rows.page_id {} AND rows.library_id=?2 AND rows.member_id=?3 AND entry.batch_id IS NULL
               AND entry.suggestion_state IN ('waiting','settled','failed')
               AND NOT EXISTS(SELECT 1 FROM inbox_proposals proposal
                 WHERE proposal.proposal_id=entry.current_proposal_id AND proposal.state='open'
                   AND json_extract(proposal.action_json,'$.type')='mark_done')
             ORDER BY entry.suggestion_state<>'waiting',entry.seq LIMIT {MAX_BATCH_PAGES}",
            waiting_sql("?1")
        ))?
        .query_map(params![snooze::now(connection)?, library, member], |row| {
            row.get::<_, String>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut pages = Vec::new();
    let mut images = 0;
    for page in candidates {
        match read_message_content(connection, &page, MessageContentLimit::Message)
            .and_then(|content| content.require_suggestion_budget().map(|()| content))
        {
            Ok(content) if images + content.images.len() > MAX_SUGGESTION_IMAGES => break,
            Ok(content) => {
                images += content.images.len();
                pages.push(page);
            }
            Err(error) => {
                connection.execute(
                    "UPDATE inbox_entries SET suggestion_state='failed',suggestion_error=?2,
                       revision=revision+1,updated_at=?3 WHERE page_id=?1",
                    params![page, failure_text(&error.message), now],
                )?;
            }
        }
    }
    if pages.is_empty() {
        return Ok(());
    }
    // The Host settles a run under its ID, whose time Core reads as when that work was issued.
    let run = crate::domain::identity::random_uuid_v7()
        .map_err(|_| internal("Grouping run identity unavailable"))?;
    request(connection, library, &member, &run, &pages, now)
}

/// One grouping run for these ungrouped follow-ups, across every Project they came from.
pub(super) fn request(
    connection: &Connection,
    library: &str,
    member: &str,
    request_id: &str,
    pages: &[String],
    now: &str,
) -> Result<(), StoreError> {
    require_follow_ups(connection, pages)?;
    let placed: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM inbox_entries WHERE batch_id IS NOT NULL
           AND page_id IN (SELECT value FROM json_each(?1)))",
        [page_json(pages)?],
        |row| row.get(0),
    )?;
    if placed {
        return Err(conflict("A follow-up already in a batch stays there"));
    }
    reliable::create_request(
        connection,
        library,
        request_id,
        ProjectWorkspaceInboxSuggestionMode::Batch,
        pages,
        None,
        None,
        None,
        now,
    )?;
    connection.execute(
        "UPDATE inbox_suggestion_requests SET member_id=?2 WHERE request_id=?1",
        params![request_id, member],
    )?;
    Ok(())
}

/// The batches a grouping run may add to, newest first.
pub(super) fn context(
    connection: &Connection,
    library: &str,
    member: &str,
) -> Result<Vec<InboxContextBatch>, StoreError> {
    let batches = connection
        .prepare(
            "SELECT batch_id,name,rationale FROM inbox_batches batch WHERE library_id=?1 AND member_id=?2
             AND EXISTS(SELECT 1 FROM inbox_entries entry JOIN inbox_intake intake ON intake.page_id=entry.page_id
               WHERE entry.batch_id=batch.batch_id AND intake.follow_up)
             ORDER BY created_at DESC,batch_id LIMIT ?3",
        )?
        .query_map(params![library, member, MAX_CONTEXT_BATCHES], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut output = Vec::new();
    for (batch_id, name, rationale) in batches {
        let room = room(connection, &batch_id)?;
        let titles = connection
            .prepare(
                "SELECT COALESCE(body.title,'') FROM inbox_entries entry
                 JOIN inbox_intake intake ON intake.page_id=entry.page_id AND intake.follow_up
                 JOIN pages page ON page.block_id=entry.page_id
                 LEFT JOIN document_materializations body ON body.document_id=page.document_id
                 WHERE entry.batch_id=?1 ORDER BY entry.seq",
            )?
            .query_map([&batch_id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if room == 0 {
            continue;
        }
        output.push(InboxContextBatch {
            room: room as u32,
            titles: titles
                .iter()
                .map(|title| truncate_chars(title, MAX_CONTEXT_TITLE_CHARS))
                .collect(),
            batch_id,
            name,
            rationale,
        });
    }
    Ok(output)
}

/// Record the groups one run found. The messages it left alone settle as ordinary advice.
pub(super) fn settle(
    connection: &Connection,
    library: &str,
    member: &str,
    batches: &[InboxSettledBatch],
    produced_by: Option<&str>,
    now: &str,
) -> Result<(), StoreError> {
    for batch in batches {
        let pages = unique_page_ids(&batch.page_ids, MAX_BATCH_PAGES)?;
        match &batch.create {
            Some(draft) => {
                if pages.len() < 2 {
                    return Err(invalid(
                        "A new batch needs at least two messages; advise a single message by itself",
                    ));
                }
                insert_batch(
                    connection,
                    library,
                    member,
                    &NewBatch {
                        batch: &batch.batch_id,
                        origin: "agent",
                        draft,
                        produced_by,
                    },
                    now,
                )?;
            }
            None => {
                require_batch(connection, library, member, &batch.batch_id)?;
                if pages.len() > room(connection, &batch.batch_id)? {
                    return Err(invalid("This batch has no room for all of these messages"));
                }
                withdraw_offer(connection, &batch.batch_id, now)?;
            }
        }
        supersede_open_proposals(connection, &pages, "superseded", now)?;
        connection.execute(
            "UPDATE inbox_entries SET batch_id=?2,current_proposal_id=NULL,suggestion_state='settled',
               suggestion_error=NULL,revision=revision+1,updated_at=?3
             WHERE page_id IN (SELECT value FROM json_each(?1))",
            params![page_json(&pages)?, batch.batch_id, now],
        )?;
    }
    Ok(())
}

/// The oldest batch Nodex may start for a Member who said so: one at a time, and only after the
/// Member has settled everything the last one delivered.
fn due_start(
    connection: &Connection,
    library: &str,
) -> Result<Option<(String, String)>, StoreError> {
    let candidates = connection
        .prepare(
            "SELECT batch.batch_id,batch.member_id FROM inbox_batches batch
             JOIN members member ON member.id=batch.member_id AND member.lifecycle='active'
             JOIN member_inbox_preferences preference ON preference.member_id=batch.member_id
             WHERE batch.library_id=?1 AND batch.origin='agent' AND batch.action_json IS NOT NULL
               AND EXISTS(SELECT 1 FROM inbox_entries entry JOIN inbox_intake intake ON intake.page_id=entry.page_id
               WHERE entry.batch_id=batch.batch_id AND intake.follow_up)
               AND EXISTS(SELECT 1 FROM json_each(preference.auto_handle) WHERE value='start_batches')
               AND NOT EXISTS(
                 SELECT 1 FROM inbox_proposals started JOIN inbox_proposal_pages link USING(proposal_id)
                 JOIN inbox_entries entry ON entry.page_id=link.page_id AND entry.current_proposal_id=started.proposal_id
                 JOIN inbox_intake intake ON intake.page_id=entry.page_id
                 WHERE started.batch_id IS NOT NULL AND started.origin='agent'
                   AND started.auto_confirm_member_id=batch.member_id
                   AND started.state IN ('open','dispatching','completed','failed')
                   AND COALESCE(intake.stage,'done') NOT IN ('done','canceled'))
             ORDER BY batch.created_at,batch.batch_id",
        )?
        .query_map([library], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<Vec<(String, String)>>>()?;
    for (batch, member) in candidates {
        if !members(connection, &member, &batch)?.is_empty() {
            return Ok(Some((batch, member)));
        }
    }
    Ok(None)
}

pub(super) fn needs_start(connection: &Connection, library: &str) -> Result<bool, StoreError> {
    Ok(due_start(connection, library)?.is_some())
}

/// Offer one batch to the automatic start the Host already runs, as advice for exactly its present
/// members. A member that changes or leaves before the Host confirms withdraws the offer.
pub(super) fn offer_start(
    connection: &Connection,
    library: &str,
    request_id: &str,
    now: &str,
) -> Result<(), StoreError> {
    let Some((batch, member)) = due_start(connection, library)? else {
        return Ok(());
    };
    let pages = members(connection, &member, &batch)?;
    let (name, action, rationale, produced_by) = connection.query_row(
        "SELECT name,action_json,rationale,produced_by FROM inbox_batches WHERE batch_id=?1",
        [&batch],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        },
    )?;
    let proposal_id = stable_uuid_v7(request_id, "inbox-batch-start", &batch);
    insert_proposal(
        connection,
        library,
        NewProposal {
            proposal_id: &proposal_id,
            origin: ProjectWorkspaceInboxProposalOrigin::Agent,
            page_ids: &pages,
            basis: &current_basis(connection, &pages)?,
            action: &parse_action(&action)?,
            entry_kind: None,
            summary: &name,
            rationale: rationale.as_deref(),
            produced_by: produced_by.as_deref(),
        },
        now,
    )?;
    connection.execute(
        "UPDATE inbox_proposals SET batch_id=?2,auto_confirm_pending=1,auto_confirm_member_id=?3 WHERE proposal_id=?1",
        params![proposal_id, batch, member],
    )?;
    Ok(())
}
