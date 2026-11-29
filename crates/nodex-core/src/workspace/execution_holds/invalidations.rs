//! Track the old and new sides of the placement edges used by effective policy.
//! The Core writer resets the TEMP target set at command entry. LocalCommit sealing drains it.
use super::{page_condition, page_predicate};
use crate::infrastructure::sqlite::StoreError;
use nodex_core_contracts::workspace::ExecutionHoldInvalidation;
use rusqlite::Connection;

/// Every Store table the TEMP placement view and triggers read.
const PLACEMENT_TABLES: &[&str] = &[
    "blocks",
    "data_sources",
    "execution_holds",
    "page_active_chats",
    "page_work_launches",
    "page_workspaces",
    "pages",
    "project_database_bindings",
    "project_session_execution_bindings",
    "project_sessions",
    "projects",
    "session_workspaces",
];

pub(crate) fn begin_invalidations(connection: &Connection) -> Result<(), StoreError> {
    let prepared: bool = connection
        .prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM sqlite_temp_schema WHERE name='hold_targets')",
        )?
        .query_row([], |row| row.get(0))?;
    if prepared {
        connection.execute("DELETE FROM temp.hold_targets", [])?;
        return Ok(());
    }
    // A Store still being migrated, or a historical fixture, can predate any table the
    // placement triggers read. Track nothing until the whole placement graph exists.
    let present: i64 = connection.query_row(
        &format!(
            "SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ({})",
            PLACEMENT_TABLES
                .iter()
                .map(|table| format!("'{table}'"))
                .collect::<Vec<_>>()
                .join(",")
        ),
        [],
        |row| row.get(0),
    )?;
    if present < PLACEMENT_TABLES.len() as i64 {
        return Ok(());
    }

    connection.execute_batch("SAVEPOINT install_execution_hold_targets")?;
    if let Err(error) = install(connection) {
        connection.execute_batch(
            "ROLLBACK TO install_execution_hold_targets; RELEASE install_execution_hold_targets",
        )?;
        return Err(error);
    }
    connection.execute_batch("RELEASE install_execution_hold_targets")?;
    Ok(())
}

fn install(connection: &Connection) -> Result<(), StoreError> {
    connection.execute_batch(
        "CREATE TEMP TABLE hold_targets(session_id TEXT PRIMARY KEY) WITHOUT ROWID;
         CREATE TEMP VIEW hold_session_pages AS
            SELECT session_id,page_id FROM main.page_active_chats
            UNION ALL SELECT session_id,page_id FROM main.session_workspaces JOIN main.page_workspaces USING(workspace_id)
            UNION ALL SELECT session_id,page_id FROM main.page_work_launches;",
    )?;

    // Hold rows are inserted and removed by policy commands. The empty target is reserved
    // for a Space policy, whose scope really is every binding.
    for (event, row) in [("AFTER INSERT", "NEW"), ("BEFORE DELETE", "OLD")] {
        let hold = page_condition("work.page_id");
        connection.execute_batch(&format!(
            "CREATE TEMP TRIGGER hold_policy_{row} {event} ON main.execution_holds BEGIN
               INSERT OR IGNORE INTO hold_targets SELECT '' WHERE {row}.scope_kind='space';
               INSERT OR IGNORE INTO hold_targets
               SELECT binding.session_id FROM (SELECT {row}.scope_kind AS scope_kind,{row}.scope_id AS scope_id) hold
               CROSS JOIN project_sessions session JOIN project_session_execution_bindings binding ON binding.session_id=session.id
               WHERE hold.scope_kind='project' AND session.project_id=hold.scope_id;
               INSERT OR IGNORE INTO hold_targets
               SELECT work.session_id FROM hold_session_pages work
               JOIN project_session_execution_bindings binding USING(session_id)
               CROSS JOIN (SELECT {row}.scope_kind AS scope_kind,{row}.scope_id AS scope_id) hold
               WHERE hold.scope_kind<>'space' AND ({hold});
             END;"
        ))?;
    }

    connection.execute_batch(
        "CREATE TEMP TRIGGER hold_chat_scope AFTER UPDATE OF project_id,archived ON main.project_sessions
         WHEN (OLD.archived IS NOT NEW.archived OR EXISTS(SELECT 1 FROM execution_holds
           WHERE scope_kind='project' AND scope_id IN (OLD.project_id,NEW.project_id)
             AND OLD.project_id IS NOT NEW.project_id))
         BEGIN
           INSERT OR IGNORE INTO hold_targets
           SELECT session_id FROM project_session_execution_bindings WHERE session_id=NEW.id;
         END;
         CREATE TEMP TRIGGER hold_chat_binding AFTER INSERT ON main.project_session_execution_bindings
         WHEN EXISTS(SELECT 1 FROM execution_holds)
         BEGIN INSERT OR IGNORE INTO hold_targets VALUES(NEW.session_id); END;
         CREATE TEMP TRIGGER hold_project_reactivated AFTER UPDATE OF lifecycle ON main.projects
         WHEN OLD.lifecycle IS NOT NEW.lifecycle AND NEW.lifecycle='active'
         BEGIN
           INSERT OR IGNORE INTO hold_targets
           SELECT binding.session_id FROM project_sessions session
           JOIN project_session_execution_bindings binding ON binding.session_id=session.id
           WHERE session.project_id=NEW.id;
         END;",
    )?;

    for (table, columns, changed, page) in [
        (
            "page_active_chats",
            "page_id,session_id",
            "OLD.page_id IS NOT NEW.page_id OR OLD.session_id IS NOT NEW.session_id",
            "{row}.page_id",
        ),
        (
            "page_work_launches",
            "page_id,session_id",
            "OLD.page_id IS NOT NEW.page_id OR OLD.session_id IS NOT NEW.session_id",
            "{row}.page_id",
        ),
        (
            "session_workspaces",
            "workspace_id,session_id",
            "OLD.workspace_id IS NOT NEW.workspace_id OR OLD.session_id IS NOT NEW.session_id",
            "(SELECT page_id FROM page_workspaces WHERE workspace_id={row}.workspace_id)",
        ),
    ] {
        install_edge_triggers(connection, table, columns, changed, |row| {
            let page = page.replace("{row}", row);
            let held = page_predicate(&page);
            format!(
                "SELECT session_id FROM project_session_execution_bindings WHERE session_id={row}.session_id AND {held}"
            )
        })?;
    }

    for (table, columns, changed, pages) in [
        (
            "pages",
            "parent_kind,parent_id",
            "OLD.parent_kind IS NOT NEW.parent_kind OR OLD.parent_id IS NOT NEW.parent_id",
            "SELECT {row}.block_id",
        ),
        (
            "page_workspaces",
            "page_id,project_id",
            "OLD.page_id IS NOT NEW.page_id OR OLD.project_id IS NOT NEW.project_id",
            "SELECT {row}.page_id",
        ),
        (
            "data_sources",
            "home_database_block_id",
            "OLD.home_database_block_id IS NOT NEW.home_database_block_id",
            "SELECT block_id FROM pages WHERE parent_kind='data_source' AND parent_id={row}.id",
        ),
        (
            "projects",
            "database_block_id",
            "OLD.database_block_id IS NOT NEW.database_block_id",
            "SELECT page.block_id FROM pages page JOIN data_sources source ON page.parent_kind='data_source' AND source.id=page.parent_id WHERE source.home_database_block_id IN ({row}.database_block_id,(SELECT database_block_id FROM project_database_bindings WHERE project_id={row}.id AND lifecycle='active'))",
        ),
        (
            "project_database_bindings",
            "database_block_id,project_id,lifecycle",
            "OLD.database_block_id IS NOT NEW.database_block_id OR OLD.project_id IS NOT NEW.project_id OR OLD.lifecycle IS NOT NEW.lifecycle",
            "SELECT page.block_id FROM pages page JOIN data_sources source ON page.parent_kind='data_source' AND source.id=page.parent_id WHERE source.home_database_block_id={row}.database_block_id",
        ),
    ] {
        install_edge_triggers(connection, table, columns, changed, |row| {
            let pages = pages.replace("{row}", row);
            let held = page_predicate("work.page_id");
            format!(
                "SELECT work.session_id FROM hold_session_pages work
               JOIN project_session_execution_bindings binding USING(session_id)
               WHERE work.page_id IN ({pages}) AND {held}"
            )
        })?;
    }
    Ok(())
}

