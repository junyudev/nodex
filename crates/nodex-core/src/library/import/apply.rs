//! Materialize one import item using the normal Library and Database write kernels.
use std::path::Path;

use nodex_core_contracts::BoundModuleContext;
use nodex_core_contracts::database::{
    DatabaseIntent, DatabasePagePropertyAddress, DatabasePropertySchema, DatabasePropertySetDelta,
    DatabasePropertyValueEdit, DatabasePropertyValueMutation, DatabaseReceipt,
    DatabaseRelationCardinality, DatabaseViewField, DatabaseViewGroup, DatabaseViewLayout,
};
use nodex_core_contracts::library::{
    ImportDestination, LibraryCanvasDestination, LibraryFileMutationResult,
    LibraryPageFileAttachment, LibraryPageFileEntryReceipt, LibraryPageInsertion,
    LibraryPlacementAnchor, LibraryResourceTarget, LibraryWriteParent,
};
use nodex_import::{
    PlanCanvas, PlanDatabase, PlanFile, PlanFileEntry, PlanItem, PlanPage, PlanParent,
    PlanRelations, PlanValue, PlanViewLayout, WorkflowStage,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, json};

use crate::database::{
    self, PageCopyDataSourceDestination, PageCopyValueDraft, StagedPagePlacementRevisions,
};
use crate::document::{self, BlockDocumentSchema, PreparedYjsGenesis};
use crate::domain::block_tree::TextDelta;
use crate::infrastructure::durable_mutation::DurableMutationScope;
use crate::infrastructure::managed_blobs::PublishedBlob;
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

use super::super::mutation::{MutationEffects, PageGenesisInput, ParentDocumentWriteContext};
use super::super::{
    block_transfer, canvas_mutation, files, mutation, page_file_entries, page_file_inventory,
};
use super::worker::PreparedItem;
use super::{convert, corrupt, invalid, stable_uuid_v7};

pub(super) fn prepare_page(page: &PlanPage) -> Result<PreparedYjsGenesis, StoreError> {
    if page.title.len() > 10_000 {
        return Err(invalid("The Page title is too long"));
    }
    let mut ordinal = 0;
    let mut allocate = || {
        ordinal += 1;
        stable_uuid_v7(&page.id, "import_body", &ordinal.to_string())
    };
    let empty_body = [nodex_markdown::Block::empty_paragraph()];
    let body = if page.body.is_empty() {
        &empty_body
    } else {
        page.body.as_slice()
    };
    let blocks = crate::domain::markdown::materialize_markdown_blocks_with_ids(body, &mut allocate)
        .map_err(|_| invalid("The Page contains Blocks Nodex could not import"))?;
    let mut stack: Vec<_> = blocks.iter().collect();
    while let Some(block) = stack.pop() {
        if matches!(
            block.block_type.as_str(),
            "page" | "database" | "canvas" | "syncedBlock" | "template"
        ) {
            return Err(invalid(
                "The Page body contains an unsupported owning Block",
            ));
        }
        mutation::validate_uuid_v7("Block identity", &block.id)?;
        stack.extend(&block.children);
    }
    let title = [TextDelta {
        insert: page.title.clone(),
        attributes: Default::default(),
    }];
    document::prepare_yjs_clone_genesis(
        &page.document_id,
        "page",
        BlockDocumentSchema::PageV4,
        (!page.title.is_empty()).then_some(title.as_slice()),
        &blocks,
    )
}

pub(super) fn nested_parent(item: &PlanItem) -> Option<&str> {
    let parent = match item {
        PlanItem::Page(page) => &page.parent,
        PlanItem::Database(database) => &database.parent,
        PlanItem::Canvas(canvas) => &canvas.parent,
        _ => return None,
    };
    match parent {
        PlanParent::Page { page_id } => Some(page_id),
        _ => None,
    }
}

pub(super) struct Placement<'a> {
    pub(super) destination: &'a ImportDestination,
    pub(super) before: Option<LibraryPlacementAnchor>,
}

