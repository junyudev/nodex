//! The Member's mixed Inbox is the selection boundary for a tidy.
use super::*;
use crate::workspace::inbox_content::MessageContent;
use crate::workspace::inbox_read::{DEFERRAL_JOIN, deferred_sql};
use std::collections::BTreeMap;

enum Row {
    Intake(String, MessageContent),
    Turn(Box<ProjectWorkspaceInboxTurnInput>),
}

impl Row {
    fn page(&self) -> &str {
        match self {
            Self::Intake(page, _) => page,
            Self::Turn(input) => &input.page_id,
        }
    }

    fn images(&self) -> usize {
        match self {
            Self::Intake(_, content) => content.images.len(),
            Self::Turn(_) => 0,
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn request(
    connection: &Connection,
    context: &BoundModuleContext,
    library: &str,
    request_id: &str,
    scope: &ProjectWorkspaceInboxScope,
    instruction: Option<&str>,
    page_ids: Option<&[String]>,
    now: &str,
) -> Result<(InboxTidyResult, WorkspaceMutationEffects), StoreError> {
    require_decision_authority(context)?;
    validate_id("request_id", request_id)?;
    if let Some(project) = scope.project_id() {
        validate_id("project_id", project)?;
    }
    let instruction = instruction.map(str::trim).filter(|text| !text.is_empty());
    if instruction.is_some_and(|text| text.chars().count() > 2000) {
        return Err(invalid(
            "The tidy instruction must fit within 2,000 characters",
        ));
    }
    if let Some(pages) = page_ids {
        for page in pages {
            validate_id("page_id", page)?;
        }
    }
    let member = crate::infrastructure::actors::requesting_member(connection, context)?;
    let selected = page_ids.map(encode).transpose()?;
    let refresh = instruction.is_some() || page_ids.is_some();
    let deferred = deferred_sql("?6");
    let candidates = connection.prepare(&format!(
        "SELECT rows.page_id,rows.project_id,rows.row_kind,rows.episode,entry.current_proposal_id,
           entry.suggestion_request_id
         FROM inbox_member_rows rows {DEFERRAL_JOIN}
         JOIN page_turn_episodes episode ON episode.page_id=rows.page_id
         LEFT JOIN inbox_entries entry ON entry.page_id=rows.page_id AND rows.row_kind='intake'
         WHERE rows.library_id=?1 AND rows.member_id=?2 AND rows.in_inbox=1 AND (?3 OR rows.project_id IS ?4)
           AND CASE WHEN ?5 IS NULL THEN rows.place='inbox' ELSE rows.page_id IN (SELECT value FROM json_each(?5)) END
           AND NOT {deferred}
           AND ((rows.row_kind='intake' AND entry.source_kind NOT IN ('automation','nodex')
                 AND (?5 IS NOT NULL OR NOT entry.suggest_on_request)
                 AND json_extract(episode.signature,'$[1]')='triage'
                 AND EXISTS(SELECT 1 FROM inbox_intake intake WHERE intake.page_id=rows.page_id AND intake.triage))
             OR (rows.row_kind='turn' AND json_extract(episode.signature,'$[1]')<>'approval'))
         ORDER BY rows.sort_at,rows.row_id"
    ))?.query_map(params![library,member,matches!(scope, ProjectWorkspaceInboxScope::All),scope.project_id(),selected,snooze::normalize_time(now)?],
        |r| Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,String>(2)?,
        r.get::<_,String>(3)?,r.get::<_,Option<String>>(4)?,r.get::<_,Option<String>>(5)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut chunks = BTreeMap::<Option<String>, Vec<Row>>::new();
    let mut previous_requests = BTreeSet::new();
    for (page, project, kind, episode, proposal, intake_request) in candidates {
        let row = if kind == "intake" {
            if has_in_flight_dispatch(connection, std::slice::from_ref(&page))?
                || (!refresh
                    && (intake_request
                        .as_deref()
                        .map(|id| pending(connection, library, id))
                        .transpose()?
                        .unwrap_or(false)
                        || current_proposal(connection, library, proposal.as_deref())?))
            {
                continue;
            }
            let content =
                match read_message_content(connection, &page, MessageContentLimit::Message) {
                    Ok(content) if content.require_suggestion_budget().is_ok() => content,
                    Ok(_) => continue,
                    Err(error) if error.code == StoreErrorCode::InvalidInput => continue,
                    Err(error) => return Err(error),
                };
            previous_requests.extend(intake_request);
            Row::Intake(page, content)
        } else {
            if !refresh {
                let advice = turn_advice::current(connection, &member, &page, &episode)?;
                let (state, _) = turn_advice::request_state(
                    connection,
                    library,
                    &member,
                    &page,
                    &episode,
                    advice.is_some(),
                )?;
                if advice.is_some() || state == ProjectWorkspaceInboxSuggestionState::Pending {
                    continue;
                }
            }
            let Some(input) = turn_input(connection, library, &member, &page)? else {
                continue;
            };
            if !turn_advice::advisable(input.turn.reason) {
                continue;
            }
            previous_requests.extend(replaceable_turn_requests(
                connection, &member, &page, &episode,
            )?);
            Row::Turn(Box::new(input))
        };
        chunks.entry(project).or_default().push(row);
    }

    let mut effects = simple_effects("inbox_request_tidy", now);
    for id in previous_requests {
        effects.page_ids.extend(affected_pages(connection, &id)?);
        supersede_request(connection, &id, now)?;
    }
    clear_superseded_pointers(connection, now)?;

    let mut result = InboxTidyResult {
        request_ids: vec![],
        page_ids: vec![],
    };
    for (project, rows) in chunks {
        let mut rows = rows.into_iter().peekable();
        while let Some(first) = rows.next() {
            let mut images = first.images();
            let mut batch = vec![first];
            while batch.len() < MAX_PROPOSAL_PAGES
                && rows
                    .peek()
                    .is_some_and(|row| images + row.images() <= MAX_SUGGESTION_IMAGES)
            {
                let row = rows.next().expect("peeked tidy row");
                images += row.images();
                batch.push(row);
            }
            let id = format!("{request_id}:{}", result.request_ids.len() + 1);
            result
                .page_ids
                .extend(batch.iter().map(|row| row.page().to_owned()));
            insert_request(
                connection,
                library,
                &id,
                project.as_deref(),
                &member,
                instruction,
                batch,
                now,
            )?;
            result.request_ids.push(id);
        }
    }
    effects.page_ids.extend(result.page_ids.iter().cloned());
    effects.page_ids.sort();
    effects.page_ids.dedup();
    Ok((result, effects))
}

fn pending(connection: &Connection, library: &str, id: &str) -> Result<bool, StoreError> {
    Ok(connection.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM inbox_suggestion_requests WHERE {} AND request_id=?2)",
            pending_request_filter()
        ),
        params![library, id],
        |r| r.get(0),
    )?)
}

fn current_proposal(
    connection: &Connection,
    library: &str,
    id: Option<&str>,
) -> Result<bool, StoreError> {
    let Some(id) = id else { return Ok(false) };
    let live: bool = connection.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM inbox_proposals
         WHERE library_id=?1 AND proposal_id=?2 AND state='open'
           AND proposal_id NOT IN ({STALE_ADVICE}))"
        ),
        params![library, id],
        |r| r.get(0),
    )?;
    if !live {
        return Ok(false);
    }
    let proposal = require_proposal(connection, library, id)?;
    Ok(current_basis(connection, &proposal.page_ids)?
        .iter()
        .all(|basis| proposal.basis.contains(basis)))
}

