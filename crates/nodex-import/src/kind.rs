use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::source::{EntryKind, SourceTree, open_source};
use crate::{ImportError, SourcePath};

/// The app a source comes from. Each kind has its own reader.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    /// A folder with an `.obsidian` configuration folder, or an archive of one.
    Obsidian,
    /// A folder or archive of Markdown files, or one Markdown file.
    Markdown,
    /// A Notion export archive in HTML or Markdown & CSV format.
    Notion,
    /// One `.enex` notebook export, or a folder of them.
    Evernote,
}

pub struct DetectedSource {
    pub kind: SourceKind,
    pub source: Box<dyn SourceTree>,
}

/// Opens `path` and decides which reader understands it.
pub fn detect(path: &Path) -> Result<DetectedSource, ImportError> {
    let source = open_source(path)?;
    let kind = detect_kind(source.as_ref())?;
    Ok(DetectedSource { kind, source })
}

pub(crate) fn detect_kind(source: &dyn SourceTree) -> Result<SourceKind, ImportError> {
    let mut markdown = 0usize;
    let mut enex = 0usize;
    let mut html = 0usize;
    let mut csv = 0usize;
    let mut notion_named = 0usize;
    let mut obsidian = false;
    for entry in source.entries() {
        if entry.kind == EntryKind::Directory {
            if entry.path.segments().any(|segment| segment == ".obsidian") {
                obsidian = true;
            }
            continue;
        }
        if matches!(
            entry.path.extension().as_deref(),
            Some("md" | "markdown" | "html" | "htm" | "csv")
        ) && notion_export_name(&entry.path)
        {
            notion_named += 1;
        }
        match entry.path.extension().as_deref() {
            Some("md" | "markdown") => markdown += 1,
            Some("enex") if entry.path.parent().is_some_and(|path| path.is_root()) => enex += 1,
            Some("html" | "htm") => html += 1,
            Some("csv") => csv += 1,
            _ => {}
        }
    }
    if obsidian {
        return Ok(SourceKind::Obsidian);
    }
    // Notion names every exported page and database `Title <32 hex digits>`.
    if notion_named > 0 && (html > 0 || markdown > 0 || csv > 0) {
        return Ok(SourceKind::Notion);
    }
    if enex > 0 && markdown == 0 {
        return Ok(SourceKind::Evernote);
    }
    if markdown > 0 {
        return Ok(SourceKind::Markdown);
    }
    Err(ImportError::unsupported(
        "Nodex found no notes it knows how to import here",
    ))
}

/// Whether a file name ends in Notion's 32-hex-digit page or database id.
pub(crate) fn notion_export_name(path: &SourcePath) -> bool {
    let stem = path
        .stem()
        .strip_suffix("_all")
        .unwrap_or_else(|| path.stem());
    let Some((_, id)) = stem.rsplit_once(' ') else {
        return false;
    };
    id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}