pub(super) fn require_dependencies(
    connection: &Connection,
    import_id: &str,
    item: &PlanItem,
) -> Result<(), StoreError> {
    let parent = match item {
        PlanItem::Page(page) => Some(&page.parent),
        PlanItem::Database(database) => Some(&database.parent),
        PlanItem::Canvas(canvas) => Some(&canvas.parent),
        _ => None,
    };
    let dependency = match parent {
        Some(PlanParent::Page { page_id }) => Some(page_id.as_str()),
        Some(PlanParent::DataSource { data_source_id }) => Some(data_source_id.as_str()),
        _ => None,
    };
    let mut dependencies = dependency.into_iter().collect::<Vec<_>>();
    match item {
        PlanItem::FileEntry(entry) => {
            dependencies.extend([entry.page_id.as_str(), entry.file_id.as_str()])
        }
        PlanItem::Relations(relations) => {
            dependencies.push(&relations.page_id);
            dependencies.extend(relations.target_page_ids.iter().map(String::as_str));
        }
        PlanItem::Canvas(canvas) => dependencies.extend(canvas.files.values().map(String::as_str)),
        _ => {}
    }
    let mut lookup = connection.prepare_cached(
        "SELECT state = 'done' FROM library_import_items WHERE import_id = ?1 AND dependency_key = ?2",
    )?;
    for id in dependencies {
        let done = lookup
            .query_row(params![import_id, id], |row| row.get::<_, bool>(0))
            .optional()?;
        if done != Some(true) {
            return Err(invalid("Its parent was not imported"));
        }
    }
    Ok(())
}

pub(super) fn apply(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    placement: Placement<'_>,
    item: &PlanItem,
    prepared: PreparedItem,
    assets: &Path,
) -> Result<MutationEffects, StoreError> {
    match (item, prepared) {
        (PlanItem::Page(page), PreparedItem::Page(genesis)) => {
            create_page(scope, context, placement, page, genesis)
        }
        (PlanItem::File(file), PreparedItem::File { blob, mime }) => {
            create_file(scope, context, file, &blob, &mime)
        }
        (PlanItem::Database(database), PreparedItem::Other) => {
            create_import_database(scope, context, placement, database)
        }
        (PlanItem::Canvas(canvas), PreparedItem::Other) => {
            create_canvas(scope, context, placement, canvas, assets)
        }
        (PlanItem::FileEntry(entry), PreparedItem::Other) => {
            create_file_entry(scope, context, entry)
        }
        (PlanItem::Relations(relations), PreparedItem::Other) => {
            apply_relations(scope, context, relations)
        }
        _ => Err(corrupt("Import item does not match its prepared content")),
    }
}

