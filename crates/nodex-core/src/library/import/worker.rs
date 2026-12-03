//! Planning, attachment publication and Document preparation happen outside the writer.
//! The writer rechecks the Store epoch, job revision and item state before each write.
use std::collections::{BTreeMap, BTreeSet};
use std::io::{BufRead, BufReader};
use std::path::Path;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use nodex_core_contracts::library::{
    ImportSourceKind, ImportState, ImportSummary, LibraryPlacementAnchor,
};
use nodex_core_contracts::{AdapterKind, BoundModuleContext, LibraryId, ModuleName, ProfileId};
use nodex_import::{
    IdAllocator, IdRole, Plan, PlanFile, PlanItem, PlanOptions, PlanParent, SourceTree,
};
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

use crate::infrastructure::durable_mutation::{self, OperationIdentity};
use crate::infrastructure::managed_blobs::{BlobWriter, PublishedBlob};
use crate::infrastructure::module_receipts::mint_operation_id;
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode, with_immediate_transaction};
use crate::infrastructure::writer::StoreWriter;

use super::super::mutation;
use super::{
    LibraryModule, SUMMARY_COLUMNS, apply, authorize, commit_status, contract_kind, corrupt,
    decode, encode, invalid, source_error, stable_uuid_v7,
};

const STAGING_ITEMS: u32 = 128;
const STAGING_BYTES: usize = 1024 * 1024;
const ITEM_BYTES: usize = 32 * 1024 * 1024;

#[derive(Default)]
pub(in crate::library) struct SourceCache {
    source: Option<(Fence, Box<dyn SourceTree>)>,
}

#[derive(Clone, PartialEq, Eq)]
struct Fence {
    id: String,
    library: String,
    epoch: String,
    revision: i64,
}

impl Fence {
    fn current(&self, connection: &Connection, state: &str) -> Result<bool, StoreError> {
        if crate::document::read_store_epoch(connection)? != self.epoch {
            return Ok(false);
        }
        Ok(connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM library_imports
             WHERE library_id = ?1 AND import_id = ?2 AND revision = ?3 AND state = ?4)",
            params![self.library, self.id, self.revision, state],
            |row| row.get(0),
        )?)
    }
}

struct Job {
    fence: Fence,
    summary: ImportSummary,
    context: BoundModuleContext,
    options: String,
    item: Option<WorkItem>,
    permitted: bool,
}

struct WorkItem {
    ordinal: i64,
    payload: String,
    was_failed: bool,
    database_configuration: bool,
}

impl LibraryModule {
    /// Runs one item (or prepares a plan and stages it in bounded writer calls).
    /// Returns true if the worker should look for the next item immediately.
    pub fn maintain_imports(&self) -> Result<bool, StoreError> {
        self.maintain_with(nodex_import::plan)
    }

    pub fn has_active_imports(&self) -> Result<bool, StoreError> {
        let Some(readers) = &self.readers else {
            return Ok(false);
        };
        let library = self.library_id.clone();
        readers.read_default(move |connection| Ok(connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM library_imports WHERE library_id = ?1 AND state IN ('planning', 'running'))",
            [library], |row| row.get(0),
        )?))
    }

    pub(super) fn maintain_with(
        &self,
        planner: impl FnOnce(
            &dyn SourceTree,
            nodex_import::SourceKind,
            &PlanOptions,
            &mut dyn IdAllocator,
        ) -> Result<Plan, nodex_import::ImportError>,
    ) -> Result<bool, StoreError> {
        let (Some(readers), Some(writer), Some(assets)) =
            (&self.readers, &self.writer, &self.assets_root)
        else {
            return Ok(false);
        };
        let library = self.library_id.clone();
        let profile = self.profile_id.clone();
        let job = readers.read_default(move |connection| read_job(connection, profile, library))?;
        let mut cache = self
            .import_source
            .lock()
            .map_err(|_| corrupt("Import source access is unavailable"))?;
        let Some(mut job) = job else {
            cache.source = None;
            return Ok(false);
        };
        if !job.permitted {
            cache.source = None;
            stop_unauthorized_job(writer, job)?;
            return Ok(true);
        }
        if job.summary.state == ImportState::Planning {
            cache.source = None;
            return plan_job(writer, job, &mut cache, planner);
        }
        let Some(work) = job.item.take() else {
            cache.source = None;
            finish_job(writer, job, None)?;
            return Ok(true);
        };
        let item: PlanItem = decode(&work.payload)?;
        let prepared = prepare_item(&job, &item, assets, &mut cache);
        let _blob_lease = matches!(&prepared, Ok(PreparedItem::File { .. }))
            .then(crate::infrastructure::managed_asset_snapshot::acquire_snapshot_lease)
            .transpose()?;
        let assets = assets.clone();
        writer.call(move |connection| {
            with_immediate_transaction(connection, |transaction| {
                apply_item(transaction, &job, work, item, prepared, &assets)
            })
        })?;
        Ok(true)
    }
}

