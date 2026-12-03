//! The complete description of an import, in the order Core creates it.
//!
//! Rules every reader's plan follows, checked by [`Plan::validate`]:
//!
//! - The plan may begin with Files the root body uses. The first non-File item is the root
//!   Page, parented by the destination the person chose.
//! - Every File precedes its first use, including Files shown in the root Page body.
//! - A Page, Database or Canvas comes after its parent, and siblings appear in the order
//!   they should appear in their parent. Core appends each child's shell to its parent's
//!   body as it creates the child, so a parent's own body holds only its own content.
//! - Data Source rows come after their Database. Relation values and Page File entries
//!   come after every Page they name.
//! - Links in bodies already name allocated identities: `nodex://pages/<page>` for a
//!   Page, `nodex://pages/<page>#<block>` for a Block inside it, `nodex://files/<file>`
//!   for a File. A Block a link targets carries its allocated identity in `Block::id`;
//!   every other Block has none and Core allocates it.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use nodex_markdown::{Block, BlockKind, Inline};
use serde::{Deserialize, Serialize};

use crate::{ContainerMode, ImportError, Notice, SourceKind, SourcePath, Totals};

/// The person's choices from reviewing the outline.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct PlanOptions {
    /// Containers whose mode differs from their outline default, by outline key.
    #[serde(default)]
    pub modes: BTreeMap<SourcePath, ContainerMode>,
    /// Containers to leave out, by outline key, including ones skipped by default that
    /// remain skipped. A container skipped by default and absent here is included.
    #[serde(default)]
    pub skipped: BTreeSet<SourcePath>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Plan {
    pub kind: SourceKind,
    pub name: String,
    pub items: Vec<PlanItem>,
    pub totals: Totals,
    /// Notices with the Pages they concern.
    pub notices: Vec<Notice>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PlanItem {
    File(PlanFile),
    Page(PlanPage),
    Database(PlanDatabase),
    Canvas(PlanCanvas),
    FileEntry(PlanFileEntry),
    Relations(PlanRelations),
}

/// Where a Page, Database or Canvas is placed.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PlanParent {
    /// The destination the person chose: the Library root or a Page. Only the root item.
    Destination,
    /// Nested in a Page of this plan.
    Page { page_id: String },
    /// A row of a Database of this plan.
    DataSource { data_source_id: String },
}

/// Where an item came from, kept as import provenance.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Origin {
    pub path: SourcePath,
    /// The source's own identity, such as a Notion page id or an Evernote note guid.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_id: Option<String>,
    /// When the source says the item was created, as RFC 3339.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created: Option<String>,
    /// When the source says the item was last changed, as RFC 3339.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated: Option<String>,
}

/// A Library File copied from the source.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PlanFile {
    pub id: String,
    /// The attachment's stable source path. Open its bytes with [Self::open].
    pub path: SourcePath,
    /// The File's name, normally the source file name.
    pub name: String,
    /// The MIME type when the source states one; otherwise Core infers it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    pub size: u64,
    pub origin: Origin,
}

