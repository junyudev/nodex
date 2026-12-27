use nodex_core_contracts::collection::{
    CollectionWindowAuthority, CollectionWindowRequest, MAX_COLLECTION_WINDOW_JSON_BYTES,
};
use nodex_core_contracts::workspace::{
    CodexThreadActiveFlag, CodexThreadStatusType, MAX_PROJECT_WORKSPACE_TASK_LANES,
    ProjectWorkspaceSessionExecutionRef, ProjectWorkspaceSessionSummary, ProjectWorkspaceTaskLane,
    ProjectWorkspaceTaskLibraryScope, ProjectWorkspaceTaskLifecycle, ProjectWorkspaceTaskOrder,
    ProjectWorkspaceTaskPlacementScope, ProjectWorkspaceTaskRow, ProjectWorkspaceTaskSummary,
    ProjectWorkspaceTaskThreadSummary, ProjectWorkspaceTaskWindow, ProjectWorkspaceThreadStatus,
};
use rusqlite::functions::FunctionFlags;
use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, params, params_from_iter};

use crate::domain::agent_backend::binding_from_storage;
use crate::infrastructure::collection_window::{
    WindowCandidate, assemble_with_budget, normalize_request,
};
use crate::infrastructure::cursor::{
    self, CollectionCursorSubject, CursorDirection, KeysetCoordinate, KeysetValue,
};
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

/// Whether a root chat lists as a task of its own. Expects a `session` row and its
/// left-joined linked `thread`.
pub(super) const ROOT_CHAT_SQL: &str = "NOT EXISTS (SELECT 1 FROM project_session_side_chats side WHERE side.session_id = session.id) \
     AND NOT EXISTS (SELECT 1 FROM nodex_decision_runs decision WHERE decision.session_id = session.id) \
     AND (thread.thread_id IS NULL OR thread.parent_thread_id IS NULL)";

/// Clock and script Cron runs remain in Automations until someone continues their chat.
pub(super) const CHAT_LIST_AUTOMATION_SQL: &str = "NOT EXISTS (
     SELECT 1 FROM pending_historical_automation_runs pending WHERE pending.session_id = session.id
   ) AND (
     EXISTS (SELECT 1 FROM automation_run_session_adoptions adopted WHERE adopted.session_id = session.id)
     OR NOT EXISTS (
       SELECT 1 FROM automation_execution_runs run
       JOIN automations definition ON definition.automation_id = run.automation_id
       WHERE run.session_id = session.id AND definition.kind = 'cron' AND definition.trigger_kind IN ('clock','script')
     )
   )";

pub(crate) fn require_root_chat_session(
    connection: &Connection,
    session_id: &str,
) -> Result<(), StoreError> {
    let root = connection.query_row(
        &format!(
            "SELECT {ROOT_CHAT_SQL} FROM project_sessions session
                  LEFT JOIN project_session_threads link ON link.session_id = session.id
                  LEFT JOIN codex_threads thread ON thread.thread_id = link.thread_id
                  WHERE session.id = ?1"
        ),
        [session_id],
        |row| row.get::<_, bool>(0),
    )?;
    if !root {
        return Err(invalid("A historical run requires a root chat"));
    }
    Ok(())
}

/// The chat `session` lists in the Library `library` (an SQL expression): it is outside every
/// Project, or its Project is not archived.
/// Whether the chat `session` sits in one of the Library's custom Sections by a person's own
/// placement, rather than through its Project. `library` is a SQL expression.
pub(super) fn placed_in_custom_section_sql(library: &str) -> String {
    format!(
        "EXISTS (SELECT 1 FROM workspace_sidebar_section_items item \
           JOIN workspace_sidebar_sections section \
             ON section.library_id = item.library_id \
            AND section.section_id = item.section_id \
           WHERE item.session_id = session.id AND item.library_id = {library} \
             AND section.kind = 'custom' AND section.lifecycle = 'active')"
    )
}

pub(super) fn listed_in_library_sql(library: &str) -> String {
    format!(
        "(session.project_id IS NULL OR EXISTS (\
           SELECT 1 FROM projects project \
           WHERE project.id = session.project_id AND project.library_id = {library} \
             AND project.lifecycle <> 'archived'))"
    )
}

pub(super) const TASK_SUMMARY_COLUMNS: &str = "session.id AS session_id, session.project_id, \
             session.no_thread_fallback_title, session.activity_at, {pinned}, \
             {pinned_order}, session.archived, session.archived_at, {unread}, \
             session.created_at, session.updated_at, \
             thread.thread_id, thread.project_id, thread.forked_from_id, \
             thread.parent_thread_id, thread.thread_name, thread.thread_source, \
             thread.service_name, thread.agent_nickname, thread.agent_role, thread.agent_path, \
             substr(thread.thread_preview, 1, 1024), thread.model_id, \
             thread.reasoning_effort, thread.service_tier, \
             thread.agent_backend_driver, \
             thread.agent_backend_instance_id, \
             thread.execution_host_id, thread.cwd, thread.managed_worktree_path, \
             thread.projectless_output_directory, thread.projectless_workspace_browser_root, \
             thread.status_type, \
             thread.status_active_flags_json, thread.archived, thread.created_at, \
             thread.updated_at, thread.recency_at, thread.linked_at, \
             (SELECT execution.runtime_id FROM project_session_execution_bindings execution WHERE execution.session_id = session.id), \
             (SELECT execution.runtime_thread_id FROM project_session_execution_bindings execution WHERE execution.session_id = session.id), {snooze}, \
             EXISTS(SELECT 1 FROM managed_chats managed WHERE managed.session_id = session.id) AS managed, \
             {settled_at} AS settled_at, {attention_at} AS attention_at";

pub(super) fn lifecycle_predicate(
    lifecycle: ProjectWorkspaceTaskLifecycle,
    settled_at: &str,
) -> String {
    match lifecycle {
        ProjectWorkspaceTaskLifecycle::All => String::new(),
        ProjectWorkspaceTaskLifecycle::Open => format!("AND {settled_at} IS NULL"),
        ProjectWorkspaceTaskLifecycle::Settled => format!("AND {settled_at} IS NOT NULL"),
    }
}

