use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use super::{EntryKind, SourceEntry, SourcePath, SourceTree, finish_entries};
use crate::{ImportError, MAX_SOURCE_ENTRIES};

/// A folder on disk. Symbolic links and special files are skipped, never followed, so a
/// vault cannot pull in files from elsewhere on the computer.
pub struct DirectorySource {
    root: PathBuf,
    name: String,
    entries: Vec<SourceEntry>,
}

impl DirectorySource {
    pub fn open(root: &Path) -> Result<Self, ImportError> {
        let name = root
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("Import")
            .to_owned();
        let mut entries = Vec::new();
        let mut pending = vec![(root.to_path_buf(), SourcePath::root())];
        while let Some((directory, relative)) = pending.pop() {
            let listing = fs::read_dir(&directory).map_err(|error| {
                ImportError::unreadable(format!("Could not read {}: {error}", directory.display()))
            })?;
            for item in listing {
                let item = item.map_err(|error| ImportError::unreadable(error.to_string()))?;
                let Some(file_name) = item.file_name().to_str().map(str::to_owned) else {
                    continue;
                };
                let Some(path) = relative.join(&file_name) else {
                    continue;
                };
                let Ok(metadata) = fs::symlink_metadata(item.path()) else {
                    continue;
                };
                if metadata.is_dir() {
                    entries.push(SourceEntry {
                        path: path.clone(),
                        kind: EntryKind::Directory,
                        size: 0,
                    });
                    pending.push((item.path(), path));
                } else if metadata.is_file() {
                    entries.push(SourceEntry {
                        path,
                        kind: EntryKind::File,
                        size: metadata.len(),
                    });
                }
                if entries.len() > MAX_SOURCE_ENTRIES {
                    return Err(ImportError::too_large(format!(
                        "The folder holds more than {MAX_SOURCE_ENTRIES} files"
                    )));
                }
            }
        }
        Ok(Self {
            root: root.to_path_buf(),
            name,
            entries: finish_entries(entries)?,
        })
    }

    fn resolve(&self, path: &SourcePath) -> Result<PathBuf, ImportError> {
        let entry = self
            .entry(path)
            .filter(|entry| entry.kind == EntryKind::File)
            .ok_or_else(|| ImportError::not_found(format!("{path} is not in the source")))?;
        // Entries were listed from disk, so their on-disk spelling may be NFD while the
        // SourcePath is NFC. Walk segments matching either spelling.
        let mut resolved = self.root.clone();
        for segment in entry.path.segments() {
            let direct = resolved.join(segment);
            if fs::symlink_metadata(&direct).is_ok() {
                resolved = direct;
                continue;
            }
            let listing = fs::read_dir(&resolved)
                .map_err(|error| ImportError::unreadable(error.to_string()))?;
            let matched = listing.filter_map(Result::ok).find(|item| {
                item.file_name()
                    .to_str()
                    .and_then(SourcePath::new)
                    .is_some_and(|name| name.as_str() == segment)
            });
            resolved = matched.map(|item| item.path()).ok_or_else(|| {
                ImportError::not_found(format!("{path} is no longer in the source"))
            })?;
        }
        let metadata = fs::symlink_metadata(&resolved)
            .map_err(|_| ImportError::not_found(format!("{path} is no longer in the source")))?;
        if !metadata.is_file() {
            return Err(ImportError::not_found(format!(
                "{path} is not a regular file"
            )));
        }
        Ok(resolved)
    }
}

impl SourceTree for DirectorySource {
    fn name(&self) -> &str {
        &self.name
    }

    fn entries(&self) -> &[SourceEntry] {
        &self.entries
    }

    fn read(&self, path: &SourcePath) -> Result<Vec<u8>, ImportError> {
        fs::read(self.resolve(path)?).map_err(|error| ImportError::unreadable(error.to_string()))
    }

    fn open(&self, path: &SourcePath) -> Result<Box<dyn Read + Send + '_>, ImportError> {
        let file = fs::File::open(self.resolve(path)?)
            .map_err(|error| ImportError::unreadable(error.to_string()))?;
        Ok(Box::new(file))
    }
}

/// One file chosen on its own, such as a single `.enex` notebook or `.md` note.
pub struct SingleFileSource {
    file: PathBuf,
    name: String,
    entries: Vec<SourceEntry>,
}

impl SingleFileSource {
    pub fn open(file: &Path) -> Result<Self, ImportError> {
        let metadata = fs::symlink_metadata(file)
            .map_err(|_| ImportError::not_found("The chosen file does not exist"))?;
        if !metadata.is_file() {
            return Err(ImportError::unsupported(
                "The chosen path is not a regular file",
            ));
        }
        let file_name = file
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| ImportError::unsupported("The file name is not valid text"))?;
        let path = SourcePath::new(file_name)
            .ok_or_else(|| ImportError::unsupported("The file name is not usable"))?;
        Ok(Self {
            file: file.to_path_buf(),
            name: path.stem().to_owned(),
            entries: vec![SourceEntry {
                path,
                kind: EntryKind::File,
                size: metadata.len(),
            }],
        })
    }
}

impl SourceTree for SingleFileSource {
    fn name(&self) -> &str {
        &self.name
    }

    fn entries(&self) -> &[SourceEntry] {
        &self.entries
    }

    fn read(&self, path: &SourcePath) -> Result<Vec<u8>, ImportError> {
        if *path != self.entries[0].path {
            return Err(ImportError::not_found(format!(
                "{path} is not in the source"
            )));
        }
        fs::read(&self.file).map_err(|error| ImportError::unreadable(error.to_string()))
    }

    fn open(&self, path: &SourcePath) -> Result<Box<dyn Read + Send + '_>, ImportError> {
        if *path != self.entries[0].path {
            return Err(ImportError::not_found(format!(
                "{path} is not in the source"
            )));
        }
        let file = fs::File::open(&self.file)
            .map_err(|error| ImportError::unreadable(error.to_string()))?;
        Ok(Box::new(file))
    }
}
