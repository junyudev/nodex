//! Bounded Inbox read models: the user's stream, the suggestion Agent's routing
//! context, and the Desktop Host's dispatch outbox.

use super::inbox_content::{
    MAX_MESSAGE_BYTES as MAX_AGENT_BODY_BYTES, MAX_SUGGESTION_IMAGES, MessageContent,
    MessageContentLimit, agent_markdown, read_message_content,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use nodex_core_contracts::BoundModuleContext;
use nodex_core_contracts::collection::{
    CollectionWindow, CollectionWindowAuthority, CollectionWindowRequest,
};
use nodex_core_contracts::inbox::{
    InboxBatch, InboxBatchOrigin, InboxConfirmedBy, InboxPlace, InboxReplyContext, InboxRowKind,
    NodexEntryPurpose, ProjectWorkspaceInboxTurnInput,
};
use nodex_core_contracts::inbox::{
    ProjectWorkspaceInboxChat, ProjectWorkspaceInboxContextProject,
    ProjectWorkspaceInboxContextProposal, ProjectWorkspaceInboxContextSession,
    ProjectWorkspaceInboxCounts, ProjectWorkspaceInboxDispatchAction,
    ProjectWorkspaceInboxDispatchContext, ProjectWorkspaceInboxDispatchWork,
    ProjectWorkspaceInboxExecutionSelection, ProjectWorkspaceInboxImportantMessage,
    ProjectWorkspaceInboxItem, ProjectWorkspaceInboxLocation, ProjectWorkspaceInboxMessageEdit,
    ProjectWorkspaceInboxPageBasis, ProjectWorkspaceInboxPageStatus,
    ProjectWorkspaceInboxProjectCount, ProjectWorkspaceInboxProposal,
    ProjectWorkspaceInboxProposalOrigin, ProjectWorkspaceInboxProposalState,
    ProjectWorkspaceInboxScope, ProjectWorkspaceInboxSource, ProjectWorkspaceInboxSuggestionInput,
    ProjectWorkspaceInboxSuggestionState, ProjectWorkspaceInboxSummary,
    ProjectWorkspaceInboxWaiting, ProjectWorkspaceInboxWindowFilter, SessionFollowUp,
    SessionFollowUpState,
};
use nodex_core_contracts::library::{AgentWorkSelection, PageAssignee};
use nodex_core_contracts::workspace::{
    CodexThreadActiveFlag, CodexThreadStatusType, ProjectWorkspaceSessionExecutionRef,
    ProjectWorkspaceThreadStatus,
};
use rusqlite::{Connection, OptionalExtension, params};

use crate::infrastructure::collection_window::{WindowCandidate, assemble, normalize_request};
use crate::infrastructure::cursor::{
    self, CollectionCursorSubject, CursorDirection, KeysetCoordinate, KeysetValue,
};
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

use super::inbox::{
    MAX_PROPOSAL_PAGES, corrupt, invalid, parse_action, parse_kind, proposal_page_ids, scope_home,
    truncate_chars,
};

const MAX_STREAM_BODY_BYTES: usize = 8 * 1024;
const MAX_CONTEXT_PROJECTS: i64 = 50;
const MAX_CONTEXT_SESSIONS: i64 = 30;
const MAX_CONTEXT_PROPOSALS: i64 = 20;
const MAX_CONTEXT_DESCRIPTION_CHARS: usize = 400;
const MAX_BATCH: u32 = 16;
const MAX_COUNTED_PROJECTS: i64 = 200;
const MAX_SUMMARY_IMPORTANT: i64 = 20;
const MAX_SESSION_FOLLOW_UPS: usize = 50;
const DELIVERING_SQL: &str =
    "proposal.state = 'dispatching' AND proposal.failure_kind IS NOT 'unknown'";

/// The Project an Inbox scope names, validated, or None for the Library Inbox.
fn scope_project(scope: &ProjectWorkspaceInboxScope) -> Result<Option<&str>, StoreError> {
    let project_id = scope.project_id();
    if let Some(project_id) = project_id {
        super::session_mutation::validate_id("project_id", project_id)?;
    }
    Ok(project_id)
}

fn scope_of(project_id: Option<String>) -> ProjectWorkspaceInboxScope {
    match project_id {
        None => ProjectWorkspaceInboxScope::Library,
        Some(project_id) => ProjectWorkspaceInboxScope::Project { project_id },
    }
}

// Reads share a clock instant and only join the current episode's deferral.
pub(super) const DEFERRAL_JOIN: &str = "LEFT JOIN inbox_deferrals deferral
  ON rows.in_inbox=1 AND deferral.page_id=rows.page_id AND deferral.member_id=rows.member_id AND deferral.episode=rows.episode";

/// A linked Turn returns in the same commit as the chat. A standalone deferral uses the clock.
pub(super) fn deferred_sql(clock: &str) -> String {
    format!(
        "(CASE WHEN deferral.linked_session_id IS NULL THEN COALESCE(deferral.until_at>{clock},0)
             ELSE EXISTS(SELECT 1 FROM member_session_snoozes linked_snooze
               WHERE linked_snooze.session_id=deferral.linked_session_id AND linked_snooze.member_id=deferral.member_id) END)"
    )
}
// A Page that stays away until someone wakes it lists after every return time.
const RETURN_ORDER: &str = "COALESCE(deferral.until_at,'9999-12-31T23:59:59.999Z')";
// Stored stream times have millisecond precision. Pad the fraction for a lossless keyset
// comparison with a deferral, which can name a sub-millisecond instant.
const STREAM_TIME: &str = "(substr(rows.sort_at,1,length(rows.sort_at)-1)
  || substr('000000000',1,30-length(rows.sort_at)) || 'Z')";
pub(super) fn read_summary(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    scope: &ProjectWorkspaceInboxScope,
) -> Result<ProjectWorkspaceInboxSummary, StoreError> {
    let member = crate::infrastructure::actors::requesting_member(connection, context)?;
    let project_id = scope_project(scope)?;
    let all = matches!(scope, ProjectWorkspaceInboxScope::All);
    let home = scope_home(connection, library_id, project_id)?;
    let now = super::inbox::snooze::now(connection)?;
    let (entries, actionable, decision, pending, important_count, snoozed_count, follow_ups) =
        connection.query_row(&format!(
            "WITH scoped AS (
               SELECT rows.*, {deferred} AS deferred
               FROM inbox_member_rows rows {DEFERRAL_JOIN}
               WHERE rows.member_id=?4 AND rows.library_id=?1 AND (?3 OR rows.project_id IS ?2)
             )
             SELECT count(DISTINCT CASE WHEN place='inbox' AND in_inbox AND NOT deferred THEN row_group END),
               count(DISTINCT CASE WHEN place='inbox' AND actionable AND NOT deferred THEN row_group END),
               COALESCE(sum(place='inbox' AND scoped.in_inbox AND proposal.state='open' AND NOT deferred),0),
               COALESCE(sum(place='inbox' AND scoped.in_inbox AND entry.suggestion_state IN ('waiting','pending')
                  AND entry.source_kind<>'automation' AND NOT deferred),0),
               COALESCE(sum(entry.important=1 AND scoped.actionable=1 AND NOT deferred),0),
               COALESCE(sum(deferred),0),
               COALESCE(sum(place='follow_ups' AND NOT deferred),0)
             FROM scoped LEFT JOIN inbox_entries entry ON scoped.row_kind='intake' AND entry.page_id=scoped.page_id
             LEFT JOIN inbox_proposals proposal ON proposal.proposal_id=entry.current_proposal_id",
            deferred = deferred_sql("?5"),
        ), params![library_id,project_id,all,&member,&now], |r|
            Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?)))?;
    let important = connection.prepare(&format!(
        "SELECT rows.page_id,COALESCE(materialization.title,''),MAX({STREAM_TIME},COALESCE(deferral.until_at,''))
         FROM inbox_member_rows rows {DEFERRAL_JOIN}
         JOIN inbox_entries entry ON rows.row_kind='intake' AND entry.page_id=rows.page_id
         JOIN pages page ON page.block_id=rows.page_id
         LEFT JOIN document_materializations materialization ON materialization.document_id=page.document_id
         WHERE rows.member_id=?5 AND rows.library_id=?1 AND (?3 OR rows.project_id IS ?2)
           AND rows.actionable=1 AND entry.important=1 AND NOT {deferred}
         ORDER BY 3,rows.row_id LIMIT ?4",
        deferred = deferred_sql("?6"),
    ))?.query_map(params![library_id,project_id,all,MAX_SUMMARY_IMPORTANT,&member,&now],|r|
        Ok(ProjectWorkspaceInboxImportantMessage{page_id:r.get(0)?,title:r.get(1)?,submitted_at:r.get(2)?})
    )?.collect::<rusqlite::Result<Vec<_>>>()?;
    let dispatching:i64=connection.query_row("SELECT count(DISTINCT proposal.proposal_id) FROM inbox_proposals proposal JOIN inbox_proposal_pages link ON link.proposal_id=proposal.proposal_id JOIN inbox_intake intake ON intake.page_id=link.page_id JOIN inbox_member_rows row ON row.page_id=intake.page_id AND row.row_kind='intake' AND row.member_id=?4 WHERE proposal.library_id=?1 AND proposal.state='dispatching' AND COALESCE(proposal.failure_kind,'')<>'unknown' AND (?3 OR intake.project_id IS ?2)",params![library_id,project_id,all,&member],|r|r.get(0))?;
    Ok(ProjectWorkspaceInboxSummary {
        notes_page_id: super::inbox::notes::notes_page(connection, library_id, project_id)?,
        snoozed_count: count(snoozed_count)?,
        follow_ups_count: count(follow_ups)?,
        database_id: home.as_ref().map(|h| h.database_id.clone()),
        view_id: home.map(|h| h.view_id),
        entry_count: count(entries)?,
        inbox_count: count(actionable)?,
        needs_decision_count: count(decision)?,
        pending_suggestion_count: count(pending)?,
        dispatching_count: count(dispatching)?,
        important_count: count(important_count)?,
        important,
    })
}