pub(in crate::workspace) fn turn_input(
    connection: &Connection,
    library: &str,
    member: &str,
    page: &str,
) -> Result<Option<ProjectWorkspaceInboxTurnInput>, StoreError> {
    let visible = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM inbox_member_rows WHERE library_id=?1 AND member_id=?2 AND page_id=?3 AND row_kind='turn')",
        params![library,member,page], |r| r.get::<_,bool>(0),
    )?;
    if !visible {
        return Ok(None);
    }
    let item =
        super::super::super::inbox_projection::item(connection, library, page, "turn", member)?;
    let item =
        super::super::super::inbox_read::project_member_item(connection, library, member, item)?;
    let turn = item
        .turn
        .ok_or_else(|| corrupt("Inbox Turn is unavailable"))?;
    Ok(Some(ProjectWorkspaceInboxTurnInput {
        page_id: item.page_id,
        page_key: item.page_key,
        title: item.title,
        page_status: item.page_status,
        scope: item.scope,
        turn: turn.turn,
        body: item.body,
        options: turn.options,
        active_chat: turn.active_chat,
        pull_request_url: turn.pull_request_url,
    }))
}

#[allow(clippy::too_many_arguments)]
fn insert_request(
    connection: &Connection,
    library: &str,
    id: &str,
    project: Option<&str>,
    member: &str,
    instruction: Option<&str>,
    rows: Vec<Row>,
    now: &str,
) -> Result<(), StoreError> {
    validate_id("request_id", id)?;
    let mut inputs = Vec::new();
    let mut turns = Vec::new();
    let mut offset = 0;
    for row in rows {
        match row {
            Row::Intake(page, content) => {
                let images = content.images.len();
                inputs.push(super::super::super::inbox_read::frozen_input_for_content(
                    connection, library, &page, content, offset,
                )?);
                offset += images;
            }
            Row::Turn(input) => turns.push(input),
        }
    }
    let basis = inputs
        .iter()
        .map(|frozen| &frozen.input.basis)
        .collect::<Vec<_>>();
    connection.execute(
        "INSERT INTO inbox_suggestion_requests(request_id,library_id,scope_project_id,mode,state,basis_json,created_at,updated_at,inputs_json,instruction,member_id)
         VALUES (?1,?2,?3,'tidy','pending',?4,?5,?5,?6,?7,?8)",
        params![id,library,project,encode(&basis)?,now,encode(&inputs)?,instruction,member],
    )?;
    attach_intake(
        connection,
        id,
        inputs.iter().map(|input| input.input.page_id.as_str()),
        now,
    )?;
    for (position, input) in turns.into_iter().enumerate() {
        connection.execute(
            "INSERT INTO inbox_suggestion_request_turns(request_id,page_id,episode,position,input_json) VALUES(?1,?2,?3,?4,?5)",
            params![id,input.page_id,input.turn.episode,position as i64,encode(&input)?],
        )?;
    }
    Ok(())
}

