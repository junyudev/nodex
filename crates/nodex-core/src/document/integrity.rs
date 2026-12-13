use rusqlite::{Connection, params};
use serde_json::Value;
use sha2::{Digest, Sha256};
use yrs::updates::decoder::Decode;
use yrs::{ReadTxn, StateVector, Transact, Update};

use crate::domain::block_materialization::InlineStyleProjection;
use crate::infrastructure::document_repository::{DocumentHeadRow, DocumentReadRepository};
use crate::infrastructure::sqlite::{StoreError, StoreErrorCode};

use super::materialization::materialize_decoded_document_with_styles;
use super::{
    BlockDocumentSchema, DecodedBlockDocument, DocumentMaterialization, MAX_DOCUMENT_UPDATE_BYTES,
    create_compatible_document, decode_block_document, decode_state_vector_v1,
    has_pending_dependencies,
};

pub(crate) const INLINE_COLOR_PROJECTION_STORE_REVISION: i64 = 229;
pub(crate) const INLINE_COLOR_TEXT_STORE_REVISION: i64 = 232;

/// Reconstructs every live Yjs Document from durable updates and proves that its
/// persisted state vector and materialization are exact.
pub(crate) fn validate_restore_documents(connection: &Connection) -> Result<usize, StoreError> {
    validate_documents_for_store_revision(
        connection,
        nodex_store_format::CURRENT_STORE_VERSION.into(),
    )
}

/// Checks the source revision's projections against reconstructed authority.
/// Serializer predecessors rebuild Markdown from the verified Yrs authority.
/// The current projection must match byte for byte.
pub(crate) fn validate_documents_for_store_revision(
    connection: &Connection,
    store_revision: i64,
) -> Result<usize, StoreError> {
    let repository = DocumentReadRepository::new(connection);
    let heads = repository.live_yjs_heads()?;
    for head in &heads {
        let decoded = reconstruct_live_yjs_document(&repository, head)?;
        if store_revision < 192 {
            let stored = repository
                .materialization(&head.id)?
                .ok_or_else(|| corrupt("Document has no materialization"))?;
            if contains_retired_prompt_marker(&stored.block_tree) {
                // The migration preflight authenticates the canonical tree and its
                // adapted projection. Retired marker prose has no current serializer.
                continue;
            }
        }
        assert_persisted_materialization(&repository, head, &decoded, store_revision)?;
    }
    Ok(heads.len())
}

/// The predecessor's derivation-only step is subsumed by the final full projection
/// rebuild. Intermediate revisions are never published during a forward transaction.
pub(crate) fn upgrade_document_markdown_derivation(
    connection: &Connection,
) -> Result<usize, StoreError> {
    Ok(DocumentReadRepository::new(connection)
        .live_yjs_heads()?
        .len())
}

/// Rebuilds only the serializer projection of every ready Yrs head, including
/// retained unowned recovery Documents. Identity indexes may belong to another
/// current Document, so the ordinary full persistence path must not run here.
pub(crate) fn rebuild_document_markdown_serialization(
    connection: &Connection,
    derivation_version: i64,
) -> Result<usize, StoreError> {
    let repository = DocumentReadRepository::new(connection);
    let heads = repository.live_yjs_heads()?;
    for head in &heads {
        let materialization = reconstruct_serializer_predecessor(&repository, head)?;
        super::persistence::persist_markdown_serialization(
            connection,
            head,
            &materialization,
            derivation_version,
        )?;
    }
    Ok(heads.len())
}

/// Only the new directive's spelling can change the predecessor's exact Markdown.
pub(crate) fn rebuild_skill_mention_serialization(
    connection: &Connection,
    derivation_version: i64,
) -> Result<usize, StoreError> {
    let repository = DocumentReadRepository::new(connection);
    let ids = connection
        .prepare("SELECT document_id FROM document_materializations WHERE instr(markdown, ':skill') > 0 ORDER BY document_id")?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut rebuilt = 0;
    for id in ids {
        let Some(head) = repository
            .document_head(&id)?
            .filter(DocumentHeadRow::is_live_yjs_authority)
        else {
            continue;
        };
        let materialization = reconstruct_serializer_predecessor(&repository, &head)?;
        super::persistence::persist_markdown_serialization(
            connection,
            &head,
            &materialization,
            derivation_version,
        )?;
        rebuilt += 1;
    }
    connection.execute(
        "UPDATE document_materializations SET materialization_derivation_version=?1 WHERE materialization_derivation_version<>?1",
        [derivation_version],
    )?;
    Ok(rebuilt)
}