fn read_job(
    connection: &Connection,
    profile: String,
    library: String,
) -> Result<Option<Job>, StoreError> {
    let transaction = connection.unchecked_transaction()?;
    let record = transaction.query_row(
        &format!("SELECT {SUMMARY_COLUMNS}, revision, actor_json, options_json, next_ordinal FROM library_imports
                  WHERE library_id = ?1 AND state IN ('planning', 'running')
                  ORDER BY created_at, import_id LIMIT 1"),
        [&library], |row| Ok((super::summary_row(row)?, row.get::<_, i64>(18)?,
            row.get::<_, String>(19)?, row.get(20)?, row.get::<_, i64>(21)?)),
    ).optional()?;
    let Some((summary, revision, actor, options, next_ordinal)) = record else {
        return Ok(None);
    };
    let item = if summary.state == ImportState::Running {
        transaction
            .query_row(
                "SELECT ordinal, payload_json, state = 'failed', item_kind = 'database_configuration' FROM (
               SELECT ordinal, payload_json, state, item_kind
                 FROM library_import_items INDEXED BY library_import_items_by_state
                WHERE import_id = ?1 AND state = 'pending' AND ordinal >= ?3
               UNION ALL
               SELECT ordinal, payload_json, state, item_kind
                 FROM library_import_items INDEXED BY library_import_items_by_state
                WHERE import_id = ?1 AND state = 'failed' AND attempted_revision < ?2 AND ordinal >= ?3
             ) ORDER BY ordinal LIMIT 1",
                params![summary.import_id, revision, next_ordinal],
                |row| {
                    Ok(WorkItem {
                        ordinal: row.get(0)?,
                        payload: row.get(1)?,
                        was_failed: row.get(2)?,
                        database_configuration: row.get(3)?,
                    })
                },
            )
            .optional()?
    } else {
        None
    };
    let epoch = crate::document::read_store_epoch(&transaction)?;
    let mut job = Job {
        fence: Fence {
            id: summary.import_id.clone(),
            library: library.clone(),
            epoch,
            revision,
        },
        summary,
        context: BoundModuleContext {
            actor: decode(&actor)?,
            adapter: AdapterKind::ElectronHost,
            profile_id: ProfileId(profile),
            library_id: LibraryId(library),
            project_id: None,
            connection_id: "core:library-import".to_owned(),
            authorizing_member_id: None,
            principal: None,
            editor_history_owner: None,
            agent_attribution: None,
        },
        options,
        item,
        permitted: false,
    };
    job.permitted = match authorize(&transaction, &job.context) {
        Ok(()) => true,
        Err(error) if error.code == StoreErrorCode::Unauthorized => false,
        Err(error) => return Err(error),
    };
    transaction.commit()?;
    Ok(Some(job))
}

impl SourceCache {
    fn open(&mut self, job: &Job) -> Result<&dyn SourceTree, StoreError> {
        if !self
            .source
            .as_ref()
            .is_some_and(|(fence, _)| fence == &job.fence)
        {
            let path = &job.summary.source_path;
            if super::canonical_source(path).map_err(source_error)? != *path {
                return Err(invalid(
                    "The import source moved. Select it again to import it.",
                ));
            }
            let detected = nodex_import::detect(Path::new(path)).map_err(source_error)?;
            if contract_kind(detected.kind) != job.summary.kind {
                return Err(invalid(
                    "The source format changed. Select it again to import it.",
                ));
            }
            self.source = Some((job.fence.clone(), detected.source));
        }
        Ok(self
            .source
            .as_ref()
            .expect("Opened import source")
            .1
            .as_ref())
    }
}

