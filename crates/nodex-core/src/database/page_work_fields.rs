//! Owner and Assignee are built-in fields of every Data Source. Sources neither define nor
//! store them: each projects the Page's work and carries that work's revision, so every
//! descriptor, row and observation reads them the same way.
use nodex_core_contracts::library::PageWork;
use serde_json::{Value, json};

pub(crate) const OWNER: &str = "owner";
pub(crate) const ASSIGNEE: &str = "assignee";
pub(crate) const IDS: [&str; 2] = [OWNER, ASSIGNEE];

/// Property value edits cannot change Page work; this names the command that does.
pub(crate) const WRITE_GUIDANCE: &str = "Owner and Assignee belong to the Page's work; set them \
     with `nodex page properties set PAGE --owner … --assignee …`";

pub(crate) fn is_page_work_field(property_id: &str) -> bool {
    IDS.contains(&property_id)
}

/// Display name and descriptor rank. The rank sorts both fields after Source Properties.
pub(crate) fn presentation(property_id: &str) -> Option<(&'static str, &'static str)> {
    match property_id {
        OWNER => Some(("Owner", "zz-owner")),
        ASSIGNEE => Some(("Assignee", "zz-assignee")),
        _ => None,
    }
}

/// Every field's canonical value projected from one Page's work.
pub(crate) fn values(work: &PageWork) -> [(&'static str, Value); 2] {
    [
        (OWNER, json!({ "kind": "member", "member_id": work.owner })),
        (ASSIGNEE, json!(work.assignee)),
    ]
}

/// Correlated SQL for one field's canonical JSON value over a `membership` row alias.
pub(crate) fn value_sql(property_id: &str) -> Option<&'static str> {
    match property_id {
        OWNER => Some(
            "(SELECT json_object('kind','member','member_id',json_extract(work.value_json,'$.owner')) \
             FROM block_properties work \
             WHERE work.block_id=membership.page_block_id AND work.property_key='work')",
        ),
        ASSIGNEE => Some(
            "(SELECT json_quote(json_extract(work.value_json,'$.assignee')) \
             FROM block_properties work \
             WHERE work.block_id=membership.page_block_id AND work.property_key='work')",
        ),
        _ => None,
    }
}
