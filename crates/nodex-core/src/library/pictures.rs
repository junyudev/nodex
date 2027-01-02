//! The words in the Library's pictures.
//!
//! A picture is an immutable Blob, so its words are found out once and kept by content. Where a
//! picture is used is joined when someone searches: editing, moving or copying a Page costs
//! nothing here, and a replaced File never answers with the words of its old picture. The words
//! stay out of the Page, its Document and its history, because nobody wrote them there.
mod reading;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

use nodex_core_contracts::CoreError;
use nodex_core_contracts::library::{
    LibraryPageSearchTextPart, LibraryPictureCoverage, LibraryPictureCoverageState,
};
use nodex_search_kernel::{ANALYZER_VERSION, QueryWord, page_query_words};
use rusqlite::{Connection, OptionalExtension, params};

use crate::document::search_projection::{PICTURE_WORDS, index_segments};
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode, with_immediate_transaction};
use crate::infrastructure::writer::{StoreReaders, StoreWriter};

use super::page_search::{in_picture, merge_highlights};
use super::{LibraryModule, block_search, core_error, invalid_input};

pub use reading::TextLine;

/// A dense page of a book holds about 5 KB. The bound keeps one write short.
const MAX_TEXT_BYTES: usize = 48 * 1024;
const REINDEX_PICTURES: i64 = 8;

/// A picture whose words nobody has found out yet.
#[derive(Clone, Debug)]
pub struct WaitingPicture {
    pub id: i64,
    pub path: PathBuf,
}

/// What a reader says about one picture.
#[derive(Clone, Debug)]
pub enum PictureReading {
    Lines(Vec<TextLine>),
    /// This is not a picture the computer can open, so it will never have words.
    Unreadable,
}

/// How reading goes on this computer. It describes the running Core, so it is never stored: the
/// same Library can be opened where pictures can be read and where they cannot.
#[derive(Default)]
pub(crate) struct PictureReaderStatus {
    available: AtomicBool,
    given_up: AtomicU32,
}

impl LibraryModule {
    /// Tell searches whether this Core can read pictures, and how many it stopped trying.
    pub fn set_picture_reader(&self, available: bool, given_up: usize) {
        let status = self.page_search.picture_reader();
        status.available.store(available, Ordering::Relaxed);
        status.given_up.store(
            u32::try_from(given_up).unwrap_or(u32::MAX),
            Ordering::Relaxed,
        );
    }

    /// The newest picture that waits to be read, except the ones in `skipped`.
    pub fn next_waiting_picture(
        &self,
        queued_since: Option<&str>,
        skipped: &[i64],
    ) -> Result<Option<WaitingPicture>, CoreError> {
        let Some(readers) = &self.readers else {
            return Ok(None);
        };
        let root = self.file_blob_root()?;
        let skipped = serde_json::json!(skipped).to_string();
        let queued_since = queued_since.unwrap_or_default().to_owned();
        readers
            .read_default(move |connection| {
                let next = connection
                    .prepare_cached(
                        "SELECT picture.picture_id, blob.physical_asset_name
                         FROM picture_texts picture
                         JOIN managed_blobs blob ON blob.content_hash = picture.content_hash
                         WHERE picture.state = 'waiting' AND picture.queued_at >= ?1
                           AND picture.picture_id NOT IN (SELECT value FROM json_each(?2))
                         ORDER BY picture.queued_at DESC, picture.picture_id DESC LIMIT 1",
                    )?
                    .query_row(params![queued_since, skipped], |row| {
                        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                    })
                    .optional()?;
                let Some((id, name)) = next else {
                    return Ok(None);
                };
                crate::infrastructure::managed_blobs::validate_physical_name(&name)?;
                Ok(Some(WaitingPicture {
                    id,
                    path: root.join(name),
                }))
            })
            .map_err(core_error)
    }

    /// Keep what a reader found. No change event follows: nothing the person looks at changed,
    /// and a backlog of pictures must not redraw the app once per picture.
    pub fn publish_picture(&self, id: i64, reading: PictureReading) -> Result<(), CoreError> {
        let writer = self
            .writer
            .as_ref()
            .ok_or_else(|| invalid_input("The Library tracer cannot keep the words in pictures"))?;
        let (state, text) = match reading {
            PictureReading::Lines(lines) => ("read", bounded(reading::reading(lines))),
            PictureReading::Unreadable => ("unreadable", String::new()),
        };
        let segments = (state == "read").then(|| index_segments(&text));
        writer
            .call(move |connection| {
                with_immediate_transaction(connection, |transaction| {
                    let kept = transaction
                        .prepare_cached(
                            "UPDATE picture_texts SET state = ?2, text = ?3, analyzer_version = ?4
                             WHERE picture_id = ?1 AND state = 'waiting'",
                        )?
                        .execute(params![
                            id,
                            state,
                            text,
                            segments.as_ref().map(|_| ANALYZER_VERSION)
                        ])?;
                    // The picture can be deleted while it is being read.
                    if let Some(segments) = segments
                        && kept == 1
                    {
                        PICTURE_WORDS.write(transaction, id, &segments)?;
                    }
                    Ok(())
                })
            })
            .map_err(core_error)
    }
}