pub(crate) fn materialization_derivation_for_store_revision(
    store_revision: i64,
) -> Result<i64, StoreError> {
    // Metadata-only Store revisions keep the latest serializer; unpublished revisions stay refused.
    const LATEST_SUPPORTED_STORE_REVISION: i64 = nodex_store_format::CURRENT_STORE_VERSION as i64;
    match store_revision {
        130..=188 => Ok(2),
        189..=191 => Ok(3),
        192..=199 => Ok(4),
        200..=207 => Ok(5),
        208..=228 => Ok(6),
        INLINE_COLOR_PROJECTION_STORE_REVISION..=LATEST_SUPPORTED_STORE_REVISION => Ok(7),
        _ => Err(StoreError::new(
            StoreErrorCode::UnsupportedSchema,
            format!("Store v{store_revision} has no registered Document derivation"),
            false,
        )),
    }
}

fn reconstruct_live_yjs_document(
    repository: &DocumentReadRepository<'_>,
    head: &DocumentHeadRow,
) -> Result<DecodedBlockDocument, StoreError> {
    let schema = super::schema_compatibility::current_schema_for_stored_identity(
        &head.schema_key,
        head.schema_version,
    )?;
    let snapshot = repository.latest_snapshot(&head.id, head.generation, head.head_seq)?;
    let document = create_compatible_document(&head.id);
    let snapshot_seq = if let Some(snapshot) = snapshot {
        verify_update_hash(
            &snapshot.snapshot_update,
            &snapshot.snapshot_hash,
            &head.id,
            "snapshot",
        )?;
        apply_update(&document, &snapshot.snapshot_update, &head.id, "snapshot")?;
        let expected = decode_state_vector_v1(&snapshot.state_vector)
            .map_err(|error| corrupt(format!("Document {} snapshot vector: {error}", head.id)))?;
        if document.transact().state_vector() != expected {
            return Err(corrupt(format!(
                "Document {} snapshot state vector does not match its update",
                head.id
            )));
        }
        snapshot.snapshot_seq
    } else {
        0
    };

    let updates =
        repository.updates_between(&head.id, head.generation, snapshot_seq, head.head_seq)?;
    let mut expected_seq = snapshot_seq + 1;
    for update in updates {
        if update.seq != expected_seq {
            return Err(corrupt(format!(
                "Document {} update tail is not contiguous at sequence {expected_seq}",
                head.id
            )));
        }
        verify_update_hash(&update.update_blob, &update.update_hash, &head.id, "update")?;
        apply_update(&document, &update.update_blob, &head.id, "update")?;
        expected_seq += 1;
    }
    if expected_seq - 1 != head.head_seq {
        return Err(corrupt(format!(
            "Document {} reconstruction ended at sequence {}, expected {}",
            head.id,
            expected_seq - 1,
            head.head_seq
        )));
    }

    let expected_vector = decode_state_vector_v1(&head.state_vector)
        .map_err(|error| corrupt(format!("Document {} state vector: {error}", head.id)))?;
    let transaction = document.transact();
    if transaction.state_vector() != expected_vector {
        return Err(corrupt(format!(
            "Document {} persisted state vector does not match reconstruction",
            head.id
        )));
    }
    let full_state_v1 = transaction.encode_state_as_update_v1(&StateVector::default());
    drop(transaction);
    if full_state_v1.len() > MAX_DOCUMENT_UPDATE_BYTES {
        return Err(corrupt(format!(
            "Document {} reconstructed state exceeds the Core bound",
            head.id
        )));
    }

    if BlockDocumentSchema::from_identity(&head.schema_key, head.schema_version).is_some() {
        decode_block_document(&document, schema)
    } else {
        super::block_document::decode_block_document_allowing_illegal_children(&document, schema)
            .map(|mut decoded| {
                decoded.block_tree.blocks =
                    super::schema_compatibility::normalize_nodex_markdown_forest(
                        decoded.block_tree.blocks,
                        &head.id,
                    )
                    .0
                    .blocks;
                decoded
            })
    }
    .map_err(|error| corrupt(format!("Document {} schema validation: {error}", head.id)))
}

