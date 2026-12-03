//! The files an import reads, independent of whether they sit in a folder or an archive.

mod cursor;
mod directory;
mod enex;
mod zip;

use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

pub use directory::{DirectorySource, SingleFileSource};
pub use zip::ZipSource;

use crate::{ImportError, MAX_SOURCE_ENTRIES};

/// A portable path relative to the source root: `/`-separated, NFC-normalized, without
/// empty, `.` or `..` segments. macOS may report the same name decomposed (NFD); keeping
/// one normalized spelling lets links written either way find their target.
#[derive(Clone, Debug, Default, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(transparent)]
pub struct SourcePath(String);

impl SourcePath {
    /// The root of the source, the parent of every entry.
    pub fn root() -> Self {
        Self(String::new())
    }

    /// Normalizes a relative path, accepting `\` as a separator. Returns `None` for a path
    /// that leaves the root or names nothing.
    pub fn new(path: &str) -> Option<Self> {
        let mut segments = Vec::new();
        for segment in path.split(['/', '\\']) {
            match segment {
                "" | "." => {}
                ".." => return None,
                segment => segments.push(segment.nfc().collect::<String>()),
            }
        }
        if segments.is_empty() {
            return None;
        }
        Some(Self(segments.join("/")))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn is_root(&self) -> bool {
        self.0.is_empty()
    }

    /// The last segment, such as `Note.md`.
    pub fn file_name(&self) -> &str {
        self.0.rsplit('/').next().unwrap_or("")
    }

    /// The file name without its final extension, such as `Note` for `Note.md`.
    pub fn stem(&self) -> &str {
        let name = self.file_name();
        match name.rfind('.') {
            Some(0) | None => name,
            Some(dot) => &name[..dot],
        }
    }

    /// The lowercase final extension without its dot, such as `md`.
    pub fn extension(&self) -> Option<String> {
        let name = self.file_name();
        let dot = name.rfind('.')?;
        (dot > 0).then(|| name[dot + 1..].to_ascii_lowercase())
    }

    pub fn parent(&self) -> Option<SourcePath> {
        if self.0.is_empty() {
            return None;
        }
        Some(match self.0.rfind('/') {
            Some(slash) => Self(self.0[..slash].to_owned()),
            None => Self::root(),
        })
    }

    pub fn join(&self, segment: &str) -> Option<SourcePath> {
        if self.0.is_empty() {
            Self::new(segment)
        } else {
            Self::new(&format!("{}/{}", self.0, segment))
        }
    }

    pub fn segments(&self) -> impl Iterator<Item = &str> {
        self.0.split('/').filter(|segment| !segment.is_empty())
    }
}

impl std::fmt::Display for SourcePath {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    File,
    Directory,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SourceEntry {
    pub path: SourcePath,
    pub kind: EntryKind,
    /// Byte length of a file; zero for a directory.
    pub size: u64,
}

/// A read-only tree of files. Entries are listed once, sorted by path, with every parent
/// directory listed before its children. Symbolic links are never followed.
pub trait SourceTree: Send + Sync {
    /// The name a person knows the source by: a vault's folder name or an archive's stem.
    fn name(&self) -> &str;
    fn entries(&self) -> &[SourceEntry];
    /// Reads one file completely. Readers bound what they read by [`SourceEntry::size`].
    fn read(&self, path: &SourcePath) -> Result<Vec<u8>, ImportError>;
    /// Streams one file, for copying large attachments without holding them in memory.
    fn open(&self, path: &SourcePath) -> Result<Box<dyn Read + Send + '_>, ImportError>;

    fn entry(&self, path: &SourcePath) -> Option<&SourceEntry> {
        let entries = self.entries();
        entries
            .binary_search_by(|entry| entry.path.cmp(path))
            .ok()
            .map(|index| &entries[index])
    }