pub(super) fn inputs(
    connection: &Connection,
    id: &str,
) -> Result<Vec<ProjectWorkspaceInboxTurnInput>, StoreError> {
    let rows = connection.prepare(
        "SELECT page_id,episode,input_json FROM inbox_suggestion_request_turns WHERE request_id=?1 ORDER BY position"
    )?.query_map([id], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter()
        .map(|(page, episode, raw)| {
            let input: ProjectWorkspaceInboxTurnInput = serde_json::from_str(&raw)
                .map_err(|_| corrupt("Saved Turn input is unreadable"))?;
            if input.page_id != page || input.turn.episode != episode {
                return Err(corrupt("Saved Turn input does not match its request basis"));
            }
            Ok(input)
        })
        .collect()
}

pub(super) fn affected_pages(connection: &Connection, id: &str) -> Result<Vec<String>, StoreError> {
    Ok(connection
        .prepare(
            "SELECT page_id FROM inbox_suggestion_request_pages WHERE request_id=?1
         UNION SELECT page_id FROM inbox_suggestion_request_turns WHERE request_id=?1",
        )?
        .query_map([id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

fn replaceable_turn_requests(
    connection: &Connection,
    member: &str,
    page: &str,
    episode: &str,
) -> Result<Vec<String>, StoreError> {
    Ok(connection.prepare(
        "SELECT request_id FROM inbox_suggestion_request_turns turn JOIN inbox_suggestion_requests request USING(request_id)
         WHERE turn.page_id=?1 AND turn.episode=?2 AND request.member_id=?3 AND request.state IN ('pending','failed')"
    )?.query_map(params![page,episode,member], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
}