/// Rows still waiting in the Library Inbox and in each active Project's Inbox. Follow-ups never
/// count, and the Pages one chat hands back together count as the one row they share.
pub(super) fn read_counts(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
) -> Result<ProjectWorkspaceInboxCounts, StoreError> {
    let member = crate::infrastructure::actors::requesting_member(connection, context)?;
    let now = super::inbox::snooze::now(connection)?;
    let rows = connection.prepare(&format!(
        "WITH scoped AS (
           SELECT rows.project_id, count(DISTINCT rows.row_group) AS inbox_count,
             MAX(CASE WHEN episode.signature ->> '$[1]' IN ('question','approval') THEN 1 ELSE 0 END) AS asks
           FROM inbox_member_rows rows {DEFERRAL_JOIN}
           LEFT JOIN page_turn_episodes episode
             ON rows.row_kind='turn' AND episode.page_id=rows.page_id
           WHERE rows.member_id=?3 AND rows.library_id=?1 AND rows.actionable=1
             AND rows.place='inbox' AND NOT {deferred}
           GROUP BY rows.project_id
         )
         SELECT project_id, inbox_count, asks, MAX(asks) OVER ()
         FROM scoped ORDER BY project_id LIMIT ?2",
        deferred = deferred_sql("?4"),
    ))?.query_map(params![library_id, MAX_COUNTED_PROJECTS + 1, member, now], |r| {
        Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?, r.get::<_, bool>(2)?, r.get::<_, bool>(3)?))
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    let library_count = connection.query_row(
        &format!(
            "SELECT count(DISTINCT rows.row_group) FROM inbox_member_rows rows {DEFERRAL_JOIN}
             WHERE rows.member_id=?2 AND rows.library_id=?1 AND rows.actionable=1
               AND rows.place='inbox' AND NOT {}",
            deferred_sql("?3")
        ),
        params![library_id, member, now],
        |row| row.get::<_, i64>(0),
    )?;
    let mut counts = ProjectWorkspaceInboxCounts {
        library_count: count(library_count)?,
        projects: Vec::new(),
        waiting: ProjectWorkspaceInboxWaiting {
            library: rows.first().is_some_and(|row| row.3),
            projects: Default::default(),
        },
    };
    for (project_id, inbox_count, asks, _) in rows {
        let inbox_count = count(inbox_count)?;
        if let Some(project_id) = project_id {
            counts.waiting.projects.insert(project_id.clone(), asks);
            counts.projects.push(ProjectWorkspaceInboxProjectCount {
                project_id,
                inbox_count,
            });
        }
    }
    Ok(counts)
}

/// One pinned read shares content evidence and resolved advice across every group member.
#[derive(Default)]
struct InboxReadCache {
    bases: HashMap<String, ProjectWorkspaceInboxPageBasis>,
    proposals: HashMap<String, Option<ProjectWorkspaceInboxProposal>>,
    batches: HashMap<String, Option<InboxBatch>>,
}

impl InboxReadCache {
    fn basis(
        &mut self,
        connection: &Connection,
        page_id: &str,
    ) -> Result<ProjectWorkspaceInboxPageBasis, StoreError> {
        if let Some(basis) = self.bases.get(page_id) {
            return Ok(basis.clone());
        }
        let basis = message_basis(connection, page_id)?;
        self.bases.insert(page_id.to_owned(), basis.clone());
        Ok(basis)
    }

    fn proposal(
        &mut self,
        connection: &Connection,
        library_id: &str,
        proposal_id: &str,
    ) -> Result<Option<ProjectWorkspaceInboxProposal>, StoreError> {
        if let Some(proposal) = self.proposals.get(proposal_id) {
            return Ok(proposal.clone());
        }
        let proposal = read_proposal(connection, library_id, proposal_id, self)?;
        self.proposals
            .insert(proposal_id.to_owned(), proposal.clone());
        Ok(proposal)
    }

    fn batch(
        &mut self,
        connection: &Connection,
        library_id: &str,
        member: &str,
        batch_id: &str,
    ) -> Result<Option<InboxBatch>, StoreError> {
        if let Some(batch) = self.batches.get(batch_id) {
            return Ok(batch.clone());
        }
        let batch = read_batch(connection, library_id, member, batch_id, self)?;
        self.batches.insert(batch_id.to_owned(), batch.clone());
        Ok(batch)
    }
}

/// The Member's batch as it stands: what waits in it now, with each member's content fence.
fn read_batch(
    connection: &Connection,
    library_id: &str,
    member: &str,
    batch_id: &str,
    cache: &mut InboxReadCache,
) -> Result<Option<InboxBatch>, StoreError> {
    let Some((name, origin, action, rationale, produced_by, created_at)) = connection
        .query_row(
            "SELECT name,origin,action_json,rationale,produced_by,created_at FROM inbox_batches
             WHERE batch_id=?1 AND library_id=?2 AND member_id=?3",
            params![batch_id, library_id, member],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, String>(5)?,
                ))
            },
        )
        .optional()?
    else {
        return Ok(None);
    };
    let action = match action.as_deref() {
        Some(action) => parse_action(action)?,
        None => ProjectWorkspaceInboxDispatchAction::NewChat {
            project_id: super::inbox::batches::shared_project(connection, batch_id)?,
            prompt: name.clone(),
            additions: Vec::new(),
            skills: Vec::new(),
            agent: None,
        },
    };
    let target_project_name = match &action {
        ProjectWorkspaceInboxDispatchAction::NewChat {
            project_id: Some(project_id),
            ..
        } => project_name(connection, library_id, project_id)?,
        _ => None,
    };
    let chat = match &action {
        ProjectWorkspaceInboxDispatchAction::SendToChat { session_id, .. } => {
            read_chat(connection, library_id, session_id)?
        }
        _ => None,
    };
    Ok(Some(InboxBatch {
        batch_id: batch_id.to_owned(),
        name,
        origin: if origin == "agent" {
            InboxBatchOrigin::Agent
        } else {
            InboxBatchOrigin::User
        },
        action,
        rationale,
        produced_by,
        target_project_name,
        chat,
        members: super::inbox::batches::members(connection, member, batch_id)?
            .iter()
            .map(|page| cache.basis(connection, page))
            .collect::<Result<_, _>>()?,
        created_at,
    }))
}

fn project_name(
    connection: &Connection,
    library_id: &str,
    project_id: &str,
) -> Result<Option<String>, StoreError> {
    Ok(connection
        .query_row(
            "SELECT name FROM projects WHERE id = ?1 AND library_id = ?2",
            params![project_id, library_id],
            |row| row.get(0),
        )
        .optional()?)
}