fn plan_job(
    writer: &StoreWriter,
    job: Job,
    cache: &mut SourceCache,
    planner: impl FnOnce(
        &dyn SourceTree,
        nodex_import::SourceKind,
        &PlanOptions,
        &mut dyn IdAllocator,
    ) -> Result<Plan, nodex_import::ImportError>,
) -> Result<bool, StoreError> {
    let kind = match job.summary.kind {
        ImportSourceKind::Obsidian => nodex_import::SourceKind::Obsidian,
        ImportSourceKind::Markdown => nodex_import::SourceKind::Markdown,
        ImportSourceKind::Notion => nodex_import::SourceKind::Notion,
        ImportSourceKind::Evernote => nodex_import::SourceKind::Evernote,
    };
    let options = decode(&job.options)?;
    let mut ids = ImportIds(&job.fence.id);
    let plan = cache
        .open(&job)
        .and_then(|source| planner(source, kind, &options, &mut ids).map_err(source_error));
    let plan = match plan.and_then(|plan| stage_plan(writer, &job.fence, plan)) {
        Ok(value) => value,
        Err(error) if item_error(&error) => {
            finish_job(writer, job, Some(error.message))?;
            return Ok(true);
        }
        Err(error) => return Err(error),
    };
    if let Some(plan) = plan {
        publish_plan(writer, job, plan)?;
    }
    Ok(true)
}

pub(super) struct ImportIds<'a>(pub(super) &'a str);

impl IdAllocator for ImportIds<'_> {
    fn id(&mut self, role: IdRole, key: &str) -> String {
        let role = match role {
            IdRole::Page => "page",
            IdRole::Document => "document",
            IdRole::Block => "block",
            IdRole::File => "file",
            IdRole::Database => "database",
            IdRole::DataSource => "data_source",
            IdRole::View => "view",
            IdRole::Canvas => "canvas",
            IdRole::Property => "property",
            IdRole::Option => "option",
        };
        if matches!(role, "property" | "option") {
            let hash = Sha256::digest(format!("{}\0{role}\0{key}", self.0).as_bytes());
            return format!("{}_{}", &role[..1], URL_SAFE_NO_PAD.encode(&hash[..6]));
        }
        stable_uuid_v7(self.0, role, key)
    }
}

struct PlanHeader {
    name: String,
    total: u32,
    notices: String,
}

struct StagedItem {
    ordinal: u32,
    kind: &'static str,
    payload: String,
    identity: Option<String>,
    dependency: Option<String>,
    parent_page_id: Option<String>,
    origin: nodex_import::Origin,
}