/// Task columns as one reader sees them: their own attention and whether they may manage the chat
/// or stop its work.
pub(super) fn summary_columns(member_parameter: usize) -> String {
    use super::member_attention::{
        attention_at_sql, pinned_order_sql, pinned_sql, settled_at_sql, snooze_sql,
        unread_from_side_chat_sql, unread_sql, woke_at_sql,
    };
    let member = format!("?{member_parameter}");
    format!(
        "{}, {} AS can_manage, {} AS can_stop, {}, {}, session.manual_rank, {}",
        TASK_SUMMARY_COLUMNS
            .replace("{pinned_order}", &pinned_order_sql("session.id", &member))
            .replace("{pinned}", &pinned_sql("session.id", &member))
            .replace("{unread}", &unread_sql("session.id", &member))
            .replace("{snooze}", &snooze_sql("session.id", &member))
            .replace("{settled_at}", &settled_at_sql("session.id", &member))
            .replace("{attention_at}", &attention_at_sql("session")),
        super::chat_stewardship::may_manage_sql("session.id", &member),
        super::chat_stewardship::may_stop_sql(
            "session.id",
            &super::chat_stewardship::current_run_sql("session.id"),
            &member,
        ),
        super::chat_folder::SUMMARY_COLUMN,
        woke_at_sql("session.id", &member),
        unread_from_side_chat_sql("session.id", &member),
    )
}

const MAX_PREVIEW_UTF16: usize = 240;
const MAX_PREVIEW_BYTES: usize = 1_024;
const COUNT_FIELD_JSON_BYTES: usize = ",\"total_count\":4294967295".len();

/// Which chats one task list shows, and in what order.
#[derive(Clone, Copy)]
pub(super) struct TaskListing<'a> {
    pub(super) project_id: Option<&'a str>,
    pub(super) library_scope: Option<&'a ProjectWorkspaceTaskLibraryScope>,
    pub(super) include_archived: bool,
    pub(super) placement_scope: ProjectWorkspaceTaskPlacementScope,
    pub(super) lifecycle: ProjectWorkspaceTaskLifecycle,
    pub(super) order: ProjectWorkspaceTaskOrder,
    pub(super) query: Option<&'a str>,
}

pub(super) fn read_task_rows(
    connection: &Connection,
    library_id: &str,
    member: &str,
    session_ids: &[String],
) -> Result<Vec<ProjectWorkspaceTaskRow>, StoreError> {
    const MAX_ROWS: usize = 64;
    const MAX_PAGES_PER_ROW: usize = 16;
    if session_ids.len() > MAX_ROWS {
        return Err(invalid("A task row read asks for at most 64 chats"));
    }
    for id in session_ids {
        validate_id(id, "session_id")?;
    }
    let ids = serde_json::to_string(session_ids)
        .map_err(|_| invalid("Task row identities are invalid"))?;
    let columns = summary_columns(3);
    let page_turn = super::page_turn::chat_turn_column("session.id", "?2", "?3");
    let wait = super::waits::session_wait_column("session.id");
    let listed = listed_in_library_sql("?2");
    let custom_section = placed_in_custom_section_sql("?2");
    let visible = super::chat_stewardship::visible_draft_sql("session", "?3");
    let mut statement = connection.prepare(&format!(
        "SELECT {columns}, {page_turn}, {wait}, ({ROOT_CHAT_SQL} AND {CHAT_LIST_AUTOMATION_SQL}
             AND {listed}) AS listed, NOT {custom_section} AS builtin, side.source_session_id
         FROM json_each(?1) requested
         CROSS JOIN project_sessions session ON session.id = requested.value
         LEFT JOIN project_session_threads link ON link.session_id = session.id
         LEFT JOIN codex_threads thread ON thread.thread_id = link.thread_id
         LEFT JOIN project_session_side_chats side ON side.session_id = session.id
         WHERE {visible} AND (session.project_id IS NULL OR EXISTS (
           SELECT 1 FROM projects project WHERE project.id = session.project_id AND project.library_id = ?2
         ))"
    ))?;
    let mut pages = connection.prepare(
        "SELECT relation.page_id FROM project_session_pages relation
         JOIN pages page ON page.block_id = relation.page_id AND page.library_id = ?2
         WHERE relation.session_id = ?1 ORDER BY relation.page_id LIMIT ?3",
    )?;
    let mut result = Vec::with_capacity(session_ids.len());
    for row in statement.query_map(params![ids, library_id, member], |row| {
        let side_chat_source_id: Option<String> = row.get("source_session_id")?;
        let task = task_summary_from_row(row, 0)?;
        Ok(ProjectWorkspaceTaskRow {
            side_chat_title: side_chat_source_id
                .as_ref()
                .map(|_| task.session.no_thread_fallback_title.clone()),
            task,
            listed: row.get("listed")?,
            builtin: row.get("builtin")?,
            side_chat_source_id,
            page_ids: Vec::new(),
            has_more_pages: false,
        })
    })? {
        let mut row = row?;
        row.page_ids = pages
            .query_map(
                params![
                    row.task.session.id,
                    library_id,
                    (MAX_PAGES_PER_ROW + 1) as i64
                ],
                |row| row.get(0),
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        row.has_more_pages = row.page_ids.len() > MAX_PAGES_PER_ROW;
        row.page_ids.truncate(MAX_PAGES_PER_ROW);
        result.push(row);
    }
    Ok(result)
}

