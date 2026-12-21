//! The v236 View-default cutover: a Database opens as a List, and grouped
//! Views keep every finite group visible. Only an untouched initial Board, the
//! default View still named Board in exact Status order, changes layout.

use nodex_core_contracts::database::{DatabaseViewField, DatabaseViewIntrinsicField};
use rusqlite::{Connection, params};
use serde::Serialize;

use super::sqlite::{StoreError, StoreErrorCode};
use crate::database::view_contract::{
    decode_definition_json, encode_definition_json, is_exact_primary_view_definition,
};

const MAX_DISPLAY_FIELDS: usize = 64;

#[derive(Serialize)]
pub(super) struct ViewDefaultsEvidence {
    initial_boards_opened_as_lists: usize,
    views_showing_empty_groups: usize,
}

pub(super) fn migrate(
    connection: &Connection,
    now: &str,
) -> Result<ViewDefaultsEvidence, StoreError> {
    let views = connection
        .prepare(
            "SELECT view.id, view.layout, view.name, view.config_json, \
               coalesce(container.lifecycle = 'active' AND container.default_view_id = view.id \
                 AND NOT EXISTS ( \
                   SELECT 1 FROM database_views sibling \
                   WHERE sibling.database_block_id = view.database_block_id \
                     AND sibling.id <> view.id AND sibling.lifecycle = 'active' \
                     AND lower(sibling.name) = 'list' \
                 ), 0) \
             FROM database_views view \
             LEFT JOIN database_containers container \
               ON container.block_id = view.database_block_id \
             WHERE view.lifecycle = 'active' ORDER BY view.id",
        )?
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, bool>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut evidence = ViewDefaultsEvidence {
        initial_boards_opened_as_lists: 0,
        views_showing_empty_groups: 0,
    };
    let page_key = DatabaseViewField::Intrinsic {
        field: DatabaseViewIntrinsicField::PageKey,
    };
    for (view_id, layout, name, config_json, default_without_list_sibling) in views {
        // A definition the current contract cannot read stays exactly as it is.
        let Ok(original) = decode_definition_json(&config_json) else {
            continue;
        };
        let mut definition = original.clone();
        let display = &mut definition.presentation.display;
        if !display.show_empty_groups {
            display.show_empty_groups = true;
            evidence.views_showing_empty_groups += 1;
        }
        let initial_board = default_without_list_sibling
            && layout == "board"
            && name == "Board"
            && is_exact_primary_view_definition(&original);
        if initial_board {
            // Match the initial List a new Database receives.
            display.show_description = false;
            if !display.fields.contains(&page_key) && display.fields.len() < MAX_DISPLAY_FIELDS {
                display.fields.insert(0, page_key.clone());
            }
            evidence.initial_boards_opened_as_lists += 1;
        }
        if definition == original && !initial_board {
            continue;
        }
        let (layout, name) = if initial_board {
            ("list", "List")
        } else {
            (layout.as_str(), name.as_str())
        };
        connection.execute(
            "UPDATE database_views SET layout = ?1, name = ?2, config_json = ?3, \
               revision = revision + 1, updated_at = ?4 WHERE id = ?5",
            params![
                layout,
                name,
                encode_definition_json(&definition).map_err(|error| corrupt(&error))?,
                now,
                view_id
            ],
        )?;
    }
    Ok(evidence)
}

fn corrupt(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::StoreCorrupt, message, false)
}
