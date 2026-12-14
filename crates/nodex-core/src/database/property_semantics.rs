use nodex_core_contracts::database::{
    DatabaseDateFormat, DatabaseNumberFormat, DatabasePropertyCapabilities, DatabasePropertySchema,
    DatabaseRelationCardinality, DatabaseTimeFormat, DatabaseViewFilterOperator,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use unicode_normalization::UnicodeNormalization;

use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

pub(crate) const PRIORITY_PROPERTY_ID: &str = "priority";
pub(crate) const STATUS_PROPERTY_ID: &str = "status";
pub(crate) const COMPLETED_STATUS_OPTION_ID: &str = "done";
pub(crate) const IN_PROGRESS_STATUS_OPTION_ID: &str = "doing";
// Reserved but removable, like Priority: absence means no prerequisites. Empty values
// use the generic Relation convention (no header, revision zero), not Parent's roots.
pub(crate) const BLOCKED_BY_PROPERTY_ID: &str = "blocked_by";
pub(crate) const TASK_PARENT_PROPERTY_ID: &str = "task_parent";
const BUILT_IN_PROPERTY_IDS: [&str; 11] = [
    STATUS_PROPERTY_ID,
    PRIORITY_PROPERTY_ID,
    "estimate",
    "tags",
    "due_date",
    "scheduled_start",
    "scheduled_end",
    "assignee",
    "owner",
    TASK_PARENT_PROPERTY_ID,
    BLOCKED_BY_PROPERTY_ID,
];
pub(crate) const STATUS_OPTION_IDS: [&str; 6] =
    ["triage", "plan", "doing", "review", "done", "canceled"];
/// Lists lead with active work; the Board keeps the pipeline order above.
pub(crate) const LIST_STATUS_OPTION_IDS: [&str; 6] =
    ["review", "doing", "plan", "triage", "done", "canceled"];
const ESTIMATE_OPTION_IDS: [&str; 5] = ["xs", "s", "m", "l", "xl"];
const MAX_OPTION_NAME_LENGTH: usize = 256;
const MAX_OPTION_COLOR_LENGTH: usize = 128;
pub(crate) const PRIORITY_OPTIONS: [(&str, &str); 4] = [
    ("p0-critical", "P0 - Critical"),
    ("p1-high", "P1 - High"),
    ("p2-medium", "P2 - Medium"),
    ("p3-low", "P3 - Low"),
];

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PropertyOption {
    pub(crate) id: String,
    pub(crate) name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) color: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PropertyOptionConfig {
    pub(crate) options: Vec<PropertyOption>,
}

pub(crate) fn is_priority_option_id(value: &str) -> bool {
    PRIORITY_OPTIONS.iter().any(|(id, _)| *id == value)
}

pub(crate) fn priority_option_id(priority: u8) -> Option<&'static str> {
    PRIORITY_OPTIONS
        .get(usize::from(priority))
        .map(|(id, _)| *id)
}

pub(crate) fn is_estimate_option_id(value: &str) -> bool {
    ESTIMATE_OPTION_IDS.contains(&value)
}

fn is_compact_scoped_id(value: &str, prefix: &str) -> bool {
    value.len() == 10
        && value.starts_with(prefix)
        && value[2..]
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

pub(crate) fn is_custom_property_id(value: &str) -> bool {
    is_compact_scoped_id(value, "p_")
}

pub(crate) fn is_required_property_id(value: &str) -> bool {
    value == TASK_PARENT_PROPERTY_ID
}

pub(crate) fn source_tracks_work(
    connection: &Connection,
    data_source_id: &str,
) -> Result<bool, StoreError> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM data_source_properties
         WHERE data_source_id = ?1 AND id = ?2 AND lifecycle = 'active')",
            params![data_source_id, STATUS_PROPERTY_ID],
            |row| row.get(0),
        )
        .map_err(StoreError::from)
}

/// Status needs a non-empty value when its Property is active.
pub(crate) fn required_scalar_default(property_id: &str) -> Option<&'static str> {
    (property_id == STATUS_PROPERTY_ID).then_some(STATUS_OPTION_IDS[0])
}

