use serde::{Deserialize, Serialize};

/// What an allocated identity names. Core maps each role to its identity format: UUIDv7
/// for Blocks, Documents, Files, Data Sources and Views; `p_` and `o_` plus eight base64url
/// characters for Properties and options.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IdRole {
    Page,
    Document,
    /// A Block inside a Page body that a link targets, such as a heading.
    Block,
    File,
    Database,
    DataSource,
    View,
    Canvas,
    Property,
    Option,
}

/// Allocates identities for a plan.
///
/// `key` is stable for one source: a source path, a source path with an anchor, or a
/// source id. The same `(role, key)` must always return the same identity within one
/// import, so planning the same source twice, such as after a restart, creates the same
/// plan. Different keys must return different identities.
pub trait IdAllocator {
    fn id(&mut self, role: IdRole, key: &str) -> String;
}

/// Readable deterministic identities for tests and offline outlines: `page-1`, `file-2`.
#[derive(Debug, Default)]
pub struct SequentialIds {
    issued: std::collections::HashMap<(IdRole, String), String>,
    next: std::collections::HashMap<IdRole, u32>,
}

impl IdAllocator for SequentialIds {
    fn id(&mut self, role: IdRole, key: &str) -> String {
        if let Some(id) = self.issued.get(&(role, key.to_owned())) {
            return id.clone();
        }
        let next = self.next.entry(role).or_insert(0);
        *next += 1;
        let prefix = match role {
            IdRole::Page => "page",
            IdRole::Document => "doc",
            IdRole::Block => "block",
            IdRole::File => "file",
            IdRole::Database => "db",
            IdRole::DataSource => "ds",
            IdRole::View => "view",
            IdRole::Canvas => "canvas",
            IdRole::Property => "p",
            IdRole::Option => "o",
        };
        let id = format!("{prefix}-{next}");
        self.issued.insert((role, key.to_owned()), id.clone());
        id
    }
}