fn project_document(
    decoded: &DecodedBlockDocument,
    styles: InlineStyleProjection,
) -> Result<DocumentMaterialization, StoreError> {
    materialize_decoded_document_with_styles(decoded, styles).map_err(|error| {
        corrupt(format!(
            "Document {} materialization: {error}",
            decoded.document_id
        ))
    })
}

fn project_document_for_validation(
    decoded: &DecodedBlockDocument,
    persisted_block_tree: &Value,
    accepts_predecessor: bool,
) -> Result<(DocumentMaterialization, Value), StoreError> {
    let mut actual = project_document(decoded, InlineStyleProjection::Canonical)?;
    let mut tree = serde_json::to_value(&actual.block_tree).map_err(internal_json)?;
    if accepts_predecessor && persisted_block_tree != &tree {
        actual = project_document(decoded, InlineStyleProjection::Predecessor)?;
        tree = serde_json::to_value(&actual.block_tree).map_err(internal_json)?;
    }
    Ok((actual, tree))
}

fn reconstruct_serializer_predecessor(
    repository: &DocumentReadRepository<'_>,
    head: &DocumentHeadRow,
) -> Result<DocumentMaterialization, StoreError> {
    let decoded = reconstruct_live_yjs_document(repository, head)?;
    let stored = repository
        .materialization(&head.id)?
        .ok_or_else(|| corrupt(format!("Document {} has no materialization", head.id)))?;
    // Derive text from the shape that the source revision retained in its Block tree.
    project_document_for_validation(&decoded, &stored.block_tree, true)
        .map(|(materialization, _)| materialization)
}

/// Replay only heads with inline colors. Block-level colors live in props and
/// cannot change the boundaries between inline runs.
pub(crate) fn rebuild_inline_color_projections(
    connection: &Connection,
    target_revision: i64,
) -> Result<usize, StoreError> {
    let derivation_version = materialization_derivation_for_store_revision(target_revision)?;
    let select = match target_revision {
        INLINE_COLOR_PROJECTION_STORE_REVISION => {
            r#"SELECT document_id FROM document_materializations
            WHERE instr(block_tree_json, '"stringValue"') > 0 ORDER BY document_id"#
        }
        INLINE_COLOR_TEXT_STORE_REVISION => {
            "SELECT document_id FROM document_materializations
            WHERE EXISTS (SELECT 1 FROM json_tree(block_tree_json)
                WHERE key IN ('textColor','backgroundColor') AND path LIKE '%.styles')
            ORDER BY document_id"
        }
        _ => return Err(corrupt("Unknown inline color migration")),
    };
    let repository = DocumentReadRepository::new(connection);
    let ids = connection
        .prepare(select)?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut rebuilt = 0;
    for id in ids {
        let Some(head) = repository
            .document_head(&id)?
            .filter(DocumentHeadRow::is_live_yjs_authority)
        else {
            continue;
        };
        let decoded = reconstruct_live_yjs_document(&repository, &head)?;
        let materialization = project_document(&decoded, InlineStyleProjection::Canonical)?;
        if target_revision == INLINE_COLOR_TEXT_STORE_REVISION {
            let stored = repository
                .materialization(&id)?
                .ok_or_else(|| corrupt(format!("Document {id} has no materialization")))?;
            if stored.plain_text == materialization.plain_text
                && stored.preview == materialization.preview
            {
                continue;
            }
        } else {
            let tree = serde_json::to_string(&materialization.block_tree).map_err(internal_json)?;
            connection.execute(
                "UPDATE document_materializations SET block_tree_json=?1 WHERE document_id=?2",
                params![tree, id],
            )?;
        }
        super::persistence::persist_markdown_serialization(
            connection,
            &head,
            &materialization,
            derivation_version,
        )?;
        assert_persisted_materialization(&repository, &head, &decoded, target_revision)?;
        rebuilt += 1;
    }
    if target_revision == INLINE_COLOR_PROJECTION_STORE_REVISION {
        connection.execute(
            "UPDATE document_materializations SET materialization_derivation_version=?1 WHERE materialization_derivation_version<>?1",
            [derivation_version],
        )?;
    }
    Ok(rebuilt)
}