    /// Reads a file as UTF-8 text, dropping a leading byte-order mark and normalizing line
    /// endings to `\n`. Invalid UTF-8 is replaced rather than refused.
    fn read_text(&self, path: &SourcePath) -> Result<String, ImportError> {
        let bytes = self.read(path)?;
        let text = String::from_utf8_lossy(&bytes);
        let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
        Ok(text.replace("\r\n", "\n").replace('\r', "\n"))
    }
}

/// Opens a folder, an archive or a single file as a source.
pub fn open_source(path: &Path) -> Result<Box<dyn SourceTree>, ImportError> {
    let metadata = std::fs::symlink_metadata(path)
        .map_err(|_| ImportError::not_found("The chosen path does not exist"))?;
    if !metadata.is_dir() && !metadata.is_file() {
        return Err(ImportError::unsupported(
            "The chosen path is not a folder or a file",
        ));
    }
    let is_zip = path
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("zip"));
    let source: Box<dyn SourceTree> = if metadata.is_dir() {
        Box::new(DirectorySource::open(path)?)
    } else if is_zip {
        Box::new(ZipSource::open(path)?)
    } else {
        Box::new(SingleFileSource::open(path)?)
    };
    if matches!(
        crate::kind::detect_kind(source.as_ref()),
        Ok(crate::SourceKind::Evernote)
    ) {
        return Ok(Box::new(enex::EnexSource::new(source)?));
    }
    Ok(source)
}

/// Sorts entries, adds missing parent directories and enforces the entry bound. Shared by
/// every [`SourceTree`] implementation so all of them list entries the same way.
pub(crate) fn finish_entries(
    mut entries: Vec<SourceEntry>,
) -> Result<Vec<SourceEntry>, ImportError> {
    use std::collections::BTreeMap;

    let collision = |path: &SourcePath| {
        ImportError::unreadable(format!(
            "The source lists {path} as both a file and a directory"
        ))
    };
    let mut paths = BTreeMap::new();
    for entry in &entries {
        if paths
            .insert(entry.path.clone(), entry.kind)
            .is_some_and(|kind| kind != entry.kind)
        {
            return Err(collision(&entry.path));
        }
    }
    let mut directories = Vec::new();
    for entry in &entries {
        let mut parent = entry.path.parent();
        while let Some(path) = parent {
            if path.is_root() {
                break;
            }
            match paths.insert(path.clone(), EntryKind::Directory) {
                Some(EntryKind::Directory) => break,
                Some(EntryKind::File) => return Err(collision(&path)),
                None => {}
            }
            parent = path.parent();
            directories.push(SourceEntry {
                path,
                kind: EntryKind::Directory,
                size: 0,
            });
            if paths.len() > MAX_SOURCE_ENTRIES {
                return Err(ImportError::too_large("The source lists too many entries"));
            }
        }
    }
    entries.extend(directories);
    entries.sort_by(|left, right| left.path.cmp(&right.path));
    entries.dedup_by(|right, left| left.path == right.path);
    if entries.len() > MAX_SOURCE_ENTRIES {
        return Err(ImportError::too_large(format!(
            "The source lists more than {MAX_SOURCE_ENTRIES} files"
        )));
    }
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_paths_are_portable_and_normalized() {
        assert_eq!(SourcePath::new("a\\b/./c.md").unwrap().as_str(), "a/b/c.md");
        assert!(SourcePath::new("../outside.md").is_none());
        assert!(SourcePath::new("/").is_none());
        let decomposed = SourcePath::new("Cafe\u{301}.md").unwrap();
        assert_eq!(decomposed.as_str(), "Caf\u{e9}.md");
        let path = SourcePath::new("Notes/Daily/2024-01-05.md").unwrap();
        assert_eq!(path.stem(), "2024-01-05");
        assert_eq!(path.extension().as_deref(), Some("md"));
        assert_eq!(path.parent().unwrap().as_str(), "Notes/Daily");
        assert_eq!(SourcePath::new(".obsidian").unwrap().stem(), ".obsidian");
    }
}
