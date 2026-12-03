//! The durable import job and its local source authority.
mod apply;
mod worker;

use std::path::Path;

use nodex_core_contracts::library::{
    ImportDestination, ImportFailure, ImportOptions, ImportPreview, ImportPreviewFailureCode,
    ImportPreviewResult, ImportProgress, ImportReport, ImportSourceKind, ImportState,
    ImportSummary, LibraryIntent, LibraryRead, LibraryReadValue,
};
use nodex_core_contracts::{AdapterKind, BoundModuleContext, ModuleName};
use nodex_import::{ImportError, ImportErrorCode};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Serialize, de::DeserializeOwned};

use crate::domain::identity::stable_uuid_v7;
use crate::infrastructure::{
    actors,
    durable_mutation::{self, OperationIdentity},
    sqlite::{StoreError, StoreErrorCode},
};

use super::mutation::{self, MutationEffects};
use super::{LibraryApplyOutcome, LibraryModule};

const SUMMARY_COLUMNS: &str = "import_id, source_kind, source_name, source_path, destination_kind,     destination_page_id, state, root_page_id, total, done, failed, pages, databases, files,     error, created_at, updated_at, finished_at";

pub(super) use worker::SourceCache;

pub(super) fn is_control(intent: &LibraryIntent) -> bool {
    matches!(
        intent,
        LibraryIntent::StartImport { .. }
            | LibraryIntent::CancelImport { .. }
            | LibraryIntent::RetryImport { .. }
    )
}

pub(super) fn is_read(read: &LibraryRead) -> bool {
    matches!(
        read,
        LibraryRead::ImportPreview { .. }
            | LibraryRead::Imports { .. }
            | LibraryRead::Import { .. }
    )
}

pub(super) fn authorize(
    connection: &Connection,
    context: &BoundModuleContext,
) -> Result<(), StoreError> {
    let denied = || {
        StoreError::new(
            StoreErrorCode::Unauthorized,
            "Importing notes requires the local Owner",
            false,
        )
    };
    // An import reads a path on this computer, so only the local Host or the local CLI may
    // start one: for the local Owner, or for an Agent acting for them.
    if context.principal.is_some()
        || !(matches!(
            context.adapter,
            AdapterKind::ElectronHost | AdapterKind::NativeCli
        ) || (cfg!(test) && context.adapter == AdapterKind::Test))
    {
        return Err(denied());
    }
    let member = actors::requesting_member(connection, context)?;
    let owner: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM local_profile_members local JOIN members member
         ON member.id = local.member_id AND member.library_id = local.library_id
         WHERE local.profile_id = ?1 AND local.library_id = ?2 AND local.member_id = ?3
         AND member.role = 'owner' AND member.lifecycle = 'active')",
        params![context.profile_id.0, context.library_id.0, member],
        |row| row.get(0),
    )?;
    if !owner {
        return Err(denied());
    }
    Ok(())
}

impl LibraryModule {
    pub(super) fn authorize_import_read(
        &self,
        context: &BoundModuleContext,
    ) -> Result<(), StoreError> {
        let readers = self
            .readers
            .as_ref()
            .ok_or_else(|| invalid("The Library cannot import notes"))?;
        let context = context.clone();
        readers.read_default(move |connection| {
            authorize(connection, &actors::bind(connection, &context)?)
        })
    }
}

/// A source's own timestamp, kept as provenance in the Store's canonical UTC form. A time
/// without an offset names no instant, so it is not kept rather than guessed as UTC.
pub(super) fn source_timestamp(value: Option<&str>) -> Option<String> {
    let parsed = chrono::DateTime::parse_from_rfc3339(value?.trim()).ok()?;
    Some(
        parsed
            .with_timezone(&chrono::Utc)
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    )
}

pub(super) fn canonical_source(path: &str) -> Result<String, ImportError> {
    if !Path::new(path).is_absolute() {
        return Err(ImportError::unsupported(
            "Choose an absolute path to the notes you want to import",
        ));
    }
    let path = std::fs::canonicalize(path).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => ImportError::not_found("The import source was not found"),
        _ => ImportError::unreadable("The import source could not be opened"),
    })?;
    path.into_os_string().into_string().map_err(|_| {
        ImportError::unsupported("The import source path contains unsupported characters")
    })
}

pub(super) type PreviewDraft =
    Result<(String, ImportSourceKind, nodex_import::Outline), ImportError>;