pub(crate) fn is_custom_option_id(value: &str) -> bool {
    is_compact_scoped_id(value, "o_")
}

pub(crate) fn is_built_in_property_id(value: &str) -> bool {
    BUILT_IN_PROPERTY_IDS.contains(&value)
}

pub(crate) fn is_canonical_property_id(value: &str) -> bool {
    is_built_in_property_id(value) || is_custom_property_id(value)
}

pub(crate) fn is_canonical_option_id(property_id: &str, option_id: &str) -> bool {
    match property_id {
        STATUS_PROPERTY_ID => STATUS_OPTION_IDS.contains(&option_id),
        PRIORITY_PROPERTY_ID => is_priority_option_id(option_id),
        "estimate" => ESTIMATE_OPTION_IDS.contains(&option_id),
        "tags" => is_custom_option_id(option_id),
        _ if is_custom_property_id(property_id) => is_custom_option_id(option_id),
        _ => false,
    }
}

pub(crate) fn is_canonical_option_name(property_id: &str, name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_OPTION_NAME_LENGTH
        && name == name.trim()
        && (property_id != "tags" || name.nfc().eq(name.chars()))
}

pub(crate) fn is_canonical_option_color(color: &str) -> bool {
    !color.is_empty() && color.len() <= MAX_OPTION_COLOR_LENGTH && color == color.trim()
}

pub(crate) fn schema_matches_canonical_property(
    property_id: &str,
    data_source_id: &str,
    schema: &DatabasePropertySchema,
) -> bool {
    match property_id {
        STATUS_PROPERTY_ID | PRIORITY_PROPERTY_ID | "estimate" => {
            matches!(schema, DatabasePropertySchema::Select)
        }
        "tags" => matches!(schema, DatabasePropertySchema::MultiSelect),
        "due_date" => matches!(schema, DatabasePropertySchema::Date { .. }),
        "scheduled_start" | "scheduled_end" => {
            matches!(schema, DatabasePropertySchema::Datetime { .. })
        }
        super::page_work_fields::OWNER | super::page_work_fields::ASSIGNEE => {
            matches!(schema, DatabasePropertySchema::Assignment)
        }
        TASK_PARENT_PROPERTY_ID => matches!(
            schema,
            DatabasePropertySchema::Relation {
                target_data_source_id,
                cardinality: DatabaseRelationCardinality::One,
            } if target_data_source_id == data_source_id
        ),
        BLOCKED_BY_PROPERTY_ID => matches!(
            schema,
            DatabasePropertySchema::Relation {
                target_data_source_id,
                cardinality: DatabaseRelationCardinality::Many,
            } if target_data_source_id == data_source_id
        ),
        _ => is_custom_property_id(property_id),
    }
}

fn is_option_backed_property_type(property_id: &str, value_type: &str) -> bool {
    match property_id {
        STATUS_PROPERTY_ID | PRIORITY_PROPERTY_ID | "estimate" => value_type == "select",
        "tags" => value_type == "multi_select",
        _ if is_custom_property_id(property_id) => {
            matches!(value_type, "select" | "multi_select")
        }
        _ => false,
    }
}

pub(crate) fn option_config_from_storage(
    property_id: &str,
    value_type: &str,
    config_json: &str,
) -> Result<PropertyOptionConfig, StoreError> {
    if !is_option_backed_property_type(property_id, value_type) {
        return Err(corrupt("Property is not canonically option-backed"));
    }
    let config = serde_json::from_str::<PropertyOptionConfig>(config_json)
        .map_err(|_| corrupt("Property option registry is invalid"))?;
    if config.options.len() > super::MAX_PROPERTY_OPTIONS {
        return Err(corrupt("Property option registry exceeds its bound"));
    }
    let mut ids = HashSet::new();
    let mut tag_names = HashSet::new();
    for option in &config.options {
        if !is_canonical_option_id(property_id, &option.id) {
            return Err(corrupt(
                "Stored Property option registry contains a noncanonical ID",
            ));
        }
        if !is_canonical_option_name(property_id, &option.name) {
            return Err(corrupt("Stored Property option name is not canonical"));
        }
        if property_id == "tags" && !tag_names.insert(option.name.as_str()) {
            return Err(corrupt(
                "Stored tags option registry repeats or misencodes a canonical name",
            ));
        }
        if option
            .color
            .as_deref()
            .is_some_and(|color| !is_canonical_option_color(color))
        {
            return Err(corrupt("Stored Property option color is not canonical"));
        }
        if !ids.insert(option.id.as_str()) {
            return Err(corrupt("Property option registry repeats an ID"));
        }
    }
    Ok(config)
}

