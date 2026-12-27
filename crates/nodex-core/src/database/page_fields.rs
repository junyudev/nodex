//! Schedule, Owner and Assignee are built-in fields of every Data Source. Sources neither
//! define nor store them: each projects what the Page itself owns and carries the revision of
//! that owner, so every descriptor, row and observation reads them the same way.
use nodex_core_contracts::database::{
    DatabaseDateFormat, DatabasePropertyCapabilities, DatabasePropertySchema, DatabaseTimeFormat,
};
use nodex_core_contracts::library::PageWork;
use serde_json::{Value, json};

pub(crate) const SCHEDULE: &str = "schedule";
pub(crate) const OWNER: &str = "owner";
pub(crate) const ASSIGNEE: &str = "assignee";
pub(crate) const IDS: [&str; 3] = [SCHEDULE, OWNER, ASSIGNEE];

pub(crate) fn is_built_in(property_id: &str) -> bool {
    IDS.contains(&property_id)
}

/// Owner and Assignee name a Member or an Agent and need identity comparisons.
pub(crate) fn is_assignment(property_id: &str) -> bool {
    matches!(property_id, OWNER | ASSIGNEE)
}

/// Property value edits cannot change what the Page owns; this names the command that does.
pub(crate) fn write_guidance(property_id: &str) -> &'static str {
    if property_id == SCHEDULE {
        "Schedule belongs to the Page; change it with `nodex page schedule set PAGE --at …`"
    } else {
        "Owner and Assignee belong to the Page's work; set them with \
         `nodex page properties set PAGE --owner … --assignee …`"
    }
}

/// Display name and descriptor rank. The rank sorts built-in fields after Source Properties.
pub(crate) fn presentation(property_id: &str) -> Option<(&'static str, &'static str)> {
    match property_id {
        SCHEDULE => Some(("Schedule", "zz-a-schedule")),
        OWNER => Some(("Owner", "zz-owner")),
        ASSIGNEE => Some(("Assignee", "zz-assignee")),
        _ => None,
    }
}

pub(crate) fn schema(property_id: &str) -> DatabasePropertySchema {
    if property_id == SCHEDULE {
        DatabasePropertySchema::Date {
            date_format: DatabaseDateFormat::default(),
            time_format: DatabaseTimeFormat::default(),
        }
    } else {
        DatabasePropertySchema::Assignment
    }
}

/// The fields that project one Page's work.
pub(crate) fn work_values(work: &PageWork) -> [(&'static str, Value); 2] {
    [
        (OWNER, json!({ "kind": "member", "member_id": work.owner })),
        (ASSIGNEE, json!(work.assignee)),
    ]
}

/// Correlated SQL for one field's canonical JSON value over a `membership` row alias.
pub(crate) fn value_sql(property_id: &str) -> Option<String> {
    match property_id {
        SCHEDULE => Some(crate::schedule::store::value_sql("membership.page_block_id")),
        OWNER => Some(
            "(SELECT json_object('kind','member','member_id',json_extract(work.value_json,'$.owner')) \
             FROM block_properties work \
             WHERE work.block_id=membership.page_block_id AND work.property_key='work')"
                .to_owned(),
        ),
        ASSIGNEE => Some(
            "(SELECT json_quote(json_extract(work.value_json,'$.assignee')) \
             FROM block_properties work \
             WHERE work.block_id=membership.page_block_id AND work.property_key='work')"
                .to_owned(),
        ),
        _ => None,
    }
}

pub(crate) fn capabilities(property_id: &str) -> DatabasePropertyCapabilities {
    let mut capabilities = super::property_semantics::capabilities(&schema(property_id));
    // Nearly every plan has a time of its own, so its groups would hold one Page each.
    capabilities.groupable &= property_id != SCHEDULE;
    capabilities
}