pub(super) fn prepare_preview(source_path: &str) -> PreviewDraft {
    let source_path = canonical_source(source_path)?;
    let detected = nodex_import::detect(Path::new(&source_path))?;
    let outline = nodex_import::outline(detected.source.as_ref(), detected.kind)?;
    Ok((source_path, contract_kind(detected.kind), outline))
}

fn import_preview(
    connection: &Connection,
    library: &str,
    draft: PreviewDraft,
) -> Result<ImportPreviewResult, StoreError> {
    let (source_path, kind, outline) = match draft {
        Ok(draft) => draft,
        Err(error) => {
            let (code, message) = match error.code {
                ImportErrorCode::NotFound => (
                    ImportPreviewFailureCode::NotFound,
                    "The import source was not found".to_owned(),
                ),
                ImportErrorCode::Unsupported => (
                    ImportPreviewFailureCode::Unsupported,
                    "This source does not contain notes Nodex can import".to_owned(),
                ),
                ImportErrorCode::Unreadable => (
                    ImportPreviewFailureCode::Unreadable,
                    "Nodex could not read this import source".to_owned(),
                ),
                ImportErrorCode::TooLarge => (ImportPreviewFailureCode::TooLarge, error.message),
                ImportErrorCode::InvalidOptions | ImportErrorCode::InvalidPlan => {
                    tracing::warn!(%error, "The notes reader returned an invalid preview");
                    return Err(corrupt("Nodex could not prepare this import preview"));
                }
            };
            return Ok(ImportPreviewResult::Failed { code, message });
        }
    };
    let previous = recent(connection, library, Some((&source_path, kind)), 100)?;
    Ok(ImportPreviewResult::Ready {
        preview: Box::new(ImportPreview {
            source_path,
            kind,
            outline: convert(&outline)?,
            previous,
        }),
    })
}

pub(super) fn read(
    connection: &Connection,
    context: &BoundModuleContext,
    read: LibraryRead,
    preview: Option<PreviewDraft>,
) -> Result<LibraryReadValue, StoreError> {
    authorize(connection, &actors::bind(connection, context)?)?;
    let library = &context.library_id.0;
    match read {
        LibraryRead::ImportPreview { .. } => Ok(LibraryReadValue::ImportPreview {
            value: import_preview(
                connection,
                library,
                preview.ok_or_else(|| corrupt("Prepared import preview is missing"))?,
            )?,
        }),
        LibraryRead::Imports { limit } => Ok(LibraryReadValue::Imports {
            items: recent(connection, library, None, limit.unwrap_or(20).clamp(1, 100))?,
        }),
        LibraryRead::Import { import_id } => {
            mutation::validate_uuid_v7("import_id", &import_id)?;
            let summary = summary(connection, library, &import_id)?;
            let notices_json: String = connection.query_row(
                "SELECT notices_json FROM library_imports WHERE import_id = ?1",
                [&import_id],
                |row| row.get(0),
            )?;
            let failures = connection
                .prepare(
                    "SELECT item.source_path, page.block_id, item.error
                 FROM library_import_items item
                 LEFT JOIN pages page ON page.block_id = CASE
                   WHEN item.item_kind IN ('file_entry', 'relations')
                     THEN json_extract(item.payload_json, '$.page_id')
                   END
                   AND page.library_id = ?2
                 WHERE item.import_id = ?1 AND item.state = 'failed'
                 ORDER BY item.ordinal LIMIT 200",
                )?
                .query_map(params![import_id, library], |row| {
                    Ok(ImportFailure {
                        source_path: row.get(0)?,
                        page_id: row.get(1)?,
                        message: row.get(2)?,
                    })
                })?
                .collect::<rusqlite::Result<_>>()?;
            Ok(LibraryReadValue::Import {
                value: ImportReport {
                    summary,
                    notices: decode(&notices_json)?,
                    failures,
                },
            })
        }
        _ => unreachable!("Library import read"),
    }
}

fn recent(
    connection: &Connection,
    library: &str,
    source: Option<(&str, ImportSourceKind)>,
    limit: u32,
) -> Result<Vec<ImportSummary>, StoreError> {
    let tail = "ORDER BY created_at DESC, import_id DESC LIMIT ?2";
    if let Some((path, kind)) = source {
        return connection
            .prepare(&format!(
                "SELECT {SUMMARY_COLUMNS} FROM library_imports
             WHERE library_id = ?1 AND source_path = ?3 AND source_kind = ?4 {tail}",
            ))?
            .query_map(params![library, limit, path, kind_name(kind)], summary_row)?
            .collect::<rusqlite::Result<_>>()
            .map_err(Into::into);
    }
    connection
        .prepare(&format!(
            "SELECT {SUMMARY_COLUMNS} FROM library_imports WHERE library_id = ?1 {tail}",
        ))?
        .query_map(params![library, limit], summary_row)?
        .collect::<rusqlite::Result<_>>()
        .map_err(Into::into)
}