fn stage_plan(
    writer: &StoreWriter,
    fence: &Fence,
    plan: Plan,
) -> Result<Option<PlanHeader>, StoreError> {
    plan.validate().map_err(source_error)?;
    let items = ordered_items(plan.items);
    let header = PlanHeader {
        name: plan.name,
        total: u32::try_from(items.len()).map_err(|_| invalid("The import has too many items"))?,
        notices: encode(&plan.notices)?,
    };
    // An interrupted plan may have a partial prefix from an older source snapshot.
    // Remove it before staging again so changed ordinals cannot inherit old payloads.
    loop {
        let fence = fence.clone();
        let count = writer.call(move |connection| with_immediate_transaction(connection, |transaction| {
            if !fence.current(transaction, "planning")? { return Ok(None) }
            let deleted = transaction.execute(
                "DELETE FROM library_import_items WHERE import_id = ?1 AND ordinal IN (
                   SELECT ordinal FROM library_import_items WHERE import_id = ?1 ORDER BY ordinal LIMIT ?2
                 )", params![fence.id, STAGING_ITEMS],
            )?;
            Ok(Some(deleted))
        }))?;
        match count {
            None => return Ok(None),
            Some(0) => break,
            Some(_) => {}
        }
    }
    let mut batch = Vec::with_capacity(STAGING_ITEMS as usize);
    let mut bytes = 0;
    let mut origins = BTreeMap::new();
    for (ordinal, (item, configuration)) in (0..header.total).zip(items) {
        let payload = encode(&item)?;
        if payload.len() > ITEM_BYTES {
            return Err(invalid("A note is too large to prepare for import"));
        }
        if !batch.is_empty()
            && (batch.len() == STAGING_ITEMS as usize || bytes + payload.len() > STAGING_BYTES)
        {
            if !stage_batch(writer, fence, std::mem::take(&mut batch))? {
                return Ok(None);
            }
            bytes = 0;
        }
        bytes += payload.len();
        let (kind, dependency, origin) = match &item {
            PlanItem::Database(database) if configuration => {
                ("database_configuration", None, database.origin.clone())
            }
            PlanItem::File(file) => ("file", Some(file.id.clone()), file.origin.clone()),
            PlanItem::Page(page) => ("page", Some(page.id.clone()), page.origin.clone()),
            PlanItem::Database(database) => (
                "database",
                Some(database.data_source_id.clone()),
                database.origin.clone(),
            ),
            PlanItem::Canvas(canvas) => ("canvas", None, canvas.origin.clone()),
            PlanItem::FileEntry(entry) => (
                "file_entry",
                None,
                origins
                    .get(&entry.file_id)
                    .cloned()
                    .unwrap_or_else(|| nodex_import::Origin {
                        path: nodex_import::SourcePath::new(&entry.path).unwrap_or_default(),
                        ..Default::default()
                    }),
            ),
            PlanItem::Relations(relations) => (
                "relations",
                None,
                origins.get(&relations.page_id).cloned().unwrap_or_default(),
            ),
        };
        if let Some(id) = &dependency {
            origins.insert(id.clone(), origin.clone());
        }
        batch.push(StagedItem {
            ordinal,
            kind,
            payload,
            identity: item.id().filter(|_| !configuration).map(str::to_owned),
            dependency,
            parent_page_id: apply::nested_parent(&item)
                .filter(|_| !configuration)
                .map(str::to_owned),
            origin,
        });
    }
    if !batch.is_empty() && !stage_batch(writer, fence, batch)? {
        return Ok(None);
    }
    Ok(Some(header))
}

// A Database can reference a Data Source placed later in the plan. Place its shell in
// source order, then finish those Property definitions once both endpoints exist.
fn ordered_items(items: Vec<PlanItem>) -> Vec<(PlanItem, bool)> {
    let mut sources = BTreeSet::new();
    let mut content = Vec::with_capacity(items.len());
    let mut configurations = Vec::new();
    let mut relations = Vec::new();
    for item in items {
        match item {
            PlanItem::Database(mut database) => {
                sources.insert(database.data_source_id.clone());
                let deferred: BTreeSet<_> = database
                    .properties
                    .iter()
                    .filter_map(|property| match &property.schema {
                        nodex_import::PlanPropertySchema::Relation {
                            target_data_source_id,
                            ..
                        } if !sources.contains(target_data_source_id) => Some(property.id.clone()),
                        _ => None,
                    })
                    .collect();
                if !deferred.is_empty() {
                    let mut completion = database.clone();
                    completion.properties.retain(|p| deferred.contains(&p.id));
                    completion.tags.clear();
                    completion.workflow = None;
                    configurations.push((PlanItem::Database(completion), true));
                    database.properties.retain(|p| !deferred.contains(&p.id));
                    for view in &mut database.views {
                        view.shown.retain(|id| !deferred.contains(id));
                    }
                }
                content.push((PlanItem::Database(database), false));
            }
            PlanItem::Relations(_) => relations.push((item, false)),
            _ => content.push((item, false)),
        }
    }
    content.extend(configurations);
    content.extend(relations);
    content
}