fn contains_retired_prompt_marker(value: &serde_json::Value) -> bool {
    value.as_array().is_some_and(|blocks| {
        blocks.iter().any(|block| {
            block.get("type").and_then(serde_json::Value::as_str) == Some("threadSection")
                || block
                    .get("children")
                    .is_some_and(contains_retired_prompt_marker)
        })
    })
}

fn assert_persisted_materialization(
    repository: &DocumentReadRepository<'_>,
    head: &DocumentHeadRow,
    decoded: &DecodedBlockDocument,
    store_revision: i64,
) -> Result<(), StoreError> {
    let persisted = repository
        .materialization(&head.id)?
        .ok_or_else(|| corrupt(format!("Document {} has no materialization", head.id)))?;
    let current_shape = store_revision >= 192;
    let persisted_block_tree = if current_shape {
        persisted.block_tree
    } else {
        crate::domain::block_materialization::read_predecessor_block_tree(persisted.block_tree)
    };
    let (mut actual, block_tree) = project_document_for_validation(
        decoded,
        &persisted_block_tree,
        store_revision < INLINE_COLOR_PROJECTION_STORE_REVISION,
    )?;
    if !current_shape {
        actual.schema_version = u32::try_from(head.schema_version)
            .map_err(|_| corrupt("Invalid Document schema version"))?;
    }
    let rich_title = serde_json::to_value(&actual.rich_title).map_err(internal_json)?;
    let references = serde_json::to_value(&actual.references).map_err(internal_json)?;
    let asset_refs = serde_json::to_value(&actual.asset_refs).map_err(internal_json)?;
    let derivation_version = repository.connection().query_row(
        "SELECT materialization_derivation_version \
         FROM document_materializations WHERE document_id = ?1",
        [&head.id],
        |row| row.get::<_, i64>(0),
    )?;
    // Earlier language migrations authenticate the adapted canonical tree;
    // derivation v4 and later also validate every unaffected projection exactly.
    // The exact language changed at v200. Parsing old derived text with the
    // new reader cannot authenticate it. Verify the canonical tree and every
    // unchanged field below, then rebuild Markdown in the migration.
    let markdown_matches = store_revision < 200
        || persisted.markdown == actual.markdown
        || (store_revision < 208
            && persisted.markdown.contains(":skill")
            && nodex_markdown::read(
                &persisted.markdown,
                nodex_markdown::ReadOptions::BEFORE_SKILL_MENTIONS,
            )
            .is_ok_and(|blocks| nodex_markdown::write(&blocks) == actual.markdown));
    // The first color migration split previously adjacent text runs, but left
    // plain text and preview together at the old run boundaries. Accept only
    // that exact pair, never a mixture or a different tree, Markdown or head.
    let plain_text_changed = persisted.plain_text != actual.plain_text;
    let preview_changed = persisted.preview != actual.preview;
    let previous_text = (plain_text_changed || preview_changed)
        && (INLINE_COLOR_PROJECTION_STORE_REVISION..INLINE_COLOR_TEXT_STORE_REVISION)
            .contains(&store_revision)
        && {
            let previous = project_document(decoded, InlineStyleProjection::Predecessor)?;
            persisted.plain_text == previous.plain_text && persisted.preview == previous.preview
        };
    let mismatched_fields = [
        (persisted.generation != head.generation, "generation"),
        (persisted.projected_seq != head.head_seq, "projected_seq"),
        (
            persisted.schema_version != i64::from(actual.schema_version),
            "schema_version",
        ),
        (persisted.title != actual.title, "title"),
        (persisted.rich_title != rich_title, "rich_title"),
        (!markdown_matches, "markdown"),
        (
            current_shape && plain_text_changed && !previous_text,
            "plain_text",
        ),
        (
            current_shape && preview_changed && !previous_text,
            "preview",
        ),
        (persisted_block_tree != block_tree, "block_tree"),
        (
            current_shape && persisted.references != references,
            "references",
        ),
        (
            current_shape && persisted.asset_refs != asset_refs,
            "asset_refs",
        ),
        (
            derivation_version != materialization_derivation_for_store_revision(store_revision)?,
            "materialization_derivation_version",
        ),
    ]
    .into_iter()
    .filter_map(|(mismatched, field)| mismatched.then_some(field))
    .collect::<Vec<_>>();
    if mismatched_fields.is_empty() {
        return Ok(());
    }
    Err(corrupt(format!(
        "Document {} persisted materialization does not match Yrs reconstruction (fields: {})",
        head.id,
        mismatched_fields.join(", ")
    )))
}