fn parent(
    connection: &Connection,
    context: &BoundModuleContext,
    placement: Placement<'_>,
    parent: &PlanParent,
) -> Result<LibraryWriteParent, StoreError> {
    let page_id = match (parent, placement.destination) {
        (PlanParent::Page { page_id }, _)
        | (PlanParent::Destination, ImportDestination::Page { page_id }) => page_id,
        _ => return Ok(LibraryWriteParent::Library { before: None }),
    };
    page_file_inventory::require_page(connection, context, page_id, true)?;
    let (generation, head) = connection.query_row(
        "SELECT document.generation, document.head_seq FROM pages page
         JOIN documents document ON document.id = page.document_id
         WHERE page.library_id = ?1 AND page.block_id = ?2",
        params![context.library_id.0, page_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    Ok(LibraryWriteParent::Page {
        page_id: page_id.clone(),
        expected_document_generation: generation,
        expected_document_head_seq: head,
        insertion: placement
            .before
            .is_none()
            .then_some(LibraryPageInsertion::Append {
                parent_block_id: None,
            }),
        before: placement.before,
    })
}

fn effects(scope: &DurableMutationScope<'_>) -> MutationEffects {
    MutationEffects {
        change_kind: "library.changed",
        did_mutate: true,
        committed_at: scope.committed_at().to_owned(),
        ..Default::default()
    }
}

fn create_page(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    placement: Placement<'_>,
    page: &PlanPage,
    genesis: Box<PreparedYjsGenesis>,
) -> Result<MutationEffects, StoreError> {
    let connection = scope.connection();
    let library = &context.library_id.0;
    mutation::validate_uuid_v7("Page identity", &page.id)?;
    mutation::validate_uuid_v7("Document identity", &page.document_id)?;
    let mut ids = mutation::materialized_block_ids(&genesis.materialization.block_tree);
    ids.push(page.id.clone());
    if ids.iter().collect::<std::collections::BTreeSet<_>>().len() != ids.len() {
        return Err(invalid("The Page contains duplicate Block identities"));
    }
    require_fresh_blocks(connection, &ids)?;
    if document::read_document_authority(connection, &page.document_id)?.is_some() {
        return Err(invalid("The imported Document identity is already in use"));
    }
    let parent = parent(connection, context, placement, &page.parent)?;
    let resolved =
        mutation::resolve_write_parent_for_context(connection, context, library, &parent)?;
    let mut effects = mutation::execute_page_create(
        connection,
        context,
        scope.store_epoch(),
        library,
        scope.evidence().operation_id(),
        &page.id,
        &page.document_id,
        PageGenesisInput::Prepared(genesis),
        &parent,
        &resolved,
        resolved.actor_project_id.clone(),
        scope.committed_at().to_owned(),
        scope,
    )?;
    if let PlanParent::DataSource { data_source_id } = &page.parent {
        let values = page.values.iter().map(row_value).collect();
        let placement = database::place_staged_page_in_data_source(
            connection,
            library,
            None,
            &page.id,
            &PageCopyDataSourceDestination {
                data_source_id: data_source_id.clone(),
                expected_data_source_revision: source_revision(
                    connection,
                    library,
                    data_source_id,
                )?,
                values,
                view: None,
            },
            StagedPagePlacementRevisions {
                location_revision: 1,
                metadata_revision: 1,
                parent_revision: 1,
            },
            scope.committed_at(),
            database::StatusEditOrigin::Person,
        )?;
        effects.affected_parent_keys = vec![
            format!("database:{}", placement.database_id),
            format!("data_source:{}", placement.data_source_id),
        ];
        effects.committed_revisions.insert(
            format!(
                "membership:{}:{}",
                placement.data_source_id, placement.membership_id
            ),
            placement.membership_revision,
        );
        effects
            .committed_revisions
            .extend(
                placement
                    .value_revisions
                    .into_iter()
                    .map(|(property, revision)| {
                        (
                            format!(
                                "propertyValue:{}:{}:{property}",
                                placement.data_source_id, page.id
                            ),
                            revision,
                        )
                    }),
            );
        effects.affected_database_ids = vec![placement.database_id];
        effects.affected_view_ids = placement.affected_view_ids;
        effects.committed_revisions.extend([
            (
                format!("blockLocation:{}", page.id),
                placement.location_revision,
            ),
            (
                format!("blockMetadata:{}", page.id),
                placement.metadata_revision,
            ),
            (format!("pageParent:{}", page.id), placement.parent_revision),
        ]);
        if let Some(created) = &mut effects.page_create {
            created.page_key =
                database::page_key::current_page_key_for_page(connection, library, &page.id)?;
            created.status =
                super::super::page_lifecycle::read_page_workflow_status(connection, &page.id)?;
        }
    }
    Ok(effects)
}

fn require_fresh_blocks(connection: &Connection, ids: &[String]) -> Result<(), StoreError> {
    block_transfer::assert_fresh_copy_identities(connection, ids).map_err(|error| {
        if error.code == StoreErrorCode::IdempotencyKeyReused {
            return invalid("An imported Block identity is already in use");
        }
        error
    })
}

fn row_value(value: &PlanValue) -> PageCopyValueDraft {
    let (property_id, value) = match value {
        PlanValue::Tags { option_ids } => ("tags".to_owned(), json!(option_ids)),
        PlanValue::Status { stage } => ("status".to_owned(), json!(stage_id(*stage))),
        PlanValue::Property { property_id, value } => {
            use nodex_import::PlanPropertyValue::*;
            let value = match value {
                Text { value } | Date { value } | Datetime { value } => json!(value),
                Number { value } => json!(value),
                Checkbox { value } => json!(value),
                Select { option_id } => json!(option_id),
                MultiSelect { option_ids } => json!(option_ids),
            };
            (property_id.clone(), value)
        }
    };
    PageCopyValueDraft { property_id, value }
}

fn stage_id(stage: WorkflowStage) -> &'static str {
    match stage {
        WorkflowStage::Triage => "triage",
        WorkflowStage::Plan => "plan",
        WorkflowStage::Doing => "doing",
        WorkflowStage::Review => "review",
        WorkflowStage::Done => "done",
        WorkflowStage::Canceled => "canceled",
    }
}

fn create_file(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    file: &PlanFile,
    blob: &PublishedBlob,
    mime: &str,
) -> Result<MutationEffects, StoreError> {
    let connection = scope.connection();
    let byte_length = i64::try_from(blob.byte_length)
        .map_err(|_| corrupt("Imported File exceeds its byte bound"))?;
    connection.execute(
        "INSERT INTO managed_blobs(content_hash, physical_asset_name, byte_length, created_at)
         VALUES (?1, ?2, ?3, ?4) ON CONFLICT(content_hash) DO NOTHING",
        params![
            blob.content_hash,
            blob.physical_asset_name,
            byte_length,
            scope.committed_at()
        ],
    )?;
    let registered: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM managed_blobs WHERE content_hash = ?1 AND physical_asset_name = ?2 AND byte_length = ?3)",
        params![blob.content_hash, blob.physical_asset_name, byte_length], |row| row.get(0),
    )?;
    if !registered {
        return Err(corrupt(
            "Published File bytes disagree with the Blob registry",
        ));
    }
    let file = files::import(
        &files::FileWriteContext {
            connection,
            library_id: &context.library_id.0,
            actor_json: &crate::infrastructure::actors::encode(&context.actor)?,
            turn_id: None,
            operation_id: scope.evidence().operation_id(),
            now: scope.committed_at(),
        },
        &file.id,
        &file.name,
        files::FileContent {
            blob_hash: &blob.content_hash,
            mime_type: mime,
        },
    )?;
    let mut effects = effects(scope);
    effects
        .file_revisions
        .insert(file.file_id.clone(), file.revision);
    effects.file_mutation = Some(LibraryFileMutationResult {
        file_id: file.file_id.clone(),
        revision: file.revision,
        file: Some(file),
    });
    Ok(effects)
}