fn stage_batch(
    writer: &StoreWriter,
    fence: &Fence,
    items: Vec<StagedItem>,
) -> Result<bool, StoreError> {
    let fence = fence.clone();
    writer.call(move |connection| with_immediate_transaction(connection, |transaction| {
        if !fence.current(transaction, "planning")? { return Ok(false) }
        let mut insert = transaction.prepare(
            "INSERT INTO library_import_items (import_id, ordinal, item_kind, payload_json,
             created_id, dependency_key, parent_page_id, state, source_path, source_id, source_created_at, source_updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', ?8, ?9, ?10, ?11)",
        )?;
        for item in items {
            insert.execute(params![fence.id, item.ordinal, item.kind, item.payload, item.identity,
                item.dependency, item.parent_page_id, item.origin.path.as_str(), item.origin.source_id,
                super::source_timestamp(item.origin.created.as_deref()),
                super::source_timestamp(item.origin.updated.as_deref())])?;
        }
        Ok(true)
    }))
}

fn publish_plan(writer: &StoreWriter, job: Job, plan: PlanHeader) -> Result<(), StoreError> {
    writer.call(move |connection| with_immediate_transaction(connection, |transaction| {
        if !job.fence.current(transaction, "planning")? { return Ok(()) }
        let now = mutation::sqlite_now(transaction)?;
        transaction.execute(
            "UPDATE library_imports SET state = 'running', source_name = ?2, total = ?3, next_ordinal = 0,
             notices_json = ?4, updated_at = ?5 WHERE import_id = ?1",
            params![job.fence.id, plan.name, plan.total, plan.notices, now],
        )?;
        transition(transaction, &job, "start_import_content", &now)
    }))
}

fn stop_unauthorized_job(writer: &StoreWriter, job: Job) -> Result<(), StoreError> {
    let before = if job.summary.state == ImportState::Planning {
        "planning"
    } else {
        "running"
    };
    writer.call(move |connection| with_immediate_transaction(connection, |transaction| {
        if !job.fence.current(transaction, before)? { return Ok(()) }
        let now = mutation::sqlite_now(transaction)?;
        transaction.execute(
            "UPDATE library_imports SET state = 'canceled', error = ?2, updated_at = ?3, finished_at = ?3 WHERE import_id = ?1",
            params![job.fence.id, "The person who started this import no longer has local Owner access", now],
        )?;
        let context = BoundModuleContext {
            actor: nodex_core_contracts::Actor::Service { kind: nodex_core_contracts::ServiceKind::Maintenance },
            ..job.context.clone()
        };
        transition(transaction, &Job { context, ..job }, "cancel_unauthorized_import", &now)
    }))
}

fn finish_job(writer: &StoreWriter, job: Job, failure: Option<String>) -> Result<(), StoreError> {
    let (before, after, action) = if failure.is_some() {
        ("planning", "failed", "fail_import")
    } else {
        ("running", "completed", "complete_import")
    };
    writer.call(move |connection| {
        with_immediate_transaction(connection, |transaction| {
            if !job.fence.current(transaction, before)? {
                return Ok(());
            }
            let now = mutation::sqlite_now(transaction)?;
            transaction.execute(
            "UPDATE library_imports SET state = ?2, error = ?3, updated_at = ?4, finished_at = ?4
             WHERE import_id = ?1",
            params![job.fence.id, after, failure, now],
        )?;
            transition(transaction, &job, action, &now)
        })
    })
}

fn transition(
    connection: &Connection,
    job: &Job,
    action: &'static str,
    now: &str,
) -> Result<(), StoreError> {
    let operation = mint_operation_id("library.import")?;
    commit_status(
        connection,
        &job.context,
        &job.fence.id,
        &operation,
        &crate::document::sha256(operation.as_bytes()),
        &job.fence.epoch,
        action,
        now,
        true,
    )?;
    Ok(())
}

pub(super) enum PreparedItem {
    File { blob: PublishedBlob, mime: String },
    Page(Box<crate::document::PreparedYjsGenesis>),
    Other,
}