/// A removal must capture the old graph before cascades and a new location must be resolved
/// after the write. UPDATE OF and value comparisons keep routine activity off this path.
fn install_edge_triggers(
    connection: &Connection,
    table: &str,
    columns: &str,
    changed: &str,
    affected: impl Fn(&str) -> String,
) -> Result<(), StoreError> {
    for (suffix, event, row, when) in [
        ("insert", "AFTER INSERT".to_owned(), "NEW", "1"),
        ("delete", "BEFORE DELETE".to_owned(), "OLD", "1"),
        (
            "before",
            format!("BEFORE UPDATE OF {columns}"),
            "OLD",
            changed,
        ),
        (
            "after",
            format!("AFTER UPDATE OF {columns}"),
            "NEW",
            changed,
        ),
    ] {
        let select = affected(row);
        connection.execute_batch(&format!(
            "CREATE TEMP TRIGGER hold_edge_{table}_{suffix} {event} ON main.{table}
             WHEN ({when}) AND EXISTS(SELECT 1 FROM execution_holds WHERE scope_kind<>'space')
             BEGIN INSERT OR IGNORE INTO hold_targets {select}; END;"
        ))?;
    }
    Ok(())
}

pub(crate) fn take_invalidations(
    connection: &Connection,
) -> Result<Vec<(Option<String>, ExecutionHoldInvalidation)>, StoreError> {
    let prepared: bool = connection
        .prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM sqlite_temp_schema WHERE name='hold_targets')",
        )?
        .query_row([], |row| row.get(0))?;
    if !prepared {
        return Ok(Vec::new());
    }
    let mut statement = connection.prepare_cached(
        "SELECT session.project_id, target.session_id FROM temp.hold_targets target
         LEFT JOIN project_sessions session ON session.id=target.session_id
         WHERE target.session_id='' OR session.id IS NOT NULL
         ORDER BY session.project_id,target.session_id",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    connection.execute("DELETE FROM temp.hold_targets", [])?;
    let mut batches = Vec::new();
    for (project_id, session_id) in rows {
        if session_id.is_empty() {
            return Ok(vec![(None, ExecutionHoldInvalidation::All)]);
        }
        if let Some((project, ExecutionHoldInvalidation::Sessions { session_ids })) =
            batches.last_mut()
            && *project == project_id
            && session_ids.len() < 100
        {
            session_ids.push(session_id);
        } else {
            batches.push((
                project_id,
                ExecutionHoldInvalidation::Sessions {
                    session_ids: vec![session_id],
                },
            ));
        }
    }
    Ok(batches)
}