fn create_file_entry(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    entry: &PlanFileEntry,
) -> Result<MutationEffects, StoreError> {
    let connection = scope.connection();
    page_file_inventory::require_page(connection, context, &entry.page_id, true)?;
    let library_id = &context.library_id.0;
    let (expected_revision, _) =
        page_file_inventory::revisions(connection, library_id, &entry.page_id)?;
    let write = page_file_entries::EntryWriteContext {
        connection,
        library_id,
        page_id: &entry.page_id,
        expected_revision,
        now: scope.committed_at(),
    };
    page_file_entries::add(
        &write,
        &entry.file_id,
        &entry.path,
        &LibraryPageFileAttachment {
            attached_by: context.actor.clone(),
            attached_at: Some(scope.committed_at().to_owned()),
        },
    )?;
    let (revision, _) = page_file_inventory::revisions(connection, library_id, &entry.page_id)?;
    let mut effects = effects(scope);
    effects.affected_page_ids.push(entry.page_id.clone());
    effects
        .committed_revisions
        .insert(format!("pageFiles:{}", entry.page_id), revision);
    effects.page_file_entries.push(LibraryPageFileEntryReceipt {
        page_id: entry.page_id.clone(),
        manifest_revision: revision,
        changed_file_ids: vec![entry.file_id.clone()],
        created_file_ids: Vec::new(),
        replacements: Default::default(),
        consumed_blob_receipt_ids: Vec::new(),
    });
    Ok(effects)
}

