//! Agent Database queries answer from one snapshot with everything an Agent needs to read the
//! rows: the Database, Data Source and View, and a descriptor with option names for every
//! projected Property. Agents read Relations as data, so a value carries more targets than a
//! card preview.
use std::collections::BTreeSet;

use nodex_core_contracts::database::{
    DatabaseAgentOption, DatabaseAgentProperty, DatabaseAgentQuery, DatabasePropertySchema,
};
use rusqlite::{Connection, params};

use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

use super::window::ProjectedWindow;

pub(super) fn bundle(
    connection: &Connection,
    library_id: &str,
    project_id: Option<&str>,
    mut window: ProjectedWindow,
) -> Result<DatabaseAgentQuery, StoreError> {
    super::relation_projection::hydrate_projected_rows(
        connection,
        library_id,
        &window.data_source_id,
        &window.property_ids,
        super::relation::AGENT_RELATION_TARGETS,
        &mut window.rows.items,
    )?;
    let view = window
        .view_id
        .as_deref()
        .map(|view_id| super::read::view_record(connection, library_id, project_id, view_id))
        .transpose()?;
    Ok(DatabaseAgentQuery {
        database: super::read::container_record(connection, library_id, &window.database_id)?,
        data_source: super::read::source_record(connection, library_id, &window.data_source_id)?,
        view,
        properties: properties(connection, &window.data_source_id, &window.property_ids)?,
        projection: window.projection,
        rows: window.rows,
    })
}

/// Descriptors for exactly the projected Properties, in descriptor order.
fn properties(
    connection: &Connection,
    data_source_id: &str,
    projected: &BTreeSet<String>,
) -> Result<Vec<DatabaseAgentProperty>, StoreError> {
    let stored = connection
        .prepare(
            "SELECT id, name, value_type, config_json, rank_key FROM data_source_properties \
             WHERE data_source_id = ?1 AND lifecycle = 'active' ORDER BY rank_key, id",
        )?
        .query_map(params![data_source_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut ranked = Vec::with_capacity(projected.len());
    for (property_id, name, value_type, config_json, rank_key) in stored {
        if !projected.contains(&property_id) {
            continue;
        }
        let schema = super::property_semantics::schema_from_storage(
            connection,
            data_source_id,
            &property_id,
            &value_type,
        )?;
        let options = if matches!(
            schema,
            DatabasePropertySchema::Select | DatabasePropertySchema::MultiSelect
        ) {
            super::property_semantics::option_config_from_storage(
                &property_id,
                &value_type,
                &config_json,
            )?
            .options
            .into_iter()
            .map(|option| DatabaseAgentOption {
                id: option.id,
                name: option.name,
            })
            .collect()
        } else {
            Vec::new()
        };
        ranked.push((
            rank_key,
            DatabaseAgentProperty {
                property_id,
                name,
                schema,
                options,
            },
        ));
    }
    for property_id in super::page_work_fields::IDS {
        if !projected.contains(property_id) {
            continue;
        }
        let (name, rank_key) = super::page_work_fields::presentation(property_id)
            .ok_or_else(|| internal("Page work field has no presentation"))?;
        ranked.push((
            rank_key.to_owned(),
            DatabaseAgentProperty {
                property_id: property_id.to_owned(),
                name: name.to_owned(),
                schema: DatabasePropertySchema::Assignment,
                options: Vec::new(),
            },
        ));
    }
    if ranked.len() != projected.len() {
        return Err(internal("Agent query projected an unavailable Property"));
    }
    ranked.sort_by(|(left_rank, left), (right_rank, right)| {
        (left_rank, &left.property_id).cmp(&(right_rank, &right.property_id))
    });
    Ok(ranked.into_iter().map(|(_, property)| property).collect())
}

fn internal(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::Internal, message, false)
}
