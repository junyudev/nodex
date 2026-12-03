//! Readers that turn another app's notes into a Nodex import plan.
//!
//! An import has two passes over one [`SourceTree`]:
//!
//! 1. [`outline`] reads the source and describes what an import would create: the tree of
//!    containers (folders, databases, notebooks) with their counts, what each container
//!    could become, and what will not come across exactly. It allocates no identities and
//!    is what a person reviews before importing.
//! 2. [`plan`] reads the source again with the person's choices and an [`IdAllocator`],
//!    and returns every Page, Database, File and relation to create, in the order Core
//!    must create them. Bodies are Nodex Blocks whose links already name the allocated
//!    identities, so Core never rewrites content after the fact.
//!
//! The crate never touches a Profile, a database or the network. Core owns reading the
//! chosen path, allocating identities and materializing the plan; the CLI can run the
//! outline offline.

pub mod body;
pub mod error;
pub mod ids;
pub mod kind;
pub mod notice;
pub mod outline;
pub mod plan;
pub mod source;

mod build;
mod evernote;
mod html;
mod markdown;
mod notion;
mod obsidian;

pub use error::{ImportError, ImportErrorCode};
pub use ids::{IdAllocator, IdRole, SequentialIds};
pub use kind::{DetectedSource, SourceKind, detect};
pub use notice::{Notice, NoticeCode, NoticeSample, Notices};
pub use outline::{
    ContainerKind, ContainerMode, DatabaseSuggestion, Outline, OutlineNode, SuggestedProperty,
    Totals,
};
pub use plan::{
    Origin, Plan, PlanCanvas, PlanDatabase, PlanFile, PlanFileEntry, PlanItem, PlanOption,
    PlanOptions, PlanPage, PlanParent, PlanProperty, PlanPropertySchema, PlanPropertySchemaKind,
    PlanPropertyValue, PlanRelations, PlanValue, PlanView, PlanViewLayout, PlanWorkflow,
    WorkflowStage,
};
pub use source::{EntryKind, SourceEntry, SourcePath, SourceTree, open_source};

/// The most entries one source may list. Larger sources are refused before reading.
pub const MAX_SOURCE_ENTRIES: usize = 250_000;
/// The most Pages one import may create.
pub const MAX_IMPORT_PAGES: usize = 50_000;
/// The largest single File an import copies; larger files are reported and left out.
pub const MAX_IMPORT_FILE_BYTES: u64 = 64 * 1024 * 1024;
/// The largest note an import reads as text; larger notes are reported and left out.
pub const MAX_NOTE_BYTES: u64 = 8 * 1024 * 1024;

/// Describes what importing `source` would create, for review.
pub fn outline(source: &dyn SourceTree, kind: SourceKind) -> Result<Outline, ImportError> {
    match kind {
        SourceKind::Obsidian | SourceKind::Markdown => obsidian::outline(source, kind),
        SourceKind::Notion => notion::outline(source),
        SourceKind::Evernote => evernote::outline(source),
    }
}

/// Builds the complete import plan for `source` with the person's choices.
pub fn plan(
    source: &dyn SourceTree,
    kind: SourceKind,
    options: &PlanOptions,
    ids: &mut dyn IdAllocator,
) -> Result<Plan, ImportError> {
    let plan = match kind {
        SourceKind::Obsidian | SourceKind::Markdown => obsidian::plan(source, kind, options, ids),
        SourceKind::Notion => notion::plan(source, options, ids),
        SourceKind::Evernote => evernote::plan(source, options, ids),
    }?;
    plan.validate()?;
    Ok(plan)
}