fn create_import_database(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    placement: Placement<'_>,
    plan: &PlanDatabase,
) -> Result<MutationEffects, StoreError> {
    let connection = scope.connection();
    let library = &context.library_id.0;
    let name = plan.title.trim();
    if name.is_empty() || name.chars().count() > 256 {
        return Err(invalid(
            "The Database name must contain between 1 and 256 characters",
        ));
    }
    let first = plan
        .views
        .first()
        .ok_or_else(|| invalid("The Database has no View"))?;
    mutation::validate_uuid_v7("Database identity", &plan.id)?;
    mutation::validate_uuid_v7("Data Source identity", &plan.data_source_id)?;
    let existing_source: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM data_sources WHERE id = ?1)",
        [&plan.data_source_id],
        |row| row.get(0),
    )?;
    if existing_source {
        return Err(invalid(
            "An imported Data Source identity is already in use",
        ));
    }
    let mut view_ids = std::collections::BTreeSet::new();
    for view in &plan.views {
        mutation::validate_uuid_v7("View identity", &view.id)?;
        let exists: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM database_views WHERE id = ?1)",
            [&view.id],
            |row| row.get(0),
        )?;
        if exists || !view_ids.insert(&view.id) {
            return Err(invalid("An imported View identity is already in use"));
        }
    }
    require_fresh_blocks(connection, std::slice::from_ref(&plan.id))?;
    let parent = parent(connection, context, placement, &plan.parent)?;
    let resolved =
        mutation::resolve_write_parent_for_context(connection, context, library, &parent)?;
    let now = scope.committed_at();
    connection.execute(
        "INSERT INTO blocks(id, library_id, type, lifecycle, placement_revision, metadata_revision,
         created_at, updated_at) VALUES (?1, ?2, 'database', 'active', 1, 1, ?3, ?3)",
        params![plan.id, library, now],
    )?;
    database::create_database_authority_records(
        connection,
        library,
        &plan.id,
        &plan.data_source_id,
        &first.id,
        name,
        plan.workflow.is_some(),
        now,
    )?;
    let mut effects = effects(scope);
    effects.created_target = Some(LibraryResourceTarget::Database {
        database_id: plan.id.clone(),
    });
    effects.affected_parent_keys.push(resolved.parent_key);
    effects.affected_database_ids.push(plan.id.clone());
    effects.affected_page_ids.extend(resolved.page_id);
    if let Some(parent) = resolved.document.as_ref() {
        let commit = mutation::persist_parent_insert(
            connection,
            ParentDocumentWriteContext {
                actor_project_id: None,
                store_epoch: scope.store_epoch(),
                operation_id: scope.evidence().operation_id(),
                commit: scope.evidence(),
            },
            parent,
            mutation::embedded_resource_block(&plan.id, "database"),
            resolved.before_block_id,
        )?;
        effects.committed_revisions.insert(
            format!("documentHead:{}", commit.document_id),
            commit.head_seq,
        );
        effects.affected_document_ids.push(commit.document_id);
    } else {
        mutation::insert_library_placement(
            connection,
            library,
            &plan.id,
            mutation::LibraryRootPosition::First,
            now,
        )?;
    }
    let data_source_id = &plan.data_source_id;
    put_properties(scope, context, plan, &mut effects)?;
    for tag in &plan.tags {
        put_option(
            scope,
            context,
            &mut effects,
            data_source_id,
            "tags",
            &tag.id,
            &tag.name,
            tag.color.clone(),
        )?;
    }
    if let Some(workflow) = &plan.workflow {
        for (stage, name) in &workflow.names {
            put_option(
                scope,
                context,
                &mut effects,
                data_source_id,
                "status",
                stage_id(*stage),
                name,
                None,
            )?;
        }
    }
    let template: String = connection.query_row(
        "SELECT config_json FROM database_views WHERE id = ?1",
        [&first.id],
        |row| row.get(0),
    )?;
    let template = database::view_contract::decode_definition_json(&template)
        .map_err(|_| corrupt("The default Database View is invalid"))?;
    for (index, view) in plan.views.iter().enumerate() {
        let layout = match view.layout {
            PlanViewLayout::Board => DatabaseViewLayout::Board,
            PlanViewLayout::List => DatabaseViewLayout::List,
        };
        let mut definition = template.clone();
        // Page previews belong to Board cards; the List template omits them.
        definition.presentation.display.show_description = layout == DatabaseViewLayout::Board;
        definition.presentation.group = view
            .group_by
            .clone()
            .map(|property_id| DatabaseViewGroup { property_id });
        definition.presentation.display.fields = view
            .shown
            .iter()
            .map(|property_id| DatabaseViewField::Property {
                property_id: property_id.clone(),
            })
            .collect();
        let intent = DatabaseIntent::PutView {
            database_id: plan.id.clone(),
            data_source_id: data_source_id.clone(),
            view_id: view.id.clone(),
            expected_revision: i64::from(index == 0),
            name: view.name.clone(),
            layout,
            definition,
            is_default: index == 0,
            before_view_id: None,
        };
        merge_database(&mut effects, database_intent(scope, context, intent)?);
    }
    Ok(effects)
}