fn summary(connection: &Connection, library: &str, id: &str) -> Result<ImportSummary, StoreError> {
    connection.query_row(
        &format!("SELECT {SUMMARY_COLUMNS} FROM library_imports WHERE library_id = ?1 AND import_id = ?2"),
        params![library, id], summary_row,
    ).optional()?.ok_or_else(|| StoreError::new(StoreErrorCode::NotFound, "This import is unavailable", false))
}

fn summary_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ImportSummary> {
    let destination = match row.get::<_, String>(4)?.as_str() {
        "library" => ImportDestination::Library,
        "page" => ImportDestination::Page {
            page_id: row.get(5)?,
        },
        _ => return Err(rusqlite::Error::InvalidQuery),
    };
    Ok(ImportSummary {
        import_id: row.get(0)?,
        kind: enum_column(row, 1)?,
        source_name: row.get(2)?,
        source_path: row.get(3)?,
        destination,
        state: enum_column(row, 6)?,
        root_page_id: row.get(7)?,
        progress: ImportProgress {
            total: row.get(8)?,
            done: row.get(9)?,
            failed: row.get(10)?,
            pages: row.get(11)?,
            databases: row.get(12)?,
            files: row.get(13)?,
        },
        error: row.get(14)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
        finished_at: row.get(17)?,
    })
}

fn enum_column<T: DeserializeOwned>(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<T> {
    serde_json::from_value(serde_json::Value::String(row.get(index)?)).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            index,
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })
}

pub(super) fn control(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    operation_id: &str,
    request_hash: &str,
    intent: &LibraryIntent,
    source: Option<Result<String, StoreError>>,
) -> Result<LibraryApplyOutcome, StoreError> {
    let now = mutation::sqlite_now(connection)?;
    let (id, action, changed) = match intent {
        LibraryIntent::StartImport {
            source_kind,
            destination,
            options,
            ..
        } => {
            let source = source.ok_or_else(|| corrupt("Prepared import path is missing"))??;
            let id = stable_uuid_v7(operation_id, "library_import", &context.library_id.0);
            start(
                connection,
                context,
                &id,
                *source_kind,
                &source,
                destination,
                options,
                &now,
            )?;
            (id, "start_import", true)
        }
        LibraryIntent::CancelImport { import_id } | LibraryIntent::RetryImport { import_id } => {
            mutation::validate_uuid_v7("import_id", import_id)?;
            let job = summary(connection, &context.library_id.0, import_id)?;
            let (action, changed) = if matches!(intent, LibraryIntent::CancelImport { .. }) {
                ("cancel_import", cancel(connection, &job, &now)?)
            } else {
                ("retry_import", retry(connection, &job, &now)?)
            };
            (import_id.clone(), action, changed)
        }
        _ => unreachable!("Library import intent"),
    };
    commit_status(
        connection,
        context,
        &id,
        operation_id,
        request_hash,
        store_epoch,
        action,
        &now,
        changed,
    )
}

#[allow(clippy::too_many_arguments)]
fn start(
    connection: &Connection,
    context: &BoundModuleContext,
    id: &str,
    kind: ImportSourceKind,
    path: &str,
    destination: &ImportDestination,
    options: &ImportOptions,
    now: &str,
) -> Result<(), StoreError> {
    let (destination_kind, destination_page_id) = match destination {
        ImportDestination::Library => ("library", None),
        ImportDestination::Page { page_id } => {
            super::page_file_inventory::require_page(connection, context, page_id, true)?;
            ("page", Some(page_id))
        }
    };
    let options = encode(options)?;
    if options.len() > 1024 * 1024 {
        return Err(invalid("The import has too many source choices"));
    }
    let source_name = Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("Notes");
    connection.execute(
        "INSERT INTO library_imports (import_id, library_id, source_kind, source_path, source_name,
         destination_kind, destination_page_id, options_json, state, actor_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'planning', ?9, ?10, ?10)",
        params![id, context.library_id.0, kind_name(kind), path, source_name, destination_kind,
            destination_page_id, options, actors::encode(&context.actor)?, now],
    )?;
    Ok(())
}

