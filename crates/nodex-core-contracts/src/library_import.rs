use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ImportSourceKind {
    Obsidian,
    Markdown,
    Notion,
    Evernote,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ImportDestination {
    Library,
    Page { page_id: String },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ImportState {
    Planning,
    Running,
    Completed,
    Canceled,
    Failed,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ImportProgress {
    pub total: u32,
    pub done: u32,
    pub failed: u32,
    pub pages: u32,
    pub databases: u32,
    pub files: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ImportSummary {
    pub import_id: String,
    pub kind: ImportSourceKind,
    pub source_name: String,
    pub source_path: String,
    pub destination: ImportDestination,
    pub state: ImportState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root_page_id: Option<String>,
    pub progress: ImportProgress,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ImportOptions {
    #[serde(default)]
    pub modes: BTreeMap<String, ImportContainerMode>,
    #[serde(default)]
    pub skipped: BTreeSet<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ImportContainerMode {
    Pages,
    Database,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ImportContainerKind {
    Root,
    Folder,
    Database,
    Notebook,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ImportPropertyKind {
    Text,
    Number,
    Checkbox,
    Select,
    MultiSelect,
    Date,
    Datetime,
    Relation,
    Tags,
    Status,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ImportSuggestedProperty {
    pub name: String,
    pub kind: ImportPropertyKind,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ImportDatabaseSuggestion {
    /// Whether choosing Database keeps a Page to hold it.
    pub keeps_folder_page: bool,
    pub tracks_work: bool,
    pub properties: Vec<ImportSuggestedProperty>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ImportOutlineNode {
    pub key: String,
    pub title: String,
    pub kind: ImportContainerKind,
    pub pages: u32,
    pub files: u32,
    pub mode: ImportContainerMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub database: Option<ImportDatabaseSuggestion>,
    pub skipped_by_default: bool,
    #[schema(no_recursion)]
    pub children: Vec<ImportOutlineNode>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ImportTotals {
    pub pages: u32,
    pub databases: u32,
    pub files: u32,
    pub file_bytes: u64,
    pub canvases: u32,
    pub links: u32,
    pub unresolved_links: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ImportNoticeCode {
    UnresolvedLink,
    UnsupportedEmbed,
    LiveQuery,
    Footnotes,
    ColumnsFlattened,
    ComputedValueCopied,
    PropertyBecameText,
    RelationOutsideImport,
    EncryptedContent,
    MissingAttachment,
    FileTooLarge,
    NoteTooLarge,
    UnreadableFile,
    UnsupportedBlock,
    UnreadableDrawing,
    PageDecorationDropped,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ImportNoticeSample {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ImportNotice {
    pub code: ImportNoticeCode,
    pub count: u32,
    pub samples: Vec<ImportNoticeSample>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ImportOutline {
    pub name: String,
    pub root: ImportOutlineNode,
    pub totals: ImportTotals,
    pub notices: Vec<ImportNotice>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ImportPreview {
    pub source_path: String,
    pub kind: ImportSourceKind,
    pub outline: ImportOutline,
    pub previous: Vec<ImportSummary>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ImportPreviewFailureCode {
    NotFound,
    Unsupported,
    Unreadable,
    TooLarge,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ImportPreviewResult {
    Ready {
        preview: Box<ImportPreview>,
    },
    Failed {
        code: ImportPreviewFailureCode,
        message: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ImportFailure {
    pub source_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_id: Option<String>,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub struct ImportReport {
    pub summary: ImportSummary,
    pub notices: Vec<ImportNotice>,
    pub failures: Vec<ImportFailure>,
}