fn bounded(mut text: String) -> String {
    if text.len() > MAX_TEXT_BYTES {
        let end = text.floor_char_boundary(MAX_TEXT_BYTES);
        text.truncate(text[..end].rfind('\n').unwrap_or(end));
    }
    text
}

/// Divide the kept words the way the current analyzer does. The pictures are not read again.
pub(super) fn reindex_slice(
    readers: &StoreReaders,
    writer: &StoreWriter,
) -> Result<bool, StoreError> {
    let stale = readers.read_default(|connection| {
        Ok(connection
            .prepare_cached(
                "SELECT picture_id, text FROM picture_texts
                 WHERE state = 'read' AND (analyzer_version < ?1 OR analyzer_version > ?1)
                 LIMIT ?2",
            )?
            .query_map(params![ANALYZER_VERSION, REINDEX_PICTURES], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    if stale.is_empty() {
        return Ok(false);
    }
    let pictures = stale
        .into_iter()
        .map(|(id, text)| (id, index_segments(&text)))
        .collect::<Vec<_>>();
    writer.call(move |connection| {
        with_immediate_transaction(connection, |transaction| {
            for (id, segments) in pictures {
                let kept = transaction
                    .prepare_cached(
                        "UPDATE picture_texts SET analyzer_version = ?2
                         WHERE picture_id = ?1 AND state = 'read'",
                    )?
                    .execute(params![id, ANALYZER_VERSION])?;
                if kept == 1 {
                    PICTURE_WORDS.write(transaction, id, &segments)?;
                }
            }
            Ok(())
        })
    })?;
    Ok(true)
}

pub(super) fn coverage(
    connection: &Connection,
    reader: &PictureReaderStatus,
) -> Result<LibraryPictureCoverage, StoreError> {
    let waiting = connection
        .prepare_cached(
            "SELECT (SELECT count(*) FROM picture_texts WHERE state = 'waiting')
                  + (SELECT count(*) FROM picture_texts WHERE state = 'read' AND analyzer_version < ?1)
                  + (SELECT count(*) FROM picture_texts WHERE state = 'read' AND analyzer_version > ?1)",
        )?
        .query_row([ANALYZER_VERSION], |row| row.get::<_, u32>(0))?;
    let state = if waiting == 0 {
        LibraryPictureCoverageState::Complete
    } else if !reader.available.load(Ordering::Relaxed) {
        LibraryPictureCoverageState::Unavailable
    } else if waiting <= reader.given_up.load(Ordering::Relaxed) {
        LibraryPictureCoverageState::Partial
    } else {
        LibraryPictureCoverageState::Indexing
    };
    Ok(LibraryPictureCoverage { state, waiting })
}

/// A place where a Page shows or keeps a picture.
#[derive(Clone, Debug)]
pub(super) struct PictureUse {
    pub page_id: String,
    pub file_id: String,
    /// The Block that shows it and the Block's type; a picture can also be only in Page Files.
    pub block: Option<(String, String)>,
}

pub(super) struct PicturePosting {
    pub picture_id: i64,
    pub rank: f64,
    pub used: PictureUse,
}

/// Every current use of the pictures whose words match. Body and Files show the current version
/// of a File, while a Canvas keeps the version it was given.
pub(super) const USES: &str = "
WITH hits AS MATERIALIZED (
  SELECT rowid AS picture_id, rank FROM picture_words WHERE picture_words MATCH ?1
), files AS MATERIALIZED (
  SELECT hits.picture_id, hits.rank, version.file_id, version.version,
         version.version = file.head_version AS is_current
  FROM hits
  CROSS JOIN picture_texts picture
    ON picture.picture_id = hits.picture_id AND picture.analyzer_version = ?3
  CROSS JOIN file_versions version ON version.blob_hash = picture.content_hash
  CROSS JOIN library_files file
    ON file.file_id = version.file_id AND file.library_id = ?2 AND file.lifecycle = 'live'
)
SELECT files.picture_id, files.rank, reference.owner_block_id, files.file_id, block.id, block.type
FROM files
CROSS JOIN block_asset_refs reference ON reference.file_id = files.file_id
CROSS JOIN documents document
  ON document.id = reference.document_id AND document.readiness = 'ready'
  AND document.generation = reference.document_generation
CROSS JOIN blocks block ON block.id = reference.block_id AND block.lifecycle <> 'deleted'
WHERE files.is_current
UNION ALL
SELECT files.picture_id, files.rank, entry.page_id, files.file_id, NULL, NULL
FROM files CROSS JOIN page_file_entries entry ON entry.file_id = files.file_id
WHERE files.is_current
UNION ALL
SELECT files.picture_id, files.rank, page.block_id, files.file_id, block.id, block.type
FROM files
CROSS JOIN canvas_scene_file_refs reference
  ON reference.target_file_id = files.file_id AND reference.file_version = files.version
CROSS JOIN document_block_index host ON host.block_id = reference.owner_block_id
CROSS JOIN pages page ON page.document_id = host.document_id
CROSS JOIN blocks block ON block.id = reference.owner_block_id AND block.lifecycle <> 'deleted'
WHERE EXISTS (
  SELECT 1 FROM canvas_scene_elements element
  WHERE element.document_id = reference.document_id
    AND element.referenced_file_id = reference.file_id AND element.is_deleted = 0
)";

pub(super) fn postings(
    connection: &Connection,
    library_id: &str,
    expression: &str,
    mut visit: impl FnMut(PicturePosting),
) -> Result<(), StoreError> {
    let mut statement = connection.prepare_cached(USES)?;
    let mut rows = statement.query(params![expression, library_id, ANALYZER_VERSION])?;
    while let Some(row) = rows.next()? {
        visit(PicturePosting {
            picture_id: row.get(0)?,
            rank: row.get(1)?,
            used: PictureUse {
                page_id: row.get(2)?,
                file_id: row.get(3)?,
                block: row
                    .get::<_, Option<String>>(4)?
                    .zip(row.get::<_, Option<String>>(5)?),
            },
        });
    }
    Ok(())
}

pub(super) fn text(connection: &Connection, id: i64) -> Result<String, StoreError> {
    Ok(connection
        .prepare_cached("SELECT text FROM picture_texts WHERE picture_id = ?1")?
        .query_row([id], |row| row.get(0))?)
}

pub(super) fn query_words(query: &str) -> Result<Vec<QueryWord>, StoreError> {
    page_query_words(query)
        .map_err(|message| StoreError::new(StoreErrorCode::InvalidInput, message, false))
}

/// The Files whose current picture says every word, each with its picture.
pub(super) fn files_saying(
    connection: &Connection,
    library_id: &str,
    words: &[QueryWord],
) -> Result<HashMap<String, i64>, StoreError> {
    if words.is_empty() {
        return Ok(HashMap::new());
    }
    Ok(connection
        .prepare_cached(
            "SELECT file.file_id, picture.picture_id
             FROM (SELECT rowid FROM picture_words WHERE picture_words MATCH ?1) hit
             CROSS JOIN picture_texts picture
               ON picture.picture_id = hit.rowid AND picture.analyzer_version = ?3
             CROSS JOIN file_versions version ON version.blob_hash = picture.content_hash
             CROSS JOIN library_files file
               ON file.file_id = version.file_id AND file.head_version = version.version
             WHERE file.library_id = ?2",
        )?
        .query_map(
            params![
                block_search::every_word(words),
                library_id,
                ANALYZER_VERSION
            ],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?
        .collect::<rusqlite::Result<_>>()?)
}

pub(super) fn excerpt(
    connection: &Connection,
    id: i64,
    words: &[QueryWord],
) -> Result<Option<Vec<LibraryPageSearchTextPart>>, StoreError> {
    let matches = block_search::combined_parts(&text(connection, id)?, words, |_| false);
    Ok(matches.and_then(|matches| {
        matches
            .into_iter()
            .map(|(_, parts)| parts)
            .reduce(|left, right| merge_highlights(&left, &right))
            .map(in_picture)
    }))
}

/// Empty picture tables for a search test that builds its own small database.
#[cfg(test)]
pub(super) fn install_search_fixture(connection: &Connection) {
    connection
        .execute_batch(
            "CREATE TABLE managed_blobs(content_hash TEXT PRIMARY KEY);
             CREATE TABLE file_versions(file_id TEXT, version INTEGER, blob_hash TEXT, mime_type TEXT, occurred_at TEXT);
             CREATE TABLE library_files(file_id TEXT PRIMARY KEY, library_id TEXT, head_version INTEGER, lifecycle TEXT);
             CREATE TABLE block_asset_refs(document_id TEXT, block_id TEXT, owner_block_id TEXT, document_generation INTEGER, file_id TEXT);
             CREATE TABLE page_file_entries(page_id TEXT, file_id TEXT);
             CREATE TABLE canvas_scene_file_refs(document_id TEXT, file_id TEXT, owner_block_id TEXT, target_file_id TEXT, file_version INTEGER);
             CREATE TABLE canvas_scene_elements(document_id TEXT, referenced_file_id TEXT, is_deleted INTEGER);
             CREATE TABLE document_block_index(document_id TEXT, block_id TEXT);",
        )
        .expect("File tables");
    connection
        .execute_batch(include_str!("../../schema/migrations/v246_to_v247.sql"))
        .expect("picture tables");
}
