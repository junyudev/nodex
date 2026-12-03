use serde::{Deserialize, Serialize};

use crate::{Notice, SourceKind, SourcePath};

/// What importing a source would create, for review before anything is written.
///
/// The outline lists containers, not every note: a folder, a database or a notebook with
/// how many Pages and Files it holds directly. That keeps a 10,000-note vault reviewable,
/// and it is the level at which a person chooses what to bring and how.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Outline {
    pub kind: SourceKind,
    /// The import's name, which titles its root Page.
    pub name: String,
    pub root: OutlineNode,
    pub totals: Totals,
    pub notices: Vec<Notice>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Totals {
    pub pages: u32,
    pub databases: u32,
    pub files: u32,
    pub file_bytes: u64,
    pub canvases: u32,
    /// Links between notes, including embeds.
    pub links: u32,
    /// Links whose target the source does not have.
    pub unresolved_links: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ContainerKind {
    /// The source itself, which becomes the import's root Page.
    Root,
    /// A folder, which becomes a Page holding its notes as nested Pages.
    Folder,
    /// A Notion database.
    Database,
    /// An Evernote notebook.
    Notebook,
}

/// What a container becomes.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ContainerMode {
    /// A Page whose notes are nested Pages, keeping the source's hierarchy.
    #[default]
    Pages,
    /// A Database whose notes are rows with typed Properties.
    Database,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct OutlineNode {
    /// The container's stable source path, or empty for a synthetic root. Choices name
    /// containers by this key, including a source container that becomes the root.
    pub key: SourcePath,
    pub title: String,
    pub kind: ContainerKind,
    /// Pages directly in this container; nested containers count their own.
    pub pages: u32,
    /// Files directly in this container that the import copies.
    pub files: u32,
    /// What the container becomes unless the person chooses otherwise.
    pub mode: ContainerMode,
    /// Present when the container can become a Database: always for a source database,
    /// and for a folder whose notes share Properties. The suggestion describes the
    /// Database it would become.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub database: Option<DatabaseSuggestion>,
    /// Whether the container is left out unless the person includes it, such as an
    /// Obsidian templates folder or Trash.
    #[serde(default)]
    pub skipped_by_default: bool,
    pub children: Vec<OutlineNode>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct DatabaseSuggestion {
    /// Whether choosing Database keeps the folder as a Page that holds the Database,
    /// because the folder has its own note or subfolders. A switchable root always keeps its Page.
    pub keeps_folder_page: bool,
    /// Whether rows track work with a Status, because the source has a workflow field.
    pub tracks_work: bool,
    /// The Properties the Database would have, in order.
    pub properties: Vec<SuggestedProperty>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct SuggestedProperty {
    pub name: String,
    pub kind: crate::PlanPropertySchemaKind,
}

impl OutlineNode {
    /// Every node, each parent before its children.
    pub fn walk(&self) -> Vec<&OutlineNode> {
        let mut nodes = vec![self];
        let mut index = 0;
        while index < nodes.len() {
            let node = nodes[index];
            nodes.extend(node.children.iter());
            index += 1;
        }
        nodes
    }
}