fn prepare_item(
    job: &Job,
    item: &PlanItem,
    assets: &Path,
    cache: &mut SourceCache,
) -> Result<PreparedItem, StoreError> {
    match item {
        PlanItem::File(file) => {
            let source = cache.open(job)?;
            let (blob, mime) = prepare_file(source, file, assets)?;
            Ok(PreparedItem::File { blob, mime })
        }
        PlanItem::Page(page) => {
            let genesis = apply::prepare_page(page)?;
            Ok(PreparedItem::Page(Box::new(genesis)))
        }
        _ => Ok(PreparedItem::Other),
    }
}

fn prepare_file(
    source: &dyn SourceTree,
    file: &PlanFile,
    assets: &Path,
) -> Result<(PublishedBlob, String), StoreError> {
    let max = nodex_import::MAX_IMPORT_FILE_BYTES;
    if file.size > max {
        return Err(invalid("The File exceeds the 64 MiB import limit"));
    }
    let mut source = BufReader::with_capacity(64 * 1024, file.open(source).map_err(source_error)?);
    let first = source
        .fill_buf()
        .map_err(|_| invalid("The File could not be read"))?;
    let mime = file
        .mime
        .clone()
        .unwrap_or_else(|| infer_mime(&file.name, first).to_owned());
    let mut writer = BlobWriter::new(assets, max)?;
    let mut size = 0_u64;
    loop {
        let bytes = source
            .fill_buf()
            .map_err(|_| invalid("The File could not be read"))?;
        if bytes.is_empty() {
            break;
        }
        let length = bytes.len();
        size += length as u64;
        if size > file.size {
            return Err(invalid("The File changed after the import was prepared"));
        }
        writer.write_chunk(bytes)?;
        source.consume(length);
    }
    if size != file.size {
        return Err(invalid("The File changed after the import was prepared"));
    }
    Ok((writer.finish()?, mime))
}

fn infer_mime(name: &str, first: &[u8]) -> &'static str {
    match first {
        [0x89, b'P', b'N', b'G', 13, 10, 26, 10, ..] => "image/png",
        [0xFF, 0xD8, 0xFF, ..] => "image/jpeg",
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => "image/gif",
        [b'%', b'P', b'D', b'F', b'-', ..] => "application/pdf",
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => "image/webp",
        _ => crate::infrastructure::library_files_migration::infer_mime_type(name),
    }
}

fn apply_item(
    connection: &rusqlite::Transaction<'_>,
    job: &Job,
    work: WorkItem,
    item: PlanItem,
    prepared: Result<PreparedItem, StoreError>,
    assets: &Path,
) -> Result<(), StoreError> {
    if !job.fence.current(connection, "running")? {
        return Ok(());
    }
    let eligible: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM library_import_items WHERE import_id = ?1 AND ordinal = ?2
         AND (state = 'pending' OR (state = 'failed' AND attempted_revision < ?3)))",
        params![job.fence.id, work.ordinal, job.fence.revision],
        |row| row.get(0),
    )?;
    if !eligible {
        return Ok(());
    }

    let now = mutation::sqlite_now(connection)?;
    let operation = mint_operation_id("library.import")?;
    connection.execute_batch("SAVEPOINT import_item")?;
    let output = durable_mutation::run(
        connection,
        OperationIdentity {
            module: ModuleName::Library,
            module_name: "library",
            operation_id: &operation,
            intent_hash: &crate::document::sha256(operation.as_bytes()),
            context: &job.context,
            store_epoch: &job.fence.epoch,
            committed_at: &now,
        },
        |scope| {
            authorize(connection, &job.context)?;
            apply::require_dependencies(connection, &job.fence.id, &item)?;
            let mut effects = if work.database_configuration {
                let PlanItem::Database(database) = &item else {
                    return Err(corrupt("Invalid import Database configuration"));
                };
                prepared?;
                apply::complete_database_schema(scope, &job.context, database)?
            } else {
                let before = next_imported_sibling(connection, job, &work, &item)?;
                apply::apply(
                    scope,
                    &job.context,
                    apply::Placement {
                        destination: &job.summary.destination,
                        before,
                    },
                    &item,
                    prepared?,
                    assets,
                )?
            };
            effects.operation_kind = "import_item";
            effects.affected_page_ids.sort_unstable();
            effects.affected_page_ids.dedup();
            effects.affected_database_ids.sort_unstable();
            effects.affected_database_ids.dedup();
            effects.affected_view_ids.sort_unstable();
            effects.affected_view_ids.dedup();
            // Content, its receipt and the cursor share this writer transaction.
            record_item(connection, job, &work, &item, &now, None)?;
            mutation::seal_mutation(scope, &job.context, &operation, effects)
        },
    );
    match output {
        Ok(_) => connection.execute_batch("RELEASE import_item")?,
        Err(error) => {
            connection.execute_batch("ROLLBACK TO import_item; RELEASE import_item")?;
            if !item_error(&error) {
                return Err(error);
            }
            record_item(connection, job, &work, &item, &now, Some(&error.message))?;
        }
    }
    Ok(())
}