fn apply_update(
    document: &yrs::Doc,
    bytes: &[u8],
    document_id: &str,
    label: &str,
) -> Result<(), StoreError> {
    if bytes.len() > MAX_DOCUMENT_UPDATE_BYTES {
        return Err(corrupt(format!(
            "Document {document_id} {label} exceeds the update bound"
        )));
    }
    let update = Update::decode_v1(bytes)
        .map_err(|error| corrupt(format!("Document {document_id} {label}: {error}")))?;
    let mut transaction = document.transact_mut();
    transaction
        .apply_update(update)
        .map_err(|error| corrupt(format!("Document {document_id} {label}: {error}")))?;
    if has_pending_dependencies(&transaction) {
        return Err(corrupt(format!(
            "Document {document_id} {label} has unresolved causal dependencies"
        )));
    }
    Ok(())
}

fn verify_update_hash(
    update: &[u8],
    expected: &str,
    document_id: &str,
    label: &str,
) -> Result<(), StoreError> {
    if hex::encode(Sha256::digest(update)) == expected {
        return Ok(());
    }
    Err(corrupt(format!(
        "Document {document_id} {label} hash does not match its bytes"
    )))
}

fn corrupt(message: impl Into<String>) -> StoreError {
    StoreError::new(StoreErrorCode::StoreCorrupt, message, false)
}

fn internal_json(error: serde_json::Error) -> StoreError {
    StoreError::new(
        StoreErrorCode::Internal,
        format!("Could not serialize materialization comparison: {error}"),
        false,
    )
}

#[cfg(test)]
mod tests {
    use nodex_platform::test_support::tempdir;

    use crate::infrastructure::store::SqliteStoreKernel;

    use super::*;

    #[test]
    fn every_published_store_has_an_explicit_document_derivation() {
        for format in nodex_store_format::PUBLISHED_STORE_FORMATS {
            materialization_derivation_for_store_revision(format.revision.into()).unwrap();
        }
        assert_eq!(
            materialization_derivation_for_store_revision(
                nodex_store_format::CURRENT_STORE_VERSION.into()
            )
            .unwrap(),
            crate::document::CURRENT_DOCUMENT_MATERIALIZATION_DERIVATION_VERSION,
        );
        assert!(
            materialization_derivation_for_store_revision(
                i64::from(nodex_store_format::CURRENT_STORE_VERSION) + 1
            )
            .is_err()
        );
    }

    #[test]
    fn fresh_store_has_exact_restore_documents() {
        let home = tempdir().expect("Profile");
        let kernel = SqliteStoreKernel::open_test(home.path()).expect("fresh Store");
        kernel
            .readers()
            .read_default(|connection| validate_restore_documents(connection))
            .expect("current Document integrity");
    }
}