pub(super) fn read_task_window(
    connection: &Connection,
    library_id: &str,
    member: &str,
    commit_head: i64,
    listing: TaskListing<'_>,
    request: &CollectionWindowRequest,
) -> Result<ProjectWorkspaceTaskWindow, StoreError> {
    read_task_window_in_scope(
        connection,
        library_id,
        member,
        commit_head,
        listing,
        false,
        request,
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn read_task_lanes(
    connection: &Connection,
    library_id: &str,
    member: &str,
    commit_head: i64,
    project_id: Option<&str>,
    library_scope: Option<&ProjectWorkspaceTaskLibraryScope>,
    lanes: &[ProjectWorkspaceTaskLane],
) -> Result<Vec<ProjectWorkspaceTaskWindow>, StoreError> {
    if lanes.is_empty() || lanes.len() > MAX_PROJECT_WORKSPACE_TASK_LANES {
        return Err(invalid(&format!(
            "A task lane read asks for 1 to {MAX_PROJECT_WORKSPACE_TASK_LANES} lanes"
        )));
    }
    lanes
        .iter()
        .map(|lane| {
            read_task_window(
                connection,
                library_id,
                member,
                commit_head,
                TaskListing {
                    project_id,
                    library_scope,
                    include_archived: lane.include_archived.unwrap_or(false),
                    placement_scope: lane.placement_scope,
                    lifecycle: lane.lifecycle,
                    order: lane.order,
                    query: lane.query.as_deref(),
                },
                &lane.window,
            )
        })
        .collect()
}

pub(super) fn read_pinned_task_window(
    connection: &Connection,
    library_id: &str,
    member: &str,
    commit_head: i64,
    include_archived: bool,
    request: &CollectionWindowRequest,
) -> Result<ProjectWorkspaceTaskWindow, StoreError> {
    read_task_window_in_scope(
        connection,
        library_id,
        member,
        commit_head,
        TaskListing {
            project_id: None,
            library_scope: None,
            include_archived,
            placement_scope: ProjectWorkspaceTaskPlacementScope::All,
            lifecycle: ProjectWorkspaceTaskLifecycle::All,
            order: ProjectWorkspaceTaskOrder::Activity,
            query: None,
        },
        true,
        request,
    )
}

fn read_task_window_in_scope(
    connection: &Connection,
    library_id: &str,
    member: &str,
    commit_head: i64,
    listing: TaskListing<'_>,
    pinned_only: bool,
    request: &CollectionWindowRequest,
) -> Result<ProjectWorkspaceTaskWindow, StoreError> {
    let TaskListing {
        project_id,
        library_scope,
        include_archived,
        placement_scope,
        lifecycle,
        order,
        query,
    } = listing;
    if library_scope.is_some() && project_id.is_some() {
        return Err(invalid(
            "A Library task list cannot also name a single Project",
        ));
    }
    if order == ProjectWorkspaceTaskOrder::Settlement
        && lifecycle != ProjectWorkspaceTaskLifecycle::Settled
    {
        return Err(invalid("Only settled chats can be ordered by settlement"));
    }
    if !pinned_only && let Some(project_id) = project_id {
        validate_id(project_id, "project_id")?;
        let exists = connection.query_row(
            "SELECT count(*) FROM projects \
             WHERE id = ?1 AND library_id = ?2 AND lifecycle <> 'archived'",
            params![project_id, library_id],
            |row| row.get::<_, i64>(0),
        )?;
        if exists != 1 {
            return Err(not_found("Project task lane is unavailable"));
        }
    }
    let places = match library_scope {
        Some(ProjectWorkspaceTaskLibraryScope::Chosen {
            project_ids,
            projectless,
        }) => Some(("chosen", project_ids, *projectless)),
        Some(ProjectWorkspaceTaskLibraryScope::Except {
            project_ids,
            projectless,
        }) => Some(("except", project_ids, *projectless)),
        _ => None,
    };
    let places = places
        .map(|(kind, project_ids, projectless)| {
            if project_ids.is_empty() && !projectless {
                return Err(invalid(
                    "A filtered Library scope must name at least one place",
                ));
            }
            for id in project_ids {
                validate_id(id, "project_id")?;
            }
            let mut ids = project_ids.iter().map(String::as_str).collect::<Vec<_>>();
            ids.sort_unstable();
            if ids.windows(2).any(|pair| pair[0] == pair[1]) {
                return Err(invalid("A filtered Library scope names each Project once"));
            }
            Ok((kind, ids, projectless))
        })
        .transpose()?;
    let query = query.map(str::trim).filter(|query| !query.is_empty());
    if query.is_some_and(|query| query.chars().count() > 200) {
        return Err(invalid("Task listing query exceeds 200 characters"));
    }
    let query = query.map(caseless::default_case_fold_str);
    let normalized = normalize_request(request)?;
    // Pins and settlement order each Member's lanes, so a cursor belongs to its reader.
    let fingerprint = cursor::query_fingerprint(&(
        "workspace_task_window_v12",
        member,
        project_id,
        library_scope.is_some(),
        &places,
        pinned_only,
        include_archived,
        placement_scope,
        lifecycle,
        order,
        &query,
    ))?;
    let subject = CollectionCursorSubject {
        kind: if pinned_only {
            "workspace_pinned_tasks"
        } else {
            "workspace_tasks"
        },
        library_id,
        query_fingerprint: &fingerprint,
    };
    let coordinate = normalized
        .after
        .map(|encoded| cursor::decode(connection, encoded, subject))
        .transpose()?
        .map(|(direction, coordinate)| {
            if direction != CursorDirection::Forward || coordinate.values.len() != 2 {
                return Err(invalid("Workspace task cursor is incompatible"));
            }
            let [
                KeysetValue::Integer { value: pin_bucket },
                KeysetValue::Integer { value: lane_order },
            ] = coordinate.values.as_slice()
            else {
                return Err(invalid("Workspace task cursor coordinate is invalid"));
            };
            Ok((*pin_bucket, *lane_order, coordinate.stable_id))
        })
        .transpose()?;
    let scope_parameter = match &places {
        Some((_, ids, _)) => SqlValue::Text(serde_json::json!(ids).to_string()),
        None => project_id.map_or(SqlValue::Null, |id| SqlValue::Text(id.to_owned())),
    };
    let mut parameters = vec![
        scope_parameter,
        SqlValue::Text(library_id.to_owned()),
        SqlValue::Integer(i64::from(include_archived)),
    ];
    parameters.push(SqlValue::Text(member.to_owned()));
    let member_parameter = "?4";
    let search_predicate = if let Some(query) = query {
        register_task_search(connection)?;
        parameters.push(SqlValue::Text(query));
        format!(
            "AND task_matches_query(thread.thread_name, substr(thread.thread_preview, 1, {MAX_PREVIEW_UTF16}), session.no_thread_fallback_title, ?5)"
        )
    } else {
        String::new()
    };
    let placement_predicate = match placement_scope {
        ProjectWorkspaceTaskPlacementScope::All => String::new(),
        ProjectWorkspaceTaskPlacementScope::Builtin => {
            format!("AND NOT {}", placed_in_custom_section_sql("?2"))
        }
    };
    let pinned = super::member_attention::pinned_sql("session.id", member_parameter);
    let settled_at = super::member_attention::settled_at_sql("session.id", member_parameter);
    let scope_predicate = if pinned_only {
        pinned.clone()
    } else {
        match library_scope {
            Some(ProjectWorkspaceTaskLibraryScope::Chosen { project_ids, .. })
                if project_ids.is_empty() => "session.project_id IS NULL",
            Some(ProjectWorkspaceTaskLibraryScope::Chosen { projectless: true, .. }) => {
                "(session.project_id IS NULL OR session.project_id IN (SELECT value FROM json_each(?1)))"
            }
            Some(ProjectWorkspaceTaskLibraryScope::Chosen { projectless: false, .. }) => {
                "session.project_id IN (SELECT value FROM json_each(?1))"
            }
            Some(ProjectWorkspaceTaskLibraryScope::Except { projectless: true, .. }) => {
                "(session.project_id IS NOT NULL AND session.project_id NOT IN (SELECT value FROM json_each(?1)))"
            }
            Some(ProjectWorkspaceTaskLibraryScope::Except { projectless: false, .. }) => {
                "(session.project_id IS NULL OR session.project_id NOT IN (SELECT value FROM json_each(?1)))"
            }
            Some(ProjectWorkspaceTaskLibraryScope::All) => "1",
            None => "((?1 IS NULL AND session.project_id IS NULL) OR session.project_id = ?1)",
        }
        .to_owned()
    };
    let lifecycle_predicate = lifecycle_predicate(lifecycle, &settled_at);
    let own_draft = super::chat_stewardship::visible_draft_sql("session", member_parameter);
    let pinned_order = super::member_attention::pinned_order_sql("session.id", member_parameter);
    let pinned_first = format!("CASE WHEN {pinned} THEN 0 ELSE 1 END");
    let by_pin_then = |rest: &str| {
        format!(
            "CASE WHEN {pinned} THEN COALESCE({pinned_order}, 9223372036854775807) ELSE {rest} END"
        )
    };
    let (bucket, lane_order) = match order {
        ProjectWorkspaceTaskOrder::Activity => (pinned_first, by_pin_then("-session.activity_at")),
        ProjectWorkspaceTaskOrder::Attention => (
            pinned_first,
            by_pin_then(&format!(
                "-{}",
                super::member_attention::attention_at_sql("session")
            )),
        ),
        ProjectWorkspaceTaskOrder::Manual => (
            format!("CASE WHEN {pinned} THEN 0 WHEN session.manual_rank IS NULL THEN 1 ELSE 2 END"),
            by_pin_then(
                "CASE WHEN session.manual_rank IS NOT NULL THEN session.manual_rank ELSE -session.activity_at END",
            ),
        ),
        // Pinned chats are never settled, so a settled list has no pin bucket.
        ProjectWorkspaceTaskOrder::Settlement => ("0".to_owned(), format!("-{settled_at}")),
    };
    let library_predicate = listed_in_library_sql("?2");
    let listing_sql = format!(
        "FROM project_sessions session \
         LEFT JOIN project_session_threads link ON link.session_id = session.id \
         LEFT JOIN codex_threads thread ON thread.thread_id = link.thread_id \
         WHERE {ROOT_CHAT_SQL} AND {CHAT_LIST_AUTOMATION_SQL} AND {scope_predicate} AND {library_predicate} \
           AND (?3 = 1 OR session.archived = 0) AND {own_draft} \
           {lifecycle_predicate} {placement_predicate} {search_predicate}"
    );
    let total_count = connection.query_row(
        &format!("SELECT count(*) {listing_sql}"),
        params_from_iter(&parameters),
        |row| row.get(0),
    )?;
    let cursor_predicate = if let Some((pin_bucket, lane_order, stable_id)) = coordinate {
        let bucket = parameters.len() + 1;
        let order = bucket + 1;
        let id = order + 1;
        parameters.extend([
            SqlValue::Integer(pin_bucket),
            SqlValue::Integer(lane_order),
            SqlValue::Text(stable_id),
        ]);
        format!(
            "WHERE pin_bucket > ?{bucket} \
               OR (pin_bucket = ?{bucket} AND lane_order > ?{order}) \
               OR (pin_bucket = ?{bucket} AND lane_order = ?{order} AND session_id > ?{id})"
        )
    } else {
        String::new()
    };
    parameters.push(SqlValue::Integer(
        i64::try_from(normalized.first + 1)
            .map_err(|_| invalid("Workspace task window size is invalid"))?,
    ));
    let limit_parameter = parameters.len();
    let task_columns = summary_columns(4);
    let page_turn =
        super::page_turn::chat_turn_column("window_rows.session_id", "?2", member_parameter);
    let wait = super::waits::session_wait_column("window_rows.session_id");
    let sql = format!(
        "WITH task_rows AS (\
           SELECT {task_columns}, {bucket} AS pin_bucket, {lane_order} AS lane_order \
           {listing_sql}\
         ), window_rows AS MATERIALIZED (\
           SELECT * FROM task_rows {cursor_predicate} \
           ORDER BY pin_bucket, lane_order, session_id LIMIT ?{limit_parameter}\
         ) \
         SELECT window_rows.*, {page_turn}, {wait} FROM window_rows ORDER BY pin_bucket, lane_order, session_id"
    );
    let rows = connection
        .prepare(&sql)?
        .query_map(params_from_iter(parameters.iter()), task_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let candidates = rows
        .into_iter()
        .map(|(task, pin_bucket, lane_order)| WindowCandidate {
            coordinate: KeysetCoordinate {
                values: vec![
                    KeysetValue::Integer { value: pin_bucket },
                    KeysetValue::Integer { value: lane_order },
                ],
                stable_id: task.session.id.clone(),
            },
            item: task,
        });
    let window = assemble_with_budget(
        candidates,
        normalized.first,
        CollectionWindowAuthority {
            projection_revision: commit_head,
        },
        MAX_COLLECTION_WINDOW_JSON_BYTES - COUNT_FIELD_JSON_BYTES,
        |coordinate| {
            cursor::mint(
                connection,
                subject,
                CursorDirection::Forward,
                coordinate.clone(),
            )
        },
    )?;
    Ok(ProjectWorkspaceTaskWindow {
        items: window.items,
        next_cursor: window.next_cursor,
        authority: window.authority,
        total_count,
    })
}

/// Match the same title and bounded preview the task summary reports, with literal Unicode
/// substring matching. SQLite's lower() only folds ASCII.
fn register_task_search(connection: &Connection) -> rusqlite::Result<()> {
    connection.create_scalar_function(
        "task_matches_query",
        4,
        FunctionFlags::SQLITE_DETERMINISTIC | FunctionFlags::SQLITE_DIRECTONLY,
        |context| {
            let name: Option<String> = context.get(0)?;
            let preview: Option<String> = context.get(1)?;
            let fallback: String = context.get(2)?;
            let query: String = context.get(3)?;
            let preview = preview.as_deref().map(bounded_preview);
            let title = super::read::project_session_display_title(
                name.as_deref(),
                preview.as_deref(),
                &fallback,
            );
            Ok(caseless::default_case_fold_str(&title).contains(&query)
                || preview.is_some_and(|preview| {
                    caseless::default_case_fold_str(&preview).contains(&query)
                }))
        },
    )
}

pub(super) fn task_summary_from_row(
    row: &rusqlite::Row<'_>,
    offset: usize,
) -> rusqlite::Result<ProjectWorkspaceTaskSummary> {
    let thread_id = row.get::<_, Option<String>>(offset + 11)?;
    let thread = thread_id
        .map(
            |thread_id| -> rusqlite::Result<ProjectWorkspaceTaskThreadSummary> {
                let status_type = match row.get::<_, String>(offset + 32)?.as_str() {
                    "notLoaded" => Ok(CodexThreadStatusType::NotLoaded),
                    "idle" => Ok(CodexThreadStatusType::Idle),
                    "systemError" => Ok(CodexThreadStatusType::SystemError),
                    "active" => Ok(CodexThreadStatusType::Active),
                    _ => Err(rusqlite::Error::InvalidQuery),
                }?;
                let active_flags = serde_json::from_str::<Vec<CodexThreadActiveFlag>>(
                    &row.get::<_, String>(offset + 33)?,
                )
                .map_err(|_| rusqlite::Error::InvalidQuery)?;
                Ok(ProjectWorkspaceTaskThreadSummary {
                    thread_id,
                    project_id: row.get(offset + 12)?,
                    session_id: row.get(offset)?,
                    forked_from_id: row.get(offset + 13)?,
                    parent_thread_id: row.get(offset + 14)?,
                    thread_name: row.get(offset + 15)?,
                    thread_source: row.get(offset + 16)?,
                    service_name: row.get(offset + 17)?,
                    agent_nickname: row.get(offset + 18)?,
                    agent_role: row.get(offset + 19)?,
                    agent_path: row.get(offset + 20)?,
                    thread_preview: bounded_preview(&row.get::<_, String>(offset + 21)?),
                    model_id: row.get(offset + 22)?,
                    reasoning_effort: row.get(offset + 23)?,
                    service_tier: row.get(offset + 24)?,
                    backend_binding: binding_from_storage(
                        row.get(offset + 25)?,
                        row.get(offset + 26)?,
                    )
                    .map_err(|_| rusqlite::Error::InvalidQuery)?,
                    execution_host_id: row.get(offset + 27)?,
                    cwd: row.get(offset + 28)?,
                    managed_worktree_path: row.get(offset + 29)?,
                    projectless_output_directory: row.get(offset + 30)?,
                    projectless_workspace_browser_root: row.get(offset + 31)?,
                    status: ProjectWorkspaceThreadStatus {
                        status_type,
                        active_flags,
                    },
                    archived: row.get::<_, i64>(offset + 34)? == 1,
                    created_at: row.get(offset + 35)?,
                    updated_at: row.get(offset + 36)?,
                    recency_at: row.get(offset + 37)?,
                    linked_at: row.get(offset + 38)?,
                })
            },
        )
        .transpose()?;
    let fallback_title = row.get::<_, String>(offset + 2)?;
    let display_title = super::read::project_session_display_title(
        thread
            .as_ref()
            .and_then(|thread| thread.thread_name.as_deref()),
        thread.as_ref().map(|thread| thread.thread_preview.as_str()),
        &fallback_title,
    );
    let task = ProjectWorkspaceTaskSummary {
        manual_rank: row.get(offset + 49)?,
        session: ProjectWorkspaceSessionSummary {
            decision_run_kind: None,
            id: row.get(offset)?,
            project_id: row.get(offset + 1)?,
            no_thread_fallback_title: fallback_title,
            display_title,
            activity_at: row.get(offset + 3)?,
            pinned: row.get::<_, i64>(offset + 4)? == 1,
            managed: row.get(offset + 42)?,
            pinned_order: row.get(offset + 5)?,
            archived: row.get::<_, i64>(offset + 6)? == 1,
            archived_at: row.get(offset + 7)?,
            unread: row.get::<_, i64>(offset + 8)? == 1,
            unread_from_side_chat: row.get(offset + 50)?,
            snooze: super::member_attention::snooze_from_row(row, offset + 41)?,
            woke_at: row.get(offset + 48)?,
            page_turn: super::page_turn::chat_turn_from_row(row)?,
            settled_at: row.get(offset + 43)?,
            attention_at: row.get(offset + 44)?,
            can_manage: row.get(offset + 45)?,
            can_stop: row.get(offset + 46)?,
            folder: super::chat_folder::decode_summary(row, offset + 47)?,
            wait: super::waits::session_wait_from_row(row)?,
            thread_id: row.get(offset + 11)?,
            execution_ref: row
                .get::<_, Option<String>>(offset + 39)?
                .zip(row.get::<_, Option<String>>(offset + 40)?)
                .map(
                    |(runtime_id, thread_id)| ProjectWorkspaceSessionExecutionRef {
                        runtime_id,
                        thread_id,
                    },
                ),
            created_at: row.get(offset + 9)?,
            updated_at: row.get(offset + 10)?,
        },
        thread,
    };
    Ok(task)
}

fn task_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<(ProjectWorkspaceTaskSummary, i64, i64)> {
    Ok((
        task_summary_from_row(row, 0)?,
        row.get("pin_bucket")?,
        row.get("lane_order")?,
    ))
}

pub(crate) fn bounded_preview(value: &str) -> String {
    let mut utf16 = 0;
    let mut bytes = 0;
    value
        .chars()
        .take_while(|character| {
            let next_utf16 = utf16 + character.len_utf16();
            let next_bytes = bytes + character.len_utf8();
            if next_utf16 > MAX_PREVIEW_UTF16 || next_bytes > MAX_PREVIEW_BYTES {
                return false;
            }
            utf16 = next_utf16;
            bytes = next_bytes;
            true
        })
        .collect()
}

fn validate_id(value: &str, label: &str) -> Result<(), StoreError> {
    if !value.is_empty() && value.trim() == value && value.len() <= 512 {
        return Ok(());
    }
    Err(invalid(&format!("{label} is invalid")))
}

fn invalid(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
}

fn not_found(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::NotFound, message, false)
}

#[cfg(test)]
mod tests {
    use nodex_core_contracts::collection::CollectionWindowRequest;
    use nodex_core_contracts::workspace::{
        ProjectSessionIntent, ProjectWorkspaceIntent, ProjectWorkspaceRead,
        ProjectWorkspaceReadValue, ProjectWorkspaceSidebarSectionItemRef,
        ProjectWorkspaceThreadLane, ProjectWorkspaceThreadMoveMetadataPatch,
        ProjectWorkspaceThreadPatch, ProjectWorkspaceThreadPlacement,
    };

    use super::*;
    use crate::workspace::test_support::{
        apply, context, create_project, create_session_thread, read, seeded_workspace,
    };

    fn task_window(
        workspace: &crate::workspace::test_support::TestWorkspace,
        project_id: Option<&str>,
        after: Option<String>,
        first: u32,
    ) -> ProjectWorkspaceTaskWindow {
        task_window_with_placement(
            workspace,
            project_id,
            after,
            first,
            ProjectWorkspaceTaskPlacementScope::All,
        )
    }

    fn manual_task_window(
        workspace: &crate::workspace::test_support::TestWorkspace,
        project_id: Option<&str>,
        after: Option<String>,
        first: u32,
    ) -> ProjectWorkspaceTaskWindow {
        let ProjectWorkspaceReadValue::TaskWindow { tasks } = read(
            &workspace.module,
            ProjectWorkspaceRead::TaskWindow {
                project_id: project_id.map(str::to_owned),
                library_scope: None,
                include_archived: Some(false),
                placement_scope: ProjectWorkspaceTaskPlacementScope::All,
                lifecycle: Default::default(),
                order: nodex_core_contracts::workspace::ProjectWorkspaceTaskOrder::Manual,
                query: None,
                window: CollectionWindowRequest {
                    after,
                    first: Some(first),
                },
            },
        ) else {
            panic!("task window")
        };
        tasks
    }

    fn task_window_with_placement(
        workspace: &crate::workspace::test_support::TestWorkspace,
        project_id: Option<&str>,
        after: Option<String>,
        first: u32,
        placement_scope: ProjectWorkspaceTaskPlacementScope,
    ) -> ProjectWorkspaceTaskWindow {
        let ProjectWorkspaceReadValue::TaskWindow { tasks } = read(
            &workspace.module,
            ProjectWorkspaceRead::TaskWindow {
                project_id: project_id.map(str::to_owned),
                library_scope: None,
                include_archived: Some(false),
                placement_scope,
                lifecycle: Default::default(),
                order: Default::default(),
                query: None,
                window: CollectionWindowRequest {
                    after,
                    first: Some(first),
                },
            },
        ) else {
            panic!("task window read");
        };
        tasks
    }

    #[test]
    fn builtin_task_windows_filter_section_placements_before_paging_and_scope_cursors() {
        let workspace = seeded_workspace();
        let module = &workspace.module;
        apply(
            module,
            "create-section",
            ProjectWorkspaceIntent::CreateSidebarSection {
                section_id: "section:work".to_owned(),
                name: "Work".to_owned(),
                initial_item: None,
            },
        );
        for index in 0..51 {
            apply(
                module,
                &format!("create-section-draft-{index}"),
                ProjectWorkspaceIntent::CreateSessionInSidebarSection {
                    session_id: format!("session:draft:{index}"),
                    section_id: "section:work".to_owned(),
                    title: format!("Section draft {index}"),
                    initial_page_ids: vec![],
                },
            );
        }
        for name in ["inbox", "other"] {
            create_session_thread(
                module,
                &format!("create-{name}"),
                &format!("session:{name}"),
                &format!("thread:{name}"),
                Some("project:default"),
                100,
            );
            apply(
                module,
                &format!("move-{name}-to-chats"),
                ProjectWorkspaceIntent::MoveThread {
                    thread_id: format!("thread:{name}"),
                    source: ProjectWorkspaceThreadLane::Project {
                        project_id: "project:default".to_owned(),
                    },
                    target: ProjectWorkspaceThreadLane::Projectless,
                    placement: ProjectWorkspaceThreadPlacement::Start,
                    metadata: ProjectWorkspaceThreadMoveMetadataPatch::default(),
                    workspace_transition: None,
                    runtime_workspace_roots: None,
                },
            );
        }

        let generic_first = task_window(&workspace, None, None, 50);
        assert_eq!(generic_first.items.len(), 50);
        assert!(generic_first.next_cursor.is_some());
        let generic_next = task_window(&workspace, None, generic_first.next_cursor.clone(), 50);
        let all_ids = generic_first
            .items
            .iter()
            .chain(&generic_next.items)
            .map(|task| task.session.id.as_str())
            .collect::<Vec<_>>();
        assert_eq!(all_ids.len(), 53);
        assert!(all_ids.contains(&"session:inbox"));
        assert!(all_ids.contains(&"session:draft:50"));

        let builtin = task_window_with_placement(
            &workspace,
            None,
            None,
            50,
            ProjectWorkspaceTaskPlacementScope::Builtin,
        );
        assert_eq!(builtin.items.len(), 2);
        assert!(builtin.next_cursor.is_none());
        assert!(
            builtin
                .items
                .iter()
                .any(|task| task.session.id == "session:inbox")
        );
        let first = task_window_with_placement(
            &workspace,
            None,
            None,
            1,
            ProjectWorkspaceTaskPlacementScope::Builtin,
        );
        let next = task_window_with_placement(
            &workspace,
            None,
            first.next_cursor.clone(),
            1,
            ProjectWorkspaceTaskPlacementScope::Builtin,
        );
        assert_eq!(next.items.len(), 1);
        assert_ne!(first.items[0].session.id, next.items[0].session.id);
        assert!(next.next_cursor.is_none());

        // One lane read returns each lane exactly as its own task window read would.
        let lane = |placement_scope| ProjectWorkspaceTaskLane {
            include_archived: Some(false),
            placement_scope,
            lifecycle: Default::default(),
            order: Default::default(),
            query: None,
            window: CollectionWindowRequest {
                after: None,
                first: Some(50),
            },
        };
        let ProjectWorkspaceReadValue::TaskWindows { lanes } = read(
            module,
            ProjectWorkspaceRead::TaskWindows {
                project_id: None,
                library_scope: None,
                lanes: vec![
                    lane(ProjectWorkspaceTaskPlacementScope::All),
                    lane(ProjectWorkspaceTaskPlacementScope::Builtin),
                ],
            },
        ) else {
            panic!("task lanes read");
        };
        let ids = |window: &ProjectWorkspaceTaskWindow| {
            window
                .items
                .iter()
                .map(|task| task.session.id.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            lanes.iter().map(ids).collect::<Vec<_>>(),
            vec![ids(&generic_first), ids(&builtin)]
        );
        assert!(lanes[0].next_cursor.is_some());
        assert!(lanes[1].next_cursor.is_none());
        for count in [0, MAX_PROJECT_WORKSPACE_TASK_LANES + 1] {
            let rejected = module
                .read(
                    &context(),
                    nodex_core_contracts::ModuleReadRequest {
                        contract_version: nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                        read: ProjectWorkspaceRead::TaskWindows {
                            project_id: None,
                            library_scope: None,
                            lanes: vec![lane(ProjectWorkspaceTaskPlacementScope::All); count],
                        },
                    },
                )
                .expect_err("lane count is bounded");
            assert_eq!(
                rejected.code,
                nodex_core_contracts::CoreErrorCode::InvalidInput
            );
        }
        for (placement_scope, after) in [
            (ProjectWorkspaceTaskPlacementScope::All, first.next_cursor),
            (
                ProjectWorkspaceTaskPlacementScope::Builtin,
                generic_first.next_cursor,
            ),
        ] {
            assert!(
                module
                    .read(
                        &context(),
                        nodex_core_contracts::ModuleReadRequest {
                            contract_version:
                                nodex_core_contracts::PROJECT_WORKSPACE_CONTRACT_VERSION,
                            read: ProjectWorkspaceRead::TaskWindow {
                                project_id: None,
                                library_scope: None,
                                include_archived: Some(false),
                                placement_scope,
                                lifecycle: Default::default(),
                                order: Default::default(),
                                query: None,
                                window: CollectionWindowRequest {
                                    after,
                                    first: Some(1)
                                },
                            },
                        }
                    )
                    .is_err()
            );
        }

        // Project-scoped pickers retain direct Section Sessions too.
        create_session_thread(
            module,
            "create-project-chat",
            "session:project",
            "thread:project",
            Some("project:default"),
            200,
        );
        apply(module, "place-project-chat", ProjectWorkspaceIntent::MoveSidebarSectionItem {
            item: ProjectWorkspaceSidebarSectionItemRef::Session { session_id: "session:project".to_owned() },
            section_id: Some("section:work".to_owned()),
            placement: nodex_core_contracts::workspace::ProjectWorkspaceSidebarSectionItemPlacement::End,
        });
        assert_eq!(
            task_window(&workspace, Some("project:default"), None, 50)
                .items
                .len(),
            1
        );
        assert!(
            task_window_with_placement(
                &workspace,
                Some("project:default"),
                None,
                50,
                ProjectWorkspaceTaskPlacementScope::Builtin
            )
            .items
            .is_empty()
        );
    }

    #[test]
    fn manual_session_order_includes_the_default_draft_and_survives_first_thread_link() {
        let workspace = seeded_workspace();
        create_session_thread(
            &workspace.module,
            "manual-a",
            "session:a",
            "thread:a",
            Some("project:default"),
            300,
        );
        create_session_thread(
            &workspace.module,
            "manual-b",
            "session:b",
            "thread:b",
            Some("project:default"),
            200,
        );
        apply(
            &workspace.module,
            "ensure-manual-default-draft",
            ProjectWorkspaceIntent::EnsureDefaultDraftSession {
                session_id: "session:draft".to_owned(),
                project_id: Some("project:default".to_owned()),
                title: "New chat".to_owned(),
            },
        );
        apply(
            &workspace.module,
            "reorder-with-manual-default-draft",
            ProjectWorkspaceIntent::PlaceSession {
                session_id: "session:b".to_owned(),
                placement:
                    nodex_core_contracts::workspace::ProjectWorkspaceSessionPlacement::Before {
                        session_id: "session:draft".to_owned(),
                    },
            },
        );

        let reordered = manual_task_window(&workspace, Some("project:default"), None, 10);
        assert_eq!(
            reordered
                .items
                .iter()
                .map(|task| task.session.id.as_str())
                .collect::<Vec<_>>(),
            ["session:b", "session:draft", "session:a"],
        );

        apply(
            &workspace.module,
            "materialize-default-draft-thread",
            ProjectWorkspaceIntent::UpsertThread {
                thread_id: "thread:draft".to_owned(),
                patch: Box::new(ProjectWorkspaceThreadPatch {
                    project_id: Some(Some("project:default".to_owned())),
                    thread_name: Some(Some("New chat".to_owned())),
                    thread_preview: Some("first prompt".to_owned()),
                    created_at: Some(400),
                    updated_at: Some(400),
                    ..ProjectWorkspaceThreadPatch::default()
                }),
            },
        );
        apply(
            &workspace.module,
            "link-default-draft-thread",
            ProjectWorkspaceIntent::MutateSession {
                session_id: "session:draft".to_owned(),
                intent: ProjectSessionIntent::LinkThread {
                    thread_id: "thread:draft".to_owned(),
                    expected_project_id: Some("project:default".to_owned()),
                    thread_patch: None,
                    execution_location: None,
                },
            },
        );

        let linked = manual_task_window(&workspace, Some("project:default"), None, 10);
        assert_eq!(
            linked
                .items
                .iter()
                .map(|task| task.session.id.as_str())
                .collect::<Vec<_>>(),
            ["session:b", "session:draft", "session:a"],
        );
    }

    #[test]
    fn moving_a_chat_into_a_session_ordered_lane_preserves_the_default_draft_position() {
        let workspace = seeded_workspace();
        create_project(
            &workspace.module,
            "create-session-order-source",
            "project:source",
        );
        create_session_thread(
            &workspace.module,
            "session-order-a",
            "session:a",
            "thread:a",
            Some("project:default"),
            300,
        );
        create_session_thread(
            &workspace.module,
            "session-order-b",
            "session:b",
            "thread:b",
            Some("project:default"),
            200,
        );
        apply(
            &workspace.module,
            "ensure-session-order-draft",
            ProjectWorkspaceIntent::EnsureDefaultDraftSession {
                session_id: "session:draft".to_owned(),
                project_id: Some("project:default".to_owned()),
                title: "New chat".to_owned(),
            },
        );
        apply(
            &workspace.module,
            "reorder-target-session-lane",
            ProjectWorkspaceIntent::PlaceSession {
                session_id: "session:b".to_owned(),
                placement:
                    nodex_core_contracts::workspace::ProjectWorkspaceSessionPlacement::Before {
                        session_id: "session:draft".to_owned(),
                    },
            },
        );
        create_session_thread(
            &workspace.module,
            "session-order-moved",
            "session:moved",
            "thread:moved",
            Some("project:source"),
            400,
        );

        apply(
            &workspace.module,
            "move-chat-into-session-lane",
            ProjectWorkspaceIntent::MoveThread {
                thread_id: "thread:moved".to_owned(),
                source: ProjectWorkspaceThreadLane::Project {
                    project_id: "project:source".to_owned(),
                },
                target: ProjectWorkspaceThreadLane::Project {
                    project_id: "project:default".to_owned(),
                },
                placement: ProjectWorkspaceThreadPlacement::After {
                    thread_id: "thread:b".to_owned(),
                },
                metadata: ProjectWorkspaceThreadMoveMetadataPatch::default(),
                workspace_transition: None,
                runtime_workspace_roots: None,
            },
        );

        let target = manual_task_window(&workspace, Some("project:default"), None, 10);
        assert_eq!(
            target
                .items
                .iter()
                .map(|task| task.session.id.as_str())
                .collect::<Vec<_>>(),
            ["session:b", "session:moved", "session:draft", "session:a"],
        );
    }

    #[test]
    fn task_windows_seek_with_an_opaque_cursor_and_exact_projectless_scope() {
        let workspace = seeded_workspace();
        create_project(&workspace.module, "create-project", "project:a");
        for index in 0..5 {
            create_session_thread(
                &workspace.module,
                &format!("project-{index}"),
                &format!("session:project:{index}"),
                &format!("thread:project:{index}"),
                Some("project:a"),
                index,
            );
            create_session_thread(
                &workspace.module,
                &format!("chat-{index}"),
                &format!("session:chat:{index}"),
                &format!("thread:chat:{index}"),
                None,
                index,
            );
        }

        let first = task_window(&workspace, None, None, 2);
        assert_eq!(first.items.len(), 2);
        assert!(
            first
                .items
                .iter()
                .all(|task| task.session.project_id.is_none())
        );
        let next = task_window(&workspace, None, first.next_cursor.clone(), 2);
        assert_eq!(next.items.len(), 2);
        assert!(first.items.iter().all(|left| {
            next.items
                .iter()
                .all(|right| left.session.id != right.session.id)
        }));
        assert!(
            first
                .next_cursor
                .as_deref()
                .is_some_and(|cursor| cursor.starts_with("nxc1."))
        );

        // A workspace write between windows must not invalidate the cursor.
        create_session_thread(
            &workspace.module,
            "chat-live",
            "session:chat:live",
            "thread:chat:live",
            None,
            9,
        );
        let continued = task_window(&workspace, None, first.next_cursor.clone(), 2);
        assert_eq!(continued.items.len(), 2);
        assert!(first.items.iter().all(|left| {
            continued
                .items
                .iter()
                .all(|right| left.session.id != right.session.id)
        }));
    }

    #[test]
    fn task_windows_defensively_exclude_legacy_child_thread_sessions() {
        let workspace = seeded_workspace();
        create_session_thread(
            &workspace.module,
            "root-chat",
            "session:root",
            "thread:root",
            None,
            1,
        );
        create_session_thread(
            &workspace.module,
            "leaked-child-chat",
            "session:child",
            "thread:child",
            None,
            2,
        );
        workspace
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE codex_threads SET parent_thread_id = 'thread:root' \
                     WHERE thread_id = 'thread:child'",
                    [],
                )?;
                Ok(())
            })
            .expect("seed legacy child sidebar Session");

        let window = task_window(&workspace, None, None, 50);
        assert_eq!(window.items.len(), 1);
        assert_eq!(window.items[0].session.id, "session:root");
        assert_eq!(
            window.items[0]
                .thread
                .as_ref()
                .map(|thread| thread.thread_id.as_str()),
            Some("thread:root")
        );
    }

    #[test]
    fn task_window_observes_relative_same_lane_moves_at_the_commit_revision() {
        let workspace = seeded_workspace();
        create_project(&workspace.module, "create-project", "project:a");
        for (index, thread_id) in ["thread:a", "thread:b", "thread:c", "thread:d"]
            .iter()
            .enumerate()
        {
            create_session_thread(
                &workspace.module,
                &format!("create-thread-{index}"),
                &format!("session:{index}"),
                thread_id,
                Some("project:a"),
                400 - i64::try_from(index).expect("small index"),
            );
        }

        let before = manual_task_window(&workspace, Some("project:a"), None, 3);
        apply(
            &workspace.module,
            "move-after-visible-anchor",
            ProjectWorkspaceIntent::MoveThread {
                thread_id: "thread:a".to_owned(),
                source: ProjectWorkspaceThreadLane::Project {
                    project_id: "project:a".to_owned(),
                },
                target: ProjectWorkspaceThreadLane::Project {
                    project_id: "project:a".to_owned(),
                },
                placement: ProjectWorkspaceThreadPlacement::After {
                    thread_id: "thread:c".to_owned(),
                },
                metadata: ProjectWorkspaceThreadMoveMetadataPatch::default(),
                workspace_transition: None,
                runtime_workspace_roots: None,
            },
        );
        let after = manual_task_window(&workspace, Some("project:a"), None, 4);
        let thread_ids = after
            .items
            .iter()
            .filter_map(|task| task.thread.as_ref().map(|thread| thread.thread_id.as_str()))
            .collect::<Vec<_>>();

        assert!(after.authority.projection_revision > before.authority.projection_revision);
        assert_eq!(thread_ids, ["thread:b", "thread:c", "thread:a", "thread:d"]);
    }

    #[test]
    fn task_summary_preview_and_encoded_window_stay_within_semantic_budgets() {
        let workspace = seeded_workspace();
        create_project(&workspace.module, "create-project", "project:a");
        for index in 0..200 {
            create_session_thread(
                &workspace.module,
                &format!("task-{index}"),
                &format!("session:{index:03}"),
                &format!("thread:{index:03}"),
                Some("project:a"),
                index,
            );
        }
        workspace
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "UPDATE codex_threads SET thread_preview = ?1",
                    ["🧭".repeat(2_000)],
                )?;
                Ok(())
            })
            .expect("seed oversized legacy previews");

        let window = task_window(&workspace, Some("project:a"), None, 200);
        assert_eq!(window.items.len(), 200);
        let mut linked_count = 0;
        for thread in window.items.iter().filter_map(|task| task.thread.as_ref()) {
            linked_count += 1;
            assert!(
                thread.thread_preview.encode_utf16().count() <= MAX_PREVIEW_UTF16
                    && thread.thread_preview.len() <= MAX_PREVIEW_BYTES,
                "{} has {} UTF-16 units and {} UTF-8 bytes",
                thread.thread_id,
                thread.thread_preview.encode_utf16().count(),
                thread.thread_preview.len(),
            );
        }
        assert!(linked_count >= 199);
        assert!(
            serde_json::to_vec(&window)
                .expect("encode task window")
                .len()
                <= MAX_COLLECTION_WINDOW_JSON_BYTES
        );
    }
}