/// Newest-first stream window. Rows that share one card, a chat's Pages or a batch's messages, stay
/// next to each other where the newest of them belongs, so no window splits a card.
pub(super) fn read_window(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    commit_head: i64,
    scope: &ProjectWorkspaceInboxScope,
    filter: ProjectWorkspaceInboxWindowFilter,
    request: &CollectionWindowRequest,
) -> Result<CollectionWindow<ProjectWorkspaceInboxItem>, StoreError> {
    let member = crate::infrastructure::actors::requesting_member(connection, context)?;
    let project_id = scope_project(scope)?;
    let normalized = normalize_request(request)?;
    let fingerprint =
        cursor::query_fingerprint(&("workspace_inbox_window_v8", &member, scope, filter))?;
    let subject = CollectionCursorSubject {
        kind: "workspace_inbox_rows",
        library_id,
        query_fingerprint: &fingerprint,
    };
    let after = normalized
        .after
        .map(|encoded| cursor::decode(connection, encoded, subject))
        .transpose()?
        .map(|(direction, coordinate)| {
            let [
                KeysetValue::Text { value: group_at },
                KeysetValue::Text { value: group },
                KeysetValue::Text { value: at },
                KeysetValue::Text { value: id },
            ] = coordinate.values.as_slice()
            else {
                return Err(invalid("Inbox cursor coordinate is invalid"));
            };
            if direction != CursorDirection::Forward {
                return Err(invalid("Inbox cursor is incompatible"));
            }
            Ok([group_at, group, at, id].map(Clone::clone))
        })
        .transpose()?;
    let [after_group_at, after_group, after_at, after_id] =
        after.map_or([None, None, None, None], |values| values.map(Some));
    let deferred = deferred_sql("?9");
    let place = match filter {
        ProjectWorkspaceInboxWindowFilter::Inbox => "rows.place='inbox'",
        ProjectWorkspaceInboxWindowFilter::FollowUps => "rows.place='follow_ups'",
        ProjectWorkspaceInboxWindowFilter::Processed
        | ProjectWorkspaceInboxWindowFilter::Snoozed => "1",
    };
    let sql = if filter == ProjectWorkspaceInboxWindowFilter::Snoozed {
        format!(
            "SELECT rows.row_kind,rows.page_id,{RETURN_ORDER},rows.row_id,{RETURN_ORDER},''
          FROM inbox_member_rows rows {DEFERRAL_JOIN}
          WHERE rows.member_id=?8 AND rows.library_id=?1 AND (?3 OR rows.project_id IS ?2)
            AND rows.in_inbox=?4 AND {deferred}
            AND (?5 IS NULL OR ({RETURN_ORDER},rows.row_id)>(?5,?6))
            AND (?10 IS NULL OR ?11 IS NOT NULL)
          ORDER BY {RETURN_ORDER},rows.row_id LIMIT ?7"
        )
    } else {
        format!("WITH stream AS (
          SELECT rows.row_kind,rows.page_id,MAX({STREAM_TIME},COALESCE(deferral.until_at,'')) AS sort_at,rows.row_id,rows.row_group
          FROM inbox_member_rows rows {DEFERRAL_JOIN}
          WHERE rows.member_id=?8 AND rows.library_id=?1 AND (?3 OR rows.project_id IS ?2)
            AND rows.in_inbox=?4 AND (?4 OR rows.row_kind='intake') AND {place} AND NOT {deferred}
        ), grouped AS (
          SELECT *,MAX(sort_at) OVER (PARTITION BY row_group) AS group_at FROM stream
        ) SELECT row_kind,page_id,sort_at,row_id,group_at,row_group FROM grouped
          WHERE (?5 IS NULL OR (group_at,row_group,sort_at,row_id)<(?10,?11,?5,?6))
          ORDER BY group_at DESC,row_group DESC,sort_at DESC,row_id DESC LIMIT ?7")
    };
    let rows = connection
        .prepare(&sql)?
        .query_map(
            params![
                library_id,
                project_id,
                matches!(scope, ProjectWorkspaceInboxScope::All),
                filter != ProjectWorkspaceInboxWindowFilter::Processed,
                after_at,
                after_id,
                (normalized.first + 1) as i64,
                &member,
                super::inbox::snooze::now(connection)?,
                after_group_at,
                after_group,
            ],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut candidates = Vec::with_capacity(rows.len());
    let mut cache = InboxReadCache::default();
    for (kind, page, at, id, group_at, group) in rows {
        let item = if kind == "intake" {
            let project: Option<String> = connection.query_row(
                "SELECT scope_project_id FROM inbox_entries WHERE page_id=?1",
                [&page],
                |r| r.get(0),
            )?;
            let home = scope_home(connection, library_id, project.as_deref())?;
            read_item(connection, library_id, home.as_ref(), &page, &mut cache)?.0
        } else if kind == "problem" {
            super::problems::inbox_item(connection, library_id, &page)?
        } else {
            super::inbox_projection::item(connection, library_id, &page, &kind, &member)?
        };
        candidates.push(WindowCandidate {
            coordinate: KeysetCoordinate {
                values: [group_at, group, at, id.clone()]
                    .map(|value| KeysetValue::Text { value })
                    .to_vec(),
                stable_id: id,
            },
            item: member_item(connection, library_id, &member, item, &mut cache)?,
        });
    }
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

struct EntryRow {
    reply_to_page_id: Option<String>,
    page_status: Option<ProjectWorkspaceInboxPageStatus>,
    seq: i64,
    submitted_at: String,
    source_kind: String,
    source_session_id: Option<String>,
    source_thread_id: Option<String>,
    source_run_id: Option<String>,
    source_project_id: Option<String>,
    source_label: Option<String>,
    source_automation_id: Option<String>,
    source_dispatch_id: Option<String>,
    provisional_title: Option<String>,
    kind: Option<String>,
    suggestion_state: String,
    suggestion_error: Option<String>,
    current_proposal_id: Option<String>,
    revision: i64,
    parent_kind: String,
    parent_id: String,
    title: String,
    markdown: Option<String>,
    source_body_truncated: bool,
    plain_text: String,
}

pub(super) fn is_provisional_title(title: &str, provisional_title: Option<&str>) -> bool {
    provisional_title == Some(title)
}

/// Admit a small complete Markdown or bounded text prefix in SQLite before decoding.
/// Byte lengths read column metadata; oversized documents never enter the Markdown parser.
/// Historical content migrations reuse this read; current Inbox disposition belongs in `read_item`.
fn read_entry(
    connection: &Connection,
    page_id: &str,
    body_budget: usize,
) -> Result<EntryRow, StoreError> {
    connection
        .query_row(
            "SELECT entry.seq, entry.submitted_at, entry.source_kind, entry.source_session_id, \
               entry.source_thread_id, entry.source_project_id, entry.source_label, entry.kind, \
               NULL, entry.suggestion_state, entry.suggestion_error, \
               entry.current_proposal_id, entry.revision, page.parent_kind, page.parent_id, \
               COALESCE(materialization.title, ''), CASE WHEN octet_length(materialization.markdown) <= ?2 \
                 THEN materialization.markdown ELSE NULL END, \
               substr(COALESCE(materialization.plain_text, ''),1,?3), document.generation, document.head_seq, \
               entry.provisional_title, entry.source_turn_id, \
               COALESCE(octet_length(materialization.plain_text),0) > ?3, entry.scope_project_id, (SELECT placement_revision FROM blocks WHERE id=entry.page_id), entry.source_automation_id, entry.source_dispatch_id, \
               json_extract(status_option.value, '$.id'), json_extract(status_option.value, '$.name'), entry.reply_to_page_id \
             FROM inbox_entries entry \
             JOIN pages page ON page.block_id = entry.page_id \
             JOIN documents document ON document.id = page.document_id \
             LEFT JOIN document_materializations materialization \
               ON materialization.document_id = page.document_id \
             LEFT JOIN data_source_page_memberships membership \
               ON page.parent_kind = 'data_source' AND membership.data_source_id = page.parent_id \
              AND membership.page_block_id = page.block_id AND membership.removed_at IS NULL \
             LEFT JOIN data_source_properties status_property \
               ON status_property.data_source_id = membership.data_source_id \
              AND status_property.id = ?4 AND status_property.lifecycle = 'active' \
              AND status_property.value_type = 'select' \
             LEFT JOIN data_source_property_values status_value \
               ON status_value.data_source_id = status_property.data_source_id \
              AND status_value.membership_id = membership.id AND status_value.property_id = status_property.id \
             LEFT JOIN json_each(status_property.config_json, '$.options') status_option \
               ON json_extract(status_option.value, '$.id') = json_extract(status_value.value_json, '$') \
             WHERE entry.page_id = ?1",
            params![
                page_id,
                (body_budget * 8) as i64,
                body_budget as i64,
                crate::database::property_semantics::STATUS_PROPERTY_ID,
            ],
            |row| {
                Ok(EntryRow {
                    reply_to_page_id: row.get(29)?,
                    source_automation_id: row.get(25)?,
                    source_dispatch_id: row.get(26)?,
                    page_status: row.get::<_, Option<String>>(27)?.zip(row.get(28)?).map(
                        |(id, label)| ProjectWorkspaceInboxPageStatus { id, label },
                    ),
                    seq: row.get(0)?,
                    submitted_at: row.get(1)?,
                    source_kind: row.get(2)?,
                    source_session_id: row.get(3)?,
                    source_thread_id: row.get(4)?,
                    source_run_id: row.get(21)?,
                    source_body_truncated: row.get(22)?,
                    source_project_id: row.get(5)?,
                    source_label: row.get(6)?,
                    provisional_title: row.get(20)?,
                    kind: row.get(7)?,
                    suggestion_state: row.get(9)?,
                    suggestion_error: row.get(10)?,
                    current_proposal_id: row.get(11)?,
                    revision: row.get(12)?,
                    parent_kind: row.get(13)?,
                    parent_id: row.get(14)?,
                    title: row.get(15)?,
                    markdown: row.get(16)?,
                    plain_text: row.get(17)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| corrupt("Inbox entry Page disappeared during the read"))
}

pub(super) fn changed_while_editing() -> StoreError {
    StoreError::new(
        StoreErrorCode::RevisionConflict,
        "This message changed while you were editing it",
        true,
    )
}

/// Prepares a user's rewrite of a message: the same rules as sending it, fenced by the
/// body the user started from and the Page state that body was read at.
pub(super) fn read_message_edit(
    connection: &Connection,
    _context: &BoundModuleContext,
    library_id: &str,
    page_id: &str,
    original_body: &str,
    body: &str,
) -> Result<ProjectWorkspaceInboxMessageEdit, StoreError> {
    super::inbox::require_waiting_entry(connection, library_id, page_id)?;
    let row = read_entry(connection, page_id, MAX_STREAM_BODY_BYTES)?;
    let current = editable_body(&row).ok_or_else(|| {
        StoreError::new(
            StoreErrorCode::Conflict,
            "This message has richer content now; edit it as its Page",
            false,
        )
    })?;
    // The rewrite started from the stored body, so it compares as Nodex Markdown, not as
    // message text.
    let original = crate::domain::markdown::parse_markdown(original_body)
        .ok()
        .map(|blocks| crate::domain::markdown::serialize_markdown(&blocks));
    if original.is_none_or(|original| original != current) {
        return Err(changed_while_editing());
    }
    let next = super::inbox::message_body(body)?;
    let changed = next.markdown != current;
    let provisional = is_provisional_title(&row.title, row.provisional_title.as_deref());
    let title_markdown = changed
        .then(|| super::inbox::provisional_title(&next.title_text))
        .filter(|excerpt| provisional && *excerpt != row.title)
        .map(|excerpt| super::inbox::title_markdown(&excerpt));
    Ok(ProjectWorkspaceInboxMessageEdit {
        basis: message_basis(connection, page_id)?,
        body_markdown: changed.then_some(next.markdown),
        title_markdown,
    })
}

/// The Page body while it is no longer than a message can be and still has the message shape;
/// otherwise the message is edited as its Page. The stream may show only its opening.
fn editable_body(row: &EntryRow) -> Option<String> {
    let markdown = row
        .markdown
        .as_deref()
        .filter(|markdown| markdown.len() <= MAX_AGENT_BODY_BYTES)?;
    let blocks = crate::domain::markdown::parse_markdown(markdown).ok()?;
    super::inbox::has_message_shape(&blocks)
        .then(|| crate::domain::markdown::serialize_markdown(&blocks))
}

/// The message as the stream shows it, in Nodex Markdown: the Page body when it fits the stream
/// budget, its opening Blocks when it is no longer than a message can be, and otherwise the opening
/// of its text as plain paragraphs.
fn stream_body(row: &EntryRow) -> (String, bool) {
    if let Some(markdown) = row.markdown.as_deref() {
        if !row.source_body_truncated {
            return (markdown.to_owned(), false);
        }
        if let Ok(blocks) = crate::domain::markdown::parse_markdown(markdown) {
            let opening = nodex_markdown::text::opening(&blocks, MAX_STREAM_BODY_BYTES);
            return (crate::domain::markdown::serialize_markdown(&opening), true);
        }
    }
    let (text, _) = bounded_utf8(&row.plain_text, MAX_STREAM_BODY_BYTES);
    (super::inbox::text_paragraphs_markdown(&text), true)
}

#[cfg(test)]
thread_local! {
    static MESSAGE_BASIS_COMPUTATIONS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
pub(super) fn take_message_basis_computations() -> usize {
    MESSAGE_BASIS_COMPUTATIONS.with(|count| count.replace(0))
}

/// A stream can still show a Page that grew beyond the complete-body Agent limit. Its
/// evidence uses the same content definition; only delivery and advice require that bound.
pub(crate) fn message_basis(
    connection: &Connection,
    page_id: &str,
) -> Result<ProjectWorkspaceInboxPageBasis, StoreError> {
    #[cfg(test)]
    MESSAGE_BASIS_COMPUTATIONS.with(|count| count.set(count.get() + 1));
    let markdown: String = connection.query_row(
        "SELECT COALESCE(body.markdown,'') FROM pages page LEFT JOIN document_materializations body ON body.document_id=page.document_id WHERE page.block_id=?1",
        [page_id], |row| row.get(0),
    )?;
    let content = super::inbox_content::content_from_markdown(connection, markdown)?;
    Ok(ProjectWorkspaceInboxPageBasis {
        page_id: page_id.to_owned(),
        content_hash: content.fingerprint(),
    })
}

/// Scheduled runs retain the exact Markdown. Their image markers deliberately have no
/// attachments: the run's prompt links back to the Page rather than loading image bytes.
pub(super) fn frozen_message_text(
    connection: &Connection,
    page_id: &str,
) -> Result<String, StoreError> {
    let content = read_message_content(connection, page_id, MessageContentLimit::ScheduledPrompt)?;
    let numbers = image_numbers(&content, 0);
    agent_markdown(&content, &numbers, 0)
}

pub(super) fn image_numbers(content: &MessageContent, offset: usize) -> HashMap<String, usize> {
    content
        .images
        .iter()
        .enumerate()
        .map(|(index, image)| (image.source.clone(), offset + index + 1))
        .collect()
}

fn bounded_utf8(value: &str, maximum: usize) -> (String, bool) {
    if value.len() <= maximum {
        return (value.to_owned(), false);
    }
    let mut boundary = maximum;
    while !value.is_char_boundary(boundary) {
        boundary -= 1;
    }
    (value[..boundary].to_owned(), true)
}

fn source(
    connection: &Connection,
    page: &str,
    row: &EntryRow,
) -> Result<ProjectWorkspaceInboxSource, StoreError> {
    Ok(match row.source_kind.as_str() {
        "github" => return super::inbox::github::read_source(connection, page),
        "automation" => ProjectWorkspaceInboxSource::Automation {
            automation_id: row.source_automation_id.clone().unwrap_or_default(),
            dispatch_id: row.source_dispatch_id.clone().unwrap_or_default(),
            project_id: row.source_project_id.clone(),
            label: row.source_label.clone().unwrap_or_default(),
        },
        "agent" => ProjectWorkspaceInboxSource::Agent {
            session_id: row.source_session_id.clone(),
            thread_id: row.source_thread_id.clone(),
            run_id: row.source_run_id.clone(),
            project_id: row.source_project_id.clone(),
            label: row
                .source_label
                .clone()
                .unwrap_or_else(|| "Agent".to_owned()),
        },
        "command_line" => ProjectWorkspaceInboxSource::CommandLine {
            project_id: row.source_project_id.clone(),
            label: row
                .source_label
                .clone()
                .unwrap_or_else(|| super::inbox::COMMAND_LINE_SOURCE_LABEL.to_owned()),
        },
        "user" => ProjectWorkspaceInboxSource::User,
        _ => return Err(corrupt("Invalid Inbox source kind")),
    })
}

pub(super) fn read_single_entry(
    connection: &Connection,
    context: &BoundModuleContext,
    library: &str,
    id: &str,
) -> Result<Option<ProjectWorkspaceInboxItem>, StoreError> {
    let member = crate::infrastructure::actors::requesting_member(connection, context)?;
    super::session_mutation::validate_id("page_id", id)?;
    let row_kind: Option<String> = connection
        .query_row(
            "SELECT row_kind FROM inbox_member_rows WHERE member_id=?3 AND page_id=?1 AND library_id=?2 ORDER BY row_kind='turn' DESC LIMIT 1",
            params![id, library, &member],
            |r| r.get(0),
        )
        .optional()?;
    if row_kind.is_none() {
        return Ok(None);
    }
    if row_kind.as_deref() == Some("problem") {
        return super::problems::inbox_item(connection, library, id).map(Some);
    }
    if let Some(kind) = row_kind.filter(|kind| kind != "intake") {
        return super::inbox_projection::item(connection, library, id, &kind, &member)
            .and_then(|item| project_member_item(connection, library, &member, item))
            .map(Some);
    }
    let project=connection.query_row("SELECT entry.scope_project_id FROM inbox_entries entry JOIN blocks block ON block.id=entry.page_id AND block.lifecycle='active' WHERE entry.page_id=?1 AND entry.library_id=?2",params![id,library],|r|r.get::<_,Option<String>>(0)).optional()?;
    let Some(project) = project else {
        return Ok(None);
    };
    let home = match project {
        Some(project) => super::inbox::project_home(connection, library, &project)?,
        None => super::inbox::read_registry(connection, library)?,
    };
    let mut cache = InboxReadCache::default();
    let (item, _) = read_item(connection, library, home.as_ref(), id, &mut cache)?;
    member_item(connection, library, &member, item, &mut cache).map(Some)
}

/// The messages an Activity window's message facts are about, as each stands now and as the
/// reader sees its chat. A message deleted or no longer a Page in active use is absent.
pub(super) fn read_message_items<'a>(
    connection: &Connection,
    library: &str,
    member: &str,
    page_ids: impl IntoIterator<Item = &'a str>,
) -> Result<HashMap<String, ProjectWorkspaceInboxItem>, StoreError> {
    let mut cache = InboxReadCache::default();
    let mut items = HashMap::new();
    for page_id in page_ids {
        if items.contains_key(page_id) {
            continue;
        }
        let project = connection.query_row("SELECT entry.scope_project_id FROM inbox_entries entry JOIN blocks block ON block.id=entry.page_id AND block.lifecycle='active' WHERE entry.page_id=?1 AND entry.library_id=?2",params![page_id,library],|r|r.get::<_,Option<String>>(0)).optional()?;
        let Some(project) = project else {
            continue;
        };
        let home = scope_home(connection, library, project.as_deref())?;
        let (item, _) = read_item(connection, library, home.as_ref(), page_id, &mut cache)?;
        items.insert(
            page_id.to_owned(),
            member_item(connection, library, member, item, &mut cache)?,
        );
    }
    Ok(items)
}

pub(super) fn project_member_item(
    connection: &Connection,
    library: &str,
    member: &str,
    item: ProjectWorkspaceInboxItem,
) -> Result<ProjectWorkspaceInboxItem, StoreError> {
    member_item(
        connection,
        library,
        member,
        item,
        &mut InboxReadCache::default(),
    )
}

/// What only the reading Member knows about a row: when it returns, its batch and unread chats.
fn member_item(
    connection: &Connection,
    library: &str,
    member: &str,
    mut item: ProjectWorkspaceInboxItem,
    cache: &mut InboxReadCache,
) -> Result<ProjectWorkspaceInboxItem, StoreError> {
    if matches!(item.row_kind, InboxRowKind::Intake | InboxRowKind::Turn) {
        item.snooze = super::inbox::snooze::record(connection, &item.page_id, member)?;
    }
    if item.place == InboxPlace::FollowUps
        && let Some(batch) = connection.query_row(
            "SELECT batch_id FROM inbox_entries WHERE page_id=?1",
            [&item.page_id],
            |row| row.get::<_, Option<String>>(0),
        )?
    {
        item.batch = cache.batch(connection, library, member, &batch)?;
    }
    let project = |chat: &mut ProjectWorkspaceInboxChat| -> Result<(), StoreError> {
        chat.unread=connection.query_row("SELECT EXISTS(SELECT 1 FROM member_session_unread WHERE member_id=?1 AND session_id=?2)",params![member,chat.session_id],|r|r.get(0))?;
        Ok(())
    };
    if let Some(chat) = item
        .turn
        .as_mut()
        .and_then(|turn| turn.active_chat.as_mut())
    {
        project(chat)?;
    }
    if let Some(chat) = item
        .proposal
        .as_mut()
        .and_then(|proposal| proposal.chat.as_mut())
    {
        project(chat)?;
    }
    Ok(item)
}

fn agent_selection_from_json(
    assignee: Option<String>,
) -> Result<Option<AgentWorkSelection>, StoreError> {
    let Some(assignee) = assignee else {
        return Ok(None);
    };
    let assignee: PageAssignee =
        serde_json::from_str(&assignee).map_err(|_| corrupt("Invalid Page Assignee"))?;
    Ok(assignee.agent_selection())
}

pub(super) fn read_assigned_agent(
    connection: &Connection,
    library: &str,
    page_id: &str,
) -> Result<Option<AgentWorkSelection>, StoreError> {
    agent_selection_from_json(
        connection
            .query_row(
                "SELECT json_extract(value_json,'$.assignee') FROM block_properties \
                 WHERE block_id=?1 AND library_id=?2 AND property_key='work'",
                params![page_id, library],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten(),
    )
}

/// Current-schema Inbox/History projection; content migrations use `read_entry` instead.
/// `home` is the Database of the Inbox the message belongs to.
fn read_item(
    connection: &Connection,
    library_id: &str,
    home: Option<&super::inbox::InboxHome>,
    page_id: &str,
    cache: &mut InboxReadCache,
) -> Result<(ProjectWorkspaceInboxItem, i64), StoreError> {
    let row = read_entry(connection, page_id, MAX_STREAM_BODY_BYTES)?;
    let (body, body_truncated) = stream_body(&row);
    let location = location(connection, home, &row)?;
    let (important, moved_to_inbox, follow_up, suggest_on_request) = connection.query_row(
        "SELECT entry.important,entry.moved_to_inbox,COALESCE((SELECT follow_up FROM inbox_intake WHERE page_id=?1),0),
           entry.suggest_on_request
         FROM inbox_entries entry WHERE entry.page_id=?1",
        [page_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get::<_, bool>(2)?, row.get(3)?)),
    )?;
    let proposal = row
        .current_proposal_id
        .as_deref()
        .map(|proposal_id| cache.proposal(connection, library_id, proposal_id))
        .transpose()?
        .flatten();
    let preparation_error = connection
        .query_row(
            "SELECT preparation_error FROM inbox_start_requests WHERE page_id=?1",
            [page_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten();
    Ok((
        ProjectWorkspaceInboxItem {
            snooze: None,
            problem: None,
            basis: cache.basis(connection, page_id)?,
            handback: super::inbox::handback::context(connection, library_id, page_id)?,
            row_kind: InboxRowKind::Intake,
            agent: read_assigned_agent(connection, library_id, page_id)?,
            turn: None,
            page_id: page_id.to_owned(),
            page_key: crate::database::current_page_key_for_page(connection, library_id, page_id)?,
            page_status: row.page_status.clone(),
            title: row.title.clone(),
            title_provisional: is_provisional_title(&row.title, row.provisional_title.as_deref()),
            body_editable: editable_body(&row).is_some(),
            body,
            body_truncated,
            submitted_at: row.submitted_at.clone(),
            source: source(connection, page_id, &row)?,
            reply_to_page_id: row.reply_to_page_id.clone(),
            kind: parse_kind(row.kind.as_deref())?,
            important,
            moved_to_inbox,
            place: if follow_up {
                InboxPlace::FollowUps
            } else {
                InboxPlace::Inbox
            },
            batch: None,
            waiting: connection.query_row(
                "SELECT COALESCE((SELECT in_inbox FROM inbox_rows WHERE row_kind='intake' AND page_id=?1),0)",
                [page_id], |r| r.get(0),
            )?,
            suggest_on_request,
            suggestion_state: if preparation_error.is_some() {
                ProjectWorkspaceInboxSuggestionState::Failed
            } else {
                parse_suggestion_state(&row.suggestion_state)?
            },
            suggestion_error: preparation_error.or(row.suggestion_error.clone()),
            scope: scope_of(connection.query_row(
                "SELECT project_id FROM inbox_intake WHERE page_id=?1", [page_id], |r| r.get(0),
            )?),
            location,
            proposal,
            automation_decision: crate::automation::firing::item(connection, page_id)?,
            revision: row.revision,
        },
        row.seq,
    ))
}

fn location(
    connection: &Connection,
    home: Option<&super::inbox::InboxHome>,
    row: &EntryRow,
) -> Result<ProjectWorkspaceInboxLocation, StoreError> {
    if row.parent_kind != "data_source" {
        return Ok(ProjectWorkspaceInboxLocation::Other);
    }
    if home.is_some_and(|home| home.data_source_id == row.parent_id) {
        return Ok(ProjectWorkspaceInboxLocation::Inbox);
    }
    Ok(connection
        .query_row(
            "SELECT container.block_id, container.name, project.id, project.name \
             FROM data_sources source \
             JOIN database_containers container ON container.block_id = source.home_database_block_id \
             LEFT JOIN project_database_bindings binding \
               ON binding.database_block_id = container.block_id AND binding.lifecycle = 'active' \
             LEFT JOIN projects project ON project.id = binding.project_id \
             WHERE source.id = ?1",
            [&row.parent_id],
            |row| {
                Ok(ProjectWorkspaceInboxLocation::Database {
                    database_id: row.get(0)?,
                    database_name: row.get(1)?,
                    project_id: row.get(2)?,
                    project_name: row.get(3)?,
                })
            },
        )
        .optional()?
        .unwrap_or(ProjectWorkspaceInboxLocation::Other))
}

pub(super) fn automatic_dispatches(
    connection: &Connection,
    context: &BoundModuleContext,
    library: &str,
    limit: u32,
) -> Result<Vec<ProjectWorkspaceInboxProposal>, StoreError> {
    super::inbox::require_host(context)?;
    let ids = super::inbox::start::automatic_dispatch_ids(connection, library, limit)?;
    let mut cache = InboxReadCache::default();
    ids.into_iter()
        .map(|id| read_proposal(connection, library, &id, &mut cache))
        .collect::<Result<Vec<_>, _>>()
        .map(|items| {
            items
                .into_iter()
                .flatten()
                .filter(|proposal| !proposal.outdated)
                .collect()
        })
}

fn read_proposal(
    connection: &Connection,
    library_id: &str,
    proposal_id: &str,
    cache: &mut InboxReadCache,
) -> Result<Option<ProjectWorkspaceInboxProposal>, StoreError> {
    let Some(row) = connection
        .query_row(
            "SELECT revision, origin, state, action_json, kind, summary, rationale, produced_by, \
               dispatch_session_id, failure_message, created_at, updated_at \
             FROM inbox_proposals WHERE proposal_id = ?1 AND library_id = ?2",
            params![proposal_id, library_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, Option<String>>(8)?,
                    row.get::<_, Option<String>>(9)?,
                    row.get::<_, String>(10)?,
                    row.get::<_, String>(11)?,
                ))
            },
        )
        .optional()?
    else {
        return Ok(None);
    };
    let (
        revision,
        origin,
        state,
        action_json,
        kind,
        summary,
        rationale,
        produced_by,
        dispatch_session_id,
        failure_message,
        created_at,
        updated_at,
    ) = row;
    let state = parse_proposal_state(&state)?;
    if state == ProjectWorkspaceInboxProposalState::Superseded {
        return Ok(None);
    }
    let action = parse_action(&action_json)?;
    let task_target = match &action {
        ProjectWorkspaceInboxDispatchAction::ExecuteDecision { decision_id, .. } => connection
            .query_row(
                "SELECT COALESCE(json_extract(decision.frozen_action_json,'$.kind'),automation.kind), COALESCE(json_extract(decision.frozen_action_json,'$.project_id'),automation.project_id), COALESCE(json_extract(decision.frozen_action_json,'$.target_session_id'),automation.target_session_id) FROM automation_decisions decision JOIN automations automation ON automation.automation_id=decision.automation_id WHERE decision.dispatch_id=?1",
                [decision_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?,
        _ => None,
    };
    let target_project_id = match &action {
        ProjectWorkspaceInboxDispatchAction::NewChat { project_id, .. } => project_id.clone(),
        ProjectWorkspaceInboxDispatchAction::MoveToProject { project_id } => {
            Some(project_id.clone())
        }
        ProjectWorkspaceInboxDispatchAction::ExecuteDecision { .. } => task_target
            .as_ref()
            .filter(|(kind, ..)| kind == "cron")
            .and_then(|(_, project_id, _)| project_id.clone()),
        _ => None,
    };
    let target_project_name = target_project_id
        .map(|project_id| project_name(connection, library_id, &project_id))
        .transpose()?
        .flatten();
    let dispatch_session_id = if let ProjectWorkspaceInboxDispatchAction::ExecuteDecision {
        decision_id,
        ..
    } = &action
    {
        match task_target.as_ref() {
            Some((kind, _, session_id)) if kind == "heartbeat" => session_id.clone(),
            _ => connection.query_row("SELECT session_id FROM automation_execution_runs WHERE dispatch_id=?1 AND session_id IS NOT NULL ORDER BY created_at,run_id LIMIT 1",[decision_id],|r|r.get::<_,String>(0)).optional()?,
        }
    } else {
        dispatch_session_id
    };
    let chat_session_id = dispatch_session_id.or_else(|| match &action {
        ProjectWorkspaceInboxDispatchAction::SendToChat { session_id, .. }
        | ProjectWorkspaceInboxDispatchAction::ForkChat { session_id, .. } => {
            Some(session_id.clone())
        }
        _ => None,
    });
    let chat = chat_session_id
        .map(|session_id| read_chat(connection, library_id, &session_id))
        .transpose()?
        .flatten();
    let written = super::inbox::require_proposal(connection, library_id, proposal_id)?;
    let basis = written
        .page_ids
        .iter()
        .map(|page| cache.basis(connection, page))
        .collect::<Result<Vec<_>, _>>()?;
    let outdated = basis.iter().any(|current| !written.basis.contains(current));
    let assigned_agent = match &action {
        ProjectWorkspaceInboxDispatchAction::NewChat { agent: None, .. }
            if state == ProjectWorkspaceInboxProposalState::Open =>
        {
            agent_selection_from_json(connection.query_row(
                "SELECT json_extract(work.value_json,'$.assignee') \
                 FROM inbox_proposal_pages member JOIN inbox_entries entry ON entry.page_id=member.page_id \
                 JOIN block_properties work ON work.block_id=entry.page_id AND work.library_id=entry.library_id \
                     AND work.property_key='work' \
                 WHERE member.proposal_id=?1 AND entry.library_id=?2 \
                   AND json_extract(work.value_json,'$.assignee.kind')='agent' \
                 ORDER BY entry.submitted_at DESC, entry.page_id DESC LIMIT 1",
                params![proposal_id, library_id],
                |r| r.get(0),
            ).optional()?)?
        }
        ProjectWorkspaceInboxDispatchAction::NewChat { agent: None, .. } => {
            super::inbox::reliable::read_handoff_json::<ProjectWorkspaceInboxExecutionSelection>(
                connection, proposal_id, "execution_selection_json",
            )?
            .map(|selection| selection.model_selection.agent_selection())
        }
        _ => None,
    };
    Ok(Some(ProjectWorkspaceInboxProposal {
        unavailable_skill_names: super::inbox::reliable::read_handoff_json(
            connection,
            proposal_id,
            "unavailable_skills_json",
        )?
        .unwrap_or_default(),
        answered_question: super::inbox::reliable::read_handoff_json::<
            nodex_core_contracts::inbox::InboxQuestionResponse,
        >(connection, proposal_id, "question_response_json")?
        .is_some(),
        created_page_ids: if matches!(&action, ProjectWorkspaceInboxDispatchAction::Plan { .. }) {
            connection
                .query_row(
                    "SELECT page_ids_json FROM inbox_plan_results WHERE proposal_id=?1",
                    [proposal_id],
                    |row| row.get::<_, String>(0),
                )
                .optional()?
                .map(|json| serde_json::from_str(&json).map_err(|_| corrupt("Invalid plan result")))
                .transpose()?
                .unwrap_or_default()
        } else {
            Vec::new()
        },
        failure_kind: connection
            .query_row(
                "SELECT failure_kind FROM inbox_proposals WHERE proposal_id=?1",
                [proposal_id],
                |r| r.get::<_, Option<String>>(0),
            )?
            .map(|v| {
                serde_json::from_value(serde_json::Value::String(v))
                    .map_err(|_| corrupt("Invalid failure kind"))
            })
            .transpose()?,
        basis,
        outdated,
        explicit_request: connection.query_row(
            "SELECT explicit_request FROM inbox_proposals WHERE proposal_id=?1",
            [proposal_id],
            |r| r.get(0),
        )?,
        confirmed_by: connection
            .query_row(
                "SELECT confirmed_by FROM inbox_proposals WHERE proposal_id=?1",
                [proposal_id],
                |r| r.get::<_, Option<String>>(0),
            )?
            .map(|v| {
                serde_json::from_value::<InboxConfirmedBy>(serde_json::Value::String(v))
                    .map_err(|_| corrupt("Invalid confirmation author"))
            })
            .transpose()?,
        proposal_id: proposal_id.to_owned(),
        revision,
        origin: if origin == "automation" {
            ProjectWorkspaceInboxProposalOrigin::Automation
        } else if origin == "user" {
            ProjectWorkspaceInboxProposalOrigin::User
        } else {
            ProjectWorkspaceInboxProposalOrigin::Agent
        },
        state,
        page_ids: written.page_ids,
        batch_id: connection.query_row(
            "SELECT batch_id FROM inbox_proposals WHERE proposal_id=?1",
            [proposal_id],
            |r| r.get(0),
        )?,
        assigned_agent,
        action,
        kind: parse_kind(kind.as_deref())?,
        summary,
        rationale,
        produced_by,
        target_project_name,
        chat,
        failure_message,
        created_at,
        updated_at,
    }))
}

pub(super) fn read_chat(
    connection: &Connection,
    library_id: &str,
    session_id: &str,
) -> Result<Option<ProjectWorkspaceInboxChat>, StoreError> {
    Ok(connection
        .query_row(
            "SELECT session.id, session.project_id, project.name, session.no_thread_fallback_title, \
               COALESCE(binding.runtime_thread_id,thread.thread_id), thread.thread_name, \
               substr(COALESCE(thread.thread_preview, ''),1,240), \
               thread.status_type, thread.status_active_flags_json, EXISTS(SELECT 1 FROM member_session_unread attention JOIN local_profile_members local ON local.member_id=attention.member_id WHERE attention.session_id=session.id AND local.library_id=?2), session.archived, \
               binding.runtime_id \
             FROM project_sessions session \
             LEFT JOIN projects project ON project.id = session.project_id \
             LEFT JOIN project_session_execution_bindings binding ON binding.session_id=session.id \
             LEFT JOIN project_session_threads link ON link.session_id = session.id \
             LEFT JOIN codex_threads thread ON thread.thread_id = link.thread_id \
             WHERE session.id = ?1 AND (session.project_id IS NULL OR project.library_id = ?2)",
            params![session_id, library_id],
            |row| {
                let thread_id = row.get::<_, Option<String>>(4)?;
                let preview = super::task_window::bounded_preview(&row.get::<_, String>(6)?);
                let status = row.get::<_, Option<String>>(7)?.map(|status_type| {
                    thread_status(&status_type, &row.get::<_, String>(8)?)
                }).transpose()?;
                let execution_ref = row
                    .get::<_, Option<String>>(11)?
                    .zip(thread_id.clone())
                    .map(|(runtime_id, thread_id)| ProjectWorkspaceSessionExecutionRef {
                        runtime_id,
                        thread_id,
                    });
                Ok(ProjectWorkspaceInboxChat {
                    session_id: row.get(0)?,
                    project_id: row.get(1)?,
                    project_name: row.get(2)?,
                    display_title: super::read::project_session_display_title(
                        row.get::<_, Option<String>>(5)?.as_deref(),
                        thread_id.as_ref().map(|_| preview.as_str()),
                        &row.get::<_, String>(3)?,
                    ),
                    thread_id,
                    execution_ref,
                    status,
                    unread: row.get::<_, i64>(9)? == 1,
                    archived: row.get::<_, i64>(10)? == 1,
                })
            },
        )
        .optional()?)
}

fn thread_status(
    status_type: &str,
    active_flags: &str,
) -> rusqlite::Result<ProjectWorkspaceThreadStatus> {
    let status_type = match status_type {
        "notLoaded" => CodexThreadStatusType::NotLoaded,
        "idle" => CodexThreadStatusType::Idle,
        "systemError" => CodexThreadStatusType::SystemError,
        "active" => CodexThreadStatusType::Active,
        _ => return Err(rusqlite::Error::InvalidQuery),
    };
    let active_flags = serde_json::from_str::<Vec<CodexThreadActiveFlag>>(active_flags)
        .map_err(|_| rusqlite::Error::InvalidQuery)?;
    Ok(ProjectWorkspaceThreadStatus {
        status_type,
        active_flags,
    })
}

/// Open entries waiting for a suggestion, oldest first, from the Inbox of the oldest
/// one only, so one suggestion pass never routes across Inboxes.
pub(super) fn read_pending_suggestions(
    connection: &Connection,
    _context: &BoundModuleContext,
    library_id: &str,
    limit: u32,
) -> Result<Vec<ProjectWorkspaceInboxSuggestionInput>, StoreError> {
    let limit = i64::from(limit.clamp(1, MAX_BATCH));
    let page_ids = connection
        .prepare(
            "WITH waiting AS (\
               SELECT entry.page_id, entry.seq, intake.project_id AS scope_project_id FROM inbox_entries entry JOIN inbox_intake intake ON intake.page_id=entry.page_id \
               JOIN blocks block ON block.id = entry.page_id AND block.lifecycle = 'active' \
               WHERE entry.library_id = ?1 AND EXISTS(SELECT 1 FROM inbox_intake intake WHERE intake.page_id=entry.page_id AND intake.triage AND NOT intake.follow_up) \
                 AND entry.suggestion_state IN ('waiting','pending') AND entry.source_kind NOT IN ('automation','nodex')), \
             oldest AS (SELECT scope_project_id FROM waiting ORDER BY seq LIMIT 1) \
             SELECT waiting.page_id FROM waiting, oldest \
             WHERE waiting.scope_project_id IS oldest.scope_project_id \
             ORDER BY waiting.seq LIMIT ?2",
        )?
        .query_map(params![library_id, limit], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut entries = Vec::new();
    let mut count = 0;
    for frozen in frozen_suggestion_inputs(connection, library_id, &page_ids)? {
        if count + frozen.input.images.len() > MAX_SUGGESTION_IMAGES {
            break;
        }
        count += frozen.input.images.len();
        entries.push(frozen.input);
    }
    Ok(entries)
}

/// The durable envelope retains canonical content as well as the exact Agent projection.
/// This lets pickup verify the saved fingerprint without rereading an edited Page or File.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct FrozenSuggestionInput {
    pub input: ProjectWorkspaceInboxSuggestionInput,
    pub content: MessageContent,
}

pub(crate) fn frozen_input_for_content(
    connection: &Connection,
    library_id: &str,
    page_id: &str,
    content: MessageContent,
    image_offset: usize,
) -> Result<FrozenSuggestionInput, StoreError> {
    if content.markdown.len() > MAX_AGENT_BODY_BYTES {
        return Err(invalid("Inbox input exceeds the complete 64 KiB bound"));
    }
    let row = read_entry(connection, page_id, MAX_AGENT_BODY_BYTES)?;
    let reply_to = row
        .reply_to_page_id
        .as_deref()
        .map(|id| -> Result<InboxReplyContext, StoreError> {
            let body:String=connection.query_row("SELECT substr(COALESCE(materialization.markdown,''),1,65536) FROM inbox_answers answer JOIN pages page ON page.block_id=answer.page_id LEFT JOIN document_materializations materialization ON materialization.document_id=page.document_id WHERE answer.page_id=?1",[id],|r|r.get(0))?;
            Ok(InboxReplyContext{page_id:id.to_owned(),purpose:Some(NodexEntryPurpose::Answer),body,subject_session_id:None,subject_page_id:None})
        })
        .transpose()?;
    let input = ProjectWorkspaceInboxSuggestionInput {
        agent: read_assigned_agent(connection, library_id, page_id)?,
        handback: super::inbox::handback::context(connection, library_id, page_id)?,
        reply_to,
        page_id: page_id.to_owned(),
        page_key: crate::database::current_page_key_for_page(connection, library_id, page_id)?,
        body: agent_markdown(&content, &image_numbers(&content, image_offset), usize::MAX)?,
        images: content.images.clone(),
        source: source(connection, page_id, &row)?,
        kind: parse_kind(row.kind.as_deref())?,
        submitted_at: row.submitted_at.clone(),
        scope: scope_of(connection.query_row(
            "SELECT project_id FROM inbox_intake WHERE page_id=?1",
            [page_id],
            |r| r.get(0),
        )?),
        basis: ProjectWorkspaceInboxPageBasis {
            page_id: page_id.to_owned(),
            content_hash: content.fingerprint(),
        },
        title_provisional: is_provisional_title(&row.title, row.provisional_title.as_deref()),
    };
    Ok(FrozenSuggestionInput { input, content })
}

pub(super) fn frozen_suggestion_inputs(
    connection: &Connection,
    library_id: &str,
    pages: &[String],
) -> Result<Vec<FrozenSuggestionInput>, StoreError> {
    let mut offset = 0;
    let mut inputs = Vec::new();
    for page in pages {
        let content = read_message_content(connection, page, MessageContentLimit::Message)?;
        let frozen = frozen_input_for_content(connection, library_id, page, content, offset)?;
        offset += frozen.input.images.len();
        inputs.push(frozen);
    }
    Ok(inputs)
}

pub(super) fn suggestion_input(
    connection: &Connection,
    library_id: &str,
    page_id: &str,
) -> Result<ProjectWorkspaceInboxSuggestionInput, StoreError> {
    Ok(frozen_input_for_content(
        connection,
        library_id,
        page_id,
        read_message_content(connection, page_id, MessageContentLimit::Message)?,
        0,
    )?
    .input)
}

/// Small lexical hints let related older chats compete with recent activity. This does
/// not read transcripts or add a second search authority to Inbox.
fn context_search_terms(entries: &[ProjectWorkspaceInboxSuggestionInput]) -> Vec<String> {
    let mut terms = Vec::new();
    for entry in entries {
        let text = entry
            .body
            .chars()
            .take(4096)
            .collect::<String>()
            .to_lowercase();
        for word in text.split(|ch: char| !ch.is_alphanumeric()) {
            let chars = word.chars().collect::<Vec<_>>();
            if chars.len() < 3 {
                continue;
            }
            let candidates = if chars
                .iter()
                .all(|ch| ('\u{3400}'..='\u{9fff}').contains(ch))
            {
                chars
                    .windows(2)
                    .map(|pair| pair.iter().collect())
                    .collect::<Vec<String>>()
            } else if chars.len() <= 64 {
                vec![word.to_owned()]
            } else {
                vec![]
            };
            for term in candidates {
                if !terms.contains(&term) {
                    terms.push(term);
                }
                if terms.len() == 24 {
                    return terms;
                }
            }
        }
    }
    terms
}

fn member_can_review_intake(
    connection: &Connection,
    library: &str,
    member: &str,
    page: &str,
) -> Result<bool, StoreError> {
    Ok(connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM inbox_member_rows member_row WHERE member_row.member_id=?1 AND member_row.library_id=?2 AND member_row.page_id=?3 AND member_row.row_kind='intake' AND member_row.in_inbox=1)",
        params![member, library, page],
        |row| row.get(0),
    )?)
}

pub(super) fn read_dispatch_context(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    page_ids: &[String],
) -> Result<ProjectWorkspaceInboxDispatchContext, StoreError> {
    if page_ids.is_empty() || page_ids.len() > MAX_PROPOSAL_PAGES {
        return Err(invalid("Inbox dispatch context needs 1 to 16 entries"));
    }
    let member = crate::infrastructure::actors::requesting_member(connection, context)?;
    let mut intake = Vec::new();
    let mut turns = Vec::new();
    for page_id in page_ids {
        super::session_mutation::validate_id("page_id", page_id)?;
        if member_can_review_intake(connection, library_id, &member, page_id)? {
            intake.push(page_id.clone());
            continue;
        }
        let turn = super::inbox::reliable::turn_input(connection, library_id, &member, page_id)?
            .ok_or_else(|| super::inbox::not_found("Inbox entry is unavailable"))?;
        turns.push(turn);
    }
    let entries = frozen_suggestion_inputs(connection, library_id, &intake)?
        .into_iter()
        .map(|frozen| frozen.input)
        .collect::<Vec<_>>();
    // Messages of one Inbox keep its routing bounds. A batch can gather several Projects'.
    let mut scopes = entries
        .iter()
        .map(|entry| &entry.scope)
        .chain(turns.iter().map(|turn| &turn.scope));
    let scope = scopes.next().cloned().map(|first| {
        if scopes.all(|scope| *scope == first) {
            first
        } else {
            ProjectWorkspaceInboxScope::All
        }
    });
    let mut result = dispatch_context_for_inputs(connection, library_id, entries, turns, scope)?;
    let mut proposals = Vec::with_capacity(result.open_proposals.len());
    for proposal in result.open_proposals {
        let visible = !proposal.page_ids.is_empty()
            && proposal.page_ids.iter().try_fold(true, |visible, page| {
                if !visible {
                    return Ok::<_, StoreError>(false);
                }
                member_can_review_intake(connection, library_id, &member, page)
            })?;
        if visible {
            proposals.push(proposal);
        }
    }
    result.open_proposals = proposals;
    Ok(result)
}

/// Message inputs are immutable request evidence; routing targets remain live.
pub(super) fn dispatch_context_for_inputs(
    connection: &Connection,
    library_id: &str,
    entries: Vec<ProjectWorkspaceInboxSuggestionInput>,
    turns: Vec<ProjectWorkspaceInboxTurnInput>,
    scope: Option<ProjectWorkspaceInboxScope>,
) -> Result<ProjectWorkspaceInboxDispatchContext, StoreError> {
    let scope = scope
        .or_else(|| entries.first().map(|entry| entry.scope.clone()))
        .unwrap_or(ProjectWorkspaceInboxScope::Library);
    let all = scope == ProjectWorkspaceInboxScope::All;
    if !all
        && (entries.iter().any(|entry| entry.scope != scope)
            || turns.iter().any(|turn| turn.scope != scope))
    {
        return Err(invalid(
            "Messages from different Inboxes cannot be routed together",
        ));
    }
    // A Project's Inbox routes only inside its Project.
    let project_id = scope.project_id();
    let projects = connection
        .prepare(
            "WITH context_projects AS ( \
               SELECT project.id, project.name, substr(project.description,1,400) AS description, \
                 COALESCE(ordering.\"order\", 0) AS project_order \
               FROM projects project \
               LEFT JOIN project_order ordering ON ordering.project_id = project.id \
               WHERE project.library_id = ?1 AND project.lifecycle = 'active' \
                 AND (?3 IS NULL OR project.id = ?3) \
               ORDER BY project_order, project.id LIMIT ?2 \
             ) \
             SELECT project.id, project.name, project.description, source.root \
             FROM context_projects project \
             LEFT JOIN project_sources source ON source.project_id = project.id \
             ORDER BY project.project_order, project.id, source.\"order\", source.root",
        )?
        .query_map(
            params![library_id, MAX_CONTEXT_PROJECTS, project_id],
            |row| {
                Ok(ProjectWorkspaceInboxContextProject {
                    project_id: row.get(0)?,
                    name: row.get(1)?,
                    description: truncate_chars(
                        row.get::<_, String>(2)?.trim(),
                        MAX_CONTEXT_DESCRIPTION_CHARS,
                    ),
                    sources: row.get::<_, Option<String>>(3)?.into_iter().collect(),
                })
            },
        )?
        .try_fold(
            Vec::<ProjectWorkspaceInboxContextProject>::new(),
            |mut projects, project| {
                let project = project?;
                match projects.last_mut() {
                    Some(existing) if existing.project_id == project.project_id => {
                        existing.sources.extend(project.sources);
                    }
                    _ => projects.push(project),
                }
                Ok::<_, rusqlite::Error>(projects)
            },
        )?;
    let terms = serde_json::to_string(&context_search_terms(&entries))
        .map_err(|_| corrupt("Inbox context terms cannot be encoded"))?;
    let sessions = connection
        .prepare(
            "SELECT session.id, session.project_id, thread.thread_name, \
               substr(COALESCE(thread.thread_preview, ''),1,240), session.no_thread_fallback_title, \
               thread.status_type, thread.status_active_flags_json, \
               COALESCE(thread.recency_at,unixepoch(session.updated_at)*1000), \
               (SELECT count(*) FROM json_each(?4) term WHERE instr(lower( \
                 COALESCE(thread.thread_name,'') || ' ' || session.no_thread_fallback_title || ' ' || \
                 substr(COALESCE(thread.thread_preview,''),1,4000)),term.value)>0) AS relevance \
             FROM project_sessions session \
             LEFT JOIN project_session_execution_bindings binding ON binding.session_id=session.id \
             LEFT JOIN project_session_threads link ON link.session_id = session.id \
             LEFT JOIN codex_threads thread ON thread.thread_id = link.thread_id \
             LEFT JOIN projects project ON project.id = session.project_id \
             WHERE NOT EXISTS (SELECT 1 FROM nodex_decision_runs decision WHERE decision.session_id = session.id) AND NOT EXISTS (SELECT 1 FROM project_session_side_chats side WHERE side.session_id=session.id) AND session.archived = 0 AND COALESCE(thread.archived, 0) = 0 \
               AND (binding.runtime_thread_id IS NOT NULL OR thread.thread_id IS NOT NULL) \
               AND (session.project_id IS NULL OR (project.library_id = ?1 \
                 AND project.lifecycle = 'active')) \
               AND (?3 IS NULL OR session.project_id = ?3) \
             ORDER BY relevance DESC, COALESCE(thread.recency_at,unixepoch(session.updated_at)*1000) DESC, session.id LIMIT ?2",
        )?
        .query_map(
            params![library_id, MAX_CONTEXT_SESSIONS, project_id, terms],
            |row| {
                let preview = super::task_window::bounded_preview(&row.get::<_, String>(3)?);
                Ok(ProjectWorkspaceInboxContextSession {
                    session_id: row.get(0)?,
                    project_id: row.get(1)?,
                    title: super::read::project_session_display_title(
                        row.get::<_, Option<String>>(2)?.as_deref(),
                        Some(preview.as_str()),
                        &row.get::<_, String>(4)?,
                    ),
                    preview,
                    status: row
                        .get::<_, Option<String>>(5)?
                        .map(|status_type| thread_status(&status_type, &row.get::<_, String>(6)?))
                        .transpose()?,
                    recency_at: row.get(7)?,
                })
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let proposal_rows = connection
        .prepare(
            "SELECT proposal.proposal_id, proposal.action_json, proposal.summary \
             FROM inbox_proposals proposal \
             WHERE proposal.library_id = ?1 AND proposal.state = 'open' \
               AND EXISTS (SELECT 1 FROM inbox_proposal_pages link \
                 JOIN inbox_entries entry ON entry.page_id = link.page_id \
                 WHERE link.proposal_id = proposal.proposal_id \
                   AND (?4 OR entry.scope_project_id IS ?3)) \
             ORDER BY proposal.created_at DESC, proposal.proposal_id LIMIT ?2",
        )?
        .query_map(
            params![library_id, MAX_CONTEXT_PROPOSALS, project_id, all],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut open_proposals = Vec::with_capacity(proposal_rows.len());
    for (proposal_id, action_json, summary) in proposal_rows {
        let mut page_ids = proposal_page_ids(connection, &proposal_id)?;
        if page_ids.is_empty() {
            page_ids = connection
                .prepare("SELECT page_id FROM page_turn_replies WHERE proposal_id=?1")?
                .query_map([&proposal_id], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
        }
        let mut page_keys = Vec::new();
        for page_id in &page_ids {
            if let Some(key) =
                crate::database::current_page_key_for_page(connection, library_id, page_id)?
            {
                page_keys.push(key);
            }
        }
        open_proposals.push(ProjectWorkspaceInboxContextProposal {
            proposal_id,
            page_ids,
            page_keys,
            action: parse_action(&action_json)?,
            summary,
        });
    }
    // A returned message names the chat that returned it; whether to route it there again is
    // Nodex's judgement on the person's word, so that chat stays a destination.
    Ok(ProjectWorkspaceInboxDispatchContext {
        notes_outline: super::inbox::notes::outline(connection, library_id, project_id)?,
        scope,
        entries,
        turns,
        projects,
        sessions,
        open_proposals,
        batches: Vec::new(),
    })
}

/// The Session supplies capture provenance. The Member's Inbox supplies visibility
/// in the Page's current scope, even after the Page leaves triage or moves Project.
pub(super) fn read_session_follow_ups(
    connection: &Connection,
    library_id: &str,
    member_id: &str,
    session_id: &str,
) -> Result<Vec<SessionFollowUp>, StoreError> {
    super::session_mutation::validate_id("session_id", session_id)?;
    let now = super::inbox::snooze::now(connection)?;
    let mut candidates = connection.prepare(
        "SELECT page_id FROM inbox_entries
         WHERE library_id=?1 AND source_session_id=?2 AND source_kind='agent'
         ORDER BY seq DESC",
    )?;
    // Bind each Page directly so SQLite can seek through the Member Inbox view
    // without materializing the Library's Inbox rows.
    let deferred = deferred_sql("?4");
    let mut disposition = connection.prepare(&format!(
        "SELECT intake.stage, member_row.in_inbox,
                CASE WHEN member_row.in_inbox AND intake.recovery THEN proposal.failure_message END,
                CASE WHEN {DELIVERING_SQL} THEN proposal.dispatch_session_id END,
                active.session_id, note.page_id IS NOT NULL,
                (SELECT json_object('until',deferral.until_at) FROM inbox_member_rows rows {DEFERRAL_JOIN}
                 WHERE rows.page_id=?1 AND rows.library_id=?2 AND rows.member_id=?3
                   AND rows.row_kind IN ('intake','turn') AND {deferred} LIMIT 1)
         FROM inbox_member_rows member_row
         JOIN inbox_intake intake ON intake.page_id=?1
         JOIN inbox_entries entry ON entry.page_id=?1
         LEFT JOIN inbox_proposals proposal ON proposal.proposal_id=entry.current_proposal_id
         LEFT JOIN page_active_chats active ON active.page_id=?1
         LEFT JOIN inbox_note_saves note ON note.page_id=?1
         WHERE member_row.page_id=?1 AND member_row.library_id=?2 AND member_row.member_id=?3
           AND member_row.row_kind='intake'"
    ))?;

    let mut items = Vec::new();
    for page_id in candidates.query_map(params![library_id, session_id], |row| {
        row.get::<_, String>(0)
    })? {
        let page_id = page_id?;
        let Some((stage, waiting, failure, delivering, active, note_saved, snoozed)) = disposition
            .query_row(params![page_id, library_id, member_id, now], |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, bool>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, bool>(5)?,
                    row.get::<_, Option<String>>(6)?,
                ))
            })
            .optional()?
        else {
            continue;
        };
        // Share the Inbox title and Status projection without loading the preview body.
        let entry = read_entry(connection, &page_id, 0)?;
        use SessionFollowUpState::*;
        let state = match (
            stage.as_deref(),
            snoozed,
            failure,
            waiting,
            delivering,
            active,
        ) {
            (Some("done" | "canceled"), ..) => Done,
            (_, Some(snooze), ..) => Snoozed {
                until: serde_json::from_str::<serde_json::Value>(&snooze)
                    .map_err(|_| corrupt("Inbox deferral is invalid"))?["until"]
                    .as_str()
                    .map(str::to_owned),
            },
            (_, _, Some(message), ..) => Failed { message },
            (_, _, _, true, ..) => Waiting,
            (_, _, _, _, Some(session_id), _) => Delivering { session_id },
            (_, _, _, _, _, Some(session_id)) => InChat { session_id },
            _ if note_saved && entry.parent_kind != "data_source" => Notes,
            _ => Held,
        };
        items.push(SessionFollowUp {
            page_key: crate::database::current_page_key_for_page(connection, library_id, &page_id)?,
            basis: message_basis(connection, &page_id)?,
            title: truncate_chars(&entry.title, 512),
            run_id: entry.source_run_id,
            submitted_at: entry.submitted_at,
            status: entry.page_status,
            state,
            page_id,
        });
        if items.len() == MAX_SESSION_FOLLOW_UPS {
            break;
        }
    }
    Ok(items)
}

/// Confirmed chat dispatches awaiting host delivery, oldest confirmation first.
pub(super) fn read_dispatch_outbox(
    connection: &Connection,
    _context: &BoundModuleContext,
    library_id: &str,
    limit: u32,
) -> Result<Vec<ProjectWorkspaceInboxDispatchWork>, StoreError> {
    let limit = i64::from(limit.clamp(1, MAX_BATCH));
    let rows = connection
        .prepare(&format!(
            "SELECT proposal.proposal_id, proposal.revision, proposal.action_json, \
               proposal.dispatch_session_id, session.project_id, \
               COALESCE(proposal.dispatch_thread_id,binding.runtime_thread_id,link.thread_id), proposal.attempt, \
               proposal.confirmed_at, thread.status_type, thread.status_active_flags_json, \
               thread.agent_backend_driver \
             FROM inbox_proposals proposal \
             LEFT JOIN project_sessions session ON session.id = proposal.dispatch_session_id \
             LEFT JOIN project_session_execution_bindings binding ON binding.session_id=proposal.dispatch_session_id \
             LEFT JOIN project_session_threads link ON link.session_id = proposal.dispatch_session_id \
             LEFT JOIN codex_threads thread \
               ON thread.thread_id = COALESCE(link.thread_id, proposal.dispatch_thread_id) \
             WHERE proposal.library_id = ?1 AND {DELIVERING_SQL} \
             ORDER BY proposal.confirmed_at, proposal.proposal_id LIMIT ?2"
        ))?
        .query_map(params![library_id, limit], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, i64>(6)?,
                row.get::<_, String>(7)?,
                match row.get::<_, Option<String>>(8)? {
                    Some(status_type) => {
                        Some(thread_status(&status_type, &row.get::<_, String>(9)?)?)
                    }
                    None => None,
                },
                row.get::<_, Option<String>>(10)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut work = Vec::with_capacity(rows.len());
    let mut encoded_bytes = 0;
    for (
        proposal_id,
        revision,
        action_json,
        session_id,
        project_id,
        thread_id,
        attempt,
        confirmed_at,
        thread_status,
        thread_backend_kind,
    ) in rows
    {
        let mut page_ids = proposal_page_ids(connection, &proposal_id)?;
        if page_ids.is_empty() {
            page_ids = connection
                .prepare("SELECT page_id FROM page_turn_replies WHERE proposal_id=?1")?
                .query_map([&proposal_id], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
        }
        let mut page_keys = Vec::new();
        for page_id in &page_ids {
            if let Some(key) =
                crate::database::current_page_key_for_page(connection, library_id, page_id)?
            {
                page_keys.push(key);
            }
        }
        let item = ProjectWorkspaceInboxDispatchWork {
            skill_invocations: super::inbox::reliable::read_handoff_json(
                connection,
                &proposal_id,
                "skill_invocations_json",
            )?
            .unwrap_or_default(),
            question_response: super::inbox::reliable::read_handoff_json(
                connection,
                &proposal_id,
                "question_response_json",
            )?,
            final_text: connection
                .query_row(
                    "SELECT final_text FROM inbox_handoffs WHERE proposal_id=?1",
                    [&proposal_id],
                    |row| row.get(0),
                )
                .optional()?,
            images: super::inbox::reliable::read_handoff_json(
                connection,
                &proposal_id,
                "images_json",
            )?
            .unwrap_or_default(),
            launch_id: super::inbox::reliable::stored_handoff_identity(
                connection,
                &proposal_id,
                "launch",
            )?,
            message_id: super::inbox::reliable::stored_handoff_identity(
                connection,
                &proposal_id,
                "message",
            )?,
            execution_selection: super::inbox::reliable::read_handoff_json(
                connection,
                &proposal_id,
                "execution_selection_json",
            )?,
            target_execution_ref: super::inbox::reliable::read_handoff_json(
                connection,
                &proposal_id,
                "target_execution_ref_json",
            )?,
            failure_kind: connection
                .query_row(
                    "SELECT failure_kind FROM inbox_proposals WHERE proposal_id=?1",
                    [&proposal_id],
                    |row| row.get::<_, Option<String>>(0),
                )?
                .map(|value| {
                    serde_json::from_value(serde_json::Value::String(value))
                        .map_err(|_| corrupt("Invalid Inbox failure kind"))
                })
                .transpose()?,
            proposal_id,
            revision,
            action: parse_action(&action_json)?,
            session_id,
            project_id,
            thread_id,
            page_ids,
            page_keys,
            attempt,
            confirmed_at,
            thread_status,
            thread_backend_kind,
        };
        let bytes = serde_json::to_vec(&item)
            .map_err(|_| corrupt("Inbox delivery cannot be encoded"))?
            .len();
        if !work.is_empty() && encoded_bytes + bytes > 12 * 1024 * 1024 {
            break;
        }
        encoded_bytes += bytes;
        work.push(item);
    }
    Ok(work)
}

fn parse_suggestion_state(value: &str) -> Result<ProjectWorkspaceInboxSuggestionState, StoreError> {
    match value {
        "none" => Ok(ProjectWorkspaceInboxSuggestionState::None),
        "waiting" => Ok(ProjectWorkspaceInboxSuggestionState::Waiting),
        "pending" => Ok(ProjectWorkspaceInboxSuggestionState::Pending),
        "settled" => Ok(ProjectWorkspaceInboxSuggestionState::Settled),
        "failed" => Ok(ProjectWorkspaceInboxSuggestionState::Failed),
        _ => Err(corrupt("Stored Inbox suggestion state is invalid")),
    }
}

fn parse_proposal_state(value: &str) -> Result<ProjectWorkspaceInboxProposalState, StoreError> {
    match value {
        "open" => Ok(ProjectWorkspaceInboxProposalState::Open),
        "superseded" => Ok(ProjectWorkspaceInboxProposalState::Superseded),
        "dismissed" => Ok(ProjectWorkspaceInboxProposalState::Dismissed),
        "dispatching" => Ok(ProjectWorkspaceInboxProposalState::Dispatching),
        "completed" => Ok(ProjectWorkspaceInboxProposalState::Completed),
        "failed" => Ok(ProjectWorkspaceInboxProposalState::Failed),
        _ => Err(corrupt("Stored Inbox proposal state is invalid")),
    }
}

fn count(value: i64) -> Result<u32, StoreError> {
    u32::try_from(value).map_err(|_| corrupt("Inbox count is invalid"))
}

/// Search the complete eligible Session collection before applying the cursor window.
pub(super) fn read_chat_targets(
    connection: &Connection,
    library_id: &str,
    member: &str,
    commit_head: i64,
    scope: &ProjectWorkspaceInboxScope,
    query: &str,
    request: &CollectionWindowRequest,
) -> Result<CollectionWindow<ProjectWorkspaceInboxChat>, StoreError> {
    let project_id = scope_project(scope)?;
    if query.len() > 512 {
        return Err(invalid("Chat search is too long"));
    }
    let query = query.trim();
    let normalized = normalize_request(request)?;
    let fingerprint = cursor::query_fingerprint(&("inbox_chat_targets_v4", member, scope, query))?;
    let subject = CollectionCursorSubject {
        kind: "inbox_chat_targets",
        library_id,
        query_fingerprint: &fingerprint,
    };
    let after = normalized
        .after
        .map(|value| cursor::decode(connection, value, subject))
        .transpose()?
        .map(|(direction, coordinate)| {
            let [
                KeysetValue::Integer { value: priority },
                KeysetValue::Integer { value: rank },
            ] = coordinate.values.as_slice()
            else {
                return Err(invalid("Chat cursor is incompatible"));
            };
            if direction != CursorDirection::Forward {
                return Err(invalid("Chat cursor is incompatible"));
            }
            Ok((*priority, *rank, coordinate.stable_id))
        })
        .transpose()?;
    let searching = !query.is_empty();
    let (after_priority, after_id, query_limit) = if searching {
        (None, None, -1)
    } else {
        let (priority, id) = after.as_ref().map_or((None, None), |(priority, _, id)| {
            (Some(*priority), Some(id.as_str()))
        });
        (priority, id, normalized.first as i64 + 1)
    };
    let order = if project_id.is_some() {
        "project_priority, id"
    } else {
        "id"
    };
    let rows = connection
        .prepare(&format!(
            "WITH eligible AS (
               SELECT session.id, CASE WHEN ?2 IS NULL OR session.project_id = ?2 THEN 0 ELSE 1 END AS project_priority,
                      COALESCE(thread.thread_name, ''), session.no_thread_fallback_title,
                      COALESCE(thread.thread_preview, '')
               FROM project_sessions session
               LEFT JOIN projects project ON project.id = session.project_id
               LEFT JOIN project_session_execution_bindings binding ON binding.session_id = session.id
               LEFT JOIN project_session_threads link ON link.session_id = session.id
               LEFT JOIN codex_threads thread ON thread.thread_id = link.thread_id
               WHERE NOT EXISTS (SELECT 1 FROM project_session_side_chats side WHERE side.session_id = session.id)
                 AND NOT EXISTS (SELECT 1 FROM nodex_decision_runs decision WHERE decision.session_id = session.id)
                 AND session.archived = 0
                 AND (session.project_id IS NULL OR (project.library_id = ?1 AND project.lifecycle = 'active'))
                 AND (binding.runtime_thread_id IS NOT NULL OR thread.thread_id IS NOT NULL)
             )
             SELECT * FROM eligible
             WHERE ?3 IS NULL OR (project_priority, id) > (?3, ?4)
             ORDER BY {order} LIMIT ?5",
        ))?
        .query_map(params![library_id, project_id, after_priority, after_id, query_limit], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    use nodex_search_kernel::TextKind::{LongText, Metadata};
    let fields = rows
        .iter()
        .map(|(_, _, name, fallback, preview)| {
            vec![
                (name.as_str(), Metadata),
                (fallback.as_str(), Metadata),
                (preview.as_str(), LongText),
            ]
        })
        .collect::<Vec<_>>();
    let mut hits = nodex_search_kernel::match_text_rows(query, &fields);
    if searching && project_id.is_some() {
        // Keep search rank and Session ID order within each group of matching chats.
        hits.sort_by_key(|hit| rows[hit.index].1);
    }
    let candidates = hits
        .into_iter()
        .map(|hit| (&rows[hit.index].0, rows[hit.index].1, hit.rank as i64))
        .filter(|&(id, priority, rank)| {
            after.as_ref().is_none_or(|(after_priority, after_rank, after_id)| {
                (priority, rank, id) > (*after_priority, *after_rank, after_id)
            })
        })
        .take(normalized.first + 1)
        .map(|(id, priority, rank)| {
            let mut chat = read_chat(connection, library_id, id)?
                .ok_or_else(|| corrupt("Chat disappeared during read"))?;
            chat.unread = connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM member_session_unread WHERE member_id = ?1 AND session_id = ?2)",
                params![member, id],
                |row| row.get(0),
            )?;
            Ok(WindowCandidate {
                coordinate: KeysetCoordinate {
                    values: vec![
                        KeysetValue::Integer { value: priority },
                        KeysetValue::Integer { value: rank },
                    ],
                    stable_id: id.clone(),
                },
                item: chat,
            })
        })
        .collect::<Result<Vec<_>, StoreError>>()?;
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

pub(super) fn read_message(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    page_id: &str,
) -> Result<ProjectWorkspaceInboxItem, StoreError> {
    let mut item = read_single_entry(connection, context, library_id, page_id)?
        .ok_or_else(|| super::inbox::not_found("Inbox entry is unavailable"))?;
    if item.body_truncated {
        // Keep room for the view model and JSON string escaping on a remote channel.
        let markdown = connection.query_row(
            "SELECT CASE WHEN octet_length(body.markdown) <= 512 * 1024 THEN body.markdown END \
             FROM pages page LEFT JOIN document_materializations body ON body.document_id = page.document_id \
             WHERE page.block_id = ?1",
            [page_id],
            |row| row.get::<_, Option<String>>(0),
        )?;
        if let Some(markdown) = markdown {
            item.body = markdown;
            item.body_truncated = false;
        }
    }
    Ok(item)
}

#[cfg(test)]
mod tests {
    use super::super::test_support::{apply, seeded_workspace};
    use super::*;
    use nodex_core_contracts::workspace::ProjectWorkspaceIntent;

    #[test]
    fn edited_large_inbox_pages_admit_only_bounded_body_text_before_decoding() {
        let workspace = seeded_workspace();
        apply(
            &workspace.module,
            "large-capture",
            ProjectWorkspaceIntent::SendInboxMessage {
                require_confirmation: false,
                suggest_on_request: false,
                agent: None,
                start: None,
                reply_to_page_id: None,
                expected_store_epoch: None,
                page_id: "page:large".into(),
                document_id: "document:large".into(),
                body: "Initial message".into(),
                title: None,
                project_id: None,
            },
        );
        // Scale is the subject: ordinary captured Pages may grow long after capture.
        workspace.kernel.writer().call(|connection| {
            let huge="界".repeat(1_000_000);
            connection.execute("UPDATE document_materializations SET markdown=?1,plain_text=?1 WHERE document_id='document:large'",[huge])?;
            let fingerprint=message_basis(connection,"page:large")?;
            assert_eq!(fingerprint.content_hash,MessageContent { markdown: "界".repeat(1_000_000), images: Vec::new() }.fingerprint());
            assert!(suggestion_input(connection,"library-1","page:large").is_err());
            connection.execute("UPDATE document_materializations SET markdown=markdown || 'changed',plain_text=plain_text || 'changed' WHERE document_id='document:large'",[])?;
            assert_ne!(message_basis(connection,"page:large")?,fingerprint);
            connection.execute("UPDATE document_materializations SET markdown=substr(markdown,1,1000000),plain_text=substr(plain_text,1,1000000) WHERE document_id='document:large'",[])?;
            for budget in [MAX_STREAM_BODY_BYTES,MAX_AGENT_BODY_BYTES] {
                let row=read_entry(connection,"page:large",budget)?;
                assert!(row.markdown.is_none(),"oversized Markdown never crosses the SQL read boundary");
                assert!(row.plain_text.len()<=budget*4);assert!(row.source_body_truncated);
                let (body,truncated)=bounded_utf8(&row.plain_text,budget);
                assert!(truncated);assert!(body.len()<=budget);assert!(!body.is_empty());
                assert!(body.chars().all(|value|value=='界'));
            }
            Ok(())
        }).expect("bounded reads");
    }
}
