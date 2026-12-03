use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};

use super::{EntryKind, SourceEntry, SourcePath, SourceTree, cursor::FileCursor, finish_entries};
use crate::{ImportError, ImportErrorCode, MAX_SOURCE_ENTRIES, evernote};

const MAX_RESOURCES_BYTES: u64 = 8 * 1024 * 1024 * 1024;

pub(super) struct EnexSource {
    source: Box<dyn SourceTree>,
    entries: Vec<SourceEntry>,
    resources: BTreeMap<SourcePath, (u64, u64)>,
    spool: Option<FileCursor>,
}

impl EnexSource {
    pub(super) fn new(source: Box<dyn SourceTree>) -> Result<Self, ImportError> {
        let mut resources = BTreeMap::new();
        let mut spool: Option<File> = None;
        let mut offset = 0u64;
        let existing: BTreeSet<_> = source.entries().iter().map(|entry| &entry.path).collect();
        for notebook in evernote::notebooks(source.as_ref()) {
            let result = evernote::visit_resources(source.as_ref(), &notebook, |path, bytes| {
                if resources.contains_key(path) {
                    return Ok(());
                }
                if existing.contains(path)
                    || path.parent().is_some_and(|hash_folder| {
                        existing.contains(&hash_folder)
                            || hash_folder
                                .parent()
                                .is_some_and(|folder| existing.contains(&folder))
                    })
                {
                    return Err(ImportError::unsupported(
                        "A file conflicts with an Evernote resource path",
                    ));
                }
                let size = bytes.len() as u64;
                if offset + size > MAX_RESOURCES_BYTES
                    || existing.len() + resources.len() >= MAX_SOURCE_ENTRIES
                {
                    return Err(ImportError::too_large(
                        "The source contains too many Evernote resources",
                    ));
                }
                if spool.is_none() {
                    spool = Some(tempfile::tempfile().map_err(spool_error)?);
                }
                if let Some(file) = &mut spool {
                    file.write_all(bytes).map_err(spool_error)?;
                }
                resources.insert(path.clone(), (offset, size));
                offset += size;
                Ok(())
            });
            // Completed notes remain readable if the notebook ends in damaged XML.
            // The reader reports the problem in the outline and plan.
            if let Err(error) = result
                && error.code != ImportErrorCode::Unreadable
            {
                return Err(error);
            }
        }
        let mut entries = source.entries().to_vec();
        entries.extend(resources.iter().map(|(path, &(_, size))| SourceEntry {
            path: path.clone(),
            kind: EntryKind::File,
            size,
        }));
        Ok(Self {
            source,
            entries: finish_entries(entries)?,
            resources,
            spool: spool.map(FileCursor::new),
        })
    }
}

fn spool_error(error: std::io::Error) -> ImportError {
    ImportError::unsupported(format!("Could not spool Evernote resources: {error}"))
}

impl SourceTree for EnexSource {
    fn name(&self) -> &str {
        self.source.name()
    }

    fn entries(&self) -> &[SourceEntry] {
        &self.entries
    }

    fn read(&self, path: &SourcePath) -> Result<Vec<u8>, ImportError> {
        let mut bytes = Vec::new();
        self.open(path)?
            .read_to_end(&mut bytes)
            .map_err(|error| ImportError::unreadable(error.to_string()))?;
        Ok(bytes)
    }

    fn open(&self, path: &SourcePath) -> Result<Box<dyn Read + Send + '_>, ImportError> {
        if let Some(&(offset, size)) = self.resources.get(path)
            && let Some(mut spool) = self.spool.clone()
        {
            spool
                .seek(SeekFrom::Start(offset))
                .map_err(|error| ImportError::unreadable(error.to_string()))?;
            return Ok(Box::new(spool.take(size)));
        }
        self.source.open(path)
    }
}