pub(crate) fn value_type(schema: &DatabasePropertySchema) -> &'static str {
    match schema {
        DatabasePropertySchema::Assignment => "assignment",
        DatabasePropertySchema::Text => "text",
        DatabasePropertySchema::Number { .. } => "number",
        DatabasePropertySchema::Checkbox => "checkbox",
        DatabasePropertySchema::Select => "select",
        DatabasePropertySchema::MultiSelect => "multi_select",
        DatabasePropertySchema::Date { .. } => "date",
        DatabasePropertySchema::Datetime { .. } => "datetime",
        DatabasePropertySchema::Relation { .. } => "relation",
    }
}

pub(crate) fn capabilities(schema: &DatabasePropertySchema) -> DatabasePropertyCapabilities {
    use DatabaseViewFilterOperator::*;

    match schema {
        DatabasePropertySchema::Assignment => DatabasePropertyCapabilities {
            filter_operators: vec![Equals, NotEquals, IsEmpty, IsNotEmpty],
            sortable: true,
            groupable: true,
        },
        DatabasePropertySchema::Text => DatabasePropertyCapabilities {
            filter_operators: vec![
                TextIs,
                TextIsNot,
                TextContains,
                TextDoesNotContain,
                TextStartsWith,
                TextEndsWith,
                IsEmpty,
                IsNotEmpty,
            ],
            sortable: true,
            groupable: true,
        },
        DatabasePropertySchema::MultiSelect => DatabasePropertyCapabilities {
            filter_operators: vec![
                MultiSelectContains,
                MultiSelectDoesNotContain,
                MultiSelectContainsAll,
                IsEmpty,
                IsNotEmpty,
            ],
            sortable: true,
            groupable: true,
        },
        DatabasePropertySchema::Relation { .. } => DatabasePropertyCapabilities {
            filter_operators: vec![
                RelationContains,
                RelationDoesNotContain,
                IsEmpty,
                IsNotEmpty,
            ],
            sortable: false,
            groupable: false,
        },
        DatabasePropertySchema::Number { .. } => DatabasePropertyCapabilities {
            filter_operators: vec![
                NumberEquals,
                NumberDoesNotEqual,
                NumberGreaterThan,
                NumberLessThan,
                NumberGreaterThanOrEqualTo,
                NumberLessThanOrEqualTo,
                IsEmpty,
                IsNotEmpty,
            ],
            sortable: true,
            groupable: true,
        },
        DatabasePropertySchema::Checkbox => DatabasePropertyCapabilities {
            filter_operators: vec![CheckboxIs, CheckboxIsNot],
            sortable: true,
            groupable: true,
        },
        DatabasePropertySchema::Select => DatabasePropertyCapabilities {
            filter_operators: vec![SelectIs, SelectIsNot, IsEmpty, IsNotEmpty],
            sortable: true,
            groupable: true,
        },
        DatabasePropertySchema::Date { .. } | DatabasePropertySchema::Datetime { .. } => {
            DatabasePropertyCapabilities {
                filter_operators: vec![
                    DateIs,
                    DateIsNot,
                    DateBefore,
                    DateAfter,
                    DateOnOrBefore,
                    DateOnOrAfter,
                    DateWithin,
                    DateRelativeTo,
                    IsEmpty,
                    IsNotEmpty,
                ],
                sortable: true,
                groupable: true,
            }
        }
    }
}

