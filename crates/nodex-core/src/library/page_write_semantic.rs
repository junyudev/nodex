use std::path::Path;

use nodex_core_contracts::BoundModuleContext;
use nodex_core_contracts::database::DatabaseGroupScope;
use nodex_core_contracts::library::{
    LibraryAgentPageDestination, LibraryAgentSiblingAnchor,
    LibraryBlockTransferDataSourcePlacement, LibraryBlockTransferLogicalIntent,
    LibraryBlockTransferMode, LibraryBlockTransferSource, LibraryBlockTransferTarget,
    LibraryPageCopyDestination, LibraryPageCopyPositionAnchor, LibraryPageCopyValue,
    LibraryPageCopyViewPlacement, LibraryPageWriteDestination,
};
use rusqlite::{Connection, OptionalExtension, params};

use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

use super::LibraryApplyOutcome;
use super::mutation::resolve_library_mutation_authority;

const MAX_ID_BYTES: usize = 512;

#[derive(Clone, Copy)]
struct DestinationAuthority<'a> {
    actor_project_id: Option<&'a str>,
}
impl DestinationAuthority<'_> {
    fn actor_project_id(&self) -> Option<&str> {
        self.actor_project_id
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn create_page(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    library_id: &str,
    operation_id: &str,
    request_hash: &str,
    title_markdown: &str,
    markdown: &str,
    destination: &LibraryPageWriteDestination,
    values: &[LibraryPageCopyValue],
    schedule: Option<&nodex_core_contracts::schedule::PageScheduleDraft>,
) -> Result<LibraryApplyOutcome, StoreError> {
    use nodex_core_contracts::library::{
        LibraryAgentCreatePageDraft, LibraryAgentCreatePagesRequest,
    };
    let native_destination = destination;
    let destination = agent_destination(native_destination)?;
    let mut values = values.to_vec();
    // A Page someone writes at a time is work they agreed to, so it does not wait for triage.
    if schedule.is_some()
        && !values.iter().any(|value| value.property_id == "status")
        && has_status(connection, native_destination)?
    {
        values.push(LibraryPageCopyValue {
            property_id: "status".to_owned(),
            value: serde_json::json!("plan"),
        });
    }
    super::agent_page_create::create_native_pages(
        connection,
        context,
        store_epoch,
        library_id,
        operation_id,
        request_hash,
        &LibraryAgentCreatePagesRequest {
            destination,
            pages: vec![LibraryAgentCreatePageDraft {
                title_markdown: title_markdown.to_owned(),
                markdown: markdown.to_owned(),
                values,
                schedule: schedule.cloned(),
            }],
            include_block_ids: true,
            include_etags: true,
        },
        true,
        Some(native_destination),
    )
}

fn has_status(
    connection: &Connection,
    destination: &LibraryPageWriteDestination,
) -> Result<bool, StoreError> {
    let LibraryPageWriteDestination::DataSource {
        data_source_id,
        group: None,
        ..
    } = destination
    else {
        return Ok(false);
    };
    Ok(connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM data_source_properties \
         WHERE data_source_id = ?1 AND id = 'status' AND value_type = 'select' \
           AND lifecycle = 'active')",
        [data_source_id],
        |row| row.get(0),
    )?)
}

pub(super) fn agent_destination(
    destination: &LibraryPageWriteDestination,
) -> Result<LibraryAgentPageDestination, StoreError> {
    Ok(match destination {
        LibraryPageWriteDestination::Library { at } => {
            LibraryAgentPageDestination::Library { at: at.clone() }
        }
        LibraryPageWriteDestination::Page { page_id, at } => LibraryAgentPageDestination::Page {
            page_id: page_id.clone(),
            at: at.clone(),
        },
        LibraryPageWriteDestination::DataSource {
            data_source_id,
            view_id,
            group,
            at,
        } => {
            let group_key = match group {
                Some(DatabaseGroupScope::Path {
                    group_key,
                    subgroup_key,
                }) => {
                    if subgroup_key.is_some() {
                        return Err(invalid("Page placement does not accept a subgroup"));
                    }
                    Some(group_key.clone())
                }
                None => None,
            };
            LibraryAgentPageDestination::DataSource {
                data_source_id: data_source_id.clone(),
                view_id: view_id.clone(),
                values: Vec::new(),
                group_key,
                at: at.clone(),
            }
        }
    })
}