pub(super) fn complete_database_schema(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    plan: &PlanDatabase,
) -> Result<MutationEffects, StoreError> {
    let connection = scope.connection();
    source_revision(connection, &context.library_id.0, &plan.data_source_id)?;
    let mut effects = effects(scope);
    put_properties(scope, context, plan, &mut effects)?;
    for (index, view) in plan.views.iter().enumerate() {
        let result = connection.query_row(
            "SELECT revision, config_json FROM database_views WHERE id = ?1 AND lifecycle = 'active'",
            [&view.id], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        ).optional()?;
        let Some((revision, config)) = result else {
            continue;
        };
        // The Page stays available throughout the job. Preserve a View someone edited
        // while its cross-Database Relations were still being imported.
        if revision != if index == 0 { 2 } else { 1 } {
            continue;
        }
        let mut definition = database::view_contract::decode_definition_json(&config)
            .map_err(|_| corrupt("The imported Database View is invalid"))?;
        let shown = view
            .shown
            .iter()
            .map(|property_id| DatabaseViewField::Property {
                property_id: property_id.clone(),
            })
            .collect();
        if definition.presentation.display.fields == shown {
            continue;
        }
        definition.presentation.display.fields = shown;
        let intent = DatabaseIntent::PutView {
            database_id: plan.id.clone(),
            data_source_id: plan.data_source_id.clone(),
            view_id: view.id.clone(),
            expected_revision: revision,
            name: view.name.clone(),
            layout: match view.layout {
                PlanViewLayout::Board => DatabaseViewLayout::Board,
                PlanViewLayout::List => DatabaseViewLayout::List,
            },
            definition,
            is_default: index == 0,
            before_view_id: None,
        };
        merge_database(&mut effects, database_intent(scope, context, intent)?);
    }
    Ok(effects)
}