fn next_imported_sibling(
    connection: &Connection,
    job: &Job,
    work: &WorkItem,
    item: &PlanItem,
) -> Result<Option<LibraryPlacementAnchor>, StoreError> {
    if !work.was_failed {
        return Ok(None);
    }
    let Some(parent) = apply::nested_parent(item) else {
        return Ok(None);
    };
    Ok(connection
        .query_row(
            "SELECT block.id, block.placement_revision FROM library_import_items sibling
         JOIN pages parent ON parent.block_id = sibling.parent_page_id
         JOIN document_block_index placed ON placed.document_id = parent.document_id
         AND placed.block_id = sibling.created_id AND placed.parent_block_id IS NULL
         JOIN blocks block ON block.id = placed.block_id AND block.lifecycle = 'active'
         WHERE sibling.import_id = ?1 AND sibling.parent_page_id = ?2
         AND sibling.ordinal > ?3 AND sibling.state = 'done'
         ORDER BY sibling.ordinal LIMIT 1",
            params![job.fence.id, parent, work.ordinal],
            |row| {
                Ok(LibraryPlacementAnchor {
                    block_id: row.get(0)?,
                    expected_location_revision: row.get(1)?,
                })
            },
        )
        .optional()?)
}

fn record_item(
    connection: &Connection,
    job: &Job,
    work: &WorkItem,
    item: &PlanItem,
    now: &str,
    error: Option<&str>,
) -> Result<(), StoreError> {
    let (state, applied) = if error.is_some() {
        ("failed", false)
    } else {
        ("done", true)
    };
    connection.execute(
        "UPDATE library_import_items SET state = ?3, error = ?4, attempted_revision = ?5,
         payload_json = CASE WHEN ?3 = 'done' THEN NULL ELSE payload_json END
         WHERE import_id = ?1 AND ordinal = ?2",
        params![job.fence.id, work.ordinal, state, error, job.fence.revision],
    )?;
    let root = match item {
        PlanItem::Page(page) if applied && page.parent == PlanParent::Destination => Some(&page.id),
        _ => None,
    };
    connection.execute(
        "UPDATE library_imports SET done = done + ?2, failed = failed + ?3, pages = pages + ?4,
         databases = databases + ?5, files = files + ?6, root_page_id = COALESCE(?7, root_page_id),
         updated_at = ?8, next_ordinal = ?9 WHERE import_id = ?1",
        params![
            job.fence.id,
            i64::from(applied),
            i64::from(!applied) - i64::from(work.was_failed),
            applied && matches!(item, PlanItem::Page(_)),
            applied && !work.database_configuration && matches!(item, PlanItem::Database(_)),
            applied && matches!(item, PlanItem::File(_)),
            root,
            now,
            work.ordinal + 1
        ],
    )?;
    Ok(())
}

fn item_error(error: &StoreError) -> bool {
    matches!(
        error.code,
        StoreErrorCode::InvalidInput
            | StoreErrorCode::NotFound
            | StoreErrorCode::Conflict
            | StoreErrorCode::RevisionConflict
            | StoreErrorCode::AlreadyOwned
            | StoreErrorCode::Unauthorized
            | StoreErrorCode::ResourceExhausted
            | StoreErrorCode::UnsupportedSchema
    )
}