impl PlanFile {
    /// Reopens bytes from the original source, including attachments stored inside a drawing.
    pub fn open<'a>(
        &self,
        source: &'a dyn crate::SourceTree,
    ) -> Result<Box<dyn std::io::Read + Send + 'a>, ImportError> {
        if let Some(bytes) = crate::obsidian::open_embedded_image(self, source)? {
            return Ok(Box::new(std::io::Cursor::new(bytes)));
        }
        source.open(&self.path)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PlanPage {
    pub id: String,
    pub document_id: String,
    pub parent: PlanParent,
    /// Plain text; Core escapes it as a title.
    pub title: String,
    #[serde(with = "blocks_json")]
    pub body: Vec<Block>,
    /// Row values; only for a Page parented by a Data Source.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub values: Vec<PlanValue>,
    pub origin: Origin,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct PlanDatabase {
    pub id: String,
    pub data_source_id: String,
    /// The Page holding the Database.
    pub parent: PlanParent,
    pub title: String,
    /// `None` makes a collection whose rows have no Status. `Some` tracks work, naming
    /// each stage as the source does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow: Option<PlanWorkflow>,
    /// Options of the built-in Tags Property.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<PlanOption>,
    /// Custom Properties, in display order.
    pub properties: Vec<PlanProperty>,
    /// The first View is the default.
    pub views: Vec<PlanView>,
    pub origin: Origin,
}

/// The six workflow stages every work-tracking Data Source has.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowStage {
    Triage,
    Plan,
    Doing,
    Review,
    Done,
    Canceled,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct PlanWorkflow {
    /// Stage names the source uses, where they differ from Nodex's defaults.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub names: BTreeMap<WorkflowStage, String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PlanProperty {
    pub id: String,
    pub name: String,
    pub schema: PlanPropertySchema,
    /// Options of a Select or Multi-select Property, in order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<PlanOption>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PlanPropertySchema {
    Text,
    Number,
    Checkbox,
    Select,
    MultiSelect,
    Date,
    Datetime,
    Relation {
        target_data_source_id: String,
        many: bool,
    },
}

/// A Property type without its configuration, for describing suggestions.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanPropertySchemaKind {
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

impl PlanPropertySchema {
    pub fn kind(&self) -> PlanPropertySchemaKind {
        match self {
            Self::Text => PlanPropertySchemaKind::Text,
            Self::Number => PlanPropertySchemaKind::Number,
            Self::Checkbox => PlanPropertySchemaKind::Checkbox,
            Self::Select => PlanPropertySchemaKind::Select,
            Self::MultiSelect => PlanPropertySchemaKind::MultiSelect,
            Self::Date => PlanPropertySchemaKind::Date,
            Self::Datetime => PlanPropertySchemaKind::Datetime,
            Self::Relation { .. } => PlanPropertySchemaKind::Relation,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PlanOption {
    pub id: String,
    pub name: String,
    /// One of Nodex's named colors, such as `blue`, when the source has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanViewLayout {
    Board,
    List,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PlanView {
    pub id: String,
    pub name: String,
    pub layout: PlanViewLayout,
    /// A Property id, `status` or `tags` to group by; Board needs one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_by: Option<String>,
    /// Properties shown on rows or cards, in order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shown: Vec<String>,
}

/// One value of a row Page.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PlanValue {
    Property {
        property_id: String,
        value: PlanPropertyValue,
    },
    Tags {
        option_ids: Vec<String>,
    },
    Status {
        stage: WorkflowStage,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PlanPropertyValue {
    Text {
        value: String,
    },
    Number {
        value: f64,
    },
    Checkbox {
        value: bool,
    },
    Select {
        option_id: String,
    },
    MultiSelect {
        option_ids: Vec<String>,
    },
    /// `YYYY-MM-DD`.
    Date {
        value: String,
    },
    /// RFC 3339 with an offset.
    Datetime {
        value: String,
    },
}

/// A drawing that becomes a Canvas.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct PlanCanvas {
    pub id: String,
    pub parent: PlanParent,
    pub title: String,
    /// The drawing's elements, as the Canvas editor stores them.
    pub elements: serde_json::Value,
    /// Images the drawing shows: the drawing's own file key mapped to a File of this plan.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub files: BTreeMap<String, String>,
    pub origin: Origin,
}

/// A File listed among a Page's Files under a portable path, for files no note shows.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PlanFileEntry {
    pub page_id: String,
    pub file_id: String,
    /// The path relative to the folder the Page stands for, such as `scans/receipt.pdf`.
    pub path: String,
}

/// Relation values, set once every row they name exists.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PlanRelations {
    pub page_id: String,
    pub property_id: String,
    pub target_page_ids: Vec<String>,
}

impl PlanItem {
    /// The identity the item creates, if it creates one.
    pub fn id(&self) -> Option<&str> {
        match self {
            Self::File(file) => Some(&file.id),
            Self::Page(page) => Some(&page.id),
            Self::Database(database) => Some(&database.id),
            Self::Canvas(canvas) => Some(&canvas.id),
            Self::FileEntry(_) | Self::Relations(_) => None,
        }
    }
}

impl Plan {
    /// The first Page, which holds the imported content.
    pub fn root(&self) -> Option<&PlanPage> {
        self.items.iter().find_map(|item| match item {
            PlanItem::Page(page) => Some(page),
            _ => None,
        })
    }

    /// Checks the ordering and reference rules described in the module documentation.
    pub fn validate(&self) -> Result<(), ImportError> {
        let fail = |message: String| Err(ImportError::invalid_plan(message));
        let Some((root_index, PlanItem::Page(root))) = self
            .items
            .iter()
            .enumerate()
            .find(|(_, item)| !matches!(item, PlanItem::File(_)))
        else {
            return fail("The first non-File item must be the root Page".into());
        };
        if root.parent != PlanParent::Destination {
            return fail("The root Page must be placed at the destination".into());
        }
        let mut ids = HashSet::new();
        let mut pages = HashSet::new();
        let mut files = HashSet::new();
        let mut sources = HashSet::new();
        let mut block_ids = HashSet::new();
        for (index, item) in self.items.iter().enumerate() {
            if let Some(id) = item.id()
                && !ids.insert(id.to_owned())
            {
                return fail(format!("Item {index} reuses identity {id}"));
            }
            let parent_ok = |parent: &PlanParent| match parent {
                PlanParent::Destination => index == root_index,
                PlanParent::Page { page_id } => pages.contains(page_id),
                PlanParent::DataSource { data_source_id } => sources.contains(data_source_id),
            };
            match item {
                PlanItem::File(file) => {
                    files.insert(file.id.as_str());
                }
                PlanItem::Page(page) => {
                    if !parent_ok(&page.parent) {
                        return fail(format!("Page {} comes before its parent", page.id));
                    }
                    if !page.values.is_empty()
                        && !matches!(page.parent, PlanParent::DataSource { .. })
                    {
                        return fail(format!("Page {} has values but is not a row", page.id));
                    }
                    check_body(&page.id, &page.body, &files, &mut block_ids)?;
                    pages.insert(page.id.clone());
                }
                PlanItem::Database(database) => {
                    if matches!(database.parent, PlanParent::DataSource { .. })
                        || !parent_ok(&database.parent)
                    {
                        return fail(format!("Database {} has no valid parent", database.id));
                    }
                    if database.views.is_empty() {
                        return fail(format!("Database {} has no View", database.id));
                    }
                    sources.insert(database.data_source_id.clone());
                }
                PlanItem::Canvas(canvas) => {
                    if matches!(canvas.parent, PlanParent::DataSource { .. })
                        || !parent_ok(&canvas.parent)
                    {
                        return fail(format!("Canvas {} has no valid parent", canvas.id));
                    }
                    if let Some(file) = canvas
                        .files
                        .values()
                        .find(|file| !files.contains(file.as_str()))
                    {
                        return fail(format!("Canvas {} uses File {file} before it", canvas.id));
                    }
                }
                PlanItem::FileEntry(entry) => {
                    if !pages.contains(&entry.page_id) || !files.contains(entry.file_id.as_str()) {
                        return fail(format!("File entry {} comes too early", entry.path));
                    }
                }
                PlanItem::Relations(relations) => {
                    let named =
                        std::iter::once(&relations.page_id).chain(relations.target_page_ids.iter());
                    if let Some(page) = named.into_iter().find(|page| !pages.contains(*page)) {
                        return fail(format!("Relation names Page {page} before it exists"));
                    }
                }
            }
        }
        Ok(())
    }
}

fn check_body(
    page_id: &str,
    blocks: &[Block],
    files: &HashSet<&str>,
    block_ids: &mut HashSet<String>,
) -> Result<(), ImportError> {
    for block in blocks {
        if let Some(id) = &block.id
            && !block_ids.insert(id.clone())
        {
            return Err(ImportError::invalid_plan(format!(
                "Page {page_id} reuses Block identity {id}"
            )));
        }
        if let Some(file) = block_file_ids(block).find(|file| !files.contains(file)) {
            return Err(ImportError::invalid_plan(format!(
                "Page {page_id} uses File {file} before it exists"
            )));
        }
        check_body(page_id, &block.children, files, block_ids)?;
    }
    Ok(())
}

pub(crate) fn body_file_ids(blocks: &[Block]) -> impl Iterator<Item = &str> {
    let mut stack: Vec<_> = blocks.iter().rev().collect();
    std::iter::from_fn(move || {
        let block = stack.pop()?;
        stack.extend(block.children.iter().rev());
        Some(block)
    })
    .flat_map(block_file_ids)
}

fn block_file_ids(block: &Block) -> impl Iterator<Item = &str> {
    let image = match &block.kind {
        BlockKind::Image { url, .. } => Some(url.as_str()),
        _ => None,
    };
    let cells = match &block.kind {
        BlockKind::Table(table) => Some(&table.rows),
        _ => None,
    };
    let text = block.text().into_iter().flatten().chain(
        cells
            .into_iter()
            .flatten()
            .flatten()
            .flat_map(|cell| &cell.text),
    );
    let inline_urls = text.filter_map(|inline| match inline {
        Inline::Attachment(attachment) => Some(attachment.source.as_str()),
        Inline::Image(image) => Some(image.url.as_str()),
        _ => None,
    });
    image
        .into_iter()
        .chain(inline_urls)
        .filter_map(|url| url.strip_prefix("nodex://files/"))
}

/// Bodies cross the plan boundary as the Block JSON Nodex stores, which keeps Block
/// identities that exact Markdown leaves out.
mod blocks_json {
    use nodex_markdown::{Block, blocks_from_json, blocks_to_json};
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<S: Serializer>(blocks: &[Block], serializer: S) -> Result<S::Ok, S::Error> {
        blocks_to_json(blocks).serialize(serializer)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<Block>, D::Error> {
        let value = serde_json::Value::deserialize(deserializer)?;
        blocks_from_json(&value).map_err(serde::de::Error::custom)
    }
}
