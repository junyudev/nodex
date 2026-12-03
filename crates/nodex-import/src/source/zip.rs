use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

use zip::{ZipArchive, read::ZipFile};

use super::{EntryKind, SourceEntry, SourcePath, SourceTree, cursor::FileCursor, finish_entries};
use crate::{ImportError, MAX_SOURCE_ENTRIES};

// Entry metadata can exceed the import limits so readers can report oversized notes and
// Files. The archive itself still has a hard bound on the size of any opened stream.
const MAX_ZIP_ENTRY_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_ZIP_PARTS_BYTES: u64 = 4 * MAX_ZIP_ENTRY_BYTES;
const MAX_PATH_DEPTH: usize = 128;

type Archive = ZipArchive<FileCursor>;
type Member<'a> = ZipFile<'a, FileCursor>;

#[ouroboros::self_referencing]
struct MemberReader {
    archive: Archive,
    #[borrows(mut archive)]
    #[not_covariant]
    member: Member<'this>,
}

impl Read for MemberReader {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.with_member_mut(|member| member.read(buffer))
    }
}

/// A ZIP archive. Top-level Notion Part archives are expanded into the same tree.
pub struct ZipSource {
    name: String,
    entries: Vec<SourceEntry>,
    archives: Vec<Archive>,
    members: BTreeMap<SourcePath, (usize, usize)>,
}

impl ZipSource {
    pub fn open(path: &Path) -> Result<Self, ImportError> {
        let archive = open_archive(File::open(path).map_err(unreadable)?)?;
        let mut source = Self {
            name: path
                .file_stem()
                .and_then(|name| name.to_str())
                .unwrap_or("Import")
                .to_owned(),
            entries: Vec::new(),
            archives: vec![archive],
            members: BTreeMap::new(),
        };
        let mut listed = 0;
        let mut part_bytes = 0u64;
        let mut archive_index = 0;
        while archive_index < source.archives.len() {
            let archive = source.archives[archive_index].clone();
            listed += archive.len();
            if listed > MAX_SOURCE_ENTRIES {
                return Err(ImportError::too_large("The archive lists too many entries"));
            }
            for index in 0..archive.len() {
                let data = archive.by_index_data(index).map_err(unreadable)?;
                let name = data.name().map_err(unreadable)?;
                if data.is_dir() && matches!(name.as_ref(), "." | "./" | ".\\") {
                    continue;
                }
                let path = zip_path(&name)?;
                if data.is_symlink()
                    || path
                        .segments()
                        .any(|part| matches!(part, "__MACOSX" | ".DS_Store"))
                {
                    continue;
                }
                let kind = if data.is_dir() {
                    EntryKind::Directory
                } else {
                    EntryKind::File
                };
                let size = if data.is_dir() { 0 } else { data.size() };
                if archive_index == 0 && kind == EntryKind::File && is_part(&path) {
                    part_bytes = part_bytes.saturating_add(size);
                    if part_bytes > MAX_ZIP_PARTS_BYTES {
                        return Err(ImportError::too_large("The nested archives are too large"));
                    }
                    let mut part = tempfile::tempfile().map_err(unreadable)?;
                    io::copy(&mut member_reader(archive.clone(), index, size)?, &mut part)
                        .map_err(unreadable)?;
                    source.archives.push(open_archive(part)?);
                    continue;
                }
                if kind == EntryKind::File {
                    // Keep the first copy if two export parts contain the same file.
                    source
                        .members
                        .entry(path.clone())
                        .or_insert((archive_index, index));
                }
                source.entries.push(SourceEntry { path, kind, size });
            }
            archive_index += 1;
        }
        source.entries = finish_entries(source.entries)?;
        Ok(source)
    }
}

fn is_part(path: &SourcePath) -> bool {
    path.segments().count() == 1
        && path.extension().as_deref() == Some("zip")
        && path
            .stem()
            .rsplit_once("-Part-")
            .is_some_and(|(_, number)| {
                !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())
            })
}

fn zip_path(name: &str) -> Result<SourcePath, ImportError> {
    let invalid = || ImportError::unreadable("The archive contains an invalid relative path");
    if name.starts_with(['/', '\\']) || name.contains([':', '\0']) {
        return Err(invalid());
    }
    SourcePath::new(name)
        .filter(|path| path.segments().count() <= MAX_PATH_DEPTH)
        .ok_or_else(invalid)
}

fn unreadable(error: impl std::fmt::Display) -> ImportError {
    ImportError::unreadable(format!("Could not read ZIP archive: {error}"))
}

fn open_archive(file: File) -> Result<Archive, ImportError> {
    ZipArchive::new(FileCursor::new(file)).map_err(unreadable)
}

fn member_reader(
    archive: Archive,
    index: usize,
    size: u64,
) -> Result<impl Read + Send, ImportError> {
    if size > MAX_ZIP_ENTRY_BYTES {
        return Err(ImportError::too_large("A ZIP entry is too large"));
    }
    let reader = MemberReaderTryBuilder {
        archive,
        member_builder: |archive| archive.by_index(index),
    }
    .try_build()
    .map_err(unreadable)?;
    Ok(BoundedMember {
        reader,
        remaining: size,
    })
}

struct BoundedMember {
    reader: MemberReader,
    remaining: u64,
}

impl Read for BoundedMember {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        if bytes.is_empty() {
            return Ok(0);
        }
        if self.remaining == 0 {
            return match self.reader.read(&mut [0])? {
                0 => Ok(0),
                _ => Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "ZIP entry exceeds its size",
                )),
            };
        }
        let limit = bytes.len().min(self.remaining as usize);
        let count = self.reader.read(&mut bytes[..limit])?;
        if count == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "truncated ZIP entry",
            ));
        }
        self.remaining -= count as u64;
        Ok(count)
    }
}

impl SourceTree for ZipSource {
    fn name(&self) -> &str {
        &self.name
    }

    fn entries(&self) -> &[SourceEntry] {
        &self.entries
    }

    fn read(&self, path: &SourcePath) -> Result<Vec<u8>, ImportError> {
        let mut bytes = Vec::new();
        self.open(path)?
            .read_to_end(&mut bytes)
            .map_err(unreadable)?;
        Ok(bytes)
    }

    fn open(&self, path: &SourcePath) -> Result<Box<dyn Read + Send + '_>, ImportError> {
        let &(archive, index) = self
            .members
            .get(path)
            .ok_or_else(|| ImportError::not_found(format!("{path} is not in the archive")))?;
        let archive = self.archives[archive].clone();
        let size = archive.by_index_data(index).map_err(unreadable)?.size();
        Ok(Box::new(member_reader(archive, index, size)?))
    }
}
