mod attached_edit;
pub(crate) mod search_projection;
pub(crate) use attached_edit::edit_page_in_scope;
mod asset_migration;
pub(crate) use asset_migration::migrate_document_assets;
mod block_document;
mod canvas;
mod canvas_files;
mod canvas_scene;
pub(crate) use canvas_files::{
    content_evidence as canvas_file_content_evidence,
    resolve_current_target as resolve_canvas_file_target,
    resolve_revision_target as resolve_canvas_revision_file_target,
};
mod compaction;
pub(crate) mod editor_history;
pub(crate) mod event_log;
mod file_snapshots;
mod genesis;
mod history;
pub(crate) use history::prepare_file_content_revisions;
pub(crate) mod discussion_marks;
pub(crate) mod history_fence;
pub(crate) mod integrity;
mod maintenance;
mod markdown_input;
pub(crate) mod markdown_patch;
mod materialization;
mod module;
pub(crate) use markdown_patch::draft_body_blocks;
mod operations;
mod owners;
mod persistence;
mod primary_canvas;
mod realtime;
mod recovery;
mod recovery_files;
mod retention;
pub(crate) use retention::{erase_document_history, request_block_erasure};
mod runtime;
mod schema_compatibility;
pub(crate) mod schema_migration;
mod semantic;
mod yrs_engine;

pub use block_document::{
    BlockDocumentError, BlockDocumentSchema, DecodedBlockDocument, PAGE_SCHEMA_KEY,
    PAGE_SCHEMA_VERSION, REUSABLE_TEMPLATE_SCHEMA_KEY, REUSABLE_TEMPLATE_SCHEMA_VERSION,
    SYNCED_BLOCK_SCHEMA_KEY, SYNCED_BLOCK_SCHEMA_VERSION, decode_block_document,
    encode_block_document,
};
pub use compaction::DocumentCompactionResult;
pub(crate) use maintenance::{
    compact_eligible_documents, finalize_idle_document_revisions, has_document_compaction_work,
    has_document_history_retention_work, next_revision_maintenance_at_ms,
    prune_document_history_pass,
};
pub(crate) use materialization::CURRENT_DOCUMENT_MATERIALIZATION_DERIVATION_VERSION;
pub use materialization::{
    BlockDocumentKind, BlockDocumentSchemaMetadata, DocumentBlockSearchUnit,
    DocumentMaterialization, DocumentMaterializationError, DocumentSearchMarkerKind,
    materialize_decoded_document, schema_metadata,
};
pub(crate) use materialization::{
    derive_document_node_delta, derive_document_placement_delta,
    exact_moves_explain_document_placement,
};
pub use module::{
    CanvasSceneSyncSnapshot, DocumentCacheMetrics, OwnedDocumentApplyOutcome, OwnedDocumentModule,
};
pub(crate) use module::{
    require_owned_document_for_live_delivery, require_owned_document_for_live_read,
};
pub(crate) use module::{resolve_recovery_canvas_file_target, resolve_recovery_file_target};
pub use operations::{
    DocumentBlockOperation, DocumentBlockUpdatePatch, DocumentOperationError,
    DocumentOperationErrorCode, ExactMarkdownPatch, MAX_DOCUMENT_OPERATION_BATCH_SIZE,
    PortableSubtreeDocumentHead, PortableSubtreeTransferKind, PortableSubtreeTransferRequest,
    PreparedDocumentOperationUpdate, PreparedPortableSubtreeTransfer, apply_exact_markdown_patches,
    prepare_document_operation_update, prepare_exact_markdown_patch_update,
    prepare_markdown_replacement_update, prepare_portable_subtree_transfer_updates,
};
pub use realtime::{
    AwarenessPublication, DocumentRealtimeEvent, DocumentSubscriptionAck,
    DocumentSubscriptionEngine, OwnedDocumentRealtimeAdapter,
};
#[cfg(test)]
pub(crate) use retention::run_block_retention_pass;
pub(crate) use retention::{
    advance_block_retention_work, block_retention_work_revision, is_known_dormant_document,
    plan_block_retention_due_work, plan_block_retention_pass, run_bounded_block_retention_slice,
};
pub(crate) use runtime::DocumentRuntimeCache;
pub use yrs_engine::{
    AwarenessChange, CandidateCommit, DocumentAwareness, MAX_AWARENESS_UPDATE_BYTES,
    MAX_DOCUMENT_UPDATE_BYTES, MAX_STATE_VECTOR_BYTES, YrsDiagnostic, YrsDocumentEngine,
    YrsEngineError, YrsUpdateCandidate, create_compatible_document, decode_state_vector_v1,
    has_pending_dependencies,
};

pub(crate) use canvas::{
    clone_canvas_genesis, clone_canvas_scene_genesis, ensure_canvas_scene, load_canvas_scene,
    rebuild_migrated_canvas_scene,
};
pub(crate) use canvas_scene::{
    CANVAS_OWNER_TYPE, CANVAS_SCHEMA_KEY, CANVAS_SCHEMA_VERSION, CanvasScene,
    canonical_json as canonical_canvas_json,
    parse_canvas_scene as parse_migrated_canvas_checkpoint, prepare_import_canvas_scene,
};
pub(crate) use file_snapshots::resolve_target as resolve_document_file_target;
pub(crate) use genesis::{
    PreparedYjsGenesis, prepare_page_yjs_genesis, prepare_page_yjs_genesis_with_content,
    prepare_yjs_clone_genesis,
};
pub(crate) use history::{
    NewDocumentCheckpoint, canonical_json_bytes as canonical_document_checkpoint,
    insert_document_checkpoint, insert_migrated_file_baselines,
};
#[cfg(test)]
pub(crate) use persistence::persist_yjs_genesis;
pub(crate) use persistence::{
    DocumentAuthorityRow, DocumentPlacementEvidence, PersistYjsCommit, PersistYjsGenesis,
    persist_yjs_commit_with_local_commit, persist_yjs_genesis_with_local_commit,
    read_document_authority, read_store_epoch, sha256,
};
pub(crate) use primary_canvas::{
    PrimaryCanvasIdentity, create_primary_canvas, is_primary_canvas_block_id,
    primary_canvas_block_id, primary_canvas_document_id,
};
pub(crate) use runtime::reconstruct_yjs_engine;
pub(crate) use schema_compatibility::{
    current_schema_for_stored_identity, normalize_stored_document_materialization,
    normalize_stored_materialized_forest,
};
pub(crate) use schema_migration::{
    migrate_block_children_contract, migrate_block_document_baselines,
    migrate_nodex_markdown_contract, repair_document_schema_projections,
    validate_block_children_migration_source, validate_nodex_markdown_migration_source,
};
pub(crate) use semantic::{
    mint_document_projection_etags, mint_document_semantic_etags, mint_document_title_etag,
    mint_etag, parse_inline_markdown_title,
};

pub(crate) use canvas_scene::parse_canvas_scene as parse_recovery_canvas;