fn cancel(connection: &Connection, job: &ImportSummary, now: &str) -> Result<bool, StoreError> {
    Ok(connection.execute(
        "UPDATE library_imports SET state = 'canceled', revision = revision + 1, updated_at = ?2, finished_at = ?2
         WHERE import_id = ?1 AND state IN ('planning', 'running')",
        params![job.import_id, now],
    )? == 1)
}

fn retry(connection: &Connection, job: &ImportSummary, now: &str) -> Result<bool, StoreError> {
    let state = match job.state {
        ImportState::Failed => "planning",
        ImportState::Completed | ImportState::Canceled if job.progress.total > 0 => "running",
        ImportState::Canceled => "planning",
        ImportState::Running if job.progress.failed > 0 => "running",
        _ => return Ok(false),
    };
    if job.state == ImportState::Completed && job.progress.failed == 0 {
        return Ok(false);
    }
    // Re-expose failed items to the worker without rewriting every row in this request.
    // The worker picks them in ordinal order along with any remaining pending items.
    connection.execute(
        "UPDATE library_imports SET state = ?3, revision = revision + 1, next_ordinal = 0, updated_at = ?2,
         finished_at = NULL, error = NULL WHERE import_id = ?1",
        params![job.import_id, now, state],
    )?;
    Ok(true)
}

#[allow(clippy::too_many_arguments)]
fn commit_status(
    connection: &Connection,
    context: &BoundModuleContext,
    id: &str,
    operation_id: &str,
    request_hash: &str,
    store_epoch: &str,
    action: &'static str,
    now: &str,
    changed: bool,
) -> Result<LibraryApplyOutcome, StoreError> {
    let job = summary(connection, &context.library_id.0, id)?;
    let result = durable_mutation::run(
        connection,
        OperationIdentity {
            module: ModuleName::Library,
            module_name: "library",
            operation_id,
            intent_hash: request_hash,
            store_epoch,
            committed_at: now,
            context,
        },
        |scope| {
            mutation::seal_mutation_with_import(
                scope,
                context,
                operation_id,
                MutationEffects {
                    operation_kind: action,
                    change_kind: "library.changed",
                    did_mutate: changed,
                    affected_parent_keys: vec!["library".to_owned()],
                    committed_at: now.to_owned(),
                    ..Default::default()
                },
                Some(job),
                |_, _| Ok(()),
            )
        },
    )?;
    mutation::library_commit_result(connection, result)
}

fn kind_name(kind: ImportSourceKind) -> &'static str {
    match kind {
        ImportSourceKind::Obsidian => "obsidian",
        ImportSourceKind::Markdown => "markdown",
        ImportSourceKind::Notion => "notion",
        ImportSourceKind::Evernote => "evernote",
    }
}

fn contract_kind(kind: nodex_import::SourceKind) -> ImportSourceKind {
    match kind {
        nodex_import::SourceKind::Obsidian => ImportSourceKind::Obsidian,
        nodex_import::SourceKind::Markdown => ImportSourceKind::Markdown,
        nodex_import::SourceKind::Notion => ImportSourceKind::Notion,
        nodex_import::SourceKind::Evernote => ImportSourceKind::Evernote,
    }
}

pub(super) fn source_error(error: ImportError) -> StoreError {
    let code = match error.code {
        ImportErrorCode::NotFound => StoreErrorCode::NotFound,
        ImportErrorCode::InvalidPlan => {
            tracing::warn!(message = %error, "The notes reader returned an invalid plan");
            return invalid("Nodex could not prepare these notes for import");
        }
        _ => StoreErrorCode::InvalidInput,
    };
    StoreError::new(code, error.message, false)
}

// The readers and the wire contract own independent types with matching serialized forms.
fn convert<T: DeserializeOwned>(value: &impl Serialize) -> Result<T, StoreError> {
    decode(&encode(value)?)
}

fn encode(value: &impl Serialize) -> Result<String, StoreError> {
    serde_json::to_string(value).map_err(|_| corrupt("Import data could not be encoded"))
}

fn decode<T: DeserializeOwned>(value: &str) -> Result<T, StoreError> {
    serde_json::from_str(value).map_err(|_| corrupt("Import data could not be read"))
}

fn invalid(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
}

fn corrupt(message: &str) -> StoreError {
    StoreError::new(StoreErrorCode::StoreCorrupt, message, false)
}

#[cfg(test)]
mod tests;