fn put_properties(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    plan: &PlanDatabase,
    effects: &mut MutationEffects,
) -> Result<(), StoreError> {
    let connection = scope.connection();
    let library = &context.library_id.0;
    let data_source_id = &plan.data_source_id;
    for property in &plan.properties {
        let schema: DatabasePropertySchema = match &property.schema {
            nodex_import::PlanPropertySchema::Relation {
                target_data_source_id,
                many,
            } => DatabasePropertySchema::Relation {
                target_data_source_id: target_data_source_id.clone(),
                cardinality: if *many {
                    DatabaseRelationCardinality::Many
                } else {
                    DatabaseRelationCardinality::One
                },
            },
            schema => convert(schema)?,
        };
        if let DatabasePropertySchema::Relation {
            target_data_source_id,
            ..
        } = &schema
        {
            source_revision(connection, library, target_data_source_id)?;
        }
        let intent = DatabaseIntent::PutProperty {
            data_source_id: data_source_id.clone(),
            property_id: property.id.clone(),
            name: property.name.clone(),
            schema,
            expected_data_source_revision: source_revision(connection, library, data_source_id)?,
            expected_property_revision: 0,
            before_property_id: None,
        };
        merge_database(effects, database_intent(scope, context, intent)?);
        for option in &property.options {
            put_option(
                scope,
                context,
                effects,
                data_source_id,
                &property.id,
                &option.id,
                &option.name,
                option.color.clone(),
            )?;
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn put_option(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    effects: &mut MutationEffects,
    source: &str,
    property: &str,
    id: &str,
    name: &str,
    color: Option<String>,
) -> Result<(), StoreError> {
    let revision = database::active_property(scope.connection(), source, property)?.revision;
    let intent = DatabaseIntent::PutOption {
        data_source_id: source.to_owned(),
        property_id: property.to_owned(),
        option_id: id.to_owned(),
        name: name.to_owned(),
        color,
        expected_property_revision: revision,
    };
    merge_database(effects, database_intent(scope, context, intent)?);
    Ok(())
}

fn source_revision(
    connection: &Connection,
    library: &str,
    source: &str,
) -> Result<i64, StoreError> {
    connection.query_row(
        "SELECT schema_revision FROM data_sources WHERE id = ?1 AND library_id = ?2 AND lifecycle = 'active'",
        params![source, library], |row| row.get(0),
    ).optional()?.ok_or_else(|| invalid("Its parent was not imported"))
}

fn database_intent(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    intent: DatabaseIntent,
) -> Result<DatabaseReceipt, StoreError> {
    database::apply_intents_as_collaborator(
        scope.connection(),
        &context.library_id.0,
        context,
        scope.evidence().operation_id(),
        &[intent],
        scope.committed_at(),
    )
}

fn merge_database(effects: &mut MutationEffects, receipt: DatabaseReceipt) {
    effects.affected_page_ids.extend(receipt.affected_page_ids);
    effects
        .affected_database_ids
        .extend(receipt.affected_database_ids);
    effects.affected_view_ids.extend(receipt.affected_view_ids);
    effects
        .committed_revisions
        .extend(receipt.committed_revisions);
}

fn apply_relations(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    relations: &PlanRelations,
) -> Result<MutationEffects, StoreError> {
    let connection = scope.connection();
    let library = &context.library_id.0;
    let data_source_id: String = connection.query_row(
        "SELECT parent_id FROM pages WHERE block_id = ?1 AND library_id = ?2 AND parent_kind = 'data_source'",
        params![relations.page_id, library], |row| row.get(0),
    ).optional()?.ok_or_else(|| invalid("The Relation's Page is no longer in its Data Source"))?;
    let many: bool = connection.query_row(
        "SELECT cardinality = 'many' FROM data_source_relation_properties WHERE data_source_id = ?1 AND property_id = ?2",
        params![data_source_id, relations.property_id], |row| row.get(0),
    ).optional()?.ok_or_else(|| invalid("The Relation Property is unavailable"))?;
    let edit = if many {
        DatabasePropertyValueEdit::PatchSet {
            delta: DatabasePropertySetDelta::Relation {
                add_page_ids: relations.target_page_ids.clone(),
                remove_edge_ids: Vec::new(),
            },
        }
    } else {
        if relations.target_page_ids.len() > 1 {
            return Err(invalid("A single-value Relation names more than one Page"));
        }
        DatabasePropertyValueEdit::ReplaceOneRelation {
            expected_value_revision: 0,
            target_page_id: relations.target_page_ids.first().cloned(),
        }
    };
    let intent = DatabaseIntent::EditPropertyValues {
        edits: vec![DatabasePropertyValueMutation {
            address: DatabasePagePropertyAddress {
                page_id: relations.page_id.clone(),
                data_source_id,
                property_id: relations.property_id.clone(),
            },
            expected_membership_revision: None,
            edit,
        }],
    };
    let mut effects = effects(scope);
    merge_database(&mut effects, database_intent(scope, context, intent)?);
    Ok(effects)
}

fn create_canvas(
    scope: &DurableMutationScope<'_>,
    context: &BoundModuleContext,
    placement: Placement<'_>,
    canvas: &PlanCanvas,
    assets: &Path,
) -> Result<MutationEffects, StoreError> {
    let connection = scope.connection();
    require_fresh_blocks(connection, std::slice::from_ref(&canvas.id))?;
    let dest = match parent(connection, context, placement, &canvas.parent)? {
        LibraryWriteParent::Library { before } => LibraryCanvasDestination::Library { before },
        LibraryWriteParent::Page {
            page_id,
            expected_document_generation,
            expected_document_head_seq,
            before,
            ..
        } => LibraryCanvasDestination::Page {
            page_id,
            expected_document_generation,
            expected_document_head_seq,
            insertion: before.map_or(
                LibraryPageInsertion::Append {
                    parent_block_id: None,
                },
                |anchor| LibraryPageInsertion::Before {
                    parent_block_id: None,
                    anchor_block_id: anchor.block_id,
                },
            ),
        },
    };
    let mut canvas_files = Map::new();
    for (key, id) in &canvas.files {
        let file = files::metadata(connection, &context.library_id.0, id)?;
        canvas_files.insert(
            key.clone(),
            json!({
                "id": key, "mimeType": file.mime_type, "source": format!("nodex://files/{id}"),
                "fileVersion": file.head_version, "defaultName": file.default_name,
            }),
        );
    }
    let scene = document::prepare_import_canvas_scene(&canvas.elements, &canvas_files)?;
    let document_id = stable_uuid_v7(&canvas.id, "canvas_document", &canvas.id);
    if document::read_document_authority(connection, &document_id)?.is_some() {
        return Err(invalid(
            "The imported Canvas Document identity is already in use",
        ));
    }
    canvas_mutation::create_import_canvas(
        scope,
        context,
        canvas_mutation::ImportedCanvas {
            id: &canvas.id,
            document_id: &document_id,
            title: &canvas.title,
            destination: &dest,
            scene,
            assets_root: assets,
        },
    )
}