#[allow(clippy::too_many_arguments)]
pub(super) fn duplicate_page(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    library_id: &str,
    operation_id: &str,
    request_hash: &str,
    source_page_id: &str,
    destination: Option<&LibraryPageWriteDestination>,
    assets_root: &Path,
) -> Result<LibraryApplyOutcome, StoreError> {
    validate_id(source_page_id, "source_page_id")?;
    let project_id = context
        .project_id
        .as_ref()
        .map(|project_id| project_id.0.as_str());
    super::require_page_read_access(connection, library_id, source_page_id)?;
    let source = connection
        .query_row(
            "SELECT block.placement_revision, block.placement_revision, \
               COALESCE(membership.revision, 0), \
               document.generation, document.head_seq \
             FROM pages page JOIN blocks block ON block.id = page.block_id \
               AND block.library_id = page.library_id AND block.type = 'page' \
             JOIN documents document ON document.id = page.document_id \
               AND document.library_id = page.library_id \
             LEFT JOIN data_source_page_memberships membership \
               ON membership.page_block_id = page.block_id AND membership.removed_at IS NULL \
             WHERE page.block_id = ?1 AND page.library_id = ?2 \
               AND block.lifecycle = 'active' \
               AND document.readiness = 'ready'",
            params![source_page_id, library_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| not_found("Source Page is unavailable"))?;
    let beside_source;
    let destination = match destination {
        Some(destination) => destination,
        None => {
            beside_source = destination_after_source(connection, library_id, source_page_id)?;
            &beside_source
        }
    };
    let destination = resolve_destination(
        connection,
        library_id,
        destination,
        None,
        DestinationAuthority {
            actor_project_id: project_id,
        },
    )?;
    super::page_copy::copy_page(
        connection,
        context,
        store_epoch,
        library_id,
        operation_id,
        request_hash,
        source_page_id,
        source.0,
        source.1,
        source.2,
        source.3,
        source.4,
        &destination,
        assets_root,
    )
}

/// Right after a Page, wherever it lives. A Page nested inside another Page's content is followed
/// after the top-level Block that holds it.
fn destination_after_source(
    connection: &Connection,
    library_id: &str,
    source_page_id: &str,
) -> Result<LibraryPageWriteDestination, StoreError> {
    let (parent_kind, parent_id) = connection.query_row(
        "SELECT parent_kind, parent_id FROM pages WHERE block_id = ?1 AND library_id = ?2",
        params![source_page_id, library_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )?;
    let after = |block_id: String| Some(LibraryAgentSiblingAnchor::After { block_id });
    Ok(match parent_kind.as_str() {
        "library" => LibraryPageWriteDestination::Library {
            at: after(source_page_id.to_owned()),
        },
        "page" => {
            let top_level_block_id = connection
                .query_row(
                    "WITH RECURSIVE holder(document_id, block_id, parent_block_id) AS ( \
                       SELECT entry.document_id, entry.block_id, entry.parent_block_id \
                       FROM document_block_index entry \
                       JOIN pages parent ON parent.document_id = entry.document_id \
                       WHERE entry.block_id = ?1 AND parent.block_id = ?2 \
                       UNION \
                       SELECT entry.document_id, entry.block_id, entry.parent_block_id \
                       FROM holder JOIN document_block_index entry \
                         ON entry.document_id = holder.document_id \
                        AND entry.block_id = holder.parent_block_id \
                     ) SELECT block_id FROM holder WHERE parent_block_id IS NULL",
                    params![source_page_id, parent_id],
                    |row| row.get::<_, String>(0),
                )
                .optional()?;
            LibraryPageWriteDestination::Page {
                page_id: parent_id,
                at: top_level_block_id.and_then(after),
            }
        }
        _ => LibraryPageWriteDestination::DataSource {
            data_source_id: parent_id,
            view_id: None,
            group: None,
            at: after(source_page_id.to_owned()),
        },
    })
}

#[allow(clippy::too_many_arguments)]
pub(super) fn move_page(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    library_id: &str,
    operation_id: &str,
    request_hash: &str,
    page_id: &str,
    destination: &LibraryPageWriteDestination,
    expected_etag: Option<&str>,
    assets_root: &Path,
) -> Result<LibraryApplyOutcome, StoreError> {
    move_page_in_scope(
        connection,
        context,
        store_epoch,
        library_id,
        operation_id,
        request_hash,
        page_id,
        destination,
        expected_etag,
        assets_root,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn move_page_in_scope(
    connection: &Connection,
    context: &BoundModuleContext,
    store_epoch: &str,
    library_id: &str,
    operation_id: &str,
    request_hash: &str,
    page_id: &str,
    destination: &LibraryPageWriteDestination,
    expected_etag: Option<&str>,
    assets_root: &Path,
    attached_scope: Option<&crate::infrastructure::durable_mutation::DurableMutationScope<'_>>,
) -> Result<LibraryApplyOutcome, StoreError> {
    validate_id(page_id, "page_id")?;
    if expected_etag == Some("") {
        return Err(invalid("Page move requires a move ETag"));
    }
    let authority = resolve_library_mutation_authority(connection, context, library_id)?;
    let destination_authority = DestinationAuthority {
        actor_project_id: authority.actor_project_id.as_deref(),
    };
    let project_id = authority.actor_project_id.as_deref();
    let source = read_source(connection, library_id, page_id)?;
    let destination = resolve_destination(
        connection,
        library_id,
        destination,
        Some(page_id),
        destination_authority,
    )?;
    let validator_view_id = move_validator_view(connection, library_id, page_id, &destination)?;
    let current_etag = crate::database::mint_page_move_etag_prevalidated(
        connection,
        library_id,
        project_id,
        store_epoch,
        page_id,
        validator_view_id.as_deref(),
    )?;
    if let Some(expected) = expected_etag {
        if let Some((_, label)) = expected.split_once(".destination.") {
            let requested = destination_label(&destination);
            let current = bind_move_etag(
                connection,
                project_id,
                store_epoch,
                page_id,
                &current_etag,
                &destination,
            )?;
            if !constant_time_equal(expected.as_bytes(), current.as_bytes()) {
                let prepared = (label.len() <= MAX_ID_BYTES * 4)
                    .then(|| hex::decode(label).ok())
                    .flatten()
                    .and_then(|label| String::from_utf8(label).ok());
                return Err(conflict(format!(
                    "Page move ETag prepared for {:?} does not match requested destination {requested:?} and its current placement",
                    prepared.as_deref().unwrap_or("unknown destination")
                )));
            }
        } else if !constant_time_equal(expected.as_bytes(), current_etag.as_bytes()) {
            return Err(conflict("Page move ETag changed"));
        }
    }
    let target = transfer_target(library_id, &destination)?;
    let intent = LibraryBlockTransferLogicalIntent {
        actor: serde_json::to_value(&context.actor).map_err(|_| {
            StoreError::new(StoreErrorCode::Internal, "Page move actor JSON", false)
        })?,
        mode: LibraryBlockTransferMode::Move,
        root_block_ids: vec![page_id.to_owned()],
        causal_dependencies: Vec::new(),
        source,
        target,
        promotion_policy: nodex_core_contracts::library::LibraryPagePromotionPolicy::Literal,
    };
    let prepared = super::block_transfer::prepare_for_semantic_page_move(
        connection,
        None,
        context,
        library_id,
        operation_id,
        store_epoch,
        &intent,
        &authority,
    )?;
    super::block_transfer::apply_semantic_page_move_in_scope(
        connection,
        context,
        library_id,
        operation_id,
        store_epoch,
        request_hash,
        &intent,
        assets_root,
        &authority,
        prepared,
        attached_scope,
    )
}

pub(super) fn prepare_move_to(
    connection: &Connection,
    library_id: &str,
    project_id: Option<&str>,
    store_epoch: &str,
    page_id: &str,
    destination: &LibraryPageWriteDestination,
) -> Result<String, StoreError> {
    let resolved = resolve_destination(
        connection,
        library_id,
        destination,
        Some(page_id),
        DestinationAuthority {
            actor_project_id: project_id,
        },
    )?;
    let view = move_validator_view(connection, library_id, page_id, &resolved)?;
    let base = crate::database::mint_page_move_etag_prevalidated(
        connection,
        library_id,
        project_id,
        store_epoch,
        page_id,
        view.as_deref(),
    )?;
    bind_move_etag(
        connection,
        project_id,
        store_epoch,
        page_id,
        &base,
        &resolved,
    )
}

fn bind_move_etag(
    connection: &Connection,
    project_id: Option<&str>,
    store_epoch: &str,
    page_id: &str,
    base_etag: &str,
    destination: &LibraryPageCopyDestination,
) -> Result<String, StoreError> {
    let state = serde_json::to_value((base_etag, destination))
        .map_err(|_| corrupt("Page move destination could not be encoded"))?;
    let etag = crate::document::mint_etag(
        connection,
        "page_move_destination",
        project_id,
        store_epoch,
        &[page_id],
        state,
    )
    .map_err(super::page_projection::etag_error)?;
    // Include the signed destination's readable identity for conflict diagnostics.
    Ok(format!(
        "{etag}.destination.{}",
        hex::encode(destination_label(destination))
    ))
}

fn destination_label(destination: &LibraryPageCopyDestination) -> String {
    match destination {
        LibraryPageCopyDestination::Library { .. } => "library".into(),
        LibraryPageCopyDestination::Page { page_id, .. } => format!("page:{page_id}"),
        LibraryPageCopyDestination::DataSource { data_source_id, .. } => {
            format!("data_source:{data_source_id}")
        }
    }
}

fn move_validator_view(
    connection: &Connection,
    library_id: &str,
    page_id: &str,
    destination: &LibraryPageCopyDestination,
) -> Result<Option<String>, StoreError> {
    match destination {
        LibraryPageCopyDestination::DataSource { view, .. } => {
            Ok(view.as_ref().map(|view| view.view_id.clone()))
        }
        LibraryPageCopyDestination::Library { .. } | LibraryPageCopyDestination::Page { .. } => {
            crate::database::default_page_move_view_id(connection, library_id, page_id)
        }
    }
}

fn read_source(
    connection: &Connection,
    library_id: &str,
    page_id: &str,
) -> Result<LibraryBlockTransferSource, StoreError> {
    let (parent_kind, parent_id) = connection
        .query_row(
            "SELECT page.parent_kind, page.parent_id \
             FROM pages page JOIN blocks block ON block.id = page.block_id \
               AND block.library_id = page.library_id AND block.type = 'page' \
             WHERE page.block_id = ?1 AND page.library_id = ?2 \
               AND block.lifecycle = 'active'",
            params![page_id, library_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?
        .ok_or_else(|| not_found("Source Page is unavailable"))?;
    match parent_kind.as_str() {
        "library" if parent_id == library_id => Ok(LibraryBlockTransferSource::Library {
            library_id: library_id.to_owned(),
        }),
        "page" => Ok(LibraryBlockTransferSource::Page { page_id: parent_id }),
        "data_source" => Ok(LibraryBlockTransferSource::DataSource {
            data_source_id: parent_id,
        }),
        _ => Err(corrupt("Source Page has inconsistent parent authority")),
    }
}

fn resolve_destination(
    connection: &Connection,
    library_id: &str,
    request: &LibraryPageWriteDestination,
    moving_page_id: Option<&str>,
    authority: DestinationAuthority<'_>,
) -> Result<LibraryPageCopyDestination, StoreError> {
    let project_id = authority.actor_project_id();
    match request {
        LibraryPageWriteDestination::Library { at } => {
            if let Some(project_id) = project_id {
                super::mutation::require_project_in_library(connection, project_id, library_id)?;
            }
            let ids = connection
                .prepare(
                    "SELECT placement.block_id FROM library_block_placements placement \
                     JOIN blocks block ON block.id = placement.block_id \
                     WHERE placement.library_id = ?1 AND block.lifecycle = 'active' \
                     ORDER BY placement.rank_key, placement.block_id",
                )?
                .query_map([library_id], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let before =
                resolve_before_anchor(connection, ids, at.as_ref(), moving_page_id, "Library")?;
            Ok(LibraryPageCopyDestination::Library { before })
        }
        LibraryPageWriteDestination::Page { page_id, at } => {
            validate_id(page_id, "destination.page_id")?;

            let (document_id, generation, head_seq) = connection
                .query_row(
                    "SELECT page.document_id, document.generation, document.head_seq \
                     FROM pages page JOIN blocks block ON block.id = page.block_id \
                       AND block.library_id = page.library_id \
                     JOIN documents document ON document.id = page.document_id \
                       AND document.library_id = page.library_id \
                     WHERE page.block_id = ?1 AND page.library_id = ?2 \
                       AND block.lifecycle = 'active' \
                       AND document.readiness = 'ready'",
                    params![page_id, library_id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, i64>(2)?,
                        ))
                    },
                )
                .optional()?
                .ok_or_else(|| not_found("Destination Page is unavailable"))?;
            let ids = connection
                .prepare(
                    "SELECT entry.block_id FROM document_block_index entry \
                     JOIN blocks block ON block.id = entry.block_id \
                     WHERE entry.document_id = ?1 AND entry.parent_block_id IS NULL \
                       AND block.lifecycle = 'active' ORDER BY entry.ordinal, entry.block_id",
                )?
                .query_map([&document_id], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let before = resolve_before_anchor(
                connection,
                ids,
                at.as_ref(),
                moving_page_id,
                "Destination Page",
            )?;
            Ok(LibraryPageCopyDestination::Page {
                page_id: page_id.clone(),
                expected_document_generation: generation,
                expected_document_head_seq: head_seq,
                before,
            })
        }
        LibraryPageWriteDestination::DataSource {
            data_source_id,
            view_id: requested_view_id,
            group,
            at,
        } => {
            validate_id(data_source_id, "destination.data_source_id")?;
            let view_id = connection
                .query_row(
                    "SELECT view.id FROM data_sources source \
                     JOIN database_containers container \
                       ON container.block_id = source.home_database_block_id \
                     JOIN database_views view \
                       ON view.id = COALESCE(?3, container.default_view_id) \
                     WHERE source.id = ?1 AND source.library_id = ?2 \
                       AND source.lifecycle = 'active' AND container.lifecycle = 'active' \
                       AND view.data_source_id = source.id AND view.lifecycle = 'active'",
                    params![data_source_id, library_id, requested_view_id],
                    |row| row.get::<_, String>(0),
                )
                .optional()?
                .ok_or_else(|| not_found("Destination Data Source has no default View"))?;
            let group_key = match group {
                Some(DatabaseGroupScope::Path {
                    group_key,
                    subgroup_key,
                }) => {
                    if subgroup_key.is_some() {
                        return Err(invalid(
                            "Page destination cannot target a subgroup without typed values",
                        ));
                    }
                    if let Some(key) = group_key {
                        validate_id(key, "destination.group")?;
                    }
                    Some(group_key.clone())
                }
                None => None,
            };
            let ids = connection
                .prepare(&format!(
                    "SELECT membership.page_block_id \
                     FROM data_source_page_memberships membership \
                     JOIN pages page ON page.block_id = membership.page_block_id \
                     JOIN blocks block ON block.id = page.block_id \
                       AND block.library_id = page.library_id \
                     {joins} \
                     WHERE membership.data_source_id = ?2 AND membership.removed_at IS NULL \
                       AND block.lifecycle = 'active' \
                     ORDER BY CASE WHEN {rank} IS NULL THEN 1 ELSE 0 END, \
                       {rank}, membership.page_block_id",
                    rank = crate::database::view_order_rank("membership.page_block_id"),
                    joins = crate::database::view_position_joins("?1", "membership.page_block_id")
                ))?
                .query_map(params![view_id, data_source_id], |row| {
                    row.get::<_, String>(0)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let before_page_id =
                resolve_before_id(ids, at.as_ref(), moving_page_id, "Destination View")?;
            let destination = crate::database::resolve_page_transfer_data_source_destination(
                connection,
                library_id,
                project_id,
                data_source_id,
                &view_id,
                group_key.as_ref().map(|key| key.as_deref()),
                before_page_id.as_deref(),
            )?;
            Ok(LibraryPageCopyDestination::DataSource {
                data_source_id: destination.data_source_id,
                expected_data_source_revision: destination.expected_data_source_revision,
                values: destination
                    .values
                    .into_iter()
                    .map(|value| LibraryPageCopyValue {
                        property_id: value.property_id,
                        value: value.value,
                    })
                    .collect(),
                view: destination.view.map(|view| LibraryPageCopyViewPlacement {
                    view_id: view.view_id,
                    expected_view_revision: view.expected_view_revision,
                    group_key: view.group_key,
                    before: view.before.map(|before| LibraryPageCopyPositionAnchor {
                        page_id: before.page_id,
                        expected_position_revision: before.expected_position_revision,
                    }),
                }),
            })
        }
    }
}

/// Resolves native batch placement through the same Project write boundary as a single Page.
pub(super) fn resolve_batch_destination(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    destination: &LibraryPageWriteDestination,
) -> Result<LibraryPageCopyDestination, StoreError> {
    resolve_destination(
        connection,
        library_id,
        destination,
        None,
        DestinationAuthority {
            actor_project_id: context.project_id.as_ref().map(|id| id.0.as_str()),
        },
    )
}

fn resolve_before_anchor(
    connection: &Connection,
    ids: Vec<String>,
    anchor: Option<&LibraryAgentSiblingAnchor>,
    moving_page_id: Option<&str>,
    label: &str,
) -> Result<Option<nodex_core_contracts::library::LibraryPlacementAnchor>, StoreError> {
    let before_id = resolve_before_id(ids, anchor, moving_page_id, label)?;
    before_id
        .map(|block_id| super::agent_page_write::read_location_anchor(connection, &block_id))
        .transpose()
}

fn resolve_before_id(
    ids: Vec<String>,
    anchor: Option<&LibraryAgentSiblingAnchor>,
    moving_page_id: Option<&str>,
    label: &str,
) -> Result<Option<String>, StoreError> {
    if let (Some(moving), Some(LibraryAgentSiblingAnchor::Before { block_id }))
    | (Some(moving), Some(LibraryAgentSiblingAnchor::After { block_id })) =
        (moving_page_id, anchor)
        && moving == block_id
    {
        return Err(invalid("A moved Page cannot be its own placement anchor"));
    }
    let ids = ids
        .into_iter()
        .filter(|id| Some(id.as_str()) != moving_page_id)
        .collect::<Vec<_>>();
    super::agent_page_write::resolve_before_id(&ids, anchor, label)
}

fn transfer_target(
    library_id: &str,
    destination: &LibraryPageCopyDestination,
) -> Result<LibraryBlockTransferTarget, StoreError> {
    match destination {
        LibraryPageCopyDestination::Library { before } => Ok(LibraryBlockTransferTarget::Library {
            library_id: library_id.to_owned(),
            before_block_id: before.as_ref().map(|anchor| anchor.block_id.clone()),
        }),
        LibraryPageCopyDestination::Page {
            page_id, before, ..
        } => Ok(LibraryBlockTransferTarget::Page {
            page_id: page_id.clone(),
            parent_block_id: None,
            before_block_id: before.as_ref().map(|anchor| anchor.block_id.clone()),
        }),
        LibraryPageCopyDestination::DataSource {
            data_source_id,
            view,
            ..
        } => {
            let view = view
                .as_ref()
                .ok_or_else(|| corrupt("Semantic Page destination has no resolved View"))?;
            Ok(LibraryBlockTransferTarget::DataSource {
                data_source_id: data_source_id.clone(),
                placement: Box::new(LibraryBlockTransferDataSourcePlacement::Direct {
                    view_id: view.view_id.clone(),
                    preferences_override: Default::default(),
                    group_key: view.group_key.clone(),
                    before_page_id: view.before.as_ref().map(|anchor| anchor.page_id.clone()),
                    sorted_property_values: Vec::new(),
                }),
            })
        }
    }
}

fn validate_id(value: &str, field: &str) -> Result<(), StoreError> {
    if value.is_empty() || value.len() > MAX_ID_BYTES || value.trim() != value {
        return Err(invalid(format!(
            "{field} must be one bounded stable identity"
        )));
    }
    Ok(())
}

fn invalid(message: impl Into<String>) -> StoreError {
    StoreError::new(StoreErrorCode::InvalidInput, message, false)
}

fn not_found(message: impl Into<String>) -> StoreError {
    StoreError::new(StoreErrorCode::NotFound, message, false)
}

fn corrupt(message: impl Into<String>) -> StoreError {
    StoreError::new(StoreErrorCode::StoreCorrupt, message, false)
}
fn conflict(message: impl Into<String>) -> StoreError {
    StoreError::new(StoreErrorCode::RevisionConflict, message, true)
}

fn constant_time_equal(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right)
        .fold(0_u8, |difference, (left, right)| {
            difference | (left ^ right)
        })
        == 0
}