fn property_config_json(
    connection: &Connection,
    data_source_id: &str,
    property_id: &str,
) -> Result<String, StoreError> {
    connection
        .query_row(
            "SELECT config_json FROM data_source_properties \
             WHERE data_source_id = ?1 AND id = ?2",
            params![data_source_id, property_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| corrupt("Property config is unavailable"))
}

/// Validate stored configuration without reading Page usage or View management state.
pub(crate) fn option_count_from_storage(
    property_id: &str,
    value_type: &str,
    config_json: &str,
    schema: &DatabasePropertySchema,
) -> Result<usize, StoreError> {
    if matches!(value_type, "select" | "multi_select") {
        return Ok(
            option_config_from_storage(property_id, value_type, config_json)?
                .options
                .len(),
        );
    }
    if matches!(
        schema,
        DatabasePropertySchema::Number { .. }
            | DatabasePropertySchema::Date { .. }
            | DatabasePropertySchema::Datetime { .. }
    ) {
        return Ok(0);
    }
    let config = serde_json::from_str::<serde_json::Value>(config_json)
        .map_err(|_| corrupt("Stored Property config is invalid"))?;
    if config.as_object().is_none_or(|config| !config.is_empty()) {
        return Err(corrupt(
            "Stored Property config is not the canonical empty object",
        ));
    }
    Ok(0)
}

pub(crate) fn schema_from_storage(
    connection: &Connection,
    data_source_id: &str,
    property_id: &str,
    stored_value_type: &str,
) -> Result<DatabasePropertySchema, StoreError> {
    let schema = match stored_value_type {
        "assignment" => DatabasePropertySchema::Assignment,
        "text" => DatabasePropertySchema::Text,
        "number" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Config {
                #[serde(default)]
                format: DatabaseNumberFormat,
            }
            let config: Config = serde_json::from_str(&property_config_json(
                connection,
                data_source_id,
                property_id,
            )?)
            .map_err(|_| corrupt("Number Property format is invalid"))?;
            DatabasePropertySchema::Number {
                format: config.format,
            }
        }
        "checkbox" => DatabasePropertySchema::Checkbox,
        "select" => DatabasePropertySchema::Select,
        "multi_select" => DatabasePropertySchema::MultiSelect,
        "date" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Config {
                #[serde(default)]
                date_format: DatabaseDateFormat,
            }
            let config: Config = serde_json::from_str(&property_config_json(
                connection,
                data_source_id,
                property_id,
            )?)
            .map_err(|_| corrupt("Date Property format is invalid"))?;
            DatabasePropertySchema::Date {
                date_format: config.date_format,
            }
        }
        "datetime" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Config {
                #[serde(default)]
                date_format: DatabaseDateFormat,
                #[serde(default)]
                time_format: DatabaseTimeFormat,
            }
            let config: Config = serde_json::from_str(&property_config_json(
                connection,
                data_source_id,
                property_id,
            )?)
            .map_err(|_| corrupt("Datetime Property format is invalid"))?;
            DatabasePropertySchema::Datetime {
                date_format: config.date_format,
                time_format: config.time_format,
            }
        }
        "relation" => {
            let (target_data_source_id, cardinality) = connection
                .query_row(
                    "SELECT target_data_source_id, cardinality FROM data_source_relation_properties \
                     WHERE data_source_id = ?1 AND property_id = ?2",
                    params![data_source_id, property_id],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )
                .optional()?
                .ok_or_else(|| corrupt("Relation Property has no target Data Source"))?;
            let cardinality = match cardinality.as_str() {
                "one" => DatabaseRelationCardinality::One,
                "many" => DatabaseRelationCardinality::Many,
                _ => return Err(corrupt("Relation Property has invalid cardinality")),
            };
            DatabasePropertySchema::Relation {
                target_data_source_id,
                cardinality,
            }
        }
        _ => return Err(corrupt("Stored Property has an unsupported schema")),
    };
    Ok(schema)
}

fn corrupt(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::StoreCorrupt, message, false)
}

#[cfg(test)]
mod tests {
    #[test]
    fn workflow_options_accept_only_the_current_six_stage_identities() {
        for id in ["triage", "plan", "doing", "review", "done", "canceled"] {
            assert!(super::is_canonical_option_id("status", id));
        }
        for id in ["build", "ship", "in_progress", "in_review"] {
            assert!(!super::is_canonical_option_id("status", id));
        }
    }
}
